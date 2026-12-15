import { describe, expect, it } from 'vitest';
import { RewindRepository } from '@/db/repository';
import { RewindDatabase } from '@/db/schema';
import {
  decodeEmbeddingVector,
  dequantizeInt8ToFloat32,
  dotProductInt8MatrixRow,
  quantizeFloat32ToInt8,
} from '@/search/quantization';
import {
  cosineSimilarityNormalized,
  normalizeVector,
  searchSemanticVectors,
  VectorIndexCache,
} from '@/search/vector';

function seededVec(seed: number, dims = 384): Float32Array {
  const v = new Float32Array(dims);
  let x = seed + 1;
  for (let i = 0; i < dims; i++) {
    x = (Math.imul(1664525, x) + 1013904223) | 0;
    v[i] = ((x >>> 16) / 65536) - 0.5;
  }
  return normalizeVector(v);
}

describe('INT8 Scalar Vector Quantization & Packed Matrix Index', () => {
  it('preserves cosine similarity within <0.008 mean absolute error at ~4x memory reduction', () => {
    const q = seededVec(999, 384);
    const { qVec: qQ, scale: qScale } = quantizeFloat32ToInt8(q);

    let maxErr = 0;
    let totalErr = 0;
    const N = 100;
    for (let i = 0; i < N; i++) {
      const d = i === 0 ? q : seededVec(i, 384);
      const exactSim = cosineSimilarityNormalized(q, d);
      const { qVec: dQ, scale: dScale } = quantizeFloat32ToInt8(d);
      const restored = dequantizeInt8ToFloat32(dQ, dScale);
      expect(restored.length).toBe(384);

      const matrix = new Int8Array(384);
      matrix.set(dQ);
      const quantSim = dotProductInt8MatrixRow(qQ, qScale, matrix, 0, dScale, 384);
      const err = Math.abs(exactSim - quantSim);
      totalErr += err;
      if (err > maxErr) maxErr = err;
    }

    expect(totalErr / N).toBeLessThan(0.004);
    expect(maxErr).toBeLessThan(0.015);
  });

  it('supports packed Int8 VectorIndexCache across Float32 & int8_q1 records plus Stage-2 rerank', async () => {
    const db = new RewindDatabase(`rewind_quant_${Date.now()}`);
    const repo = new RewindRepository(db);
    await repo.init();

    const target = seededVec(77, 384);
    const { qVec, scale } = quantizeFloat32ToInt8(target);
    const copyF32 = new Float32Array(seededVec(88, 384));
    const qCopy = new Int8Array(qVec);

    await db.embeddings.bulkPut([
      {
        chunkId: 'doc1#0',
        documentId: 'doc1',
        model: 'Xenova/all-MiniLM-L6-v2',
        dimensions: 384,
        vectorFormat: 'int8_q1',
        qScale: scale,
        vector: qCopy.buffer,
        createdAt: Date.now(),
      },
      {
        chunkId: 'doc2#0',
        documentId: 'doc2',
        model: 'Xenova/all-MiniLM-L6-v2',
        dimensions: 384,
        vectorFormat: 'float32',
        vector: copyF32.buffer,
        createdAt: Date.now(),
      },
    ]);

    const cache = new VectorIndexCache();
    const packed = await cache.getPacked(db);
    expect(packed.count).toBe(2);
    expect(packed.dimensions).toBe(384);
    expect(packed.matrix.byteLength).toBe(2 * 384);

    const decoded = decodeEmbeddingVector((await db.embeddings.get('doc1#0'))!);
    expect(decoded.length).toBe(384);
    expect(cosineSimilarityNormalized(target, decoded)).toBeGreaterThan(0.998);

    const hits = await searchSemanticVectors(db, target, {
      cache,
      modelId: 'Xenova/all-MiniLM-L6-v2',
      exactFloat32RerankTopK: 5,
      topK: 2,
    });
    expect(hits[0]?.documentId).toBe('doc1');
    expect(hits[0]!.score).toBeGreaterThan(0.99);

    await db.delete();
  });
});
