import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium, expect, test } from '@playwright/test';

const EXTENSION_PATH = path.resolve(process.cwd(), '.output', 'chrome-mv3');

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

function startSemanticFixtureServer(): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url ?? '/').split('?')[0];
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });

      if (reqPath === '/rental') {
        res.end(`<!doctype html><html><head><title>City Living Guide</title></head><body>
          <main><article><h1>City Living Guide</h1>
          <p>Affordable rental rooms within commuting distance of the office. Monthly lease options near metro stations with utilities included.</p>
          </article></main></body></html>`);
        return;
      }

      if (reqPath === '/storage') {
        res.end(`<!doctype html><html><head><title>Hypervisor Maintenance Notes</title></head><body>
          <main><article><h1>Hypervisor Maintenance Notes</h1>
          <p>Reclaim storage by compacting virtual hard disks using zero-block trimming and sparse image defragmentation tools.</p>
          </article></main></body></html>`);
        return;
      }

      if (reqPath === '/careers') {
        res.end(`<!doctype html><html><head><title>Campus Hiring 2026</title></head><body>
          <main><article><h1>Campus Hiring 2026</h1>
          <p>Entry-level software engineering recruitment program for university seniors and recent computer science alumni.</p>
          </article></main></body></html>`);
        return;
      }

      if (reqPath === '/offline-doc') {
        res.end(`<!doctype html><html><head><title>Garden Photosynthesis Basics</title></head><body>
          <main><article><h1>Garden Photosynthesis Basics</h1>
          <p>Green leaves convert sunlight, carbon dioxide, and water into glucose carbohydrates and oxygen inside chloroplasts.</p>
          </article></main></body></html>`);
        return;
      }

      res.end('<!doctype html><html><head><title>Home</title></head><body><p>Home</p></body></html>');
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

async function launchIsolated(userDataDir: string) {
  const context = await chromium.launchPersistentContext(userDataDir, {
    executablePath: resolveChromiumExecutable(),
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
  return { context, extensionId };
}

async function forceAllTargetsOffline(
  context: Awaited<ReturnType<typeof chromium.launchPersistentContext>>,
  anchorPage: Awaited<ReturnType<typeof context.newPage>>,
) {
  await context.setOffline(true);
  const cdp = await context.newCDPSession(anchorPage);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: true,
    latency: 0,
    downloadThroughput: 0,
    uploadThroughput: 0,
  });

  // Also apply offline emulation to service worker & offscreen targets via CDP Target domain
  const { targetInfos } = (await cdp.send('Target.getTargets')) as {
    targetInfos: Array<{ targetId: string; type: string; url: string }>;
  };
  const browserCdp = await context.browser()?.newBrowserCDPSession().catch(() => null);
  const client = browserCdp ?? cdp;

  const rawSend = client.send.bind(client) as (
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
  ) => Promise<Record<string, unknown>>;

  for (const t of targetInfos) {
    if (t.url.startsWith('chrome-extension://')) {
      try {
        const { sessionId } = (await rawSend('Target.attachToTarget', {
          targetId: t.targetId,
          flatten: true,
        })) as { sessionId: string };
        await rawSend('Network.enable', {}, sessionId);
        await rawSend(
          'Network.emulateNetworkConditions',
          { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 },
          sessionId,
        );
      } catch {
        // Target may restrict attach; page-level + auto-attach covers remaining targets
      }
    }
  }
}

