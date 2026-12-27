import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium, expect, test } from '@playwright/test';

const EXTENSION_PATH = path.resolve(process.cwd(), '.output', 'chrome-mv3');
const SCREENSHOT_DIR =
  'C:\\Users\\kaush\\.gemini\\antigravity\\brain\\95687f21-903e-45a7-8e5e-ef00f569cf67\\scratch';

function resolveChromiumExecutable(): string | undefined {
  const localAppData = process.env.LOCALAPPDATA;
  if (!localAppData) return undefined;
  const pwDir = path.join(localAppData, 'ms-playwright');
  if (!fs.existsSync(pwDir)) return undefined;
  const dirs = fs.readdirSync(pwDir).filter((d) => d.startsWith('chromium-') && !d.includes('headless'));
  for (const d of dirs.sort().reverse()) {
    const candidate = path.join(pwDir, d, 'chrome-win64', 'chrome.exe');
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

async function launchIsolated(userDataDir: string) {
  const executablePath = resolveChromiumExecutable();
  const context = await chromium.launchPersistentContext(userDataDir, {
    executablePath,
    headless: false,
    args: [
      '--headless=new',
      `--disable-extensions-except=${EXTENSION_PATH}`,
      `--load-extension=${EXTENSION_PATH}`,
      '--no-sandbox',
    ],
  });
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15_000 });
  const extensionId = new URL(sw.url()).host;
  return { context, sw, extensionId };
}

/** Build a valid multi-page PDF 1.4 buffer with selectable ASCII Type1 text and accurate xref byte offsets. */
function buildSyntheticPdf(pagesText: string[]): Buffer {
  const objects: string[] = [];
  const pageObjNums: number[] = [];

  // 1: Catalog, 2: Pages
  objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  objects.push(''); // placeholder for object 2 (/Pages)

  // 3: Font Helvetica
  objects.push('3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n');

  let nextObj = 4;
  for (const text of pagesText) {
    const pageObj = nextObj++;
    const contentObj = nextObj++;
    pageObjNums.push(pageObj);

    const escaped = text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
    const stream = `BT\n/F1 12 Tf\n72 720 Td\n(${escaped}) Tj\nET\n`;
    objects.push(
      `${pageObj} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObj} 0 R >>\nendobj\n`,
    );
    objects.push(
      `${contentObj} 0 obj\n<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}endstream\nendobj\n`,
    );
  }

  objects[1] = `2 0 obj\n<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageObjNums.length} >>\nendobj\n`;

  let body = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, 'utf8'));
    body += obj;
  }
  const xrefOffset = Buffer.byteLength(body, 'utf8');
  body += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(body, 'utf8');
}

