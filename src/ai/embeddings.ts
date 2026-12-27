import { env, pipeline, type FeatureExtractionPipeline } from '@huggingface/transformers';
import {
  DEFAULT_EMBEDDING_MODEL,
  EMBEDDING_DIMENSIONS,
  formatTextForEmbedding,
} from './constants';
import { normalizeVector } from '@/search/vector';
import type { ModelStatus } from '@/types/domain';

export { DEFAULT_EMBEDDING_MODEL, EMBEDDING_DIMENSIONS };

export interface EmbeddingEngineListener {
  onStatusChange?: (status: ModelStatus) => void;
}

/**
 * Configures @huggingface/transformers for Chromium MV3 extension contexts:
 * - Disables blob: URL wrapping (useWasmCache=false) so MV3 strict script-src 'self' holds.
 * - Routes ONNX Runtime WASM and MJS factory files to locally bundled extension assets.
 * - Uses single-threaded WASM by default to avoid SharedArrayBuffer COOP/COEP issues.
 */
export function configureTransformersEnvForExtension(): void {
  env.useBrowserCache = true;
  env.useWasmCache = false;
  env.allowLocalModels = false;
  env.allowRemoteModels = true;

  if (typeof chrome !== 'undefined' && chrome.runtime?.getURL && env.backends?.onnx?.wasm) {
    env.backends.onnx.wasm.numThreads = 1;
    env.backends.onnx.wasm.proxy = false;
    env.backends.onnx.wasm.wasmPaths = {
      mjs: chrome.runtime.getURL('onnx/ort-wasm-simd-threaded.asyncify.mjs'),
      wasm: chrome.runtime.getURL('onnx/ort-wasm-simd-threaded.asyncify.wasm'),
    };
  }
}

async function detectPreferredDevice(): Promise<'webgpu' | 'wasm'> {
  // Empirical Chromium benchmark on Xenova/all-MiniLM-L6-v2 (22M q8):
  // WASM SIMD achieved 24.1 ms p50 (38.8 docs/s batch) vs WebGPU 181.3 ms p50 (8.7 docs/s)
  // due to GPU buffer dispatch overhead on short sequences. Prefer WASM first.
  if (typeof WebAssembly === 'object') {
    return 'wasm';
  }
  if (typeof navigator !== 'undefined' && 'gpu' in navigator) {
    try {
      const gpu = (navigator as Navigator & { gpu?: { requestAdapter?: () => Promise<unknown> } }).gpu;
      if (gpu?.requestAdapter && (await gpu.requestAdapter())) {
        return 'webgpu';
      }
    } catch {
      // Ignore
    }
  }
  return 'wasm';
}

export class LocalEmbeddingEngine {
  private extractor: FeatureExtractionPipeline | null = null;
  private initPromise: Promise<FeatureExtractionPipeline> | null = null;
  private pendingHighPriority = 0;
  private inferenceLock: Promise<void> = Promise.resolve();
  private status: ModelStatus = {
    state: 'idle',
    modelId: DEFAULT_EMBEDDING_MODEL,
    backend: 'none',
    progress: 0,
    message: 'Local embedding model not yet initialized.',
  };

  constructor(private readonly listener: EmbeddingEngineListener = {}) {}

  getStatus(): ModelStatus {
    return { ...this.status };
  }

  private setStatus(next: Partial<ModelStatus>): void {
    this.status = { ...this.status, ...next };
    this.listener.onStatusChange?.(this.getStatus());
  }

