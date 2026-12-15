import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium, expect, test } from '@playwright/test';

const EXTENSION_PATH = path.resolve(process.cwd(), '.output', 'chrome-mv3');

function startFixtureServer(): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url ?? '/').split('?')[0];
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });

      if (reqPath === '/article-k8s') {
        res.end(`<!doctype html><html><head><title>Kubernetes Networking Explained</title></head><body>
          <main><article><h1>Kubernetes Networking Explained</h1>
          <p>Kubernetes assigns unique IP addresses to every Pod via CNI plugins such as Calico and Cilium for cluster-wide routing.</p>
          </article></main></body></html>`);
        return;
      }

      if (reqPath === '/product-jacket') {
        res.end(`<!doctype html><html><head><title>Black Denim Jacket — Winter Store</title></head><body>
          <main><h1>Black Denim Jacket</h1>
          <p>Classic slim-fit black jacket priced at 1799 rupees (under 2000 rupees). Available in M and L.</p>
          </main></body></html>`);
        return;
      }

      if (reqPath === '/job-internship') {
        res.end(`<!doctype html><html><head><title>Backend Internship — 50000 Stipend</title></head><body>
          <main><h1>Backend Engineering Internship</h1>
          <p>We are hiring a backend engineering intern offering a 50000 rupee monthly stipend to build Python services.</p>
          </main></body></html>`);
        return;
      }

      if (reqPath === '/spa') {
        res.end(`<!doctype html><html><head><title>Tech Docs Home</title></head><body>
          <main id="app"><h1>Welcome to Tech Docs</h1><p>Landing page.</p></main>
          <script>
            setTimeout(() => {
              history.pushState({}, '', '/spa/docker-storage');
              document.title = 'Docker Storage Overlay2 Guide';
              document.getElementById('app').innerHTML = '<h1>Docker Storage Overlay2 Guide</h1><p>Use Docker volumes and the overlay2 storage driver for persistent container data.</p>';
            }, 200);
          </script>
          </body></html>`);
        return;
      }

      if (reqPath === '/login') {
        res.end(`<!doctype html><html><head><title>Sign In Portal</title></head><body>
          <form><input type="text" name="user" /><input type="password" name="pw" value="secret" /></form>
          <p>Confidential login screen content that must never be saved.</p></body></html>`);
        return;
      }

      if (reqPath === '/messages/inbox') {
        res.end(`<!doctype html><html><head><title>Private Direct Messages</title></head><body>
          <main><p>Private chat conversation between Alice and Bob that must never be captured.</p></main></body></html>`);
        return;
      }

      if (reqPath === '/paused-test') {
        res.end(`<!doctype html><html><head><title>Paused Mode Page</title></head><body>
          <main><p>Unique paused verification token XYZ_PAUSED_98765 that must not be recorded when paused.</p></main></body></html>`);
        return;
      }

      res.end(`<!doctype html><html><head><title>Fixture Home</title></head><body><p>Home</p></body></html>`);
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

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

async function launchWithIsolatedProfile(userDataDir: string) {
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
  if (!sw) {
    sw = await context.waitForEvent('serviceworker', { timeout: 15_000 });
  }
  const extensionId = new URL(sw.url()).host;
  return { context, extensionId };
}

