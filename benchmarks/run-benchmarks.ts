import 'fake-indexeddb/auto';
import { JSDOM } from 'jsdom';
import type {
  ChunkRecord,
  DocumentRecord,
  EmbeddingRecord,
  KeywordIndexEntry,
} from '../src/types/domain';
import { chunkDocumentText } from '../src/capture/chunker';
import { extractPageContent } from '../src/capture/extractor';
import { RewindRepository } from '../src/db/repository';
import { RewindDatabase } from '../src/db/schema';
import { searchBm25 } from '../src/search/bm25';
import { executeHybridSearch } from '../src/search/hybrid-search';
import { tokenizeText } from '../src/search/tokenizer';
import { normalizeVector, searchSemanticVectors, VectorIndexCache } from '../src/search/vector';

const TOPICS = [
  ['kubernetes', 'networking', 'calico', 'cilium', 'pod', 'cni', 'ebpf', 'iptables'],
  ['docker', 'storage', 'overlay2', 'volumes', 'containers', 'bind', 'mounts'],
  ['python', 'asyncio', 'coroutines', 'event-loop', 'fastapi', 'typing', 'pytest'],
  ['react', 'typescript', 'hooks', 'state', 'rendering', 'virtual-dom', 'memo'],
  ['internship', 'stipend', '50000', 'backend', 'engineering', 'remote', 'apply'],
  ['jacket', 'black', 'denim', '2000', 'rupees', 'cotton', 'menswear', 'winter'],
  ['rental', 'indiranagar', 'bangalore', '2bhk', 'apartment', 'furnished', 'rent'],
  ['postgres', 'indexing', 'btree', 'vacuum', 'query', 'planner', 'transactions'],
];

