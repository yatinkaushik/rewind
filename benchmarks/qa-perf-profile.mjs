import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
let esbuild;
try {
  esbuild = require('esbuild');
} catch {
  esbuild = createRequire(require.resolve('tsx'))('esbuild');
}

const EXTENSION_PATH = path.resolve(process.cwd(), '.output', 'chrome-mv3');

function resolveChromium() {
  const pwDir = path.join(process.env.LOCALAPPDATA, 'ms-playwright');
  const dirs = fs.readdirSync(pwDir).filter((d) => d.startsWith('chromium-') && !d.includes('headless'));
  dirs.sort().reverse();
  return path.join(pwDir, dirs[0], 'chrome-win64', 'chrome.exe');
}

const bundle = await esbuild.build({
  entryPoints: [path.resolve(process.cwd(), 'benchmarks', 'qa-perf-driver.ts')],
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  alias: { '@': path.resolve(process.cwd(), 'src') },
});

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rewind-qa-perf-'));
try {
  const ctx = await chromium.launchPersistentContext(userDataDir, {
    executablePath: resolveChromium(),
    headless: false,
    args: [
      '--headless=new',
      `--disable-extensions-except=${EXTENSION_PATH}`,
      `--load-extension=${EXTENSION_PATH}`,
      '--no-sandbox',
    ],
  });
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15_000 });
  const extId = new URL(sw.url()).host;

  // Measure cold startup + cold offscreen search spike via actual SW runtime
  const swStartupT0 = Date.now();
  const page = await ctx.newPage();
  await page.goto(`chrome-extension://${extId}/sidepanel.html`, { waitUntil: 'domcontentloaded' });
  const sidepanelLoadMs = Date.now() - swStartupT0;

  // Measure cold model warmup via WARMUP_EMBEDDINGS vs cached offscreen restart
  const coldWarmupT0 = Date.now();
  await page.evaluate(() => chrome.runtime.sendMessage({ type: 'WARMUP_EMBEDDINGS' }));
  const coldModelWarmupMs = Date.now() - coldWarmupT0;

  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Runtime.evaluate', { expression: bundle.outputFiles[0].text });
  const profile = await page.evaluate(() => globalThis.__runPerformanceProfile());

  // Simulate browser restart & measure cold search spike when embeddings > 0 and offscreen isn't running yet
  await ctx.close();
  const ctx2 = await chromium.launchPersistentContext(userDataDir, {
    executablePath: resolveChromium(),
    headless: false,
    args: [
      '--headless=new',
      `--disable-extensions-except=${EXTENSION_PATH}`,
      `--load-extension=${EXTENSION_PATH}`,
      '--no-sandbox',
    ],
  });
  let [sw2] = ctx2.serviceWorkers();
  if (!sw2) sw2 = await ctx2.waitForEvent('serviceworker', { timeout: 15_000 });
  const extId2 = new URL(sw2.url()).host;
  const page2 = await ctx2.newPage();
  await page2.goto(`chrome-extension://${extId2}/sidepanel.html`, { waitUntil: 'domcontentloaded' });
  const cachedWarmupT0 = Date.now();
  await page2.evaluate(() => chrome.runtime.sendMessage({ type: 'WARMUP_EMBEDDINGS' }));
  const cachedModelWarmupMs = Date.now() - cachedWarmupT0;
  await ctx2.close();

  const out = {
    sidepanelLoadMs,
    coldModelWarmupMs,
    cachedModelWarmupMs,
    profile,
  };
  fs.writeFileSync(
    path.resolve(process.cwd(), 'benchmarks', 'results-qa-perf.json'),
    `${JSON.stringify(out, null, 2)}\n`,
  );
  console.log(JSON.stringify(out, null, 2));
} finally {
  try {
    fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  } catch {}
}
