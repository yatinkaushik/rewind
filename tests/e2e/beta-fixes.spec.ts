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

function startBetaFixturesServer(): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url ?? '/').split('?')[0];
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });

      if (reqPath === '/large-encyclopedia') {
        const sections = Array.from({ length: 440 }, (_, i) => {
          return `<section><h2>Note ${i + 1}</h2>
            <p>Sea vent ${i + 1} at zone ${i + 10}: warm water, crabs, worms, rock, silt, sand, kelp, reef, fish, tide, wave, salt, mist, and life sit far off the sun path in dark bays.</p>
          </section>`;
        }).join('\n');
        res.end(`<!doctype html><html><head><title>Deep Ocean Hydrothermal Ecology</title></head><body>
          <main><article><h1>Deep Ocean Hydrothermal Ecology</h1>${sections}</article></main>
        </body></html>`);
        return;
      }

      if (reqPath === '/job-escaped-markup') {
        res.end(`<!doctype html><html><head>
          <title>Distributed Systems Intern &amp;lt;Summer&amp;gt;</title>
          <meta name="description" content="&lt;p&gt;Build consensus engines and storage WAL modules.&lt;/p&gt;" />
          <script type="application/ld+json">
            {
              "@type": "JobPosting",
              "title": "Distributed Systems Intern",
              "description": "&amp;lt;p&amp;gt;Join the storage engine group.&amp;lt;/p&amp;gt;&amp;lt;ul&amp;gt;&amp;lt;li&amp;gt;Stipend: INR 55,000 monthly&amp;lt;/li&amp;gt;&amp;lt;li&amp;gt;Work on Raft logs &amp;amp; NVMe compaction&amp;lt;/li&amp;gt;&amp;lt;/ul&amp;gt;"
            }
          </script>
        </head><body><main><h1>Distributed Systems Intern</h1><p>Apply online before Friday.</p></main></body></html>`);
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

test.describe('v0.7.1 Beta Bug Fix E2E Suite', () => {
  test.setTimeout(240_000);

  test('verifies RW-001 (>64-chunk batched indexing + Repair), RW-004 status sync, RW-005 entity cleanup, RW-006 320-520px layouts, and RW-003 domain delete', async () => {
    const { server, baseUrl } = await startBetaFixturesServer();
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rewind-beta-e2e-'));

    try {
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

      const onb = await context.newPage();
      await onb.goto(`chrome-extension://${extensionId}/onboarding.html`, {
        waitUntil: 'domcontentloaded',
      });
      await onb.getByRole('button', { name: /Enable Rewind & Start/i }).click();
      await expect(onb.getByText('Rewind is ready')).toBeVisible();
      await onb.close();

      const sidePanel = await context.newPage();
      await sidePanel.goto(`chrome-extension://${extensionId}/sidepanel.html`, {
        waitUntil: 'domcontentloaded',
      });

      // RW-004: Warm up model in Settings, then switch to Search & fresh panel to ensure synced Ready status
      await sidePanel.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name: 'Settings' }).click();
      await sidePanel.getByRole('button', { name: 'Warm Up Model' }).click();
      await expect(sidePanel.getByText(/ready \(/i)).toBeVisible({ timeout: 180_000 });

      await sidePanel.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name: 'Search' }).click();
      await expect(sidePanel.getByText(/Semantic AI Ready/i)).toBeVisible({ timeout: 15_000 });
      await expect(sidePanel.getByRole('button', { name: 'Enable AI' })).toHaveCount(0);

      // Fresh panel instance should also query live offscreen status & sync immediately
      const secondPanel = await context.newPage();
      await secondPanel.goto(`chrome-extension://${extensionId}/sidepanel.html`, {
        waitUntil: 'domcontentloaded',
      });
      await expect(secondPanel.getByText(/Semantic AI Ready/i)).toBeVisible({ timeout: 15_000 });
      await expect(secondPanel.getByRole('button', { name: 'Enable AI' })).toHaveCount(0);
      await secondPanel.close();

      // RW-001 + RW-005: Capture >64-chunk encyclopedia article + HTML-encoded JobPosting page
      const browserTab = await context.newPage();
      await browserTab.goto(`${baseUrl}/large-encyclopedia`, { waitUntil: 'networkidle' });
      await browserTab.waitForTimeout(1900);
      await browserTab.goto(`${baseUrl}/job-escaped-markup`, { waitUntil: 'networkidle' });
      await browserTab.waitForTimeout(1900);
      await browserTab.close();

      // Poll IndexedDB until >64 chunks from the large page and job page are 100% embedded
      await expect
        .poll(
          async () => {
            return sidePanel.evaluate(async () => {
              return new Promise<{
                docs: number;
                chunks: number;
                embeddings: number;
                fullyIndexed: number;
              }>((resolve) => {
                const req = indexedDB.open('rewind-memory-db');
                req.onsuccess = () => {
                  const db = req.result;
                  const tx = db.transaction(['documents', 'chunks', 'embeddings'], 'readonly');
                  const dReq = tx.objectStore('documents').getAll();
                  const cReq = tx.objectStore('chunks').getAll();
                  const eReq = tx.objectStore('embeddings').getAll();
                  tx.oncomplete = () => {
                    const docs = dReq.result as Array<{ indexingStatus: string }>;
                    const out = {
                      docs: docs.length,
                      chunks: cReq.result.length,
                      embeddings: eReq.result.length,
                      fullyIndexed: docs.filter((d) => d.indexingStatus === 'fully_indexed').length,
                    };
                    db.close();
                    resolve(out);
                  };
                };
              });
            });
          },
          { timeout: 90_000 },
        )
        .toMatchObject({
          docs: 2,
          fullyIndexed: 2,
        });

      const countsAfterCapture = await sidePanel.evaluate(async () => {
        return new Promise<{ chunks: number; embeddings: number }>((resolve) => {
          const req = indexedDB.open('rewind-memory-db');
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction(['chunks', 'embeddings'], 'readonly');
            const cReq = tx.objectStore('chunks').getAll();
            const eReq = tx.objectStore('embeddings').getAll();
            tx.oncomplete = () => {
              const out = { chunks: cReq.result.length, embeddings: eReq.result.length };
              db.close();
              resolve(out);
            };
          };
        });
      });
      expect(countsAfterCapture.chunks).toBeGreaterThan(64);
      expect(countsAfterCapture.embeddings).toBe(countsAfterCapture.chunks);

      // RW-001 Repair test: simulate stalled/failed job & deleted embeddings in IndexedDB, then click Repair Semantic Index
      await sidePanel.evaluate(async () => {
        await new Promise<void>((resolve) => {
          const req = indexedDB.open('rewind-memory-db');
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction(['documents', 'embeddings', 'indexingJobs'], 'readwrite');
            tx.objectStore('embeddings').clear();
            const jobsReq = tx.objectStore('indexingJobs').getAll();
            jobsReq.onsuccess = () => {
              for (const job of jobsReq.result as Array<{ id: string; status: string }>) {
                tx.objectStore('indexingJobs').put({
                  ...job,
                  status: 'failed',
                  attempts: 4,
                  lastError: 'Simulated v0.7.0 stalled job',
                  updatedAt: Date.now(),
                });
              }
            };
            const docsReq = tx.objectStore('documents').getAll();
            docsReq.onsuccess = () => {
              for (const doc of docsReq.result as Array<{ id: string }>) {
                tx.objectStore('documents').put({
                  ...doc,
                  embeddedChunkCount: 0,
                  indexingStatus: 'keyword_indexed',
                });
              }
            };
            tx.oncomplete = () => {
              db.close();
              resolve();
            };
          };
        });
      });

      await sidePanel.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name: 'Settings' }).click();
      await sidePanel.getByRole('button', { name: 'Repair Semantic Index' }).click();

      await expect
        .poll(
          async () => {
            const text = await sidePanel
              .getByText(/eligible \(100%\)/i)
              .textContent({ timeout: 500 })
              .catch(() => null);
            return Boolean(text);
          },
          { timeout: 90_000 },
        )
        .toBe(true);

      // RW-005: Search for the job posting and assert raw HTML entities are never shown
      await sidePanel.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name: 'Search' }).click();
      await sidePanel.getByLabel('Search browsing memories').fill('NVMe compaction Raft');
      await sidePanel.getByRole('main').getByRole('button', { name: 'Search', exact: true }).click();
      await expect(sidePanel.getByRole('heading', { name: /Distributed Systems Intern/i })).toBeVisible({
        timeout: 15_000,
      });
      const mainText = await sidePanel.getByRole('main').innerText();
      expect(mainText).toContain('NVMe compaction');
      expect(mainText).not.toContain('&lt;');
      expect(mainText).not.toContain('&gt;');

      // RW-006: Check layout integrity and zero horizontal overflow at 320, 360, 400, 480, 520 px
      for (const width of [320, 360, 400, 480, 520]) {
        await sidePanel.setViewportSize({ width, height: 720 });
        for (const tabName of ['Search', 'Ask AI', 'Topics', 'Timeline', 'Settings']) {
          await sidePanel.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name: tabName }).click();
          const metrics = await sidePanel.evaluate((w) => {
            const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
            const navBtns = Array.from(
              document.querySelectorAll('nav[aria-label="Primary navigation"] button'),
            );
            const clipped = navBtns.some((btn) => {
              const r = btn.getBoundingClientRect();
              return r.right > w + 1 || r.left < -1 || r.width === 0 || r.height === 0;
            });
            return { overflow, clipped };
          }, width);
          expect(metrics.overflow, `Overflow on ${tabName} @ ${width}px`).toBeLessThanOrEqual(1);
          expect(metrics.clipped, `Nav clipped on ${tabName} @ ${width}px`).toBe(false);
        }
      }

      // RW-003: Domain-level confirmed cleanup in Settings UI
      await sidePanel.getByLabel('Add blocked domain').fill('127.0.0.1');
      await sidePanel.getByRole('button', { name: 'Add', exact: true }).click();
      await expect(sidePanel.getByRole('button', { name: /Delete 2 Page\(s\)/i })).toBeVisible({
        timeout: 10_000,
      });
      await sidePanel.getByRole('button', { name: /Delete 2 Page\(s\)/i }).click();
      await expect(sidePanel.getByText(/Deleted 2 saved page\(s\)/i)).toBeVisible({ timeout: 10_000 });

      await context.close();
    } finally {
      server.close();
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
      } catch {}
    }
  });
});