function deterministicEmbed(text: string): Float32Array {
  const vec = new Float32Array(384);
  const tokens = tokenizeText(text, { removeStopwords: false });
  for (const tok of tokens) {
    let h = 2166136261;
    for (let i = 0; i < tok.length; i++) {
      h ^= tok.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const i1 = Math.abs(h) % 384;
    const i2 = Math.abs(h >>> 9) % 384;
    vec[i1] = (vec[i1] ?? 0) + 1;
    vec[i2] = (vec[i2] ?? 0) + 0.5;
  }
  return normalizeVector(vec);
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Math.round(sorted[idx]! * 100) / 100;
}

async function benchmarkExtractionAndChunking() {
  const sampleHtml = `<!doctype html><html><head><title>Kubernetes Pod Networking Guide</title></head><body><main><article><h1>Kubernetes Networking</h1>${'<p>Kubernetes assigns every Pod a routable IP address using CNI plugins like Calico and Cilium with eBPF datapaths.</p>'.repeat(12)}</article></main></body></html>`;
  const dom = new JSDOM(sampleHtml, { url: 'https://example.com' });
  const parser = new dom.window.DOMParser();

  const extractTimes: number[] = [];
  const chunkTimes: number[] = [];

  for (let i = 0; i < 100; i++) {
    const doc = parser.parseFromString(sampleHtml, 'text/html') as unknown as Document;
    const t0 = performance.now();
    const payload = extractPageContent(doc, `https://docs.example.com/page-${i}`);
    extractTimes.push(performance.now() - t0);

    const t1 = performance.now();
    chunkDocumentText(payload.title, payload.text);
    chunkTimes.push(performance.now() - t1);
  }

  extractTimes.sort((a, b) => a - b);
  chunkTimes.sort((a, b) => a - b);

  return {
    extractionP50Ms: percentile(extractTimes, 50),
    extractionP95Ms: percentile(extractTimes, 95),
    chunkingP50Ms: percentile(chunkTimes, 50),
    chunkingP95Ms: percentile(chunkTimes, 95),
  };
}

async function benchmarkDatasetScale(docCount: number) {
  const db = new RewindDatabase(`rewind-bench-${docCount}-${Date.now()}`);
  const repo = new RewindRepository(db);
  await repo.init();

  const ingestStart = performance.now();
  const baseTs = Date.now();

  // Seed documents + chunks + keyword postings + 384-d embeddings in batches
  const batchSize = 250;
  for (let start = 0; start < docCount; start += batchSize) {
    const end = Math.min(docCount, start + batchSize);
    const docs: DocumentRecord[] = [];
    const chunks: ChunkRecord[] = [];
    const embeddings: EmbeddingRecord[] = [];
    const kwEntries: KeywordIndexEntry[] = [];

    for (let i = start; i < end; i++) {
      const topic = TOPICS[i % TOPICS.length]!;
      const id = `doc_bench_${i}`;
      const title = `${topic[0]!.toUpperCase()} ${topic[1]} Guide #${i}`;
      const text = `Detailed notes on ${topic.join(', ')} for engineering reference item ${i}.`;
      const tokens = tokenizeText(`${title} ${text}`);

      docs.push({
        id,
        url: `https://bench-${i % 20}.example.com/item/${i}`,
        domain: `bench-${i % 20}.example.com`,
        title,
        description: text.slice(0, 80),
        text,
        category: 'documentation' as const,
        contentHash: `h_${i}`,
        firstVisitedAt: baseTs - (docCount - i) * 60_000,
        lastVisitedAt: baseTs - (docCount - i) * 60_000,
        visitCount: 1,
        wordCount: text.split(/\s+/).length,
        charCount: text.length,
        originalCharCount: text.length,
        isTruncated: false,
        source: 'captured' as const,
        indexingStatus: 'fully_indexed' as const,
        chunkCount: 1,
        embeddedChunkCount: 1,
        updatedAt: baseTs,
      });

      const chunkId = `${id}#0`;
      chunks.push({
        id: chunkId,
        documentId: id,
        chunkIndex: 0,
        text: `${title}\n\n${text}`,
        tokenCount: 30,
        charStart: 0,
        charEnd: text.length,
      });

      const vec = deterministicEmbed(`${title} ${text}`);
      embeddings.push({
        chunkId,
        documentId: id,
        model: 'bench-384d',
        dimensions: 384,
        vector: vec.buffer as ArrayBuffer,
        createdAt: baseTs,
      });

      const uniqueTerms = new Set(tokens);
      for (const term of uniqueTerms) {
        kwEntries.push({
          term,
          documentId: id,
          tf: 2,
          titleTf: 1,
          docLength: tokens.length,
        });
      }
    }

    await db.transaction(
      'rw',
      [db.documents, db.chunks, db.embeddings, db.keywordIndex],
      async () => {
        await db.documents.bulkPut(docs);
        await db.chunks.bulkPut(chunks);
        await db.embeddings.bulkPut(embeddings);
        await db.keywordIndex.bulkPut(kwEntries);
      },
    );
  }

  const ingestMs = Math.round(performance.now() - ingestStart);
  console.error(`[bench]   ${docCount}: ingested in ${ingestMs} ms`);
  const vectorCache = new VectorIndexCache();

  // Warm vector cache once (simulating persistent warm cache)
  const warmStart = performance.now();
  await vectorCache.getAll(db);
  console.error(`[bench]   ${docCount}: vector cache warmed in ${Math.round(performance.now() - warmStart)} ms`);

  const queries = [
    'kubernetes networking calico pod',
    'docker storage overlay2 volumes',
    'black jacket under 2000 rupees',
    'internship offering 50000 stipend',
    'rental listing indiranagar bangalore',
  ];

  const kwLatencies: number[] = [];
  const semLatencies: number[] = [];
  const hybridLatencies: number[] = [];

  const rounds = docCount >= 10000 ? 2 : 4;
  for (let round = 0; round < rounds; round++) {
    for (const q of queries) {
      const qVec = deterministicEmbed(q);

      const t0 = performance.now();
      await searchBm25(db, q, docCount);
      kwLatencies.push(performance.now() - t0);

      const t1 = performance.now();
      await searchSemanticVectors(db, qVec, { cache: vectorCache });
      semLatencies.push(performance.now() - t1);

      const t2 = performance.now();
      await executeHybridSearch(db, q, {
        vectorCache,
        embedQuery: async () => qVec,
      });
      hybridLatencies.push(performance.now() - t2);
    }
  }

  kwLatencies.sort((a, b) => a - b);
  semLatencies.sort((a, b) => a - b);
  hybridLatencies.sort((a, b) => a - b);

  const stats = await repo.getStorageStats();
  await db.delete();

  return {
    docCount,
    ingestMs,
    estimatedStorageMb: Math.round((stats.estimatedBytes / (1024 * 1024)) * 100) / 100,
    keywordP50Ms: percentile(kwLatencies, 50),
    keywordP95Ms: percentile(kwLatencies, 95),
    semanticWarmP50Ms: percentile(semLatencies, 50),
    semanticWarmP95Ms: percentile(semLatencies, 95),
    hybridWarmP50Ms: percentile(hybridLatencies, 50),
    hybridWarmP95Ms: percentile(hybridLatencies, 95),
  };
}

export async function runAllBenchmarks() {
  console.error('[bench] Benchmarking extraction & chunking...');
  const extraction = await benchmarkExtractionAndChunking();
  const scales = [];
  for (const size of [100, 1000, 10000]) {
    console.error(`[bench] Benchmarking dataset size ${size}...`);
    scales.push(await benchmarkDatasetScale(size));
  }

  const heapMb = Math.round((process.memoryUsage().heapUsed / (1024 * 1024)) * 100) / 100;
  return { extraction, scales, heapUsedMb: heapMb };
}

const results = await runAllBenchmarks();
console.log(JSON.stringify(results, null, 2));