  async init(modelId = DEFAULT_EMBEDDING_MODEL): Promise<FeatureExtractionPipeline> {
    if (this.extractor && this.status.modelId === modelId) {
      this.listener.onStatusChange?.(this.getStatus());
      return this.extractor;
    }
    if (this.initPromise && this.status.modelId === modelId) {
      return this.initPromise;
    }

    // Dispose previous pipeline cleanly when switching models to free WASM/WebGPU memory
    if (this.extractor && this.status.modelId !== modelId) {
      try {
        await (this.extractor as unknown as { dispose?: () => Promise<void> }).dispose?.();
      } catch {
        // Ignore disposal errors
      }
      this.extractor = null;
      this.initPromise = null;
    }

    this.initPromise = (async () => {
      configureTransformersEnvForExtension();
      const preferredDevice = await detectPreferredDevice();

      this.setStatus({
        state: 'loading',
        modelId,
        backend: preferredDevice,
        progress: 5,
        message: `Loading ${modelId} (${preferredDevice.toUpperCase()})...`,
        lastError: undefined,
      });

      const loadWithDevice = async (device: 'webgpu' | 'wasm') => {
        return pipeline('feature-extraction', modelId, {
          device,
          dtype: 'q8',
          progress_callback: (info: Record<string, unknown>) => {
            if (typeof info.progress === 'number') {
              const pct = Math.max(5, Math.min(99, Math.round(info.progress)));
              this.setStatus({
                state: 'loading',
                progress: pct,
                message: `Downloading/caching ${modelId}: ${pct}%`,
              });
            }
          },
        });
      };

      try {
        const pipe = await loadWithDevice(preferredDevice);
        this.extractor = pipe;
        this.setStatus({
          state: 'ready',
          backend: preferredDevice,
          progress: 100,
          message: `Ready (${modelId} on ${preferredDevice.toUpperCase()})`,
        });
        return pipe;
      } catch (primaryErr) {
        if (preferredDevice === 'webgpu') {
          try {
            const pipe = await loadWithDevice('wasm');
            this.extractor = pipe;
            this.setStatus({
              state: 'ready',
              backend: 'wasm',
              progress: 100,
              message: `Ready (${modelId} on WASM fallback)`,
            });
            return pipe;
          } catch (wasmErr) {
            const msg = wasmErr instanceof Error ? wasmErr.message : String(wasmErr);
            this.setStatus({
              state: 'fallback_keyword',
              backend: 'none',
              progress: 0,
              message: 'Semantic model unavailable; using keyword retrieval.',
              lastError: msg,
            });
            throw wasmErr;
          }
        }
        const msg = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
        this.setStatus({
          state: 'fallback_keyword',
          backend: 'none',
          progress: 0,
          message: 'Semantic model unavailable; using keyword retrieval.',
          lastError: msg,
        });
        throw primaryErr;
      }
    })();

    try {
      return await this.initPromise;
    } catch (err) {
      this.initPromise = null;
      throw err;
    }
  }

  private async runInferenceStep<T>(priority: 'high' | 'normal', fn: () => Promise<T>): Promise<T> {
    if (priority === 'high') {
      this.pendingHighPriority++;
    }
    const prev = this.inferenceLock;
    let release!: () => void;
    this.inferenceLock = new Promise<void>((res) => {
      release = res;
    });
    try {
      await prev;
      return await fn();
    } finally {
      if (priority === 'high') {
        this.pendingHighPriority = Math.max(0, this.pendingHighPriority - 1);
      }
      release();
    }
  }

  async embedTexts(
    texts: string[],
    modelId = DEFAULT_EMBEDDING_MODEL,
    role: 'query' | 'passage' = 'passage',
  ): Promise<Float32Array[]> {
    if (texts.length === 0) return [];
    const pipe = await this.init(modelId);
    const vectors: Float32Array[] = [];
    const priority = role === 'query' ? 'high' : 'normal';

    for (const text of texts) {
      // Allow interactive search queries to preempt background passage chunk loops
      while (priority === 'normal' && this.pendingHighPriority > 0) {
        await new Promise((r) => setTimeout(r, 5));
      }
      const formatted = formatTextForEmbedding(text, modelId, role);
      const output = await this.runInferenceStep(priority, () =>
        pipe(formatted, { pooling: 'mean', normalize: true }),
      );
      const data = output.data as Float32Array | number[];
      vectors.push(normalizeVector(data));
    }

    return vectors;
  }
}
