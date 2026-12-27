import type { RewindDatabase } from './schema';
import type { RewindRepository } from './repository';
import { VaultLockedError } from './vault-manager';
import { assignDocumentToAutoCollection } from '@/search/clustering';
import { updateKnowledgeGraphForDocument } from '@/search/knowledge-graph';
import type { ChunkRecord, IndexingJobRecord } from '@/types/domain';

export interface EmbedJobContext {
  touchLock: () => Promise<void>;
  saveBatch: (
    model: string,
    pairs: Array<{ chunkId: string; vector: Float32Array }>,
  ) => Promise<void>;
}

export type EmbedChunksHandler = (
  documentId: string,
  chunks: ChunkRecord[],
  context?: EmbedJobContext,
) => Promise<{ model: string; vectors: Float32Array[] }>;

export interface QueueProcessorOptions {
  concurrency?: number;
  staleLockMs?: number;
  baseBackoffMs?: number;
  maxQueueDepth?: number;
  nowFn?: () => number;
}

/**
 * Durable MV3-safe indexing job queue backed by IndexedDB.
 * Recovers interrupted 'processing' jobs across service worker restarts,
 * enforces bounded concurrency, exponential backoff, retry limits, and
 * cancellation when source documents are deleted.
 */
export class DurableIndexingQueue {
  private readonly concurrency: number;
  private readonly staleLockMs: number;
  private readonly baseBackoffMs: number;
  private readonly maxQueueDepth: number;
  private readonly now: () => number;
  private activeCount = 0;
  private draining = false;

  isDraining(): boolean {
    return this.draining || this.activeCount > 0;
  }

  constructor(
    private readonly db: RewindDatabase,
    private readonly repo: RewindRepository,
    private readonly embedHandler: EmbedChunksHandler,
    options: QueueProcessorOptions = {},
  ) {
    this.concurrency = Math.max(1, options.concurrency ?? 1);
    this.staleLockMs = options.staleLockMs ?? 45_000;
    this.baseBackoffMs = options.baseBackoffMs ?? 2_000;
    this.maxQueueDepth = options.maxQueueDepth ?? 500;
    this.now = options.nowFn ?? (() => Date.now());
  }

  /**
   * Recovers jobs that were stuck in 'processing' when the MV3 service worker
   * was terminated or the browser restarted.
   */
  async recoverInterruptedJobs(now = this.now()): Promise<number> {
    const staleThreshold = now - this.staleLockMs;
    const stuck = await this.db.indexingJobs
      .where('status')
      .equals('processing')
      .and((job) => (job.lockedAt ?? job.updatedAt) <= staleThreshold)
      .toArray();

    let recovered = 0;
    for (const job of stuck) {
      const nextAttempts = job.attempts;
      if (nextAttempts >= job.maxAttempts) {
        await this.db.indexingJobs.update(job.id, {
          status: 'failed',
          lastError: job.lastError ?? 'Exceeded max attempts after worker interruption',
          updatedAt: now,
        });
      } else {
        await this.db.indexingJobs.update(job.id, {
          status: 'queued',
          lockedAt: undefined,
          nextRunAt: now,
          updatedAt: now,
        });
      }
      recovered++;
    }
    return recovered;
  }

  /**
   * Enforces backpressure by pruning oldest queued jobs if queue grows beyond maxQueueDepth.
   */
  async enforceBackpressure(): Promise<number> {
    const queued = await this.db.indexingJobs.where('status').equals('queued').sortBy('createdAt');
    if (queued.length <= this.maxQueueDepth) return 0;
    const excess = queued.slice(0, queued.length - this.maxQueueDepth);
    for (const job of excess) {
      await this.db.indexingJobs.update(job.id, {
        status: 'cancelled',
        lastError: 'Cancelled due to queue backpressure limit',
        updatedAt: this.now(),
      });
    }
    return excess.length;
  }

