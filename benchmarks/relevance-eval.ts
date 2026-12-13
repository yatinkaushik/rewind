import 'fake-indexeddb/auto';
import { RewindRepository } from '../src/db/repository';
import { RewindDatabase } from '../src/db/schema';
import { searchBm25 } from '../src/search/bm25';
import { executeHybridSearch } from '../src/search/hybrid-search';
import { tokenizeText } from '../src/search/tokenizer';
import { normalizeVector, searchSemanticVectors, VectorIndexCache } from '../src/search/vector';

/**
 * Semantic concept synonym dictionary used to evaluate semantic vs keyword vs hybrid
 * retrieval on natural-language queries with vocabulary mismatch (e.g. "apparel" vs "jacket",
 * "flat" vs "apartment", "compensation" vs "stipend").
 */
const SYNONYM_BUCKETS: Record<string, string[]> = {
  jacket: ['coat', 'outerwear', 'apparel', 'denim', 'clothing'],
  rupees: ['inr', 'price', 'cost', 'budget', 'rs'],
  internship: ['intern', 'trainee', 'apprenticeship', 'campus'],
  stipend: ['compensation', 'pay', 'salary', 'allowance'],
  kubernetes: ['k8s', 'pods', 'cni', 'cluster', 'orchestration'],
  networking: ['routing', 'iptables', 'ebpf', 'subnet', 'packet'],
  python: ['py', 'asyncio', 'traceback', 'script'],
  rental: ['rent', 'lease', 'flat', 'apartment', '2bhk', 'housing'],
  docker: ['container', 'overlay2', 'volume', 'image'],
  storage: ['disk', 'filesystem', 'mount', 'persistence'],
};

