import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const EXTENSION_PATH = path.resolve(process.cwd(), '.output', 'chrome-mv3');
const SCREENSHOT_DIR = path.resolve(process.cwd(), 'docs', 'screenshots');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

function resolveChromium() {
  const pwDir = path.join(process.env.LOCALAPPDATA, 'ms-playwright');
  const dirs = fs.readdirSync(pwDir).filter((d) => d.startsWith('chromium-') && !d.includes('headless'));
  dirs.sort().reverse();
  return path.join(pwDir, dirs[0], 'chrome-win64', 'chrome.exe');
}

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rewind-ui-audit-'));
try {
  const ctx = await chromium.launchPersistentContext(userDataDir, {
    executablePath: resolveChromium(),
    headless: false,
    viewport: { width: 420, height: 760 },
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

  const panel = await ctx.newPage();
  await panel.setViewportSize({ width: 400, height: 760 });
  await panel.goto(`chrome-extension://${extId}/sidepanel.html`, { waitUntil: 'domcontentloaded' });
  await panel.waitForTimeout(800);

  // Complete onboarding & seed synthetic consumer memories + PDF + collection via runtime RPC
  await panel.evaluate(async () => {
    await chrome.runtime.sendMessage({
      type: 'UPDATE_SETTINGS',
      patch: {
        onboardingCompleted: true,
        recordingConsentGranted: true,
        recordingEnabled: true,
        theme: 'light',
      },
    });
    const pages = [
      {
        normalizedUrl: 'https://shop.example.in/jacket-1799',
        domain: 'shop.example.in',
        title: 'Classic Black Denim Jacket — Winter Apparel Under 2000 INR (Very Long Product Title For Ellipsis Check)',
        description: 'Black quilted jacket priced at 1799 rupees with insulated lining.',
        text: 'Classic black denim winter jacket available in medium and large sizes for 1799 INR under 2000 rupees budget.',
        originalCharCount: 112,
        isTruncated: false,
      },
      {
        normalizedUrl: 'https://kubernetes.io/docs/concepts/cluster-administration/networking/',
        domain: 'kubernetes.io',
        title: 'Kubernetes Cluster Networking Architecture Guide',
        description: 'Pod-to-pod communication, Services, CNI plugins, and Ingress routing.',
        text: 'Every Pod gets its own IP address cleanly using Calico or Cilium CNI plugins across cluster worker nodes.',
        originalCharCount: 108,
        isTruncated: false,
      },
      {
        normalizedUrl: 'https://hindi-tech.example.in/python-asyncio-hi',
        domain: 'hindi-tech.example.in',
        title: 'पायथन में एसिंक्रोनस प्रोग्रामिंग (Asyncio) और TaskGroup गाइड',
        description: 'पायथन asyncio की मदद से कॉनकरेंट कार्य चलाने का आसान तरीका।',
        text: 'पायथन asyncio और TaskGroup के साथ तेज़ नेटवर्क रिक्वेस्ट चलाना सीखें।',
        originalCharCount: 74,
        isTruncated: false,
      },
    ];
    for (const payload of pages) {
      await chrome.runtime.sendMessage({ type: 'CAPTURE_PAGE', payload });
    }
    await chrome.runtime.sendMessage({
      type: 'INDEX_PDF_DOCUMENT',
      payload: {
        normalizedUrl: 'local-pdf://demo/docker-storage-architecture.pdf',
        domain: 'local-pdf',
        title: 'Docker Storage Drivers Architecture (PDF)',
        fileName: 'docker-storage-architecture.pdf',
        sourceType: 'pdf_file',
        pages: [{ pageNumber: 3, text: 'Overlay2 copy-on-write layers and volume mount persistence.' }],
        pageCount: 6,
        indexedPages: 6,
        fileSizeBytes: 184000,
        isScannedLikely: false,
        isTruncated: false,
        originalCharCount: 61,
      },
    });
    const col = await chrome.runtime.sendMessage({ type: 'CREATE_COLLECTION', name: 'Backend Architecture' });
    if (col?.ok && col.data?.id) {
      await chrome.runtime.sendMessage({ type: 'SYNC_AUTO_COLLECTIONS' });
    }
  });

  await panel.reload({ waitUntil: 'domcontentloaded' });
  await panel.waitForTimeout(800);

  // 1. Check horizontal overflow across 320, 360, 400, 500px + capture Search Light screenshot at 400px
  const widths = [320, 360, 400, 500];
  const layoutAudit = [];
  const searchInput = panel.locator('input[placeholder*="Search" i], input[aria-label*="search" i]').first();
  await searchInput.fill('jacket kubernetes पायथन');
  await searchInput.press('Enter');
  await panel.waitForTimeout(700);

  for (const w of widths) {
    await panel.setViewportSize({ width: w, height: 760 });
    await panel.waitForTimeout(150);
    const metrics = await panel.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      overflowPx: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
      renderedResults: document.querySelectorAll('button, a').length,
      bodyTextLen: document.body.innerText.length,
    }));
    layoutAudit.push({ width: w, ...metrics });
  }

  // Capture Search Light @ 400px
  await panel.setViewportSize({ width: 400, height: 760 });
  await panel.waitForTimeout(200);
  await panel.screenshot({ path: path.join(SCREENSHOT_DIR, 'search-light.png') });

  // Capture Ask AI @ 400px
  const askTab = panel.getByRole('button', { name: /ask ai/i });
  await askTab.click();
  await panel.waitForTimeout(300);
  const askBox = panel.locator('textarea, input[placeholder*="Ask" i]').first();
  await askBox.fill('What did I read about Kubernetes networking and Docker storage?');
  await askBox.press('Enter');
  await panel.waitForTimeout(800);
  await panel.screenshot({ path: path.join(SCREENSHOT_DIR, 'ask-ai-light.png') });

  // Switch to Dark theme & capture Timeline + Search Dark
  await panel.evaluate(async () => {
    await chrome.runtime.sendMessage({ type: 'UPDATE_SETTINGS', patch: { theme: 'dark' } });
  });
  await panel.reload({ waitUntil: 'domcontentloaded' });
  await panel.waitForTimeout(600);
  const timelineTab = panel.getByRole('button', { name: /timeline/i });
  await timelineTab.click();
  await panel.waitForTimeout(600);
  await panel.screenshot({ path: path.join(SCREENSHOT_DIR, 'timeline-dark.png') });

  // Check focus-visible styling works cleanly via Tab
  await panel.keyboard.press('Tab');
  await panel.keyboard.press('Tab');
  const activeTag = await panel.evaluate(() => document.activeElement?.tagName ?? 'NONE');

  // Enable Vault + capture Vault Lock View (verifying NO memory preview leaks while locked)
  await panel.evaluate(async () => {
    await chrome.runtime.sendMessage({
      type: 'ENABLE_VAULT',
      password: 'ui-audit-password-123',
      includeRecoveryKey: true,
    });
    await chrome.runtime.sendMessage({ type: 'LOCK_VAULT' });
  });
  await panel.waitForTimeout(500);
  const lockBodyText = await panel.evaluate(() => document.body.innerText);
  const lockedLeaksPrivateTitle =
    lockBodyText.includes('Classic Black Denim Jacket') ||
    lockBodyText.includes('Kubernetes Cluster Networking');
  await panel.screenshot({ path: path.join(SCREENSHOT_DIR, 'vault-lock-dark.png') });

  // Check overflow at 320px on Lock screen too
  await panel.setViewportSize({ width: 320, height: 640 });
  await panel.waitForTimeout(150);
  const lock320Overflow = await panel.evaluate(() =>
    Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
  );

  console.log(
    JSON.stringify(
      {
        layoutAudit,
        activeTagAfterTab: activeTag,
        lockedLeaksPrivateTitle,
        lock320OverflowPx: lock320Overflow,
        screenshotsSaved: fs.readdirSync(SCREENSHOT_DIR),
      },
      null,
      2,
    ),
  );
  await ctx.close();
} finally {
  try {
    fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  } catch {
    // Windows Chromium file handle cleanup may linger briefly after close
  }
}
