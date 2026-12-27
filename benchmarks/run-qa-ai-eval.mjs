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
  entryPoints: [path.resolve(process.cwd(), 'benchmarks', 'qa-ai-eval-driver.ts')],
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  alias: { '@': path.resolve(process.cwd(), 'src') },
});

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rewind-qa-eval-'));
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
  await page.evaluate(() => chrome.runtime.sendMessage({ type: 'WARMUP_EMBEDDINGS' }));
  await page.exposeFunction('__swOffscreenRpc', (msg) =>
    sw.evaluate((payload) => chrome.runtime.sendMessage(payload), msg),
  );
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Runtime.evaluate', { expression: bundle.outputFiles[0].text });

  console.error('[qa-eval] Evaluating Xenova/all-MiniLM-L6-v2 on 120-doc / 56-query QA suite...');
  const minilm = await page.evaluate(() => globalThis.__runQaModelEvaluation('Xenova/all-MiniLM-L6-v2'));
  console.error('[qa-eval] Evaluating Xenova/multilingual-e5-small on 120-doc / 56-query QA suite...');
  const e5 = await page.evaluate(() => globalThis.__runQaModelEvaluation('Xenova/multilingual-e5-small'));

  const output = { minilm, e5 };
  fs.writeFileSync(
    path.resolve(process.cwd(), 'benchmarks', 'results-qa-ai-eval.json'),
    `${JSON.stringify(output, null, 2)}\n`,
  );
  console.log(JSON.stringify(output, null, 2));
  await ctx.close();
} finally {
  try {
    fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  } catch {}
}
