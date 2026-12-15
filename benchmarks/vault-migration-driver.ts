import { CALIBRATED_PBKDF2_ITERATIONS } from '../src/crypto/vault-crypto';
import { exportEncryptedBackup, restoreEncryptedBackup } from '../src/db/encrypted-backup';
import { RewindRepository } from '../src/db/repository';
import { RewindDatabase } from '../src/db/schema';
import { KeywordPostingCache } from '../src/search/bm25';
import { executeHybridSearch } from '../src/search/hybrid-search';
import { quantizeFloat32ToInt8 } from '../src/search/quantization';
import { countTermFrequencies, tokenizeText } from '../src/search/tokenizer';
import { normalizeVector, VectorIndexCache } from '../src/search/vector';
import type {
  ChatMessageRecord,
  ChunkRecord,
  CollectionItemRecord,
  CollectionRecord,
  ConversationRecord,
  DocumentRecord,
  DocumentVersionRecord,
  EmbeddingRecord,
  GraphEdgeRecord,
  KeywordIndexEntry,
  VisitRecord,
} from '../src/types/domain';

const TOPICS = [
  {
    cat: 'documentation' as const,
    domain: 'kubernetes.io',
    terms: ['kubernetes', 'networking', 'cni', 'pod', 'service', 'ingress', 'cilium', 'calico'],
    title: 'Kubernetes Cluster Networking Architecture',
  },
  {
    cat: 'job' as const,
    domain: 'careers.example.dev',
    terms: ['internship', 'software', 'engineer', 'stipend', '50000', 'backend', 'typescript', 'distributed'],
    title: 'Software Engineering Internship Opening',
  },
  {
    cat: 'product' as const,
    domain: 'shop.example.in',
    terms: ['jacket', 'black', 'denim', 'winter', 'apparel', '1899', 'cotton', 'medium'],
    title: 'Black Quilted Winter Jacket Under 2000',
  },
  {
    cat: 'article' as const,
    domain: 'postgresweekly.dev',
    terms: ['postgresql', 'btree', 'index', 'vacuum', 'storage', 'wal', 'checkpoint', 'gin'],
    title: 'PostgreSQL Index Internals and Storage Tuning',
  },
  {
    cat: 'general' as const,
    domain: 'rentals.indiranagar.in',
    terms: ['indiranagar', 'bengaluru', '1bhk', 'apartment', 'rental', 'commute', 'metro', 'furnished'],
    title: 'Indiranagar Metro Walkable 1BHK Apartment Listing',
  },
];

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Math.round(sorted[idx]! * 100) / 100;
}

