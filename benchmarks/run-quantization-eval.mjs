import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
const esbuild = createRequire(require.resolve('tsx'))('esbuild');
const EXTENSION_PATH = path.resolve(process.cwd(), '.output', 'chrome-mv3');
const pwDir = path.join(process.env.LOCALAPPDATA, 'ms-playwright');
const dirs = fs.readdirSync(pwDir).filter((d) => d.startsWith('chromium-') && !d.includes('headless')).sort().reverse();
const chromePath = path.join(pwDir, dirs[0], 'chrome-win64', 'chrome.exe');

const bundle = await esbuild.build({
  entryPoints: [path.resolve(process.cwd(), 'benchmarks', 'quantization-eval-driver.ts')],
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  alias: { '@': path.resolve(process.cwd(), 'src') },
});

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rewind-qeval-'));
try {
  const ctx = await chromium.launchPersistentContext(userDataDir, {
    executablePath: chromePath,
    headless: false,
    args: ['--headless=new', `--disable-extensions-except=${EXTENSION_PATH}`, `--load-extension=${EXTENSION_PATH}`, '--no-sandbox'],
  });
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15_000 });
  const extId = new URL(sw.url()).host;

  const page = await ctx.newPage();
  await page.goto(`chrome-extension://${extId}/sidepanel.html`, { waitUntil: 'domcontentloaded' });
  await page.exposeFunction('__swOffscreenRpc', async (msg) => {
    return await sw.evaluate(async (m) => await chrome.runtime.sendMessage(m), msg);
  });
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Runtime.evaluate', { expression: bundle.outputFiles[0].text });

  const results = await page.evaluate(() => globalThis.__runQuantEval());
  await ctx.close();
  console.log(JSON.stringify(results, null, 2));
} finally {
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
}
process.exit(0);
