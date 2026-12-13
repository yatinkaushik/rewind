import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const EXTENSION_PATH = path.resolve(process.cwd(), '.output', 'chrome-mv3');
const SCREENSHOTS_DIR = path.resolve(process.cwd(), 'docs', 'screenshots');
fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });

function resolvePlaywrightChromium() {
  const pwDir = path.join(process.env.LOCALAPPDATA, 'ms-playwright');
  const dirs = fs.readdirSync(pwDir).filter((d) => d.startsWith('chromium-') && !d.includes('headless'));
  dirs.sort().reverse();
  return path.join(pwDir, dirs[0], 'chrome-win64', 'chrome.exe');
}

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const p = (req.url ?? '/').split('?')[0];
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      if (p === '/k8s') {
        res.end(`<!doctype html><html><head><title>Kubernetes Cluster Networking Guide</title></head><body>
          <main><article><h1>Kubernetes Cluster Networking Guide</h1>
          <p>Kubernetes assigns unique Pod IPs via Calico and Cilium CNI plugins across worker nodes.</p>
          </article></main></body></html>`);
        return;
      }
      if (p === '/jacket') {
        res.end(`<!doctype html><html><head><title>Urban Classic Black Denim Jacket — 1799 INR</title></head><body>
          <main><h1>Urban Classic Black Denim Jacket</h1>
          <p>Slim-fit black cotton denim jacket priced at 1799 rupees (under 2000 rupees) in sizes M and L.</p>
          </main></body></html>`);
        return;
      }
      if (p === '/login') {
        res.end(`<!doctype html><html><head><title>Sign In</title></head><body>
          <form><input type="password" name="pw" /></form><p>Secret login page.</p></body></html>`);
        return;
      }
      res.end('<html><head><title>Home</title></head><body><p>Home</p></body></html>');
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function verifyBrowser(name, exePath, baseUrl, captureScreenshots = false) {
  if (!fs.existsSync(exePath)) {
    return { browser: name, status: 'not_installed' };
  }

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), `rewind-xb-${name}-`));
  try {
    const ctx = await chromium.launchPersistentContext(userDataDir, {
      executablePath: exePath,
      headless: false,
      args: [
        '--headless=new',
        `--disable-extensions-except=${EXTENSION_PATH}`,
        `--load-extension=${EXTENSION_PATH}`,
        '--no-sandbox',
      ],
    });

    let sw = ctx.serviceWorkers()[0];
    if (!sw) {
      sw = await ctx.waitForEvent('serviceworker', { timeout: 10_000 });
    }
    const extId = new URL(sw.url()).host;

    // 1. Onboarding
    const onb = await ctx.newPage();
    await onb.setViewportSize({ width: 960, height: 820 });
    await onb.goto(`chrome-extension://${extId}/onboarding.html`, { waitUntil: 'domcontentloaded' });
    if (captureScreenshots) {
      await onb.screenshot({ path: path.join(SCREENSHOTS_DIR, 'onboarding.png'), fullPage: false });
    }
    await onb.getByRole('button', { name: /Enable Rewind & Start/i }).click();
    await onb.getByText('Rewind is ready').waitFor({ timeout: 8000 });
    await onb.close();

    // 2. Capture eligible pages & excluded login page
    const tab = await ctx.newPage();
    await tab.goto(`${baseUrl}/k8s`, { waitUntil: 'networkidle' });
    await tab.waitForTimeout(1800);
    await tab.goto(`${baseUrl}/jacket`, { waitUntil: 'networkidle' });
    await tab.waitForTimeout(1800);
    await tab.goto(`${baseUrl}/login`, { waitUntil: 'networkidle' });
    await tab.waitForTimeout(1600);

    // 3. Side panel search, UI width checks, and built-in AI detection
    const sp = await ctx.newPage();
    await sp.setViewportSize({ width: 400, height: 720 });
    await sp.goto(`chrome-extension://${extId}/sidepanel.html`, { waitUntil: 'domcontentloaded' });

    const caps = await sp.evaluate(async () => {
      let builtInAiStatus = 'absent';
      try {
        const LM = globalThis.LanguageModel;
        if (LM?.availability) {
          builtInAiStatus = await LM.availability();
        }
      } catch (e) {
        builtInAiStatus = 'error:' + (e?.message ?? 'unknown');
      }
      return {
        ua: navigator.userAgent,
        hasSidePanel: Boolean(chrome.sidePanel),
        hasOffscreen: Boolean(chrome.offscreen),
        builtInAiStatus,
      };
    });

    // Verify search works
    await sp.getByLabel('Search browsing memories').fill('black jacket under 2000');
    await sp.getByRole('main').getByRole('button', { name: 'Search', exact: true }).click();
    await sp.getByRole('heading', { name: /Urban Classic Black Denim Jacket/i }).waitFor({ timeout: 10_000 });

    // Check responsive horizontal overflow across 320, 360, 400, 500 px
    const overflowResults = {};
    if (captureScreenshots) {
      for (const width of [320, 360, 400, 500]) {
        await sp.setViewportSize({ width, height: 720 });
        await sp.waitForTimeout(150);
        overflowResults[width] = await sp.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        );
      }
      await sp.setViewportSize({ width: 380, height: 720 });
      await sp.screenshot({ path: path.join(SCREENSHOTS_DIR, 'sidepanel-search-light.png') });

      // Ask AI screenshot
      await sp.getByRole('button', { name: 'Ask AI' }).click();
      await sp.waitForTimeout(150);
      await sp.getByLabel('Ask AI question').fill('What jacket did I view under 2000?');
      await sp.getByLabel('Send question').click();
      await sp.getByText(/Based on 1 matching page/i).waitFor({ timeout: 10_000 });
      await sp.screenshot({ path: path.join(SCREENSHOTS_DIR, 'sidepanel-ask-ai.png') });

      // Topics (Collections) screenshot
      await sp.getByRole('button', { name: 'Topics' }).click();
      await sp.getByLabel('New collection name').fill('Shopping & Jacket');
      await sp.getByRole('button', { name: 'Add', exact: true }).click();
      await sp.getByText('Shopping & Jacket').waitFor({ timeout: 5000 });
      await sp.screenshot({ path: path.join(SCREENSHOTS_DIR, 'sidepanel-collections.png') });

      // Timeline + Sessions screenshot
      await sp.getByRole('button', { name: 'Timeline' }).click();
      await sp.getByText('Kubernetes Cluster Networking Guide').waitFor({ timeout: 10_000 });
      await sp.waitForTimeout(150);
      await sp.screenshot({ path: path.join(SCREENSHOTS_DIR, 'sidepanel-timeline.png') });

      await sp.getByRole('button', { name: 'Sessions', exact: true }).click();
      await sp.getByLabel('Filter browsing sessions').waitFor({ timeout: 5000 });
      await sp.waitForTimeout(250);
      await sp.screenshot({ path: path.join(SCREENSHOTS_DIR, 'sidepanel-sessions.png') });
      await sp.getByRole('button', { name: /^Visits/i }).click();

      // Settings screenshot + Dark theme search screenshot
      await sp.getByRole('button', { name: 'Settings' }).click();
      await sp.getByText('Optional Cloud AI (Gemini)').waitFor({ timeout: 5000 });
      await sp.waitForTimeout(150);
      await sp.screenshot({ path: path.join(SCREENSHOTS_DIR, 'sidepanel-settings.png') });

      await sp.locator('select').filter({ hasText: 'System default' }).selectOption('dark');
      await sp.waitForTimeout(150);
      await sp.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name: 'Search' }).click();
      await sp.waitForTimeout(150);
      await sp.screenshot({ path: path.join(SCREENSHOTS_DIR, 'sidepanel-search-dark.png') });
    }

    // Verify Timeline has captured pages and excluded /login
    await sp.getByRole('button', { name: 'Timeline' }).click();
    await sp.getByLabel('Refresh timeline or sessions').click();
    const k8sCount = await sp.getByText('Kubernetes Cluster Networking Guide').count();
    const loginCount = await sp.getByText('Sign In').count();

    await ctx.close();
    return {
      browser: name,
      status: 'verified_full_e2e',
      ...caps,
      capturedK8s: k8sCount > 0,
      excludedLogin: loginCount === 0,
      overflowResults: captureScreenshots ? overflowResults : undefined,
    };
  } catch (err) {
    return {
      browser: name,
      status: 'blocked_or_failed',
      error: err instanceof Error ? err.message.split('\n')[0] : String(err),
    };
  } finally {
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
    } catch {}
  }
}

const { server, baseUrl } = await startServer();
try {
  const results = [];
  results.push(await verifyBrowser('playwright-chromium', resolvePlaywrightChromium(), baseUrl, true));
  results.push(
    await verifyBrowser(
      'edge',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      baseUrl,
      false,
    ),
  );
  results.push(
    await verifyBrowser(
      'brave',
      path.join(process.env.LOCALAPPDATA, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      baseUrl,
      false,
    ),
  );
  results.push(
    await verifyBrowser(
      'google-chrome',
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      baseUrl,
      false,
    ),
  );
  console.log(JSON.stringify(results, null, 2));
} finally {
  server.closeAllConnections?.();
  server.close();
}
process.exit(0);