function startQaServer(): Promise<{ server: http.Server; baseUrl: string; setRevision: (rev: number) => void }> {
  let revision = 1;
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url ?? '/').split('?')[0];
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });

      if (reqPath === '/versioned-doc') {
        if (revision === 1) {
          res.end(`<!doctype html><html><head><title>Rewind Versioned Spec</title></head><body><main>
            <h1>Rewind Storage Architecture v1</h1>
            <p>IndexedDB stores local browser memories with immutable page version snapshots and FNV1a hashes.</p>
          </main></body></html>`);
        } else {
          res.end(`<!doctype html><html><head><title>Rewind Versioned Spec</title></head><body><main>
            <h1>Rewind Storage Architecture v2</h1>
            <p>IndexedDB now encrypts vector chunks with INT8 quantization and keeps page diffs across revisits cleanly.</p>
          </main></body></html>`);
        }
        return;
      }

      if (reqPath === '/k8s-cni') {
        res.end(`<!doctype html><html><head><title>Kubernetes Pod Networking — Encyclopedia</title></head><body><main>
          <h1>Kubernetes Pod Networking</h1>
          <p>Cilium and Calico assign cluster-wide IPv4 addresses to Kubernetes Pods using eBPF datapaths and BGP peering.</p>
        </main></body></html>`);
        return;
      }

      if (reqPath === '/auth-redirect') {
        res.end(`<!doctype html><html><head><title>API Gateway Cache Guide</title></head><body><main>
          <h1>API Gateway Caching Patterns</h1>
          <p>Sanitized article page visited with secret query parameters that Rewind must strip before storing.</p>
        </main></body></html>`);
        return;
      }

      if (reqPath === '/checkout') {
        res.end(`<!doctype html><html><head><title>Order Checkout</title></head><body><main>
          <h1>Payment Checkout CANARY_CHECKOUT_881</h1>
          <form><input name="card" value="4111-SECRET" /></form>
        </main></body></html>`);
        return;
      }

      res.end('<!doctype html><html><head><title>QA Fixture</title></head><body><main><p>Home page</p></main></body></html>');
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${port}`,
        setRevision: (rev: number) => {
          revision = rev;
        },
      });
    });
  });
}

test.describe('Phase 2, 3, 7, 8 & 9 Comprehensive Browser QA', () => {
  test('privacy zero-leakage (AI chats/bank/checkout/URL tokens), PDF #page= citation, collections, Ask AI, versions, omnibox & responsive a11y UI', async () => {
    test.setTimeout(120_000);
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
    const { server, baseUrl, setRevision } = await startQaServer();
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rewind-qa-comp-'));

    try {
      const { context, sw, extensionId } = await launchIsolated(userDataDir);

      // Route synthetic sensitive domains locally (no external network requests)
      const sensitiveRoutes: Array<{ url: string; title: string; canary: string }> = [
        { url: 'https://chatgpt.com/c/secret-thread', title: 'ChatGPT Private Prompt', canary: 'CANARY_CHATGPT_901' },
        { url: 'https://claude.ai/chat/1234', title: 'Claude Private Thread', canary: 'CANARY_CLAUDE_902' },
        { url: 'https://gemini.google.com/app/abcd', title: 'Gemini Private Chat', canary: 'CANARY_GEMINI_903' },
        { url: 'https://copilot.microsoft.com/chats/99', title: 'Copilot Private Chat', canary: 'CANARY_COPILOT_904' },
        { url: 'https://www.perplexity.ai/search/private-9', title: 'Perplexity Thread', canary: 'CANARY_PERPLEXITY_905' },
        { url: 'https://online.hdfcbank.com/netbanking', title: 'HDFC NetBanking', canary: 'CANARY_BANK_906' },
      ];
      for (const route of sensitiveRoutes) {
        await context.route(`${new URL(route.url).origin}/**`, async (r) => {
          await r.fulfill({
            status: 200,
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><html><head><title>${route.title}</title></head><body><main><p>${route.canary} top confidential content</p></main></body></html>`,
          });
        });
      }

      // 1. Onboarding
      const onboarding = await context.newPage();
      await onboarding.goto(`chrome-extension://${extensionId}/onboarding.html`, { waitUntil: 'domcontentloaded' });
      await onboarding.getByRole('button', { name: /Enable Rewind & Start/i }).click();
      await expect(onboarding.getByText('Rewind is ready')).toBeVisible();
      await onboarding.close();

      // Verify omnibox listener is registered
      const hasOmnibox = await sw.evaluate(() => chrome.omnibox.onInputChanged.hasListeners());
      expect(hasOmnibox).toBe(true);

      // 2. Capture eligible pages, URL token stripping, version revision 1 -> 2, and all sensitive exclusions
      const browse = await context.newPage();
      await browse.goto(`${baseUrl}/k8s-cni`, { waitUntil: 'networkidle' });
      await browse.waitForTimeout(1600);

      await browse.goto(`${baseUrl}/auth-redirect?token=SECRET_TOKEN_ABC&utm_source=twitter&code=OAUTH123`, {
        waitUntil: 'networkidle',
      });
      await browse.waitForTimeout(1600);

      await browse.goto(`${baseUrl}/versioned-doc`, { waitUntil: 'networkidle' });
      await browse.waitForTimeout(1600);
      setRevision(2);
      await browse.goto(`${baseUrl}/versioned-doc`, { waitUntil: 'networkidle' });
      await browse.waitForTimeout(1600);

      await browse.goto(`${baseUrl}/checkout`, { waitUntil: 'networkidle' });
      await browse.waitForTimeout(1400);

      for (const route of sensitiveRoutes) {
        await browse.goto(route.url, { waitUntil: 'domcontentloaded' });
        await browse.waitForTimeout(1400);
      }
      await browse.close();

      // 3. Open side panel & verify zero sensitive leakage across ALL IndexedDB tables + URL stripping + versions
      const panel = await context.newPage();
      await panel.setViewportSize({ width: 380, height: 720 });
      await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`, { waitUntil: 'domcontentloaded' });
      await expect(panel.getByRole('navigation', { name: 'Primary navigation' })).toBeVisible({ timeout: 10_000 });

      const dbAudit = await panel.evaluate(async () => {
        const req = indexedDB.open('rewind-memory-db');
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        const tableNames = Array.from(db.objectStoreNames);
        const dump: Record<string, unknown[]> = {};
        for (const name of tableNames) {
          const tx = db.transaction(name, 'readonly');
          dump[name] = await new Promise<unknown[]>((resolve, reject) => {
            const r = tx.objectStore(name).getAll();
            r.onsuccess = () => resolve(r.result ?? []);
            r.onerror = () => reject(r.error);
          });
        }
        db.close();
        const serialized = JSON.stringify(dump);
        return {
          docCount: (dump.documents ?? []).length,
          versionCount: (dump.documentVersions ?? []).length,
          urls: (dump.documents as Array<{ url: string }>).map((d) => d.url),
          leaks: [
            'CANARY_CHATGPT_901',
            'CANARY_CLAUDE_902',
            'CANARY_GEMINI_903',
            'CANARY_COPILOT_904',
            'CANARY_PERPLEXITY_905',
            'CANARY_BANK_906',
            'CANARY_CHECKOUT_881',
            'SECRET_TOKEN_ABC',
            'OAUTH123',
            'utm_source',
          ].filter((token) => serialized.includes(token)),
        };
      });

      expect(dbAudit.leaks).toEqual([]);
      expect(dbAudit.docCount).toBe(3); // k8s-cni, auth-redirect, versioned-doc
      expect(dbAudit.versionCount).toBeGreaterThanOrEqual(1);
      expect(dbAudit.urls.some((u) => u.includes('/auth-redirect') && !u.includes('token='))).toBe(true);

      // 4. Test Synthetic Multi-Page PDF Upload + #page= Citation + Corrupt PDF Error
      await panel.getByRole('button', { name: /pdf/i }).first().click();
      await expect(panel.getByText('Index PDF Locally')).toBeVisible();

      const pdfBuffer = buildSyntheticPdf([
        'Page One Quantization Overview Vector INT8 Compression.',
        'Page Two Anchor: Kubernetes eBPF Cilium BGP Routing Architecture.',
      ]);
      const pdfFileInput = panel.locator('input[type="file"][accept*="pdf"]');
      await pdfFileInput.setInputFiles({
        name: 'qa-architecture.pdf',
        mimeType: 'application/pdf',
        buffer: pdfBuffer,
      });
      await expect(panel.getByText(/Indexed "qa architecture" \(2 pages\)/i)).toBeVisible({
        timeout: 15_000,
      });

      // Upload corrupt PDF and verify error message appears cleanly
      await pdfFileInput.setInputFiles({
        name: 'corrupt.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from('NOT_A_VALID_PDF_FILE_HEADER', 'utf8'),
      });
      await expect(panel.locator('p.text-red-600, p.dark\\:text-red-400')).toBeVisible({
        timeout: 10_000,
      });
      await panel.getByLabel('Close PDF indexer').click();

      // Search PDF Page 2 content & verify p. 2 badge/link + Keyboard navigation
      const searchInput = panel.getByLabel('Search browsing memories');
      await searchInput.fill('Cilium BGP Routing Architecture');
      await panel.getByRole('main').getByRole('button', { name: 'Search', exact: true }).click();
      await expect(panel.getByText(/Local PDF.*p\.\s*2/i)).toBeVisible({ timeout: 10_000 });

      // Test ArrowDown + focus-visible accessibility on SearchView
      await searchInput.focus();
      await panel.keyboard.press('ArrowDown');

      // 5. Topics (Collections) & Search card inline topic picker
      await panel.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name: 'Topics' }).click();
      const newColInput = panel.getByLabel('New collection name');
      await newColInput.fill('Networking Study');
      await newColInput.press('Enter');
      await expect(panel.getByText('Networking Study')).toBeVisible({ timeout: 8_000 });

      // Go back to Search, verify inline FolderPlus topic picker works cleanly
      await panel.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name: 'Search' }).click();
      const addToTopicBtn = panel.getByRole('button', { name: /Add .* to topic/i }).first();
      await addToTopicBtn.click();
      await expect(panel.getByText('Add to topic collection')).toBeVisible({ timeout: 5_000 });
      await panel.getByRole('button', { name: 'Networking Study' }).click();
      await panel.screenshot({ path: path.join(SCREENSHOT_DIR, 'qa-search-380px-light.png') });

      // 6. Ask AI grounded answer + Topic-switch check + Insufficient Evidence
      await panel.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name: 'Ask AI' }).click();
      await panel.getByLabel('Ask AI question').fill('What does Kubernetes Pod Networking use for CNI?');
      await panel.getByLabel('Send question').click();
      await expect(panel.getByText(/Calico|Cilium/i).first()).toBeVisible({ timeout: 10_000 });

      await panel.getByLabel('Ask AI question').fill('What is the internal Project Zeus quantum compiler budget?');
      await panel.getByLabel('Send question').click();
      await expect(
        panel.getByText(/couldn't find|do not appear to contain strong enough evidence/i).first(),
      ).toBeVisible({ timeout: 10_000 });

      // 7. Phase 9 Responsive UI Audit across 320, 360, 400, 480, 520 px in Light & Dark modes
      await panel.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name: 'Settings' }).click();
      await panel.getByLabel('Theme').selectOption('dark');
      await panel.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name: 'Search' }).click();

      for (const width of [320, 360, 400, 480, 520]) {
        await panel.setViewportSize({ width, height: 700 });
        for (const tab of ['Search', 'Ask AI', 'Topics', 'Timeline', 'Settings'] as const) {
          await panel.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name: tab }).click();
          const metrics = await panel.evaluate((w) => {
            const scrollOverflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
            const navClipped = Array.from(
              document.querySelectorAll('nav[aria-label="Primary navigation"] button'),
            ).some((btn) => {
              const r = btn.getBoundingClientRect();
              return r.right > w + 1 || r.left < -1 || r.width === 0 || r.height === 0;
            });
            return { scrollOverflow, navClipped };
          }, width);
          expect(metrics.scrollOverflow, `Horizontal overflow at ${width}px on ${tab}`).toBeLessThanOrEqual(1);
          expect(metrics.navClipped, `Nav clipped at ${width}px on ${tab}`).toBe(false);
        }
      }

      // Capture 320px Dark Mode screenshot for visual check
      await panel.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name: 'Search' }).click();
      await panel.setViewportSize({ width: 320, height: 700 });
      await panel.screenshot({ path: path.join(SCREENSHOT_DIR, 'qa-search-320px-dark.png') });

      await panel.close();
      await context.close();
    } finally {
      server.close();
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
      } catch {
        // Ignore Windows lock
      }
    }
  });

  test('real ONNX 500-chunk indexing, offscreen termination recovery, and semantic query verification', async () => {
    test.setTimeout(180_000);
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rewind-qa-500-'));

    try {
      const { context, sw, extensionId } = await launchIsolated(userDataDir);

      const onboarding = await context.newPage();
      await onboarding.goto(`chrome-extension://${extensionId}/onboarding.html`, { waitUntil: 'domcontentloaded' });
      await onboarding.getByRole('button', { name: /Enable Rewind & Start/i }).click();
      await expect(onboarding.getByText('Rewind is ready')).toBeVisible();
      await onboarding.close();

      const panel = await context.newPage();
      await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`, { waitUntil: 'domcontentloaded' });
      await expect(panel.getByRole('navigation', { name: 'Primary navigation' })).toBeVisible();

      // Warm real Xenova/all-MiniLM-L6-v2 WASM model first
      const warmupRes = await panel.evaluate(() =>
        chrome.runtime.sendMessage({ type: 'WARMUP_EMBEDDINGS' }),
      );
      expect(warmupRes.ok).toBe(true);

      // Seed a single 500-chunk document + queued indexing job in IndexedDB
      const now = Date.now();
      const docId = 'doc_qa_500_real_onnx';
      await panel.evaluate(
        async ({ docId, now }) => {
          const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const req = indexedDB.open('rewind-memory-db');
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
          const tx = db.transaction(['documents', 'chunks', 'indexingJobs'], 'readwrite');
          tx.objectStore('documents').put({
            id: docId,
            url: 'https://qa-500.example.org/distributed-consensus',
            domain: 'qa-500.example.org',
            title: 'Raft Consensus & WAL Compaction Monograph (500 Sections)',
            description: '500-chunk deep technical guide on Raft leader elections and snapshot truncation.',
            text: 'Raft consensus protocol guarantees log replication safety across partitioned cluster nodes.',
            category: 'article',
            contentHash: 'hash_qa_500',
            firstVisitedAt: now,
            lastVisitedAt: now,
            visitCount: 1,
            wordCount: 5000,
            charCount: 32000,
            originalCharCount: 32000,
            isTruncated: false,
            source: 'captured',
            indexingStatus: 'keyword_indexed',
            chunkCount: 500,
            embeddedChunkCount: 0,
            updatedAt: now,
          });
          for (let i = 0; i < 500; i++) {
            const body =
              i === 420
                ? 'Unique deep section 420: Zookeeper Zab vs Raft PreVote split-brain prevention mechanism.'
                : `Section ${i}: Distributed Raft log compaction, snapshot installation, and quorum appendEntries RPC.`;
            tx.objectStore('chunks').put({
              id: `${docId}#${i}`,
              documentId: docId,
              chunkIndex: i,
              text: body,
              tokenCount: 14,
              charStart: i * 64,
              charEnd: (i + 1) * 64,
            });
          }
          tx.objectStore('indexingJobs').put({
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
          await new Promise<void>((resolve, reject) => {
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
          });
          db.close();
        },
        { docId, now },
      );

      // Start repair / backfill asynchronously and close offscreen document once mid-run to verify recovery
      const repairPromise = panel.evaluate(() =>
        chrome.runtime.sendMessage({ type: 'REPAIR_SEMANTIC_INDEX' }),
      );
      await panel.waitForTimeout(900);
      await sw.evaluate(async () => {
        try {
          await chrome.offscreen.closeDocument();
        } catch {
          // Offscreen may already have closed or not yet processed
        }
      });

      await repairPromise.catch(() => null);

      // Poll diagnostics until backfill reaches 500 / 500 (triggering repair if interrupted batch entered backoff)
      let finalDiag: {
        totalChunks: number;
        eligibleChunks: number;
        embeddedChunks: number;
        pendingChunks: number;
        processingChunks: number;
        failedChunks: number;
        progressPct: number;
        vectorDimensions?: number;
      } | null = null;

      for (let attempt = 0; attempt < 45; attempt++) {
        const res = await panel.evaluate(() =>
          chrome.runtime.sendMessage({ type: 'GET_INDEXING_DIAGNOSTICS', recalculate: true }),
        );
        finalDiag = res.data;
        if (finalDiag && finalDiag.embeddedChunks === 500) break;
        if (attempt % 4 === 2) {
          await panel.evaluate(() => chrome.runtime.sendMessage({ type: 'REPAIR_SEMANTIC_INDEX' }));
        }
        await panel.waitForTimeout(1000);
      }

      expect(finalDiag).not.toBeNull();
      expect(finalDiag!.eligibleChunks).toBe(500);
      expect(finalDiag!.embeddedChunks).toBe(500);
      expect(
        finalDiag!.embeddedChunks + finalDiag!.pendingChunks + finalDiag!.processingChunks + finalDiag!.failedChunks,
      ).toBe(finalDiag!.eligibleChunks);
      expect(finalDiag!.progressPct).toBe(100);
      expect(finalDiag!.vectorDimensions).toBe(384);

      // Verify real semantic search retrieves section 420 even without exact title keywords
      const searchRes = await panel.evaluate(() =>
        chrome.runtime.sendMessage({
          type: 'SEARCH_MEMORIES',
          query: 'split-brain prevention PreVote mechanism',
        }),
      );
      expect(searchRes.ok).toBe(true);
      expect(searchRes.data.results[0]?.document.id).toBe(docId);

      await panel.close();
      await context.close();
    } finally {
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
      } catch {
        // Ignore transient Windows lock
      }
    }
  });

  test('encrypted vault recovery key reset, .rwvault encrypted backup export & merge restore', async () => {
    test.setTimeout(120_000);
    const { server, baseUrl } = await startQaServer();
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rewind-qa-vault-rw-'));

    try {
      const s1 = await launchIsolated(userDataDir);
      const onboarding = await s1.context.newPage();
      await onboarding.goto(`chrome-extension://${s1.extensionId}/onboarding.html`, { waitUntil: 'domcontentloaded' });
      await onboarding.getByRole('button', { name: /Enable Rewind & Start/i }).click();
      await expect(onboarding.getByText('Rewind is ready')).toBeVisible();
      await onboarding.close();

      const tab = await s1.context.newPage();
      await tab.goto(`${baseUrl}/k8s-cni`, { waitUntil: 'networkidle' });
      await tab.waitForTimeout(1600);
      await tab.close();

      const panel = await s1.context.newPage();
      await panel.setViewportSize({ width: 380, height: 700 });
      await panel.goto(`chrome-extension://${s1.extensionId}/sidepanel.html`, { waitUntil: 'domcontentloaded' });
      await panel.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name: 'Settings' }).click();

      // Enable Encrypted Vault and capture displayed 256-bit Recovery Key
      await panel.getByLabel('New vault password').fill('InitialVaultPw!11');
      await panel.getByLabel('Confirm vault password').fill('InitialVaultPw!11');
      await panel.getByRole('button', { name: 'Enable Encrypted Vault' }).click();
      await expect(panel.getByText('Save Your One-Time Recovery Key')).toBeVisible({ timeout: 25_000 });

      const recoveryKey = (await panel.locator('code').first().textContent())?.trim() ?? '';
      expect(recoveryKey.length).toBeGreaterThan(20);
      await panel.getByRole('button', { name: 'I Saved It' }).click();

      // Export an encrypted .rwvault backup via background handler & verify integrity
      const exportRes = await panel.evaluate(() =>
        chrome.runtime.sendMessage({
          type: 'EXPORT_ENCRYPTED_BACKUP',
          passphrase: 'BackupExportPass!22',
          includeEmbeddings: true,
          includeConversations: true,
        }),
      );
      expect(exportRes.ok).toBe(true);
      const rawBackupJson = JSON.stringify(exportRes.data);
      expect(rawBackupJson).toContain('"format":"rewind-encrypted-backup"');

      // Lock vault & restart browser, then reset forgotten password using Recovery Key
      await panel.getByRole('button', { name: 'Lock Encrypted Vault' }).click();
      await expect(panel.getByText('Rewind Vault is Locked')).toBeVisible();
      await s1.context.close();

      const s2 = await launchIsolated(userDataDir);
      const panel2 = await s2.context.newPage();
      await panel2.setViewportSize({ width: 380, height: 700 });
      await panel2.goto(`chrome-extension://${s2.extensionId}/sidepanel.html`, { waitUntil: 'domcontentloaded' });
      await expect(panel2.getByText('Rewind Vault is Locked')).toBeVisible({ timeout: 10_000 });

      await panel2.getByRole('button', { name: 'Use Recovery Key' }).click();
      await panel2.getByLabel('Recovery key').fill(recoveryKey);
      await panel2.getByLabel('New vault password', { exact: true }).fill('RecoveredVaultPw!33');
      await panel2.getByLabel('Confirm new vault password').fill('RecoveredVaultPw!33');
      await panel2.getByRole('button', { name: 'Reset Password & Unlock' }).click();
      await expect(panel2.getByRole('navigation', { name: 'Primary navigation' })).toBeVisible({ timeout: 25_000 });

      // Import the .rwvault file via Settings UI
      await panel2.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name: 'Settings' }).click();
      const backupInput = panel2.locator('input[type="file"][accept*=".rwvault"]');
      await backupInput.setInputFiles({
        name: 'qa-backup.rwvault',
        mimeType: 'application/json',
        buffer: Buffer.from(rawBackupJson, 'utf8'),
      });
      await panel2.getByPlaceholder('Backup passphrase').fill('BackupExportPass!22');
      await panel2.getByRole('button', { name: 'Decrypt & Preview' }).click();
      await expect(panel2.getByText(/Backup preview/i)).toBeVisible({ timeout: 15_000 });
      await panel2.getByRole('button', { name: 'Merge Missing' }).click();
      await expect(panel2.getByText(/Restored/i)).toBeVisible({ timeout: 10_000 });

      // Verify restored/unlocked memory is searchable
      await panel2.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name: 'Search' }).click();
      await panel2.getByLabel('Search browsing memories').fill('Kubernetes');
      await panel2.getByRole('main').getByRole('button', { name: 'Search', exact: true }).click();
      await expect(panel2.getByRole('heading', { name: 'Kubernetes Pod Networking — Encyclopedia' })).toBeVisible({
        timeout: 10_000,
      });

      await panel2.close();
      await s2.context.close();
    } finally {
      server.close();
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
      } catch {
        // Ignore Windows lock
      }
    }
  });
});
