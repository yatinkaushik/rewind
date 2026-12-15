import type { EmbeddingRecord } from '@/types/domain';

export interface QuantizedInt8Vector {
  qVec: Int8Array;
  scale: number;
}

/**
 * Symmetric per-vector scalar quantization from normalized Float32 [-1, 1] into Int8 [-127, 127].
 * Reduces vector storage and RAM footprint by ~4x (384 bytes + 4B scale vs 1536 bytes).
 */
export function quantizeFloat32ToInt8(vec: Float32Array): QuantizedInt8Vector {
  const len = vec.length;
  const qVec = new Int8Array(len);
  let maxAbs = 0;
  for (let i = 0; i < len; i++) {
    const a = Math.abs(vec[i]!);
    if (a > maxAbs) maxAbs = a;
  }
  const scale = maxAbs > 1e-12 ? maxAbs / 127 : 1;
  const invScale = 1 / scale;
  for (let i = 0; i < len; i++) {
    const q = Math.round(vec[i]! * invScale);
    qVec[i] = q > 127 ? 127 : q < -127 ? -127 : q;
  }
  return { qVec, scale };
}

/**
 * Dequantizes a symmetric INT8 vector back into Float32 for fallback comparison or export.
 */
export function dequantizeInt8ToFloat32(qVec: Int8Array, scale: number): Float32Array {
  const out = new Float32Array(qVec.length);
  for (let i = 0; i < qVec.length; i++) {
    out[i] = qVec[i]! * scale;
  }
  return out;
}

/**
 * Reads an EmbeddingRecord payload transparently regardless of whether it was persisted
 * in Float32 or symmetric INT8 scalar format.
 */
export function decodeEmbeddingVector(row: Pick<EmbeddingRecord, 'vector' | 'vectorFormat' | 'qScale'>): Float32Array {
  if (row.vector.byteLength === 0) return new Float32Array(0);
  if (row.vectorFormat === 'int8_q1') {
    const qVec = new Int8Array(row.vector);
    return dequantizeInt8ToFloat32(qVec, row.qScale ?? 1 / 127);
  }
  return new Float32Array(row.vector);
}

/**
 * Computes quantized dot product against one packed row inside a flat contiguous Int8Array matrix.
 * Inner loop stays strictly in 32-bit integer arithmetic and applies float scales once at row exit.
 */
export function dotProductInt8MatrixRow(
  queryQ: Int8Array,
  queryScale: number,
  matrix: Int8Array,
  rowOffset: number,
  rowScale: number,
  dims: number,
): number {
  let acc = 0;
  // Unroll by 4 to maximize V8 JIT throughput across large typed-array matrices
  const unrolledEnd = dims - (dims & 3);
  let i = 0;
  for (; i < unrolledEnd; i += 4) {
    const base = rowOffset + i;
    acc +=
      queryQ[i]! * matrix[base]! +
      queryQ[i + 1]! * matrix[base + 1]! +
      queryQ[i + 2]! * matrix[base + 2]! +
      queryQ[i + 3]! * matrix[base + 3]!;
  }
  for (; i < dims; i++) {
    acc += queryQ[i]! * matrix[rowOffset + i]!;
  }
  return acc * queryScale * rowScale;
}
