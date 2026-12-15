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
  entryPoints: [path.resolve(process.cwd(), 'benchmarks', 'scale-100k-driver.ts')],
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  alias: { '@': path.resolve(process.cwd(), 'src') },
});

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rewind-scale100k-'));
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
  page.on('console', (msg) => {
    if (msg.text().startsWith('[scale:')) console.error(msg.text());
  });
  await page.goto(`chrome-extension://${extId}/sidepanel.html`, { waitUntil: 'domcontentloaded' });
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Runtime.evaluate', { expression: bundle.outputFiles[0].text });

  const tiers = [
    { targetCount: 1_000, storeAsInt8: true, enableVault: false },
    { targetCount: 10_000, storeAsInt8: true, enableVault: false },
    { targetCount: 25_000, storeAsInt8: true, enableVault: false },
    { targetCount: 50_000, storeAsInt8: true, enableVault: false },
    { targetCount: 100_000, storeAsInt8: true, enableVault: false },
    { targetCount: 1_000, storeAsInt8: true, enableVault: true },
    { targetCount: 5_000, storeAsInt8: true, enableVault: true },
  ];
  const results = [];
  for (const t of tiers) {
    console.error(`[bench] running ${t.targetCount} (${t.enableVault ? 'vault' : 'plain'})...`);
    const res = await page.evaluate(
      (arg) => globalThis.__runScaleTier(arg.targetCount, { storeAsInt8: arg.storeAsInt8, enableVault: arg.enableVault }),
      t,
    );
    results.push(res);
    console.error(`[bench] done ${t.targetCount} (${t.enableVault ? 'vault' : 'plain'}): p95=${res.warmRetrievalMs.p95}ms`);
  }
  await ctx.close();
  console.log(JSON.stringify(results, null, 2));
} finally {
  try {
    fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
  } catch {}
}
process.exit(0);
