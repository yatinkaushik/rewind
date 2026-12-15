import { MULTILINGUAL_EMBEDDING_MODEL } from '@/ai/constants';
import type { RewindDatabase } from '@/db/schema';
import { VaultLockedError, type VaultManager } from '@/db/vault-manager';
import type { DocumentRecord } from '@/types/domain';
import { tokenizeText } from './tokenizer';
import { decodeEmbeddingVector } from './quantization';
import { cosineSimilarityNormalized } from './vector';

export interface SessionPageEntry {
  document: DocumentRecord;
  visitedAt: number;
  visitCountInSession: number;
}

export interface BrowsingSession {
  id: string;
  label: string;
  topicSummary: string;
  timeWindowLabel: string;
  startedAt: number;
  endedAt: number;
  pageCount: number;
  domains: string[];
  pages: SessionPageEntry[];
}

const DEFAULT_GAP_MS = 35 * 60_000;
const RELATED_BRIDGE_GAP_MS = 60 * 60_000;

function capitalizeTopic(w: string): string {
  if (!w) return '';
  if (w.length <= 3 && /^[a-z0-9]+$/i.test(w)) return w.toUpperCase();
  return w.charAt(0).toUpperCase() + w.slice(1);
}

function formatSessionTimeLabel(ts: number, now = Date.now()): string {
  const d = new Date(ts);
  const today = new Date(now);
  const yesterday = new Date(now - 86_400_000);

  let dayPart: string;
  if (d.toDateString() === today.toDateString()) dayPart = 'Today';
  else if (d.toDateString() === yesterday.toDateString()) dayPart = 'Yesterday';
  else dayPart = d.toLocaleDateString(undefined, { weekday: 'long' });

  const h = d.getHours();
  const partOfDay =
    h < 5 ? 'late night' : h < 12 ? 'morning' : h < 17 ? 'afternoon' : h < 21 ? 'evening' : 'night';

  return `${dayPart} ${partOfDay}`;
}

function buildTopicSummary(docs: DocumentRecord[]): string {
  const termCounts = new Map<string, number>();
  for (const doc of docs) {
    const unique = new Set(
      tokenizeText(doc.title).filter((t) => t.length >= 3 && !/^\d+$/.test(t)),
    );
    for (const t of unique) {
      termCounts.set(t, (termCounts.get(t) ?? 0) + 1);
    }
  }
  const ranked = [...termCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([t]) => capitalizeTopic(t));

  if (ranked.length >= 2) return `${ranked.join(' ')} browsing`;
  if (ranked.length === 1) return `${ranked[0]} research`;
  return docs[0]?.domain ? `${docs[0].domain} activity` : 'Browsing session';
}

/**
 * Reconstructs chronological browsing sessions purely from stored visits and documents,
 * automatically respecting deletions, blocklists, and retention limits.
 */