function conceptEmbed(text: string): Float32Array {
  const vec = new Float32Array(384);
  const tokens = tokenizeText(text, { removeStopwords: false });
  const expanded = [...tokens];

  for (const tok of tokens) {
    for (const [canon, syns] of Object.entries(SYNONYM_BUCKETS)) {
      if (tok === canon || syns.includes(tok)) {
        expanded.push(canon, ...syns);
      }
    }
  }

  for (const tok of expanded) {
    let h = 2166136261;
    for (let i = 0; i < tok.length; i++) {
      h ^= tok.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    vec[Math.abs(h) % 384] = (vec[Math.abs(h) % 384] ?? 0) + 1;
  }
  return normalizeVector(vec);
}

const CORPUS = [
  {
    id: 'jacket-page',
    url: 'https://shop.example.com/black-denim-outerwear',
    domain: 'shop.example.com',
    title: 'Classic Black Denim Jacket — Winter Collection',
    text: 'Stylish black denim jacket priced at 1799 rupees (under 2000 INR). Free delivery across India.',
    daysAgo: 6,
  },
  {
    id: 'internship-page',
    url: 'https://careers.example.com/summer-backend-role',
    domain: 'careers.example.com',
    title: 'Software Engineering Internship — Summer 2026',
    text: 'Remote backend developer internship offering a 50000 rupee monthly stipend working on distributed APIs.',
    daysAgo: 2,
  },
  {
    id: 'k8s-networking',
    url: 'https://kubernetes.io/docs/concepts/cluster-administration/networking/',
    domain: 'kubernetes.io',
    title: 'Cluster Networking and CNI Plugins',
    text: 'Kubernetes pod-to-pod networking using Calico, Cilium eBPF, ClusterIP services, and CoreDNS routing.',
    daysAgo: 4,
  },
  {
    id: 'python-solution',
    url: 'https://stackoverflow.com/questions/9988/asyncio-gather',
    domain: 'stackoverflow.com',
    title: 'Fixing Python asyncio.gather CancelledError handling',
    text: 'In Python 3.11+, use asyncio.TaskGroup or return_exceptions=True to isolate failing coroutines.',
    daysAgo: 1,
  },
  {
    id: 'indiranagar-rental',
    url: 'https://homes.example.com/bengaluru/indiranagar-2bhk',
    domain: 'homes.example.com',
    title: 'Semi-furnished 2BHK Flat near 100 Feet Road Indiranagar',
    text: 'Spacious 2BHK rental listing in Indiranagar, Bengaluru. Monthly rent 38000 INR, balcony and covered parking.',
    daysAgo: 5,
  },
  {
    id: 'docker-storage',
    url: 'https://docs.docker.com/storage/overlayfs/',
    domain: 'docs.docker.com',
    title: 'Docker Storage Drivers and Volumes Overview',
    text: 'Learn how Docker manages persistent data using volumes, bind mounts, tmpfs, and the overlay2 storage driver.',
    daysAgo: 3,
  },
  {
    id: 'postgres-indexing',
    url: 'https://postgres.example.com/btree-gin',
    domain: 'postgres.example.com',
    title: 'PostgreSQL B-Tree vs GIN Indexes for JSONB',
    text: 'Benchmarking GIN indexes and partial B-Tree indexes on high-cardinality JSONB payloads in PostgreSQL 17.',
    daysAgo: 8,
  },
  {
    id: 'react-rsc',
    url: 'https://react.dev/reference/rsc/server-components',
    domain: 'react.dev',
    title: 'React Server Components Reference',
    text: 'Server Components run ahead of time on the server and stream UI payloads without adding client bundle overhead.',
    daysAgo: 9,
  },
];

// Add 32 distractor engineering/shopping/news documents
for (let i = 0; i < 32; i++) {
  CORPUS.push({
    id: `distractor-${i}`,
    url: `https://news-${i % 5}.example.com/post/${i}`,
    domain: `news-${i % 5}.example.com`,
    title: `General Tech & Lifestyle Digest #${i}`,
    text: `Summary of cloud infrastructure benchmarks, CSS grid layouts, headphones reviews, and travel tips edition ${i}.`,
    daysAgo: (i % 14) + 1,
  });
}

const EVAL_QUERIES = [
  { query: 'That black jacket I saw last week under 2000 rupees', expectedId: 'jacket-page' },
  { query: 'dark cotton outerwear apparel under 2000 cost', expectedId: 'jacket-page' },
  { query: 'The internship offering a 50000 rupee stipend', expectedId: 'internship-page' },
  { query: 'campus trainee allowance compensation', expectedId: 'internship-page' },
  { query: 'The article about Kubernetes networking', expectedId: 'k8s-networking' },
  { query: 'k8s orchestration subnet packet guide', expectedId: 'k8s-networking' },
  { query: 'The Python solution I read yesterday', expectedId: 'python-solution' },
  { query: 'py traceback event handling fix', expectedId: 'python-solution' },
  { query: 'That rental listing in Indiranagar', expectedId: 'indiranagar-rental' },
  { query: 'housing apartment lease indiranagar', expectedId: 'indiranagar-rental' },
  { query: 'Which tutorials did I read about Docker storage?', expectedId: 'docker-storage' },
  { query: 'container filesystem disk mount persistence', expectedId: 'docker-storage' },
  { query: 'postgresql jsonb gin index benchmark', expectedId: 'postgres-indexing' },
  { query: 'react server components bundle overhead', expectedId: 'react-rsc' },
];

function computeMetrics(rankedLists: Array<{ expected: string; ids: string[] }>) {
  let recall5 = 0;
  let mrr = 0;
  let ndcg5 = 0;

  for (const item of rankedLists) {
    const top5 = item.ids.slice(0, 5);
    const idx = top5.indexOf(item.expected);
    if (idx !== -1) {
      recall5 += 1;
      mrr += 1 / (idx + 1);
      ndcg5 += 1 / Math.log2(idx + 2);
    }
  }

  const n = rankedLists.length;
  return {
    queries: n,
    recallAt5: Math.round((recall5 / n) * 1000) / 10,
    mrr: Math.round((mrr / n) * 1000) / 1000,
    ndcgAt5: Math.round((ndcg5 / n) * 1000) / 1000,
  };
}

export async function runRelevanceEvaluation() {
  const now = Date.now();
  const db = new RewindDatabase(`rewind-eval-${now}`);
  const repo = new RewindRepository(db);
  await repo.init();

  const urlToExpectedId = new Map<string, string>();
  const docIdToExpectedId = new Map<string, string>();

  for (const doc of CORPUS) {
    const up = await repo.upsertCapturedPage({
      normalizedUrl: doc.url,
      domain: doc.domain,
      title: doc.title,
      description: doc.text,
      text: doc.text,
      originalCharCount: doc.text.length,
      isTruncated: false,
      visitedAt: now - doc.daysAgo * 86_400_000,
    });
    urlToExpectedId.set(doc.url, doc.id);
    docIdToExpectedId.set(up.documentId, doc.id);

    const chunks = await db.chunks.where('documentId').equals(up.documentId).toArray();
    await repo.saveChunkEmbeddings(
      up.documentId,
      'eval-concept-384d',
      chunks.map((c) => ({ chunkId: c.id, vector: conceptEmbed(c.text) })),
    );
  }

  const vectorCache = new VectorIndexCache();
  const kwRanks: Array<{ expected: string; ids: string[] }> = [];
  const semRanks: Array<{ expected: string; ids: string[] }> = [];
  const hybRanks: Array<{ expected: string; ids: string[] }> = [];

  for (const eq of EVAL_QUERIES) {
    const qVec = conceptEmbed(eq.query);

    const kw = await searchBm25(db, eq.query, CORPUS.length);
    kwRanks.push({
      expected: eq.expectedId,
      ids: kw.map((h) => docIdToExpectedId.get(h.documentId) ?? h.documentId),
    });

    const sem = await searchSemanticVectors(db, qVec, { cache: vectorCache });
    semRanks.push({
      expected: eq.expectedId,
      ids: sem.map((h) => docIdToExpectedId.get(h.documentId) ?? h.documentId),
    });

    const hyb = await executeHybridSearch(db, eq.query, {
      vectorCache,
      embedQuery: async () => qVec,
      now,
    });
    hybRanks.push({
      expected: eq.expectedId,
      ids: hyb.results.map((r) => urlToExpectedId.get(r.document.url) ?? r.document.id),
    });
  }

  await db.delete();

  return {
    corpusSize: CORPUS.length,
    keywordOnly: computeMetrics(kwRanks),
    semanticOnly: computeMetrics(semRanks),
    hybridRrf: computeMetrics(hybRanks),
  };
}

const report = await runRelevanceEvaluation();
console.log(JSON.stringify(report, null, 2));
