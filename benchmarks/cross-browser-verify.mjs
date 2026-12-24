import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const EXTENSION_PATH = path.resolve(process.cwd(), '.output', 'chrome-mv3');

const BROWSER_TARGETS = [
  { name: 'Google Chrome', path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' },
  { name: 'Microsoft Edge', path: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' },
  {
    name: 'Brave Browser',
    path: path.join(process.env.LOCALAPPDATA ?? '', 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
  },
];

async function verifyBrowser(target) {
  if (!fs.existsSync(target.path)) {
    return { browser: target.name, installed: false };
  }
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rewind-xbrowser-'));
  let ctx;
  try {
    ctx = await chromium.launchPersistentContext(userDataDir, {
      executablePath: target.path,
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
    const version = await sw.evaluate(() => navigator.userAgent);
    const apis = await sw.evaluate(() => ({
      sidePanel: Boolean(chrome.sidePanel?.open),
      offscreen: Boolean(chrome.offscreen?.createDocument),
      omnibox: Boolean(chrome.omnibox?.onInputChanged),
      alarms: Boolean(chrome.alarms?.create),
      webCryptoSubtle: Boolean(globalThis.crypto?.subtle?.deriveKey),
    }));

    const onboarding = await ctx.newPage();
    await onboarding.goto(`chrome-extension://${extId}/onboarding.html`, {
      waitUntil: 'domcontentloaded',
    });
    await onboarding.getByRole('button', { name: /Enable Rewind & Start/i }).click();
    await onboarding.getByText('Rewind is ready').waitFor({ timeout: 8_000 });
    await onboarding.close();

    const panel = await ctx.newPage();
    await panel.goto(`chrome-extension://${extId}/sidepanel.html`, {
      waitUntil: 'domcontentloaded',
    });
    await panel.getByRole('navigation', { name: 'Primary navigation' }).waitFor({ timeout: 8_000 });

    // Verify responsiveness across 320, 360, 400, 480, 520 px widths
    const overflowByWidth = {};
    for (const w of [320, 360, 400, 480, 520]) {
      await panel.setViewportSize({ width: w, height: 700 });
      overflowByWidth[w] = await panel.evaluate((targetW) => {
        const scrollOverflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
        const navClipped = Array.from(
          document.querySelectorAll('nav[aria-label="Primary navigation"] button'),
        ).some((btn) => {
          const r = btn.getBoundingClientRect();
          return r.right > targetW + 1 || r.left < -1 || r.width === 0 || r.height === 0;
        });
        return { scrollOverflow, navClipped };
      }, w);
    }
    await panel.setViewportSize({ width: 380, height: 700 });

    // Quick Vault Lock/Unlock check inside that browser engine
    await panel.getByRole('button', { name: 'Settings' }).click();
    await panel.getByLabel('New vault password').fill('CrossBrowserVault!1');
    await panel.getByLabel('Confirm vault password').fill('CrossBrowserVault!1');
    await panel.getByRole('button', { name: 'Enable Encrypted Vault' }).click();
    await panel.getByText('Save Your One-Time Recovery Key').waitFor({ timeout: 20_000 });
    await panel.getByRole('button', { name: 'I Saved It' }).click();
    await panel.getByRole('button', { name: 'Lock Encrypted Vault' }).click();
    await panel.getByText('Rewind Vault is Locked').waitFor({ timeout: 8_000 });
    await panel.getByLabel('Vault password').fill('CrossBrowserVault!1');
    await panel.getByRole('button', { name: 'Unlock Vault' }).click();
    await panel.getByRole('navigation', { name: 'Primary navigation' }).waitFor({ timeout: 10_000 });

    await ctx.close();
    return {
      browser: target.name,
      installed: true,
      loaded: true,
      userAgent: version,
      apis,
      overflowByWidth,
      onboardingAndVaultVerified: true,
    };
  } catch (err) {
    try {
      await ctx?.close();
    } catch {}
    return {
      browser: target.name,
      installed: true,
      loaded: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
    } catch {}
  }
}

const out = [];
for (const b of BROWSER_TARGETS) {
  console.error(`[x-browser] testing ${b.name}...`);
  out.push(await verifyBrowser(b));
}
console.log(JSON.stringify(out, null, 2));
