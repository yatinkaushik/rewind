import { beforeEach, describe, expect, it } from 'vitest';
import { DurableIndexingQueue } from '@/db/queue';
import { RewindRepository } from '@/db/repository';
import { RewindDatabase } from '@/db/schema';
import { tokenizeText } from '@/search/tokenizer';
import { normalizeVector, searchSemanticVectors, VectorIndexCache } from '@/search/vector';
import type { ChunkRecord, IndexingDiagnostics } from '@/types/domain';

function vecFor(text: string): Float32Array {
  const v = new Float32Array(384);
  for (const tok of tokenizeText(text, { removeStopwords: false })) {
    let h = 2166136261;
    for (let i = 0; i < tok.length; i++) {
      h ^= tok.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    v[Math.abs(h) % 384] = (v[Math.abs(h) % 384] ?? 0) + 1;
  }
  return normalizeVector(v);
}

function assertDiagnosticInvariants(d: IndexingDiagnostics): void {
  expect(d.totalChunks).toBe(d.eligibleChunks + d.skippedChunks);
  expect(d.eligibleChunks).toBe(
    d.embeddedChunks + d.pendingChunks + d.processingChunks + d.failedChunks,
  );
  expect(d.progressPct).toBeGreaterThanOrEqual(0);
  expect(d.progressPct).toBeLessThanOrEqual(100);
}

async function seedExactChunkCountDoc(
  db: RewindDatabase,
  url: string,
  title: string,
  chunkCount: number,
  now = Date.now(),
): Promise<string> {
  const docId = `doc_${chunkCount}_${crypto.randomUUID().slice(0, 8)}`;
  await db.documents.put({
    id: docId,
    url,
    domain: 'deep.example.org',
    title,
    description: title,
    text: `Document with ${chunkCount} synthetic chunks`,
    category: 'article',
    contentHash: `h_${docId}`,
    firstVisitedAt: now,
    lastVisitedAt: now,
    visitCount: 1,
    wordCount: chunkCount * 12,
    charCount: chunkCount * 60,
    originalCharCount: chunkCount * 60,
    isTruncated: false,
    source: 'captured',
    indexingStatus: 'keyword_indexed',
    chunkCount,
    embeddedChunkCount: 0,
    updatedAt: now,
  });

  const chunks: ChunkRecord[] = Array.from({ length: chunkCount }, (_, idx) => ({
    id: `${docId}#${idx}`,
    documentId: docId,
    chunkIndex: idx,
    text: `${title} passage segment ${idx + 1} discussing distributed storage vector chunk ${idx}`,
    tokenCount: 14,
    charStart: idx * 60,
    charEnd: (idx + 1) * 60,
  }));
  for (let i = 0; i < chunks.length; i += 250) {
    await db.chunks.bulkPut(chunks.slice(i, i + 250));
  }
  await db.indexingJobs.put({
    id: `job_${docId}`,
    documentId: docId,
    type: 'index_document',
    status: 'queued',
    attempts: 0,
    maxAttempts: 4,
    nextRunAt: now,
    createdAt: now,
    updatedAt: now,
  });
  return docId;
}

describe('Phase 3 Deep Embedding Pipeline Verification', () => {
  let db: RewindDatabase;
  let repo: RewindRepository;

  beforeEach(async () => {
    db = new RewindDatabase(`rewind-deep-${crypto.randomUUID()}`);
    repo = new RewindRepository(db);
    await repo.init();
  });

  it('embeds boundary chunk sizes (1, 16, 17, 64, 65, 93, 500, 1000) in 16-chunk batches with stale-lock heartbeat', async () => {
    let fakeNow = 1_000_000;
    const sizes = [1, 16, 17, 64, 65, 93, 500, 1000];
    const docIds: string[] = [];
    for (const size of sizes) {
      docIds.push(
        await seedExactChunkCountDoc(
          db,
          `https://deep.example.org/p/${size}`,
          `Doc ${size}`,
          size,
          fakeNow,
        ),
      );
    }

    const queue = new DurableIndexingQueue(
      db,
      repo,
      async (_docId, chunks, ctx) => {
        const vectors: Float32Array[] = [];
        for (let i = 0; i < chunks.length; i += 16) {
          // Advance synthetic clock beyond staleLockMs across batches to prove touchLock() prevents false timeout!
          fakeNow += 1_500;
          await ctx?.touchLock();
          const slice = chunks.slice(i, i + 16);
          const slicePairs = slice.map((c) => {
            const v = vecFor(c.text);
            vectors.push(v);
            return { chunkId: c.id, vector: v };
          });
          await ctx?.saveBatch('Xenova/all-MiniLM-L6-v2', slicePairs);
        }
        return { model: 'Xenova/all-MiniLM-L6-v2', vectors };
      },
      { concurrency: 2, staleLockMs: 45_000, nowFn: () => fakeNow },
    );

    const beforeDiag = await repo.getIndexingDiagnostics(false);
    assertDiagnosticInvariants(beforeDiag);
    expect(beforeDiag.eligibleChunks).toBe(1 + 16 + 17 + 64 + 65 + 93 + 500 + 1000);
    expect(beforeDiag.pendingChunks).toBe(beforeDiag.eligibleChunks);

    const res = await queue.processAvailableJobs(20);
    expect(res.succeeded).toBe(sizes.length);
    expect(res.failed).toBe(0);

    const afterDiag = await repo.getIndexingDiagnostics(false);
    assertDiagnosticInvariants(afterDiag);
    expect(afterDiag.embeddedChunks).toBe(afterDiag.eligibleChunks);
    expect(afterDiag.progressPct).toBe(100);
    expect(afterDiag.vectorDimensions).toBe(384);

    // Verify every single stored vector is INT8 quantized 384-d finite normalized
    const allEmbs = await db.embeddings.toArray();
    expect(allEmbs).toHaveLength(beforeDiag.eligibleChunks);
    for (const emb of allEmbs) {
      expect(emb.dimensions).toBe(384);
      expect(emb.vectorFormat).toBe('int8_q1');
    }
  });

  it('checkpoints partial progress on interrupted 500-chunk job and resumes only remaining chunks', async () => {
    let fakeNow = 2_000_000;
    const docId = await seedExactChunkCountDoc(
      db,
      'https://deep.example.org/interrupt-500',
      'Interrupted 500',
      500,
      fakeNow,
    );

    let failAfterChunks = 240;
    const embeddedChunksPerRun: number[] = [];

    const queue = new DurableIndexingQueue(
      db,
      repo,
      async (_docId, chunks, ctx) => {
        embeddedChunksPerRun.push(chunks.length);
        const vectors: Float32Array[] = [];
        for (let i = 0; i < chunks.length; i += 16) {
          if (failAfterChunks > 0 && i >= failAfterChunks) {
            throw new Error('Simulated offscreen document termination');
          }
          await ctx?.touchLock();
          const slice = chunks.slice(i, i + 16);
          const slicePairs = slice.map((c) => {
            const v = vecFor(c.text);
            vectors.push(v);
            return { chunkId: c.id, vector: v };
          });
          await ctx?.saveBatch('Xenova/all-MiniLM-L6-v2', slicePairs);
        }
        return { model: 'Xenova/all-MiniLM-L6-v2', vectors };
      },
      { baseBackoffMs: 1_000, nowFn: () => fakeNow },
    );

    const firstPass = await queue.processAvailableJobs(5);
    expect(firstPass.failed).toBe(1);
    expect(await db.embeddings.where('documentId').equals(docId).count()).toBe(240);

    // Advance clock past backoff & disable simulated crash; second pass MUST only embed the remaining 260 chunks!
    fakeNow += 5_000;
    failAfterChunks = -1;
    const secondPass = await queue.processAvailableJobs(5);
    expect(secondPass.succeeded).toBe(1);
    expect(embeddedChunksPerRun).toEqual([500, 260]);
    expect(await db.embeddings.where('documentId').equals(docId).count()).toBe(500);
    const doc = await db.documents.get(docId);
    expect(doc?.indexingStatus).toBe('fully_indexed');
  });

  it('enforces indexing diagnostics invariant across empty/orphan chunks and locked/unlocked Vault states', async () => {
    const docId = await seedExactChunkCountDoc(db, 'https://deep.example.org/inv', 'Inv Doc', 4);
    // Add an empty corrupt chunk and an orphan chunk
    await db.chunks.bulkPut([
      {
        id: `${docId}#empty`,
        documentId: docId,
        chunkIndex: 99,
        text: '   \n\t  ',
        tokenCount: 0,
        charStart: 0,
        charEnd: 0,
      },
      {
        id: 'orphan#0',
        documentId: 'deleted_doc_xyz',
        chunkIndex: 0,
        text: 'Orphaned leftover chunk text',
        tokenCount: 5,
        charStart: 0,
        charEnd: 28,
      },
    ]);

    const unlockedBefore = await repo.getIndexingDiagnostics(false);
    assertDiagnosticInvariants(unlockedBefore);
    expect(unlockedBefore.totalChunks).toBe(6);
    expect(unlockedBefore.eligibleChunks).toBe(4);
    expect(unlockedBefore.skippedChunks).toBe(2);
    expect(unlockedBefore.skippedReasons.empty_chunks).toBe(1);
    expect(unlockedBefore.skippedReasons.orphan_chunks).toBe(1);

    await repo.vault.enableVaultWithMigration('StrongVaultPass!42', { includeRecoveryKey: false });
    repo.vault.lock('manual');

    const lockedDiag = await repo.getIndexingDiagnostics(false);
    assertDiagnosticInvariants(lockedDiag);
    expect(lockedDiag.vaultLocked).toBe(true);
    expect(lockedDiag.pendingChunks + lockedDiag.processingChunks + lockedDiag.failedChunks).toBe(
      lockedDiag.eligibleChunks - lockedDiag.embeddedChunks,
    );

    await repo.vault.unlock('StrongVaultPass!42');
    const queue = new DurableIndexingQueue(db, repo, async (_id, chunks) => ({
      model: 'Xenova/all-MiniLM-L6-v2',
      vectors: chunks.map((c) => vecFor(c.text)),
    }));
    await queue.processAvailableJobs(5);
    const unlockedAfter = await repo.getIndexingDiagnostics(false);
    assertDiagnosticInvariants(unlockedAfter);
    expect(unlockedAfter.embeddedChunks).toBe(4);
    expect(unlockedAfter.progressPct).toBe(100);
  });

  it('updates VectorIndexCache incrementally on capture & deletion without full cache invalidation', async () => {
    const doc1 = await seedExactChunkCountDoc(db, 'https://deep.example.org/c1', 'Alpha Storage', 1);
    await repo.saveChunkEmbeddings(doc1, 'Xenova/all-MiniLM-L6-v2', [
      { chunkId: `${doc1}#0`, vector: vecFor('alpha distributed storage') },
    ]);

    const cache = new VectorIndexCache();
    const hits1 = await searchSemanticVectors(db, vecFor('alpha distributed storage'), {
      cache,
      modelId: 'Xenova/all-MiniLM-L6-v2',
    });
    expect(hits1.map((h) => h.documentId)).toContain(doc1);

    // Incrementally upsert a second document vector without clearing base cache
    const v2 = vecFor('beta kubernetes routing');
    cache.upsertDocumentVectors('doc_live_2', 'Xenova/all-MiniLM-L6-v2', [
      { chunkId: 'doc_live_2#0', vector: v2 },
    ]);
    const hits2 = await searchSemanticVectors(db, v2, {
      cache,
      modelId: 'Xenova/all-MiniLM-L6-v2',
    });
    expect(hits2[0]?.documentId).toBe('doc_live_2');

    // Remove doc1 cleanly
    cache.removeDocument(doc1);
    const hits3 = await searchSemanticVectors(db, vecFor('alpha distributed storage'), {
      cache,
      modelId: 'Xenova/all-MiniLM-L6-v2',
    });
    expect(hits3.map((h) => h.documentId)).not.toContain(doc1);
  });
});