  async processAvailableJobs(maxJobsPerRun = 20): Promise<{
    processed: number;
    succeeded: number;
    failed: number;
  }> {
    await this.repo.vault.ensureSynced();
    if (this.draining || this.repo.vault.isLockedOrMigrating()) {
      return { processed: 0, succeeded: 0, failed: 0 };
    }
    this.draining = true;

    let processed = 0;
    let succeeded = 0;
    let failed = 0;

    try {
      await this.recoverInterruptedJobs();
      await this.enforceBackpressure();

      while (processed < maxJobsPerRun) {
        const now = this.now();
        const slots = Math.max(0, this.concurrency - this.activeCount);
        if (slots === 0) break;

        const readyJobs = await this.db.indexingJobs
          .where('status')
          .equals('queued')
          .and((j) => j.nextRunAt <= now)
          .limit(slots)
          .toArray();

        if (readyJobs.length === 0) break;

        const batch = readyJobs.slice(0, maxJobsPerRun - processed);
        await Promise.all(
          batch.map(async (job) => {
            this.activeCount++;
            processed++;
            try {
              const ok = await this.runSingleJob(job);
              if (ok) succeeded++;
              else failed++;
            } finally {
              this.activeCount--;
            }
          }),
        );
      }
    } finally {
      this.draining = false;
    }

    return { processed, succeeded, failed };
  }

