import type { RewindDatabase } from '@/db/schema';
import { VaultLockedError, type VaultManager } from '@/db/vault-manager';
import {
  decodeEmbeddingVector,
  quantizeFloat32ToInt8,
} from './quantization';

export interface VectorSearchHit {
  documentId: string;
  bestChunkId: string;
  score: number;
}

export interface PackedVectorIndex {
  count: number;
  dimensions: number;
  matrix: Int8Array;
  scales: Float32Array;
  chunkIds: string[];
  documentIds: string[];
  models: string[];
  estimatedHeapBytes: number;
}

/**
 * L2-normalizes a vector or returns a new unit-length Float32Array.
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
 * Exact dot product for two unit-normalized Float32 vectors (equivalent to cosine similarity).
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
 * Contiguous flat Int8Array matrix cache for fast, memory-efficient vector scan
 * across 10k-100k+ chunks without per-vector Float32Array heap object overhead.
 * Invalidated on mutations or Vault lock.
 */
export class VectorIndexCache {
  private packed: PackedVectorIndex | null = null;
  private readonly removedDocs = new Set<string>();
  private readonly overrideVectors = new Map<
    string,
    Array<{ chunkId: string; model: string; qVec: Int8Array; scale: number }>
  >();
  private readonly maxVectors: number;

  constructor(maxVectors = 120_000) {
    this.maxVectors = maxVectors;
  }

  invalidate(): void {
    if (this.packed) {
      // Best-effort clear references & numeric buffers on lock
      this.packed.matrix.fill(0);
      this.packed.scales.fill(0);
      this.packed = null;
    }
    this.removedDocs.clear();
    this.overrideVectors.clear();
  }

  removeDocument(documentId: string): void {
    if (!this.packed) return;
    this.removedDocs.add(documentId);
    this.overrideVectors.delete(documentId);
  }

  upsertDocumentVectors(
    documentId: string,
    model: string,
    vectors: Array<{ chunkId: string; vector: Float32Array }>,
  ): void {
    if (!this.packed) return;
    this.removedDocs.add(documentId);
    if (vectors.length === 0) {
      this.overrideVectors.delete(documentId);
      return;
    }
    const items = vectors.map((v) => {
      const { qVec, scale } = quantizeFloat32ToInt8(v.vector);
      return {
        chunkId: v.chunkId,
        model,
        qVec: new Int8Array(qVec),
        scale,
      };
    });
    this.overrideVectors.set(documentId, items);
    // Compact periodically if overrides accumulate heavily
    if (this.overrideVectors.size > 400) {
      this.invalidate();
    }
  }

  getOverlayState(): {
    removedDocs: Set<string>;
    overrideVectors: Map<
      string,
      Array<{ chunkId: string; model: string; qVec: Int8Array; scale: number }>
    >;
  } {
    return {
      removedDocs: this.removedDocs,
      overrideVectors: this.overrideVectors,
    };
  }

  getEstimatedHeapBytes(): number {
    return this.packed?.estimatedHeapBytes ?? 0;
  }

  async getPacked(db: RewindDatabase, vault?: VaultManager): Promise<PackedVectorIndex> {
    if (vault) {
      await vault.ensureSynced();
      vault.assertReadable();
    }
    if (this.packed) {
      return this.packed;
    }

    const rows = await db.embeddings.limit(this.maxVectors).toArray();
    if (rows.length === 0) {
      const empty: PackedVectorIndex = {
        count: 0,
        dimensions: 0,
        matrix: new Int8Array(0),
        scales: new Float32Array(0),
        chunkIds: [],
        documentIds: [],
        models: [],
        estimatedHeapBytes: 0,
      };
      this.packed = empty;
      return empty;
    }

    // Two-pass allocation: determine uniform vector dimensions on first valid entry,
    // then fill contiguous flat Int8Array matrix without per-row Array allocations.
    let dims = 0;
    const chunkIds: string[] = [];
    const documentIds: string[] = [];
    const models: string[] = [];
    const qRows: Int8Array[] = [];
    const qScales: number[] = [];

    for (const rawRow of rows) {
      let row = rawRow;
      if (row.enc) {
        if (!vault) throw new VaultLockedError();
        row = await vault.decodeEmbedding(row);
      }
      if (row.vector.byteLength === 0) continue;

      let qVec: Int8Array;
      let scale: number;
      if (row.vectorFormat === 'int8_q1') {
        qVec = new Int8Array(row.vector);
        scale = row.qScale ?? 1 / 127;
      } else {
        const f32 = new Float32Array(row.vector);
        const q = quantizeFloat32ToInt8(f32);
        qVec = q.qVec;
        scale = q.scale;
      }
      if (qVec.length === 0) continue;
      if (dims === 0) dims = qVec.length;
      if (qVec.length !== dims) continue;

      qRows.push(qVec);
      qScales.push(scale);
      chunkIds.push(row.chunkId);
      documentIds.push(row.documentId);
      models.push(row.model);
    }

    const count = qRows.length;
    const matrix = new Int8Array(count * dims);
    const scales = new Float32Array(count);
    for (let r = 0; r < count; r++) {
      matrix.set(qRows[r]!, r * dims);
      scales[r] = qScales[r]!;
    }

    const estimatedHeapBytes = matrix.byteLength + scales.byteLength + count * 96;
    this.packed = {
      count,
      dimensions: dims,
      matrix,
      scales,
      chunkIds,
      documentIds,
      models,
      estimatedHeapBytes,
    };
    return this.packed;
  }

