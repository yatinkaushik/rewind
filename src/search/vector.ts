import type { RewindDatabase } from '@/db/schema';
import { VaultLockedError, type VaultManager } from '@/db/vault-manager';

export interface VectorSearchHit {
  documentId: string;
  bestChunkId: string;
  score: number;
}

export interface CachedVectorEntry {
  chunkId: string;
  documentId: string;
  model: string;
  vector: Float32Array;
}

/**
 * L2-normalizes a vector in place or returns a new unit-length Float32Array.
 */
export function normalizeVector(vec: ArrayLike<number>): Float32Array {
  const out = new Float32Array(vec.length);
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    const v = vec[i] ?? 0;
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (norm > 1e-12) {
    const inv = 1 / norm;
    for (let i = 0; i < vec.length; i++) {
      out[i] = (vec[i] ?? 0) * inv;
    }
  }
  return out;
}

/**
 * Exact dot product for two unit-normalized vectors (equivalent to cosine similarity).
 */
export function cosineSimilarityNormalized(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length);
  let dot = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i]! * b[i]!;
  }
  return dot;
}

/**
 * Optional in-memory vector cache so warm searches avoid deserializing
 * IndexedDB ArrayBuffers repeatedly. Invalidated whenever embeddings mutate.
 */
export class VectorIndexCache {
  private entries: CachedVectorEntry[] | null = null;
  private dimensions = 0;
  private readonly maxVectors: number;

  constructor(maxVectors = 50_000) {
    this.maxVectors = maxVectors;
  }

  invalidate(): void {
    this.entries = null;
  }

  async getAll(
    db: RewindDatabase,
    vault?: VaultManager,
  ): Promise<{ entries: CachedVectorEntry[]; dimensions: number }> {
    if (vault) {
      await vault.ensureSynced();
      vault.assertReadable();
    }
    if (this.entries) {
      return { entries: this.entries, dimensions: this.dimensions };
    }
    const rows = await db.embeddings.limit(this.maxVectors).toArray();
    const loaded: CachedVectorEntry[] = [];
    let dims = 0;
    for (const rawRow of rows) {
      let row = rawRow;
      if (row.enc) {
        if (!vault) throw new VaultLockedError();
        row = await vault.decodeEmbedding(row);
      }
      const vec = new Float32Array(row.vector);
      if (vec.length === 0) continue;
      if (dims === 0) dims = vec.length;
      loaded.push({
        chunkId: row.chunkId,
        documentId: row.documentId,
        model: row.model,
        vector: vec,
      });
    }
    this.entries = loaded;
    this.dimensions = dims;
    return { entries: loaded, dimensions: dims };
  }
}

export async function searchSemanticVectors(
  db: RewindDatabase,
  queryVector: Float32Array,
  options: {
    candidateDocIds?: Set<string>;
    cache?: VectorIndexCache;
    minScore?: number;
    modelId?: string;
    vault?: VaultManager;
  } = {},
): Promise<VectorSearchHit[]> {
  if (options.vault) {
    await options.vault.ensureSynced();
    options.vault.assertReadable();
  }
  const normalizedQuery = normalizeVector(queryVector);
  const minScore = options.minScore ?? 0.05;

  const entries = options.cache
    ? (await options.cache.getAll(db, options.vault)).entries
    : await Promise.all(
        (await db.embeddings.toArray()).map(async (rawRow) => {
          let row = rawRow;
          if (row.enc) {
            if (!options.vault) throw new VaultLockedError();
            row = await options.vault.decodeEmbedding(row);
          }
          return {
            chunkId: row.chunkId,
            documentId: row.documentId,
            model: row.model,
            vector: new Float32Array(row.vector),
          };
        }),
      );

  // Aggregate best-matching chunk per document (MaxP aggregation)
  const bestByDoc = new Map<string, VectorSearchHit>();

  for (const entry of entries) {
    if (options.modelId && entry.model !== options.modelId) {
      continue; // Never compare embeddings produced by incompatible models
    }
    if (options.candidateDocIds && !options.candidateDocIds.has(entry.documentId)) {
      continue;
    }
    if (entry.vector.length !== normalizedQuery.length) continue;

    const score = cosineSimilarityNormalized(normalizedQuery, entry.vector);
    if (score < minScore) continue;

    const existing = bestByDoc.get(entry.documentId);
    if (!existing || score > existing.score) {
      bestByDoc.set(entry.documentId, {
        documentId: entry.documentId,
        bestChunkId: entry.chunkId,
        score,
      });
    }
  }

  const hits = Array.from(bestByDoc.values());
  hits.sort((a, b) => b.score - a.score);
  return hits;
}