function deterministicVec(seedText: string): Float32Array {
  const vec = new Float32Array(384);
  for (const tok of tokenizeText(seedText, { removeStopwords: false })) {
    let h = 2166136261;
    for (let i = 0; i < tok.length; i++) {
      h ^= tok.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    vec[Math.abs(h) % 384] = (vec[Math.abs(h) % 384] ?? 0) + 1;
  }
  return normalizeVector(vec);
}

function heapMb(): number {
  const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  return mem ? Math.round((mem.usedJSHeapSize / (1024 * 1024)) * 100) / 100 : -1;
}

async function storageUsageMb(): Promise<number> {
  if (navigator.storage?.estimate) {
    const est = await navigator.storage.estimate();
    return Math.round(((est.usage ?? 0) / (1024 * 1024)) * 100) / 100;
  }
  return -1;
}

async function runVaultMigrationTier(opts: {
  targetDocs: number;
  runBackupRoundTrip: boolean;
  runInterruptTest: boolean;
}) {
  const dbName = `rewind_vmig_${opts.targetDocs}_${Date.now()}`;
  const db = new RewindDatabase(dbName);
  const repo = new RewindRepository(db);
  await repo.init();
  const vault = repo.vault;
  const PASS = 'BenchVault-Strong-2026!';

  let peakHeap = heapMb();
  const trackHeap = () => {
    const h = heapMb();
    if (h > peakHeap) peakHeap = h;
  };

  // Seed realistic multi-chunk full schema library in batches of 400
  const seedStart = performance.now();
  const now = Date.now();
  const numCols = 10;
  const cols: CollectionRecord[] = Array.from({ length: numCols }, (_, i) => ({
    id: `col_${i}`,
    name: `Collection Topic ${i}`,
    kind: i < 4 ? 'manual' : 'auto',
    keywords: TOPICS[i % TOPICS.length]!.terms.slice(0, 4),
    documentCount: Math.floor(opts.targetDocs / numCols),
    createdAt: now - 86_400_000,
    updatedAt: now,
  }));
  await db.collections.bulkPut(cols);

  let totalChunks = 0;
  let totalKw = 0;
  let totalVisits = 0;
  let totalVersions = 0;
  let totalEdges = 0;

  const BATCH = 400;
  const topicVecs = TOPICS.map((t) => quantizeFloat32ToInt8(deterministicVec(t.terms.join(' '))));

  for (let start = 0; start < opts.targetDocs; start += BATCH) {
    const end = Math.min(opts.targetDocs, start + BATCH);
    const docs: DocumentRecord[] = [];
    const chunks: ChunkRecord[] = [];
    const embs: EmbeddingRecord[] = [];
    const kws: KeywordIndexEntry[] = [];
    const visits: VisitRecord[] = [];
    const colItems: CollectionItemRecord[] = [];
    const edges: GraphEdgeRecord[] = [];
    const versions: DocumentVersionRecord[] = [];

    for (let i = start; i < end; i++) {
      const topic = TOPICS[i % TOPICS.length]!;
      const docId = `doc_${i.toString().padStart(6, '0')}`;
      const ts = now - (opts.targetDocs - i) * 30_000;
      const chunkNum = i % 3 === 0 ? 3 : 2; // average ~2.33 chunks per doc
      const text = `${topic.title} document #${i} discussing ${topic.terms.join(' ')} with unique marker rec_${i}.`;

      docs.push({
        id: docId,
        url: `https://${topic.domain}/item/${i}`,
        canonicalUrl: `https://${topic.domain}/item/${i}`,
        domain: topic.domain,
        title: `${topic.title} #${i}`,
        description: `Summary of ${topic.terms.slice(0, 4).join(', ')}`,
        text,
        language: 'en',
        category: topic.cat,
        contentHash: `h_${i}`,
        firstVisitedAt: ts - 10_000,
        lastVisitedAt: ts,
        visitCount: (i % 3) + 1,
        wordCount: 16,
        charCount: text.length,
        originalCharCount: text.length,
        isTruncated: false,
        source: 'captured',
        indexingStatus: 'fully_indexed',
        chunkCount: chunkNum,
        embeddedChunkCount: chunkNum,
        updatedAt: ts,
      });

      const q = topicVecs[i % TOPICS.length]!;
      for (let c = 0; c < chunkNum; c++) {
        const chunkId = `${docId}#${c}`;
        chunks.push({
          id: chunkId,
          documentId: docId,
          chunkIndex: c,
          text: `${text} Chunk section ${c}.`,
          tokenCount: 18,
          charStart: 0,
          charEnd: text.length,
          heading: c === 0 ? topic.title : `Section ${c}`,
        });
        const copy = new Int8Array(q.qVec);
        embs.push({
          chunkId,
          documentId: docId,
          model: 'Xenova/all-MiniLM-L6-v2',
          dimensions: 384,
          vectorFormat: 'int8_q1',
          qScale: q.scale,
          vector: copy.buffer,
          createdAt: ts,
        });
        totalChunks++;
      }

      const tf = countTermFrequencies([...topic.terms, `rec_${i}`, `tag_${i % 200}`]);
      for (const [term, count] of tf.entries()) {
        kws.push({
          term,
          documentId: docId,
          tf: count,
          titleTf: topic.terms.includes(term) ? 1 : 0,
          docLength: 20,
        });
        totalKw++;
      }

      visits.push({
        documentId: docId,
        url: `https://${topic.domain}/item/${i}`,
        domain: topic.domain,
        source: 'captured',
        visitedAt: ts,
      });
      totalVisits++;

      colItems.push({
        collectionId: `col_${i % numCols}`,
        documentId: docId,
        assignmentSource: (i % numCols) < 4 ? 'manual' : 'auto',
        score: 0.91,
        addedAt: ts,
      });

      if (i % 5 === 0) {
        versions.push({
          id: `ver_${i}_0`,
          documentId: docId,
          title: `${topic.title} #${i}`,
          description: 'Previous revision',
          text: `${text} Prior snapshot content.`,
          contentHash: `h_${i}_prev`,
          charCount: text.length + 24,
          capturedAt: ts - 60_000,
        });
        totalVersions++;
      }

      if (i > 0 && i % 2 === 0) {
        const peer = `doc_${(i - 1).toString().padStart(6, '0')}`;
        edges.push({
          id: `${docId}__${peer}`,
          sourceDocId: docId,
          targetDocId: peer,
          weight: 0.72,
          reasons: ['shared_topic', 'session_proximity'],
          sharedEntities: [topic.terms[0]!],
          updatedAt: ts,
        });
        totalEdges++;
      }
    }

    await db.transaction(
      'rw',
      [
        db.documents,
        db.chunks,
        db.embeddings,
        db.keywordIndex,
        db.visits,
        db.collectionItems,
        db.documentVersions,
        db.graphEdges,
      ],
      async () => {
        await db.documents.bulkPut(docs);
        await db.chunks.bulkPut(chunks);
        await db.embeddings.bulkPut(embs);
        await db.keywordIndex.bulkPut(kws);
        await db.visits.bulkPut(visits);
        await db.collectionItems.bulkPut(colItems);
        if (versions.length > 0) await db.documentVersions.bulkPut(versions);
        if (edges.length > 0) await db.graphEdges.bulkPut(edges);
      },
    );
    trackHeap();
  }

  // Conversations & messages (20 conversations, 60 messages)
  const convs: ConversationRecord[] = [];
  const msgs: ChatMessageRecord[] = [];
  for (let c = 0; c < 20; c++) {
    const cid = `conv_${c}`;
    convs.push({
      id: cid,
      title: `Question session #${c}`,
      createdAt: now - 3600_000 + c * 1000,
      updatedAt: now - 3600_000 + c * 1000,
    });
    msgs.push(
      {
        id: `msg_${c}_u`,
        conversationId: cid,
        role: 'user',
        content: `Find notes about ${TOPICS[c % TOPICS.length]!.terms[0]}`,
        mode: 'local_extractive',
        citations: [],
        createdAt: now,
      },
      {
        id: `msg_${c}_a`,
        conversationId: cid,
        role: 'assistant',
        content: `Found [1] ${TOPICS[c % TOPICS.length]!.title} #${c}.`,
        mode: 'local_extractive',
        citations: [
          {
            documentId: `doc_${c.toString().padStart(6, '0')}`,
            title: `${TOPICS[c % TOPICS.length]!.title} #${c}`,
            url: `https://${TOPICS[c % TOPICS.length]!.domain}/item/${c}`,
            domain: TOPICS[c % TOPICS.length]!.domain,
            snippet: 'Matched excerpt.',
            visitedAt: now,
          },
        ],
        createdAt: now + 1,
      },
    );
  }
  await db.conversations.bulkPut(convs);
  await db.messages.bulkPut(msgs);

  const seedMs = Math.round(performance.now() - seedStart);
  const preUsageMb = await storageUsageMb();

  // Optional mid-migration crash & recovery test
  let interruptedResumeOk = false;
  if (opts.runInterruptTest) {
    const partial = await vault.enableVaultWithMigration(PASS, {
      iterations: CALIBRATED_PBKDF2_ITERATIONS,
      maxBatchesBeforeAbortForTest: 2,
    });
    if (partial.status.state !== 'migrating_encrypt' || vault.isUnlocked()) {
      throw new Error('Expected interrupted migrating_encrypt state');
    }
    // Verify locking/unlocking resumes cleanly & passes inspectUnencryptedRecordsCount === 0
    const resumed = await vault.resumeEncryptMigration(PASS);
    const leaksAfterResume = await vault.inspectUnencryptedRecordsCount();
    interruptedResumeOk = resumed.state === 'unlocked' && leaksAfterResume === 0;
    await vault.disableVaultAndDecrypt(PASS);
  }

  // Full timed O(N) encryption migration
  const totalRecordsMigrated =
    opts.targetDocs +
    totalChunks * 2 +
    totalKw +
    totalVisits +
    numCols +
    opts.targetDocs +
    totalVersions +
    totalEdges +
    convs.length +
    msgs.length;

  const enableStart = performance.now();
  await vault.enableVaultWithMigration(PASS, {
    iterations: CALIBRATED_PBKDF2_ITERATIONS,
    includeRecoveryKey: true,
  });
  const enableMs = Math.round((performance.now() - enableStart) * 10) / 10;
  trackHeap();
  const postUsageMb = await storageUsageMb();
  const leaksAfterEnable = await vault.inspectUnencryptedRecordsCount();

  // Measure lock -> unlock (600,000 PBKDF2 iterations)
  vault.lock('bench');
  const unlockStart = performance.now();
  await vault.unlock(PASS);
  const unlockMs = Math.round((performance.now() - unlockStart) * 10) / 10;
  trackHeap();

  // Measure Cold & Warm encrypted search (including decrypted INT8 VectorIndexCache + HMAC BM25)
  const vectorCache = new VectorIndexCache();
  const keywordCache = new KeywordPostingCache();
  const queries = [
    'kubernetes networking cni',
    'black winter jacket under 2000',
    'postgresql btree index storage',
    'indiranagar 1bhk apartment',
    'software internship 50000 stipend',
  ];
  const coldVecs = queries.map((q) => deterministicVec(q));

  const coldStart = performance.now();
  const coldRes = await executeHybridSearch(db, queries[0]!, {
    limit: 10,
    vectorCache,
    keywordCache,
    modelId: 'Xenova/all-MiniLM-L6-v2',
    vault,
    embedQuery: async () => coldVecs[0]!,
  });
  const coldSearchMs = Math.round((performance.now() - coldStart) * 100) / 100;
  trackHeap();

  const warmLatencies: number[] = [];
  for (let i = 0; i < 25; i++) {
    const q = queries[i % queries.length]!;
    const qv = coldVecs[i % coldVecs.length]!;
    const s = performance.now();
    await executeHybridSearch(db, q, {
      limit: 10,
      vectorCache,
      keywordCache,
      modelId: 'Xenova/all-MiniLM-L6-v2',
      vault,
      embedQuery: async () => qv,
    });
    warmLatencies.push(performance.now() - s);
  }
  warmLatencies.sort((a, b) => a - b);

  // Measure corrupted ciphertext detection on 1 sample document
  const firstDoc = await db.documents.get('doc_000000');
  let corruptedRejected = false;
  if (firstDoc?.enc) {
    const tamperedCt =
      firstDoc.enc.ct.slice(0, -4) + (firstDoc.enc.ct.endsWith('AAAA') ? 'BBBB' : 'AAAA');
    try {
      await vault.decodeDocument({ ...firstDoc, enc: { ...firstDoc.enc, ct: tamperedCt } });
    } catch {
      corruptedRejected = true;
    }
  }

  // Encrypted .rwvault export + restore benchmark (optional on <=5k due to 50MB backup cap)
  let backupExportMs = -1;
  let backupRestoreMs = -1;
  let backupSizeMb = -1;
  let restoredDocCount = 0;
  if (opts.runBackupRoundTrip) {
    const expStart = performance.now();
    const env = await exportEncryptedBackup(
      db,
      PASS,
      { includeEmbeddings: true, includeConversations: true, iterations: CALIBRATED_PBKDF2_ITERATIONS },
      vault,
    );
    const jsonStr = JSON.stringify(env);
    backupExportMs = Math.round((performance.now() - expStart) * 10) / 10;
    backupSizeMb = Math.round((jsonStr.length / (1024 * 1024)) * 100) / 100;

    const restoreDbName = `rewind_restore_${opts.targetDocs}_${Date.now()}`;
    const restoreDb = new RewindDatabase(restoreDbName);
    const restoreRepo = new RewindRepository(restoreDb);
    await restoreRepo.init();
    await restoreRepo.vault.enableVaultWithMigration(PASS, {
      iterations: CALIBRATED_PBKDF2_ITERATIONS,
    });
    const resStart = performance.now();
    const out = await restoreEncryptedBackup(restoreDb, jsonStr, PASS, {
      includeConversations: true,
      vault: restoreRepo.vault,
    });
    backupRestoreMs = Math.round((performance.now() - resStart) * 10) / 10;
    restoredDocCount = out.result?.restoredDocuments ?? 0;
    await restoreDb.delete();
  }

  // O(N) Vault disablement benchmark
  const disStart = performance.now();
  const disabledStatus = await vault.disableVaultAndDecrypt(PASS);
  const disableMs = Math.round((performance.now() - disStart) * 10) / 10;
  const remainingEncDocs = await db.documents.filter((d) => Boolean(d.enc)).count();
  const finalDocCount = await db.documents.count();
  trackHeap();

  await db.delete();

  return {
    targetDocs: opts.targetDocs,
    totalChunks,
    totalKw,
    totalRecordsMigrated,
    seedMs,
    preUsageMb,
    postUsageMb,
    storageOverheadMb:
      preUsageMb >= 0 && postUsageMb >= 0
        ? Math.round((postUsageMb - preUsageMb) * 100) / 100
        : -1,
    enableMs,
    docsPerSec: Math.round((opts.targetDocs / (enableMs / 1000)) * 10) / 10,
    recordsPerSec: Math.round((totalRecordsMigrated / (enableMs / 1000)) * 10) / 10,
    disableMs,
    unlockMs,
    coldSearchMs,
    coldResultCount: coldRes.results.length,
    warmSearchP50Ms: percentile(warmLatencies, 50),
    warmSearchP95Ms: percentile(warmLatencies, 95),
    warmSearchP99Ms: percentile(warmLatencies, 99),
    backupExportMs,
    backupRestoreMs,
    backupSizeMb,
    restoredDocCount,
    peakHeapMb: peakHeap,
    leaksAfterEnable,
    interruptedResumeOk,
    corruptedRejected,
    disabledCleanly: disabledStatus.state === 'unconfigured' && remainingEncDocs === 0 && finalDocCount === opts.targetDocs,
  };
}

(globalThis as unknown as { __runVaultMigrationTier: typeof runVaultMigrationTier }).__runVaultMigrationTier =
  runVaultMigrationTier;
