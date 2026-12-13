import { MULTILINGUAL_EMBEDDING_MODEL } from '@/ai/constants';
import type { RewindDatabase } from '@/db/schema';
import type { CollectionRecord, DocumentRecord } from '@/types/domain';
import { tokenizeText } from './tokenizer';
import { cosineSimilarityNormalized, normalizeVector } from './vector';

function capitalizeWord(word: string): string {
  if (!word) return '';
  if (word.length <= 3 && /^[a-z0-9]+$/i.test(word)) return word.toUpperCase();
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/**
 * Generates an understandable, privacy-safe topical label from representative
 * document titles without calling a generative LLM or inferring sensitive traits.
 */
export function generateCollectionLabel(docs: Array<Pick<DocumentRecord, 'title' | 'domain' | 'category'>>): {
  name: string;
  keywords: string[];
} {
  const counts = new Map<string, number>();
  for (const doc of docs) {
    const uniqueTokens = new Set(
      tokenizeText(doc.title).filter((t) => t.length >= 3 && !/^\d+$/.test(t)),
    );
    for (const tok of uniqueTokens) {
      counts.set(tok, (counts.get(tok) ?? 0) + 1);
    }
  }

  const ranked = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 4)
    .map(([term]) => term);

  if (ranked.length >= 2) {
    return {
      name: `${capitalizeWord(ranked[0]!)} & ${capitalizeWord(ranked[1]!)}`,
      keywords: ranked,
    };
  }
  if (ranked.length === 1) {
    return {
      name: `${capitalizeWord(ranked[0]!)} Topic`,
      keywords: ranked,
    };
  }

  const catCounts = new Map<string, number>();
  for (const d of docs) {
    catCounts.set(d.category, (catCounts.get(d.category) ?? 0) + 1);
  }
  const topCat = [...catCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'general';
  return {
    name: `${capitalizeWord(topCat)} Reading`,
    keywords: [topCat],
  };
}

function similarityThresholdForModel(model: string): number {
  return model === MULTILINGUAL_EMBEDDING_MODEL ? 0.80 : 0.42;
}

function toArrayBuffer(vec: Float32Array): ArrayBuffer {
  const copy = new Float32Array(vec.length);
  copy.set(vec);
  return copy.buffer;
}

function updateRunningCentroid(existingBuf: ArrayBuffer, oldCount: number, addition: Float32Array): ArrayBuffer {
  const current = new Float32Array(existingBuf);
  const sum = new Float32Array(addition.length);
  const weight = Math.max(1, oldCount);
  for (let i = 0; i < addition.length; i++) {
    sum[i] = (current[i] ?? 0) * weight + (addition[i] ?? 0);
  }
  return toArrayBuffer(normalizeVector(sum));
}

/**
 * Incrementally assigns a newly embedded document to the closest auto-collection
 * (updating its running centroid in O(D)), or pairs two similar unclustered outliers
 * into a new auto-collection without full-corpus reclustering.
 */
export async function assignDocumentToAutoCollection(
  db: RewindDatabase,
  documentId: string,
): Promise<string | null> {
  const settings = await db.settings.get('singleton');
  if (settings && settings.autoCollectionsEnabled === false) return null;

  const doc = await db.documents.get(documentId);
  if (!doc || doc.indexingStatus === 'metadata_only') return null;

  // Respect existing manual curation: if already assigned to an auto cluster, skip duplicate work
  const existingLinks = await db.collectionItems.where('documentId').equals(documentId).toArray();
  const existingAutoCols = new Set(
    (await db.collections.where('kind').equals('auto').toArray()).map((c) => c.id),
  );
  if (existingLinks.some((l) => existingAutoCols.has(l.collectionId))) {
    return existingLinks.find((l) => existingAutoCols.has(l.collectionId))?.collectionId ?? null;
  }

  const emb = await db.embeddings.where('documentId').equals(documentId).first();
  if (!emb || emb.vector.byteLength === 0) return null;

  const docVec = new Float32Array(emb.vector);
  const threshold = similarityThresholdForModel(emb.model);
  const autoCollections = await db.collections
    .where('kind')
    .equals('auto')
    .and((c) => c.centroidModel === emb.model && Boolean(c.centroidVector))
    .toArray();

  let bestCol: CollectionRecord | null = null;
  let bestScore = threshold;

  for (const col of autoCollections) {
    if (!col.centroidVector) continue;
    const centroid = new Float32Array(col.centroidVector);
    if (centroid.length !== docVec.length) continue;
    const sim = cosineSimilarityNormalized(docVec, centroid);
    if (sim >= bestScore) {
      bestScore = sim;
      bestCol = col;
    }
  }

  const now = Date.now();
  if (bestCol && bestCol.centroidVector) {
    const newCentroid = updateRunningCentroid(bestCol.centroidVector, bestCol.documentCount, docVec);
    await db.transaction('rw', [db.collections, db.collectionItems, db.documents], async () => {
      await db.collectionItems.put({
        collectionId: bestCol!.id,
        documentId,
        assignmentSource: 'auto',
        score: Math.round(bestScore * 1000) / 1000,
        addedAt: now,
      });
      const members = await db.collectionItems.where('collectionId').equals(bestCol!.id).toArray();
      const memberDocs = (await db.documents.bulkGet(members.map((m) => m.documentId))).filter(
        Boolean,
      ) as DocumentRecord[];
      const label = generateCollectionLabel(memberDocs);
      await db.collections.update(bestCol!.id, {
        centroidVector: newCentroid,
        keywords: label.keywords,
        documentCount: members.length,
        updatedAt: now,
      });
    });
    return bestCol.id;
  }

  // Otherwise check up to 40 recent unclustered documents of same model to form a >= 2 doc cluster
  const allAutoAssignedDocIds = new Set(
    (
      await db.collectionItems
        .filter((item) => existingAutoCols.has(item.collectionId))
        .toArray()
    ).map((i) => i.documentId),
  );

  const recentDocs = await db.documents.orderBy('lastVisitedAt').reverse().limit(45).toArray();
  let bestPeerDoc: DocumentRecord | null = null;
  let bestPeerVec: Float32Array | null = null;
  let bestPeerScore = threshold;

  for (const cand of recentDocs) {
    if (cand.id === documentId || allAutoAssignedDocIds.has(cand.id)) continue;
    const candEmb = await db.embeddings
      .where('documentId')
      .equals(cand.id)
      .and((e) => e.model === emb.model)
      .first();
    if (!candEmb) continue;
    const candVec = new Float32Array(candEmb.vector);
    if (candVec.length !== docVec.length) continue;
    const sim = cosineSimilarityNormalized(docVec, candVec);
    if (sim >= bestPeerScore) {
      bestPeerScore = sim;
      bestPeerDoc = cand;
      bestPeerVec = candVec;
    }
  }

  if (bestPeerDoc && bestPeerVec) {
    const newColId = `auto_${crypto.randomUUID().slice(0, 12)}`;
    const centroid = updateRunningCentroid(toArrayBuffer(docVec), 1, bestPeerVec);
    const label = generateCollectionLabel([doc, bestPeerDoc]);

    await db.transaction('rw', [db.collections, db.collectionItems], async () => {
      await db.collections.put({
        id: newColId,
        name: label.name,
        kind: 'auto',
        centroidVector: centroid,
        centroidModel: emb.model,
        keywords: label.keywords,
        documentCount: 2,
        createdAt: now,
        updatedAt: now,
      });
      await db.collectionItems.bulkPut([
        {
          collectionId: newColId,
          documentId: bestPeerDoc!.id,
          assignmentSource: 'auto',
          score: Math.round(bestPeerScore * 1000) / 1000,
          addedAt: now,
        },
        {
          collectionId: newColId,
          documentId,
          assignmentSource: 'auto',
          score: Math.round(bestPeerScore * 1000) / 1000,
          addedAt: now,
        },
      ]);
    });
    return newColId;
  }

  return null;
}

/**
 * Incrementally assigns any currently unclustered embedded documents (up to cap).
 */
export async function syncAutoCollections(db: RewindDatabase, limitDocs = 80): Promise<number> {
  const settings = await db.settings.get('singleton');
  if (settings && settings.autoCollectionsEnabled === false) return 0;

  const docs = await db.documents
    .orderBy('lastVisitedAt')
    .reverse()
    .filter((d) => d.embeddedChunkCount > 0)
    .limit(limitDocs)
    .toArray();

  let assigned = 0;
  for (const d of docs) {
    const res = await assignDocumentToAutoCollection(db, d.id);
    if (res) assigned++;
  }
  return assigned;
}