  private async runSingleJob(job: IndexingJobRecord): Promise<boolean> {
    const now = this.now();

    // Claim job atomically
    const claimed = await this.db.transaction('rw', this.db.indexingJobs, async () => {
      const fresh = await this.db.indexingJobs.get(job.id);
      if (!fresh || fresh.status !== 'queued') return false;
      await this.db.indexingJobs.update(job.id, {
        status: 'processing',
        attempts: fresh.attempts + 1,
        lockedAt: now,
        updatedAt: now,
      });
      return true;
    });

    if (!claimed) return false;

    try {
      const doc = await this.db.documents.get(job.documentId);
      if (!doc) {
        await this.db.indexingJobs.update(job.id, {
          status: 'cancelled',
          lastError: 'Source document deleted',
          updatedAt: this.now(),
        });
        return false;
      }

      const rawChunks = await this.db.chunks
        .where('documentId')
        .equals(job.documentId)
        .toArray();
      const decodedChunks = await Promise.all(
        rawChunks.map((c) => this.repo.vault.decodeChunk(c)),
      );
      decodedChunks.sort((a, b) => a.chunkIndex - b.chunkIndex);

      const nonEmptyChunks = decodedChunks.filter((c) => c.text.trim().length > 0);
      if (nonEmptyChunks.length === 0) {
        await this.db.indexingJobs.update(job.id, {
          status: 'completed',
          updatedAt: this.now(),
        });
        return true;
      }

      // Support incremental checkpointing & crash resume on very large (500–1000+ chunk) jobs
      const settings = await this.repo.getSettings();
      const existingRawEmbs = await this.db.embeddings
        .where('documentId')
        .equals(job.documentId)
        .toArray();
      const existingDecodedEmbs = await Promise.all(
        existingRawEmbs.map((e) => this.repo.vault.decodeEmbedding(e)),
      );
      const validChunkSet = new Set(nonEmptyChunks.map((c) => c.id));
      const alreadyEmbeddedIds = new Set<string>();
      for (const emb of existingDecodedEmbs) {
        if (emb.model === settings.embeddingModel && validChunkSet.has(emb.chunkId)) {
          alreadyEmbeddedIds.add(emb.chunkId);
        }
      }

      const chunksToEmbed =
        alreadyEmbeddedIds.size > 0
          ? nonEmptyChunks.filter((c) => !alreadyEmbeddedIds.has(c.id))
          : nonEmptyChunks;

      const startVaultEpoch = this.repo.vault.getLockEpoch();

      if (chunksToEmbed.length === 0) {
        await this.db.documents.update(job.documentId, {
          embeddedChunkCount: nonEmptyChunks.length,
          indexingStatus: 'fully_indexed',
        });
        await this.db.indexingJobs.update(job.id, {
          status: 'completed',
          lockedAt: undefined,
          lastError: undefined,
          updatedAt: this.now(),
        });
        return true;
      }

      const batchSavedChunkIds = new Set<string>();
      const touchLock = async (): Promise<void> => {
        this.repo.vault.assertUnlockedEpoch(startVaultEpoch);
        const nowTick = this.now();
        await this.db.indexingJobs.update(job.id, {
          lockedAt: nowTick,
          updatedAt: nowTick,
        });
      };

      const saveBatch = async (
        model: string,
        pairs: Array<{ chunkId: string; vector: Float32Array }>,
      ): Promise<void> => {
        this.repo.vault.assertUnlockedEpoch(startVaultEpoch);
        const [latestDoc, latestJob] = await Promise.all([
          this.db.documents.get(job.documentId),
          this.db.indexingJobs.get(job.id),
        ]);
        if (!latestDoc || latestJob?.status === 'cancelled') {
          throw new Error('Job cancelled or source document deleted');
        }
        await this.repo.upsertChunkEmbeddingBatch(job.documentId, model, pairs);
        for (const p of pairs) batchSavedChunkIds.add(p.chunkId);
        await touchLock();
      };

      const { model, vectors } = await this.embedHandler(job.documentId, chunksToEmbed, {
        touchLock,
        saveBatch,
      });
      this.repo.vault.assertUnlockedEpoch(startVaultEpoch);

      // Verify document & job were not cancelled/deleted while embedding ran
      const stillExists = await this.db.documents.get(job.documentId);
      const currentJob = await this.db.indexingJobs.get(job.id);
      if (!stillExists || currentJob?.status === 'cancelled') {
        await this.db.indexingJobs.update(job.id, {
          status: 'cancelled',
          updatedAt: this.now(),
        });
        return false;
      }

      if (vectors.length !== chunksToEmbed.length) {
        throw new Error(
          `Embedding count mismatch: expected ${chunksToEmbed.length}, got ${vectors.length}`,
        );
      }

      // Only persist remaining vectors not already saved via incremental checkpoints
      const remainingPairs: Array<{ chunkId: string; vector: Float32Array }> = [];
      for (let idx = 0; idx < chunksToEmbed.length; idx++) {
        const chunk = chunksToEmbed[idx]!;
        if (!batchSavedChunkIds.has(chunk.id)) {
          remainingPairs.push({ chunkId: chunk.id, vector: vectors[idx]! });
        }
      }
      if (remainingPairs.length > 0) {
        if (alreadyEmbeddedIds.size > 0 || batchSavedChunkIds.size > 0) {
          await this.repo.upsertChunkEmbeddingBatch(job.documentId, model, remainingPairs);
        } else {
          await this.repo.saveChunkEmbeddings(job.documentId, model, remainingPairs);
        }
      }
      this.repo.vault.assertUnlockedEpoch(startVaultEpoch);
      await assignDocumentToAutoCollection(
        this.db,
        job.documentId,
        this.repo.vault,
      ).catch((err) => {
        if (err instanceof VaultLockedError) throw err;
        return undefined;
      });
      this.repo.vault.assertUnlockedEpoch(startVaultEpoch);
      await updateKnowledgeGraphForDocument(
        this.db,
        job.documentId,
        this.repo.vault,
      ).catch((err) => {
        if (err instanceof VaultLockedError) throw err;
        return undefined;
      });
      await this.db.indexingJobs.update(job.id, {
        status: 'completed',
        lockedAt: undefined,
        lastError: undefined,
        updatedAt: this.now(),
      });
      return true;
    } catch (err) {
      if (err instanceof VaultLockedError) {
        const currentJob = await this.db.indexingJobs.get(job.id);
        if (currentJob && currentJob.status !== 'cancelled') {
          await this.db.indexingJobs.update(job.id, {
            status: 'queued',
            attempts: Math.max(0, currentJob.attempts - 1),
            lockedAt: undefined,
            lastError: 'Paused while vault is locked',
            updatedAt: this.now(),
          });
        }
        return false;
      }
      const message = err instanceof Error ? err.message : String(err);
      const updated = await this.db.indexingJobs.get(job.id);
      if (!updated || updated.status === 'cancelled') return false;

      const attempts = updated.attempts;
      if (attempts >= updated.maxAttempts) {
        await this.db.indexingJobs.update(job.id, {
          status: 'failed',
          lockedAt: undefined,
          lastError: message.slice(0, 500),
          updatedAt: this.now(),
        });
      } else {
        const delayMs = this.baseBackoffMs * Math.pow(2, Math.max(0, attempts - 1));
        const failNow = this.now();
        await this.db.indexingJobs.update(job.id, {
          status: 'queued',
          lockedAt: undefined,
          nextRunAt: failNow + delayMs,
          lastError: message.slice(0, 500),
          updatedAt: failNow,
        });
      }
      return false;
    }
  }
}
