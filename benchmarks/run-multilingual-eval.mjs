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
  entryPoints: [path.resolve(process.cwd(), 'benchmarks', 'multilingual-driver.ts')],
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  alias: { '@': path.resolve(process.cwd(), 'src') },
});
const driverCode = bundle.outputFiles[0].text;

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rewind-ml-eval-'));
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

  const page = await ctx.newPage();
  await page.goto(`chrome-extension://${extId}/sidepanel.html`, { waitUntil: 'domcontentloaded' });
  await page.exposeFunction('__swOffscreenRpc', (msg) =>
    sw.evaluate((payload) => chrome.runtime.sendMessage(payload), msg),
  );
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Runtime.evaluate', { expression: driverCode });

  console.error('[ml-eval] Evaluating baseline Xenova/all-MiniLM-L6-v2 on 34 multilingual queries...');
  const minilm = await page.evaluate(() => globalThis.__runMultilingualEval('Xenova/all-MiniLM-L6-v2'));

  console.error('[ml-eval] Downloading & evaluating Xenova/multilingual-e5-small (~113 MB)...');
  const e5 = await page.evaluate(() => globalThis.__runMultilingualEval('Xenova/multilingual-e5-small'));

  // Verify cached init + offline inference for multilingual-e5-small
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
  await ctx2.setOffline(true);

  const cachedStart = Date.now();
  const init = await page2.evaluate(() => chrome.runtime.sendMessage({ type: 'WARMUP_EMBEDDINGS' }));
  const emb = await sw2.evaluate(() =>
    chrome.runtime.sendMessage({
      type: 'OFFSCREEN_EMBED_TEXTS',
      texts: ['saste room jo office ke paas ho'],
      modelId: 'Xenova/multilingual-e5-small',
      role: 'query',
    }),
  );
  const offlineRes = { init, dims: emb?.data?.vectors?.[0]?.length ?? 0 };
  const e5CachedOfflineMs = Date.now() - cachedStart;

  await ctx2.close();
  console.log(JSON.stringify({ minilm, multilingualE5Small: e5, e5CachedOfflineMs, offlineRes }, null, 2));
} finally {
  try {
    fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
  } catch {}
}
