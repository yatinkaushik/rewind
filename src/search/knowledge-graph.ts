import { MULTILINGUAL_EMBEDDING_MODEL } from '@/ai/constants';
import type { RewindDatabase } from '@/db/schema';
import type { DocumentRecord, GraphEdgeRecord, RelatedMemoryItem } from '@/types/domain';
import { tokenizeText } from './tokenizer';
import { cosineSimilarityNormalized } from './vector';

const MAX_EDGES_PER_DOC = 8;
const MAX_TOTAL_GRAPH_EDGES = 12_000;
const SESSION_COVISIT_WINDOW_MS = 40 * 60_000;

const GENERIC_CAPS = new Set([
  'The',
  'This',
  'That',
  'These',
  'Those',
  'How',
  'Why',
  'What',
  'When',
  'Where',
  'With',
  'From',
  'Your',
  'Guide',
  'Overview',
  'Introduction',
  'Home',
  'Page',
]);

/**
 * Extracts lightweight named entities and technical identifiers from document title & text
 * (never inferring sensitive personal attributes).
 */
export function extractTechnicalEntities(title: string, text: string): string[] {
  const sample = `${title}\n${text.slice(0, 3500)}`;
  const entities = new Map<string, { display: string; count: number }>();

  // 1. Capitalized terms & alphanumeric technical codes (e.g. Kubernetes, PostgreSQL, WH-1000XM5, B-Tree)
  const matches = sample.match(/\b[A-Z][A-Za-z0-9._-]{2,}\b|\b[A-Z0-9]+-[A-Za-z0-9-]+\b/g) ?? [];
  for (const m of matches) {
    if (GENERIC_CAPS.has(m)) continue;
    const key = m.toLowerCase();
    const cur = entities.get(key);
    if (cur) cur.count++;
    else entities.set(key, { display: m, count: 1 });
  }

  // 2. Fallback high-signal lowercase technical keywords from title
  for (const tok of tokenizeText(title)) {
    if (tok.length >= 4 && !/^\d+$/.test(tok) && !entities.has(tok)) {
      entities.set(tok, { display: tok, count: 2 });
    }
  }

  return [...entities.values()]
    .sort((a, b) => b.count - a.count || a.display.localeCompare(b.display))
    .slice(0, 12)
    .map((e) => e.display);
}

/**
 * Incrementally updates bounded knowledge graph edges for a single document using
 * shared entities, model-compatible vectors, domains, collections, and session windows.
 * Avoids full-corpus scans cleanly.
 */