export async function reconstructBrowsingSessions(
  db: RewindDatabase,
  options: { query?: string; limit?: number; maxVisits?: number; now?: number; vault?: VaultManager } = {},
): Promise<BrowsingSession[]> {
  const vault = options.vault;
  if (vault) {
    await vault.ensureSynced();
    vault.assertReadable();
  }
  const maxVisits = options.maxVisits ?? 600;
  const limit = Math.max(1, Math.min(100, options.limit ?? 30));
  const now = options.now ?? Date.now();

  const rawVisits = vault?.isConfigured()
    ? await db.visits.toArray()
    : await db.visits.orderBy('visitedAt').reverse().limit(maxVisits).toArray();
  if (rawVisits.length === 0) return [];

  if (rawVisits.some((v) => Boolean(v.enc)) && !vault) {
    throw new VaultLockedError();
  }
  const decodedVisits = vault
    ? await Promise.all(rawVisits.map((v) => vault.decodeVisit(v)))
    : rawVisits;
  decodedVisits.sort((a, b) => b.visitedAt - a.visitedAt);
  const recentVisits = decodedVisits.slice(0, maxVisits);

  const uniqueDocIds = Array.from(new Set(recentVisits.map((v) => v.documentId)));
  const rawDocsArr = (await db.documents.bulkGet(uniqueDocIds)).filter(Boolean) as DocumentRecord[];
  if (rawDocsArr.some((d) => Boolean(d.enc)) && !vault) {
    throw new VaultLockedError();
  }
  const docsArr = vault ? await vault.decodeDocuments(rawDocsArr) : rawDocsArr;
  const docsById = new Map<string, DocumentRecord>();
  for (const d of docsArr) {
    docsById.set(d.id, d);
  }

  // Filter out visits whose documents were deleted, then sort ascending chronologically
  const visits = recentVisits
    .filter((v) => docsById.has(v.documentId))
    .sort((a, b) => a.visitedAt - b.visitedAt);

  if (visits.length === 0) return [];

  // Load first embedding vector per doc (same-model comparison only) for bridge continuity
  const embByDoc = new Map<string, { model: string; vec: Float32Array }>();
  const rawEmbs = await db.embeddings.where('documentId').anyOf(uniqueDocIds).toArray();
  const embs = vault
    ? await Promise.all(rawEmbs.map((e) => vault.decodeEmbedding(e)))
    : rawEmbs;
  for (const e of embs) {
    if (!embByDoc.has(e.documentId) && e.vector.byteLength > 0) {
      embByDoc.set(e.documentId, { model: e.model, vec: decodeEmbeddingVector(e) });
    }
  }

  const rawClusters: Array<typeof visits> = [[visits[0]!]];
  for (let i = 1; i < visits.length; i++) {
    const prev = visits[i - 1]!;
    const curr = visits[i]!;
    const gap = curr.visitedAt - prev.visitedAt;

    let sameSession = gap <= DEFAULT_GAP_MS;
    if (!sameSession && gap <= RELATED_BRIDGE_GAP_MS) {
      const sameDomainOrReferrer =
        curr.domain === prev.domain || curr.referrerDomain === prev.domain;
      let semanticallyRelated = false;
      const e1 = embByDoc.get(prev.documentId);
      const e2 = embByDoc.get(curr.documentId);
      if (e1 && e2 && e1.model === e2.model && e1.vec.length === e2.vec.length) {
        const thresh = e1.model === MULTILINGUAL_EMBEDDING_MODEL ? 0.80 : 0.45;
        semanticallyRelated = cosineSimilarityNormalized(e1.vec, e2.vec) >= thresh;
      }
      sameSession = sameDomainOrReferrer || semanticallyRelated;
    }

    if (sameSession) {
      rawClusters[rawClusters.length - 1]!.push(curr);
    } else {
      rawClusters.push([curr]);
    }
  }

  const sessions: BrowsingSession[] = [];
  for (let idx = rawClusters.length - 1; idx >= 0; idx--) {
    const cluster = rawClusters[idx]!;
    const pageMap = new Map<string, SessionPageEntry>();
    for (const v of cluster) {
      const doc = docsById.get(v.documentId);
      if (!doc) continue;
      const existing = pageMap.get(doc.id);
      if (existing) {
        existing.visitedAt = Math.max(existing.visitedAt, v.visitedAt);
        existing.visitCountInSession++;
      } else {
        pageMap.set(doc.id, { document: doc, visitedAt: v.visitedAt, visitCountInSession: 1 });
      }
    }

    const pages = Array.from(pageMap.values()).sort((a, b) => b.visitedAt - a.visitedAt);
    if (pages.length === 0) continue;

    const startedAt = cluster[0]!.visitedAt;
    const endedAt = cluster[cluster.length - 1]!.visitedAt;
    const docs = pages.map((p) => p.document);
    const topicSummary = buildTopicSummary(docs);
    const timeWindowLabel = formatSessionTimeLabel(startedAt, now);
    const domains = Array.from(new Set(docs.map((d) => d.domain)));
    const label = `${topicSummary} — ${timeWindowLabel} — ${pages.length} page${pages.length === 1 ? '' : 's'}`;

    sessions.push({
      id: `sess_${startedAt}_${pages.length}`,
      label,
      topicSummary,
      timeWindowLabel,
      startedAt,
      endedAt,
      pageCount: pages.length,
      domains,
      pages,
    });
  }

  const q = options.query?.trim().toLowerCase();
  const filtered = q
    ? sessions.filter(
        (s) =>
          s.label.toLowerCase().includes(q) ||
          s.domains.some((d) => d.toLowerCase().includes(q)) ||
          s.pages.some(
            (p) =>
              p.document.title.toLowerCase().includes(q) ||
              p.document.domain.toLowerCase().includes(q),
          ),
      )
    : sessions;

  return filtered.slice(0, limit);
}
