import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
// Resolve esbuild bundled via wxt/tsx without requiring extra top-level deps
let esbuild;
try {
  esbuild = require('esbuild');
} catch {
  const tsxEntry = require.resolve('tsx');
  esbuild = createRequire(tsxEntry)('esbuild');
}

const EXTENSION_PATH = path.resolve(process.cwd(), '.output', 'chrome-mv3');

function resolveChromiumExecutable() {
  const pwDir = path.join(process.env.LOCALAPPDATA, 'ms-playwright');
  const dirs = fs.readdirSync(pwDir).filter((d) => d.startsWith('chromium-') && !d.includes('headless'));
  dirs.sort().reverse();
  return path.join(pwDir, dirs[0], 'chrome-win64', 'chrome.exe');
}

async function bundleDriver() {
  const result = await esbuild.build({
    entryPoints: [path.resolve(process.cwd(), 'benchmarks', 'browser-eval-driver.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    alias: {
      '@': path.resolve(process.cwd(), 'src'),
    },
  });
  return result.outputFiles[0].text;
}

async function runProfileBenchmark(driverCode, { label, extraArgs, runFullEval }) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), `rewind-bench-${label}-`));
  try {
    const ctx = await chromium.launchPersistentContext(userDataDir, {
      executablePath: resolveChromiumExecutable(),
      headless: false,
      args: [
        '--headless=new',
        `--disable-extensions-except=${EXTENSION_PATH}`,
        `--load-extension=${EXTENSION_PATH}`,
        '--no-sandbox',
        ...extraArgs,
      ],
    });

    let [sw] = ctx.serviceWorkers();
    if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15_000 });
    const extId = new URL(sw.url()).host;

    const page = await ctx.newPage();
    await page.goto(`chrome-extension://${extId}/sidepanel.html`, { waitUntil: 'domcontentloaded' });

    // Inject driver via CDP Runtime.evaluate (bypasses strict extension CSP cleanly for benchmark only)
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Runtime.evaluate', { expression: driverCode });

    const coldRun = await page.evaluate(
      (opts) => globalThis.__runPhase2And3(opts),
      { runFullEval, label: `${label}_cold` },
    );

    await ctx.close();

    // Re-launch same profile to measure cached model initialization
    const ctx2 = await chromium.launchPersistentContext(userDataDir, {
      executablePath: resolveChromiumExecutable(),
      headless: false,
      args: [
        '--headless=new',
        `--disable-extensions-except=${EXTENSION_PATH}`,
        `--load-extension=${EXTENSION_PATH}`,
        '--no-sandbox',
        ...extraArgs,
      ],
    });
    let [sw2] = ctx2.serviceWorkers();
    if (!sw2) sw2 = await ctx2.waitForEvent('serviceworker', { timeout: 15_000 });
    const extId2 = new URL(sw2.url()).host;
    const page2 = await ctx2.newPage();
    await page2.goto(`chrome-extension://${extId2}/sidepanel.html`, { waitUntil: 'domcontentloaded' });
    const cachedStart = Date.now();
    const cachedWarmup = await page2.evaluate(async () => {
      return await chrome.runtime.sendMessage({ type: 'WARMUP_EMBEDDINGS' });
    });
    const cachedModelInitMs = Date.now() - cachedStart;
    await ctx2.close();

    return {
      ...coldRun,
      cachedModelInitMs,
      cachedModelStatus: cachedWarmup?.data,
    };
  } finally {
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
    } catch {}
  }
}

const driverCode = await bundleDriver();

console.error('[real-bench] Running WebGPU full Phase 2 & Phase 3 evaluation in Chromium...');
const webgpuResults = await runProfileBenchmark(driverCode, {
  label: 'webgpu',
  extraArgs: [],
  runFullEval: true,
});

console.error('[real-bench] Running WASM-fallback inference benchmark in Chromium (--disable-gpu)...');
const wasmResults = await runProfileBenchmark(driverCode, {
  label: 'wasm',
  extraArgs: ['--disable-gpu', '--disable-vulkan', '--use-gl=disabled'],
  runFullEval: false,
});

console.log(JSON.stringify({ webgpu: webgpuResults, wasm: wasmResults }, null, 2));