export async function updateKnowledgeGraphForDocument(
  db: RewindDatabase,
  documentId: string,
): Promise<GraphEdgeRecord[]> {
  const doc = await db.documents.get(documentId);
  if (!doc) return [];

  const now = Date.now();
  const srcEntities = extractTechnicalEntities(doc.title, doc.text);
  const srcEntityMap = new Map(srcEntities.map((e) => [e.toLowerCase(), e]));
  const titleTerms = tokenizeText(doc.title).filter((t) => t.length >= 4).slice(0, 5);

  const [srcEmb, srcColLinks, sameDomainDocs, nearbyVisits, kwPostings, recentDocs] = await Promise.all([
    db.embeddings.where('documentId').equals(documentId).first(),
    db.collectionItems.where('documentId').equals(documentId).toArray(),
    db.documents.where('domain').equals(doc.domain).limit(12).toArray(),
    db.visits
      .where('visitedAt')
      .between(doc.lastVisitedAt - SESSION_COVISIT_WINDOW_MS, doc.lastVisitedAt + SESSION_COVISIT_WINDOW_MS)
      .limit(20)
      .toArray(),
    titleTerms.length > 0
      ? db.keywordIndex.where('term').anyOf(titleTerms).limit(40).toArray()
      : Promise.resolve([]),
    db.documents.orderBy('lastVisitedAt').reverse().limit(25).toArray(),
  ]);

  const srcColIds = new Set(srcColLinks.map((l) => l.collectionId));
  const sharedCollectionMap = new Map<string, string>();
  const collectionCandidateIds: string[] = [];
  if (srcColIds.size > 0) {
    const colIdsArr = Array.from(srcColIds);
    const [colRecords, siblingLinks] = await Promise.all([
      db.collections.bulkGet(colIdsArr),
      db.collectionItems.where('collectionId').anyOf(colIdsArr).limit(30).toArray(),
    ]);
    const colNameById = new Map<string, string>();
    for (const c of colRecords) {
      if (c) colNameById.set(c.id, c.name);
    }
    for (const sl of siblingLinks) {
      if (sl.documentId !== documentId) {
        collectionCandidateIds.push(sl.documentId);
        const name = colNameById.get(sl.collectionId);
        if (name && !sharedCollectionMap.has(sl.documentId)) {
          sharedCollectionMap.set(sl.documentId, name);
        }
      }
    }
  }

  const sessionNeighborIds = new Set(nearbyVisits.map((v) => v.documentId));

  const candidateIds = new Set<string>([
    ...sameDomainDocs.map((d) => d.id),
    ...collectionCandidateIds,
    ...sessionNeighborIds,
    ...kwPostings.map((p) => p.documentId),
    ...recentDocs.map((d) => d.id),
  ]);
  candidateIds.delete(documentId);

  const boundedCandIds = Array.from(candidateIds).slice(0, 60);
  if (boundedCandIds.length === 0) return [];

  const candidateDocs = (await db.documents.bulkGet(boundedCandIds)).filter(
    (d): d is DocumentRecord => Boolean(d),
  );

  // Batch load first embedding per candidate strictly matching srcEmb.model
  const candVecMap = new Map<string, Float32Array>();
  const srcVec = srcEmb && srcEmb.vector.byteLength > 0 ? new Float32Array(srcEmb.vector) : null;
  if (srcEmb && srcVec) {
    const candEmbs = await db.embeddings
      .where('documentId')
      .anyOf(boundedCandIds)
      .and((e) => e.model === srcEmb.model && e.vector.byteLength === srcEmb.vector.byteLength)
      .toArray();
    for (const ce of candEmbs) {
      if (!candVecMap.has(ce.documentId)) {
        candVecMap.set(ce.documentId, new Float32Array(ce.vector));
      }
    }
  }

  const semThreshold = srcEmb?.model === MULTILINGUAL_EMBEDDING_MODEL ? 0.78 : 0.40;
  const computed: GraphEdgeRecord[] = [];

  for (const cand of candidateDocs) {
    const candEntities = extractTechnicalEntities(cand.title, cand.text);
    const sharedEntities: string[] = [];
    for (const ce of candEntities) {
      const match = srcEntityMap.get(ce.toLowerCase());
      if (match && !sharedEntities.includes(match)) {
        sharedEntities.push(match);
      }
    }

    const candVec = candVecMap.get(cand.id);
    const sim =
      srcVec && candVec && srcVec.length === candVec.length
        ? Math.round(cosineSimilarityNormalized(srcVec, candVec) * 1000) / 1000
        : undefined;

    const reasons: string[] = [];
    let weight = 0;

    if (sim !== undefined && sim >= semThreshold) {
      reasons.push(`Similar content (${Math.round(sim * 100)}%)`);
      weight += sim * 0.65;
    }

    if (sharedEntities.length > 0) {
      reasons.push(`Shared: ${sharedEntities.slice(0, 2).join(', ')}`);
      weight += Math.min(0.42, sharedEntities.length * 0.14);
    }

    const sharedColName = sharedCollectionMap.get(cand.id);
    if (sharedColName) {
      reasons.push(`Topic: ${sharedColName}`);
      weight += 0.22;
    }

    if (sessionNeighborIds.has(cand.id)) {
      reasons.push('Same browsing session');
      weight += 0.18;
    }

    if (cand.domain === doc.domain && cand.domain !== 'local-pdf') {
      reasons.push(`Same domain (${doc.domain})`);
      weight += 0.12;
    }

    if (reasons.length === 0 || weight < 0.22) continue;

    computed.push({
      id: `${documentId}=>${cand.id}`,
      sourceDocId: documentId,
      targetDocId: cand.id,
      weight: Math.round(weight * 1000) / 1000,
      reasons: reasons.slice(0, 3),
      sharedEntities: sharedEntities.slice(0, 4),
      similarity: sim,
      modelId: srcEmb?.model,
      updatedAt: now,
    });
  }

  computed.sort((a, b) => b.weight - a.weight || b.updatedAt - a.updatedAt);
  const topEdges = computed.slice(0, MAX_EDGES_PER_DOC);

  await db.transaction('rw', [db.graphEdges], async () => {
    await db.graphEdges.where('sourceDocId').equals(documentId).delete();
    if (topEdges.length > 0) {
      await db.graphEdges.bulkPut(topEdges);
    }
    const totalEdges = await db.graphEdges.count();
    if (totalEdges > MAX_TOTAL_GRAPH_EDGES) {
      const oldest = await db.graphEdges
        .orderBy('updatedAt')
        .limit(totalEdges - MAX_TOTAL_GRAPH_EDGES)
        .primaryKeys();
      await db.graphEdges.bulkDelete(oldest);
    }
  });

  return topEdges;
}

/**
 * Returns connected related memories for a document with relationship explanations,
 * lazily building edges on first query if none exist yet.
 */
export async function getRelatedMemories(
  db: RewindDatabase,
  documentId: string,
  limit = 5,
): Promise<RelatedMemoryItem[]> {
  let outgoing = await db.graphEdges.where('sourceDocId').equals(documentId).toArray();
  const incoming = await db.graphEdges.where('targetDocId').equals(documentId).toArray();

  if (outgoing.length === 0 && incoming.length === 0) {
    outgoing = await updateKnowledgeGraphForDocument(db, documentId);
  }

  const byTarget = new Map<string, GraphEdgeRecord>();
  for (const edge of [...outgoing, ...incoming]) {
    const targetId = edge.sourceDocId === documentId ? edge.targetDocId : edge.sourceDocId;
    if (targetId === documentId) continue;
    const prev = byTarget.get(targetId);
    if (!prev || edge.weight > prev.weight) {
      byTarget.set(targetId, edge);
    }
  }

  const ranked = [...byTarget.entries()]
    .sort((a, b) => b[1].weight - a[1].weight)
    .slice(0, Math.max(1, Math.min(10, limit)));

  if (ranked.length === 0) return [];

  const targetDocs = await db.documents.bulkGet(ranked.map(([id]) => id));
  const docMap = new Map<string, DocumentRecord>();
  for (const d of targetDocs) {
    if (d) docMap.set(d.id, d);
  }

  const results: RelatedMemoryItem[] = [];
  for (const [targetId, edge] of ranked) {
    const doc = docMap.get(targetId);
    if (!doc) continue;
    results.push({
      document: doc,
      weight: edge.weight,
      reasons: edge.reasons,
      sharedEntities: edge.sharedEntities,
      similarity: edge.similarity,
    });
  }
  return results;
}