test.describe('Rewind Chrome MV3 Extension E2E', () => {
  test('full lifecycle: consent gating, onboarding, capture, SPA, exclusions, search, pause, delete, restart recovery', async () => {
    expect(fs.existsSync(path.join(EXTENSION_PATH, 'manifest.json'))).toBe(true);

    const { server, baseUrl } = await startFixtureServer();
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rewind-e2e-profile-'));

    try {
      // --- Session 1 ---
      const session1 = await launchWithIsolatedProfile(userDataDir);
      const { context, extensionId } = session1;

      // 1. Before onboarding: visiting a page must NOT capture anything
      const browsePage = await context.newPage();
      await browsePage.goto(`${baseUrl}/article-k8s`, { waitUntil: 'networkidle' });
      await browsePage.waitForTimeout(2000);

      const sidePanel = await context.newPage();
      await sidePanel.goto(`chrome-extension://${extensionId}/sidepanel.html`, {
        waitUntil: 'domcontentloaded',
      });
      await expect(sidePanel.getByText('Welcome to Rewind')).toBeVisible();

      // 2. Complete onboarding in dedicated onboarding page
      const onboardingPage = await context.newPage();
      await onboardingPage.goto(`chrome-extension://${extensionId}/onboarding.html`, {
        waitUntil: 'domcontentloaded',
      });
      await onboardingPage.getByRole('button', { name: /Enable Rewind & Start/i }).click();
      await expect(onboardingPage.getByText('Rewind is ready')).toBeVisible();
      await onboardingPage.close();

      // Reload side panel now that onboarding is completed
      await sidePanel.reload({ waitUntil: 'domcontentloaded' });
      const primaryNav = sidePanel.getByRole('navigation', { name: 'Primary navigation' });
      await expect(primaryNav.getByRole('button', { name: 'Search' })).toBeVisible();

      // Verify pre-onboarding page was not captured
      await sidePanel.getByRole('button', { name: 'Timeline' }).click();
      await expect(sidePanel.getByText('No memories recorded yet')).toBeVisible();

      // 3. Visit eligible pages + SPA + sensitive excluded pages
      await browsePage.goto(`${baseUrl}/article-k8s`, { waitUntil: 'networkidle' });
      await browsePage.waitForTimeout(1900);

      await browsePage.goto(`${baseUrl}/product-jacket`, { waitUntil: 'networkidle' });
      await browsePage.waitForTimeout(1900);

      await browsePage.goto(`${baseUrl}/job-internship`, { waitUntil: 'networkidle' });
      await browsePage.waitForTimeout(1900);

      await browsePage.goto(`${baseUrl}/spa`, { waitUntil: 'networkidle' });
      await browsePage.waitForTimeout(2300);

      // Excluded pages
      await browsePage.goto(`${baseUrl}/login`, { waitUntil: 'networkidle' });
      await browsePage.waitForTimeout(1800);

      await browsePage.goto(`${baseUrl}/messages/inbox`, { waitUntil: 'networkidle' });
      await browsePage.waitForTimeout(1800);

      // 4. Verify Timeline contains captured pages and excludes sensitive ones
      await sidePanel.getByLabel(/Refresh timeline/i).click();
      await expect(sidePanel.getByText('Kubernetes Networking Explained')).toBeVisible({ timeout: 10_000 });
      await expect(sidePanel.getByText('Black Denim Jacket — Winter Store')).toBeVisible();
      await expect(sidePanel.getByText('Backend Internship — 50000 Stipend')).toBeVisible();
      await expect(sidePanel.getByText('Docker Storage Overlay2 Guide')).toBeVisible();
      await expect(sidePanel.getByText('Sign In Portal')).toHaveCount(0);
      await expect(sidePanel.getByText('Private Direct Messages')).toHaveCount(0);

      // 5. Test Search in Side Panel
      await primaryNav.getByRole('button', { name: 'Search' }).click();
      const searchInput = sidePanel.getByLabel('Search browsing memories');
      await searchInput.fill('black jacket under 2000 rupees');
      await sidePanel.getByRole('main').getByRole('button', { name: 'Search', exact: true }).click();
      await expect(
        sidePanel.getByRole('heading', { name: 'Black Denim Jacket — Winter Store' }),
      ).toBeVisible({ timeout: 10_000 });

      // 6. Test Ask AI (local extractive mode)
      await sidePanel.getByRole('button', { name: 'Ask AI' }).click();
      await sidePanel.getByLabel('Ask AI question').fill('What internship stipend did I see?');
      await sidePanel.getByLabel('Send question').click();
      await expect(sidePanel.getByText(/Based on 1 matching page/i)).toBeVisible({ timeout: 10_000 });
      await expect(sidePanel.getByRole('button', { name: /\[1\] Backend Internship/i })).toBeVisible();

      // 7. Test Pause & Resume recording
      await sidePanel.getByRole('button', { name: 'Recording' }).click();
      await expect(sidePanel.getByRole('button', { name: 'Paused' })).toBeVisible();

      await browsePage.goto(`${baseUrl}/paused-test`, { waitUntil: 'networkidle' });
      await browsePage.waitForTimeout(1900);

      await sidePanel.getByRole('button', { name: 'Timeline' }).click();
      await sidePanel.getByLabel(/Refresh timeline/i).click();
      await expect(sidePanel.getByText('Paused Mode Page')).toHaveCount(0);

      // Resume recording & verify settings persistence
      await sidePanel.getByRole('button', { name: 'Paused' }).click();
      await expect(sidePanel.getByRole('button', { name: 'Recording' })).toBeVisible();

      // 8. Test Memory Deletion
      await sidePanel.getByLabel('Delete Black Denim Jacket — Winter Store').click();
      await expect(sidePanel.getByText('Black Denim Jacket — Winter Store')).toHaveCount(0);

      await context.close();

      // --- Session 2: Verify persistence across browser restart ---
      const session2 = await launchWithIsolatedProfile(userDataDir);
      const sidePanel2 = await session2.context.newPage();
      await sidePanel2.goto(`chrome-extension://${session2.extensionId}/sidepanel.html`, {
        waitUntil: 'domcontentloaded',
      });

      await expect(sidePanel2.getByRole('button', { name: 'Recording' })).toBeVisible({ timeout: 10_000 });
      await sidePanel2.getByRole('button', { name: 'Timeline' }).click();
      await expect(sidePanel2.getByText('Kubernetes Networking Explained')).toBeVisible({ timeout: 10_000 });
      await expect(sidePanel2.getByText('Black Denim Jacket — Winter Store')).toHaveCount(0);

      await session2.context.close();
    } finally {
      server.close();
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
      } catch {
        // Ignore transient Windows file lock on Chromium temp profile cleanup
      }
    }
  });

  test('encrypted vault E2E: enable vault in settings, lock hides UI & pauses capture, restart stays locked, unlock restores search', async () => {
    const { server, baseUrl } = await startFixtureServer();
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rewind-e2e-vault-'));

    try {
      const s1 = await launchWithIsolatedProfile(userDataDir);
      const onboarding = await s1.context.newPage();
      await onboarding.goto(`chrome-extension://${s1.extensionId}/onboarding.html`, {
        waitUntil: 'domcontentloaded',
      });
      await onboarding.getByRole('button', { name: /Enable Rewind & Start/i }).click();
      await expect(onboarding.getByText('Rewind is ready')).toBeVisible();
      await onboarding.close();

      // Capture page before enabling vault
      const tab1 = await s1.context.newPage();
      await tab1.goto(`${baseUrl}/article-k8s`, { waitUntil: 'networkidle' });
      await tab1.waitForTimeout(1900);

      const panel = await s1.context.newPage();
      await panel.goto(`chrome-extension://${s1.extensionId}/sidepanel.html`, {
        waitUntil: 'domcontentloaded',
      });

      // Enable Encrypted Vault in Settings UI
      await panel.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name: 'Settings' }).click();
      await panel.getByLabel('New vault password').fill('E2EVaultPass!99');
      await panel.getByLabel('Confirm vault password').fill('E2EVaultPass!99');
      await panel.getByRole('button', { name: 'Enable Encrypted Vault' }).click();

      await expect(panel.getByText('Save Your One-Time Recovery Key')).toBeVisible({ timeout: 25_000 });
      await panel.getByRole('button', { name: 'I Saved It' }).click();

      // Manual Lock via header button
      await panel.getByRole('button', { name: 'Lock Encrypted Vault' }).click();
      await expect(panel.getByText('Rewind Vault is Locked')).toBeVisible();

      // Capture must pause while locked
      await tab1.goto(`${baseUrl}/paused-test`, { waitUntil: 'networkidle' });
      await tab1.waitForTimeout(1800);

      await s1.context.close();

      // Browser restart MUST remain locked
      const s2 = await launchWithIsolatedProfile(userDataDir);
      const panel2 = await s2.context.newPage();
      await panel2.goto(`chrome-extension://${s2.extensionId}/sidepanel.html`, {
        waitUntil: 'domcontentloaded',
      });
      await expect(panel2.getByText('Rewind Vault is Locked')).toBeVisible({ timeout: 10_000 });

      // Wrong password fails cleanly; right password unlocks
      await panel2.getByLabel('Vault password').fill('WrongPass123');
      await panel2.getByRole('button', { name: 'Unlock Vault' }).click();
      await expect(panel2.getByRole('alert')).toBeVisible({ timeout: 10_000 });

      await panel2.getByLabel('Vault password').fill('E2EVaultPass!99');
      await panel2.getByRole('button', { name: 'Unlock Vault' }).click();
      await expect(
        panel2.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name: 'Search' }),
      ).toBeVisible({ timeout: 15_000 });

      // Search finds previously encrypted Kubernetes article, excludes locked-time visit
      await panel2.getByLabel('Search browsing memories').fill('Kubernetes');
      await panel2.getByRole('main').getByRole('button', { name: 'Search', exact: true }).click();
      await expect(
        panel2.getByRole('heading', { name: 'Kubernetes Networking Explained' }),
      ).toBeVisible({ timeout: 10_000 });

      await panel2.getByRole('button', { name: 'Timeline' }).click();
      await expect(panel2.getByText('Paused Mode Page')).toHaveCount(0);

      await s2.context.close();
    } finally {
      server.close();
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
      } catch {
        // Ignore transient Windows lock
      }
    }
  });
});