  /**
   * Preserved compatibility helper to pre-warm cache.
   */
  async getAll(db: RewindDatabase, vault?: VaultManager): Promise<PackedVectorIndex> {
    return this.getPacked(db, vault);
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
    topK?: number;
    exactFloat32RerankTopK?: number;
  } = {},
): Promise<VectorSearchHit[]> {
  if (options.vault) {
    await options.vault.ensureSynced();
    options.vault.assertReadable();
  }
  const normalizedQuery = normalizeVector(queryVector);
  const minScore = options.minScore ?? 0.05;

  const bestByDoc = new Map<string, VectorSearchHit>();
  const candidateFilter = options.candidateDocIds;
  const targetModel = options.modelId;

  if (options.cache) {
    const packed = await options.cache.getPacked(db, options.vault);
    if (packed.count === 0 || packed.dimensions !== normalizedQuery.length) {
      return [];
    }
    const { qVec: queryQ, scale: queryScale } = quantizeFloat32ToInt8(normalizedQuery);
    const { count, dimensions, matrix, scales, chunkIds, documentIds, models } = packed;
    const { removedDocs, overrideVectors } = options.cache.getOverlayState();
    const unrolledEnd = dimensions - (dimensions & 3);

    for (let r = 0; r < count; r++) {
      if (targetModel && models[r] !== targetModel) continue;
      const docId = documentIds[r]!;
      if (removedDocs.has(docId)) continue;
      if (candidateFilter && !candidateFilter.has(docId)) continue;

      const rowOffset = r * dimensions;
      let acc = 0;
      let i = 0;
      for (; i < unrolledEnd; i += 4) {
        const base = rowOffset + i;
        acc +=
          queryQ[i]! * matrix[base]! +
          queryQ[i + 1]! * matrix[base + 1]! +
          queryQ[i + 2]! * matrix[base + 2]! +
          queryQ[i + 3]! * matrix[base + 3]!;
      }
      for (; i < dimensions; i++) {
        acc += queryQ[i]! * matrix[rowOffset + i]!;
      }
      const score = acc * queryScale * scales[r]!;
      if (score < minScore) continue;

      const existing = bestByDoc.get(docId);
      if (!existing) {
        bestByDoc.set(docId, {
          documentId: docId,
          bestChunkId: chunkIds[r]!,
          score,
        });
      } else if (score > existing.score) {
        existing.score = score;
        existing.bestChunkId = chunkIds[r]!;
      }
    }

    // Score incrementally updated/captured document vectors without full matrix rebuild
    for (const [docId, entries] of overrideVectors.entries()) {
      if (candidateFilter && !candidateFilter.has(docId)) continue;
      for (const entry of entries) {
        if (targetModel && entry.model !== targetModel) continue;
        if (entry.qVec.length !== dimensions) continue;
        let acc = 0;
        for (let i = 0; i < dimensions; i++) {
          acc += queryQ[i]! * entry.qVec[i]!;
        }
        const score = acc * queryScale * entry.scale;
        if (score < minScore) continue;
        const existing = bestByDoc.get(docId);
        if (!existing || score > existing.score) {
          bestByDoc.set(docId, {
            documentId: docId,
            bestChunkId: entry.chunkId,
            score,
          });
        }
      }
    }
  } else {
    const rawRows = await db.embeddings.toArray();
    for (const rawRow of rawRows) {
      let row = rawRow;
      if (row.enc) {
        if (!options.vault) throw new VaultLockedError();
        row = await options.vault.decodeEmbedding(row);
      }
      if (targetModel && row.model !== targetModel) continue;
      if (candidateFilter && !candidateFilter.has(row.documentId)) continue;
      const vec = decodeEmbeddingVector(row);
      if (vec.length !== normalizedQuery.length) continue;

      const score = cosineSimilarityNormalized(normalizedQuery, vec);
      if (score < minScore) continue;

      const existing = bestByDoc.get(row.documentId);
      if (!existing || score > existing.score) {
        bestByDoc.set(row.documentId, {
          documentId: row.documentId,
          bestChunkId: row.chunkId,
          score,
        });
      }
    }
  }

  let hits = Array.from(bestByDoc.values());
  hits.sort((a, b) => b.score - a.score);

  // Stage-2 optional exact Float32 rescoring of top INT8 candidates when stored in Float32
  const rerankLimit = options.exactFloat32RerankTopK ?? 0;
  if (options.cache && rerankLimit > 0 && hits.length > 0) {
    const topSlice = hits.slice(0, rerankLimit);
    const rawRows = await db.embeddings.bulkGet(topSlice.map((h) => h.bestChunkId));
    const exactScores = new Map<string, number>();
    for (const rawRow of rawRows) {
      if (!rawRow) continue;
      const row = rawRow.enc && options.vault ? await options.vault.decodeEmbedding(rawRow) : rawRow;
      if (row.vectorFormat !== 'int8_q1' && row.vector.byteLength > 0) {
        const exactVec = new Float32Array(row.vector);
        exactScores.set(row.chunkId, cosineSimilarityNormalized(normalizedQuery, exactVec));
      }
    }
    if (exactScores.size > 0) {
      for (const h of topSlice) {
        const exact = exactScores.get(h.bestChunkId);
        if (exact !== undefined) h.score = exact;
      }
      topSlice.sort((a, b) => b.score - a.score);
      hits = [...topSlice, ...hits.slice(rerankLimit)];
    }
  }

  if (options.topK && hits.length > options.topK) {
    return hits.slice(0, options.topK);
  }
  return hits;
}
