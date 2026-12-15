import { MULTILINGUAL_EMBEDDING_MODEL } from '@/ai/constants';
import type { RewindDatabase } from '@/db/schema';
import { VaultLockedError, type VaultManager } from '@/db/vault-manager';
import type { CollectionItemRecord, CollectionRecord, DocumentRecord } from '@/types/domain';
import { tokenizeText } from './tokenizer';
import { decodeEmbeddingVector } from './quantization';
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
  vault?: VaultManager,
): Promise<string | null> {
  if (vault) {
    await vault.ensureSynced();
    if (vault.isLockedOrMigrating()) return null;
  }
  const settings = await db.settings.get('singleton');
  if (settings && settings.autoCollectionsEnabled === false) return null;

  const rawDoc = await db.documents.get(documentId);
  if (!rawDoc) return null;
  if (rawDoc.enc && !vault) throw new VaultLockedError();
  const doc = vault ? await vault.decodeDocument(rawDoc) : rawDoc;
  if (doc.indexingStatus === 'metadata_only') return null;

  // Respect existing manual curation: if already assigned to an auto cluster, skip duplicate work
  const existingLinks = await db.collectionItems.where('documentId').equals(documentId).toArray();
  const rawAutoCollections = await db.collections.where('kind').equals('auto').toArray();
  const existingAutoCols = new Set(rawAutoCollections.map((c) => c.id));
  if (existingLinks.some((l) => existingAutoCols.has(l.collectionId))) {
    return existingLinks.find((l) => existingAutoCols.has(l.collectionId))?.collectionId ?? null;
  }

  const rawEmb = await db.embeddings.where('documentId').equals(documentId).first();
  if (!rawEmb) return null;
  if (rawEmb.enc && !vault) throw new VaultLockedError();
  const emb = vault ? await vault.decodeEmbedding(rawEmb) : rawEmb;
  if (emb.vector.byteLength === 0) return null;

  const docVec = decodeEmbeddingVector(emb);
  const threshold = similarityThresholdForModel(emb.model);
  const decodedAutoCols = await Promise.all(
    rawAutoCollections.map((c) => (vault ? vault.decodeCollection(c) : c)),
  );
  const autoCollections = decodedAutoCols.filter(
    (c) => c.centroidModel === emb.model && Boolean(c.centroidVector),
  );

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
    const existingMembers = await db.collectionItems.where('collectionId').equals(bestCol.id).toArray();
    const memberIds = Array.from(new Set([...existingMembers.map((m) => m.documentId), documentId]));
    const rawMemberDocs = (await db.documents.bulkGet(memberIds)).filter(Boolean) as DocumentRecord[];
    const memberDocs = vault ? await vault.decodeDocuments(rawMemberDocs) : rawMemberDocs;
    const label = generateCollectionLabel(memberDocs);

    const itemPlain: CollectionItemRecord = {
      collectionId: bestCol.id,
      documentId,
      assignmentSource: 'auto',
      score: Math.round(bestScore * 1000) / 1000,
      addedAt: now,
    };
    const colPlain: CollectionRecord = {
      ...bestCol,
      centroidVector: newCentroid,
      keywords: label.keywords,
      documentCount: memberIds.length,
      updatedAt: now,
    };
    const itemStored = vault ? await vault.encodeCollectionItem(itemPlain) : itemPlain;
    const colStored = vault ? await vault.encodeCollection(colPlain) : colPlain;

    await db.transaction('rw', [db.collections, db.collectionItems], async () => {
      await db.collectionItems.put(itemStored);
      await db.collections.put(colStored);
    });
    return bestCol.id;
  }

  // Otherwise check up to 45 recent unclustered documents of same model to form a >= 2 doc cluster
  const allAutoAssignedDocIds = new Set(
    (
      await db.collectionItems
        .filter((item) => existingAutoCols.has(item.collectionId))
        .toArray()
    ).map((i) => i.documentId),
  );

  const rawRecentDocs = vault?.isConfigured()
    ? await vault.decodeDocuments(await db.documents.toArray())
    : await db.documents.orderBy('lastVisitedAt').reverse().limit(45).toArray();
  rawRecentDocs.sort((a, b) => b.lastVisitedAt - a.lastVisitedAt);
  const recentDocs = rawRecentDocs.slice(0, 45);

  let bestPeerDoc: DocumentRecord | null = null;
  let bestPeerVec: Float32Array | null = null;
  let bestPeerScore = threshold;

  for (const cand of recentDocs) {
    if (cand.id === documentId || allAutoAssignedDocIds.has(cand.id)) continue;
    const rawCandEmbs = await db.embeddings.where('documentId').equals(cand.id).toArray();
    const candEmbs = vault ? await Promise.all(rawCandEmbs.map((e) => vault.decodeEmbedding(e))) : rawCandEmbs;
    const candEmb = candEmbs.find((e) => e.model === emb.model);
    if (!candEmb) continue;
    const candVec = decodeEmbeddingVector(candEmb);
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

    const colPlain: CollectionRecord = {
      id: newColId,
      name: label.name,
      kind: 'auto',
      centroidVector: centroid,
      centroidModel: emb.model,
      keywords: label.keywords,
      documentCount: 2,
      createdAt: now,
      updatedAt: now,
    };
    const itemsPlain: CollectionItemRecord[] = [
      {
        collectionId: newColId,
        documentId: bestPeerDoc.id,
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
    ];
    const [colStored, itemsStored] = await Promise.all([
      vault ? vault.encodeCollection(colPlain) : Promise.resolve(colPlain),
      Promise.all(itemsPlain.map((i) => (vault ? vault.encodeCollectionItem(i) : i))),
    ]);

    await db.transaction('rw', [db.collections, db.collectionItems], async () => {
      await db.collections.put(colStored);
      await db.collectionItems.bulkPut(itemsStored);
    });
    return newColId;
  }

  return null;
}

/**
 * Incrementally assigns any currently unclustered embedded documents (up to cap).
 */
export async function syncAutoCollections(
  db: RewindDatabase,
  limitDocs = 80,
  vault?: VaultManager,
): Promise<number> {
  if (vault) {
    await vault.ensureSynced();
    if (vault.isLockedOrMigrating()) return 0;
  }
  const settings = await db.settings.get('singleton');
  if (settings && settings.autoCollectionsEnabled === false) return 0;

  const rawDocs = await db.documents.filter((d) => d.embeddedChunkCount > 0).toArray();
  const docs = vault ? await vault.decodeDocuments(rawDocs) : rawDocs;
  docs.sort((a, b) => b.lastVisitedAt - a.lastVisitedAt);

  let assigned = 0;
  for (const d of docs.slice(0, limitDocs)) {
    const res = await assignDocumentToAutoCollection(db, d.id, vault);
    if (res) assigned++;
  }
  return assigned;
}