test.describe('Phase 1 — Real Local AI Inference & Offline Verification', () => {
  test.setTimeout(240_000);

  test('model failure fallback when offline before caching, then full real model init, semantic search, restart & offline inference', async () => {
    const { server, baseUrl } = await startSemanticFixtureServer();
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rewind-real-ai-'));
    const externalRequests: string[] = [];

    try {
      // --- Part A: Model initialization failure fallback before model has ever been cached ---
      const coldOfflineDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rewind-cold-offline-'));
      try {
        const coldSession = await launchIsolated(coldOfflineDir);
        const onb = await coldSession.context.newPage();
        await onb.goto(`chrome-extension://${coldSession.extensionId}/onboarding.html`, {
          waitUntil: 'domcontentloaded',
        });
        await forceAllTargetsOffline(coldSession.context, onb);
        // Also verify unreachable model fallback cleanly via background/offscreen error path
        const initRes = await onb.evaluate(async () => {
          await chrome.runtime.sendMessage({
            type: 'UPDATE_SETTINGS',
            patch: { embeddingModel: 'Xenova/nonexistent-offline-model-check' },
          });
          return await chrome.runtime.sendMessage({ type: 'WARMUP_EMBEDDINGS' });
        });
        expect((initRes as { data?: { state?: string } }).data?.state).toBe('fallback_keyword');
        await coldSession.context.close();
      } finally {
        try {
          fs.rmSync(coldOfflineDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
        } catch {}
      }

      // --- Part B: Real Xenova/all-MiniLM-L6-v2 download, caching, indexing & low-overlap search ---
      const { context, extensionId } = await launchIsolated(userDataDir);

      // Monitor all network requests to ensure zero browsing content is ever sent externally
      context.on('request', (req) => {
        const url = req.url();
        if (!url.startsWith('http://127.0.0.1') && !url.startsWith('chrome-extension://')) {
          externalRequests.push(`${req.method()} ${url}`);
        }
      });

      const onbPage = await context.newPage();
      await onbPage.goto(`chrome-extension://${extensionId}/onboarding.html`, {
        waitUntil: 'domcontentloaded',
      });

      const initStart = Date.now();
      await onbPage.getByRole('button', { name: /Initialize Local Model Now/i }).click();
      await expect(onbPage.getByText(/Ready \(Xenova\/all-MiniLM-L6-v2/i)).toBeVisible({
        timeout: 180_000,
      });
      const initDurationMs = Date.now() - initStart;
      const statusText = await onbPage.locator('text=/Ready \\(Xenova/').textContent();

      await onbPage.getByRole('button', { name: /Enable Rewind & Start/i }).click();
      await expect(onbPage.getByText('Rewind is ready')).toBeVisible();
      await onbPage.close();

      // Capture 3 zero-keyword-overlap fixture pages
      const tab = await context.newPage();
      for (const route of ['/rental', '/storage', '/careers']) {
        await tab.goto(`${baseUrl}${route}`, { waitUntil: 'networkidle' });
        await tab.waitForTimeout(1900);
      }

      // Wait until all 3 documents become fully_indexed in IndexedDB (real 384-d embeddings stored)
      const sidePanel = await context.newPage();
      await sidePanel.goto(`chrome-extension://${extensionId}/sidepanel.html`, {
        waitUntil: 'domcontentloaded',
      });

      await expect
        .poll(
          async () => {
            return sidePanel.evaluate(async () => {
              return new Promise<{
                docs: number;
                fullyIndexed: number;
                embeddings: number;
                dimsOk: boolean;
                normalizedOk: boolean;
              }>((resolve) => {
                const req = indexedDB.open('rewind-memory-db');
                req.onsuccess = () => {
                  const db = req.result;
                  const tx = db.transaction(['documents', 'embeddings'], 'readonly');
                  const docsReq = tx.objectStore('documents').getAll();
                  const embReq = tx.objectStore('embeddings').getAll();
                  tx.oncomplete = () => {
                    const docs = docsReq.result as Array<{ indexingStatus: string }>;
                    const embs = embReq.result as Array<{
                      dimensions: number;
                      vectorFormat?: 'float32' | 'int8_q1';
                      qScale?: number;
                      vector: ArrayBuffer;
                    }>;
                    let dimsOk = embs.length > 0;
                    let normalizedOk = embs.length > 0;
                    for (const e of embReq.result as typeof embs) {
                      const arr =
                        e.vectorFormat === 'int8_q1'
                          ? Array.from(new Int8Array(e.vector)).map((v) => v * (e.qScale ?? 1 / 127))
                          : Array.from(new Float32Array(e.vector));
                      if (e.dimensions !== 384 || arr.length !== 384) dimsOk = false;
                      let sq = 0;
                      for (let i = 0; i < arr.length; i++) {
                        if (!Number.isFinite(arr[i]!)) normalizedOk = false;
                        sq += arr[i]! * arr[i]!;
                      }
                      const norm = Math.sqrt(sq);
                      if (Math.abs(norm - 1) > 0.02) normalizedOk = false;
                    }
                    resolve({
                      docs: docs.length,
                      fullyIndexed: docs.filter((d) => d.indexingStatus === 'fully_indexed').length,
                      embeddings: embs.length,
                      dimsOk,
                      normalizedOk,
                    });
                  };
                };
              });
            });
          },
          { timeout: 60_000 },
        )
        .toMatchObject({
          docs: 3,
          fullyIndexed: 3,
          dimsOk: true,
          normalizedOk: true,
        });

      // Execute low-keyword-overlap semantic searches through the actual Side Panel UI
      const queries = [
        { q: 'inexpensive accommodation close to work', expectedTitle: 'City Living Guide' },
        { q: 'recover unused disk capacity', expectedTitle: 'Hypervisor Maintenance Notes' },
        { q: 'employment opportunities for fresh graduates', expectedTitle: 'Campus Hiring 2026' },
      ];

      for (const item of queries) {
        await sidePanel.getByLabel('Search browsing memories').fill(item.q);
        await sidePanel.getByRole('main').getByRole('button', { name: 'Search', exact: true }).click();
        await expect(sidePanel.getByText('Hybrid (Semantic + BM25)')).toBeVisible({ timeout: 15_000 });
        await expect(sidePanel.getByRole('heading', { name: item.expectedTitle })).toBeVisible({
          timeout: 15_000,
        });
      }

      // Verify zero browsing page contents were sent to external domains
      for (const reqStr of externalRequests) {
        expect(reqStr).toMatch(/huggingface\.co|hf\.co/i);
        expect(reqStr).not.toContain('Affordable rental rooms');
        expect(reqStr).not.toContain('Hypervisor');
        expect(reqStr).not.toContain('Campus Hiring');
      }

      await context.close();

      // --- Part C: Browser Restart + Offline Inference Verification ---
      const offlineCtx = await launchIsolated(userDataDir);
      const offlinePanel = await offlineCtx.context.newPage();
      await offlinePanel.goto(`chrome-extension://${offlineCtx.extensionId}/sidepanel.html`, {
        waitUntil: 'domcontentloaded',
      });
      await forceAllTargetsOffline(offlineCtx.context, offlinePanel);

      // Verify model initializes from Cache API completely offline after browser restart
      const offlineWarmup = await offlinePanel.evaluate(async () => {
        return await chrome.runtime.sendMessage({ type: 'WARMUP_EMBEDDINGS' });
      });
      expect((offlineWarmup as { data?: { state?: string } }).data?.state).toBe('ready');

      // Re-apply offline emulation to newly spawned offscreen target as well
      await forceAllTargetsOffline(offlineCtx.context, offlinePanel);

      // Verify generating a fresh embedding offline & running semantic search offline after restart
      const offlineSearchCases = [
        { q: 'inexpensive accommodation close to work', expectedTitle: 'City Living Guide' },
        { q: 'recover unused disk capacity', expectedTitle: 'Hypervisor Maintenance Notes' },
        { q: 'employment opportunities for fresh graduates', expectedTitle: 'Campus Hiring 2026' },
      ];
      for (const item of offlineSearchCases) {
        await offlinePanel.getByLabel('Search browsing memories').fill(item.q);
        await offlinePanel.getByRole('main').getByRole('button', { name: 'Search', exact: true }).click();
        await expect(offlinePanel.getByText('Hybrid (Semantic + BM25)')).toBeVisible({
          timeout: 15_000,
        });
        await expect(offlinePanel.getByRole('heading', { name: item.expectedTitle })).toBeVisible({
          timeout: 15_000,
        });
      }

      console.log(
        JSON.stringify({
          realModelInitMs: initDurationMs,
          modelStatusText: statusText,
          externalRequestsCount: externalRequests.length,
          offlineVerified: true,
        }),
      );

      await offlineCtx.context.close();
    } finally {
      server.close();
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
      } catch {}
    }
  });
});
