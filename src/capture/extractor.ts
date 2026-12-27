import { Readability, isProbablyReaderable } from '@mozilla/readability';
import { classifyPageCategory } from './categorizer';
import { normalizeHtmlEntitiesToPlainText } from './text-normalizer';
import { redactSensitiveVisibleText } from '@/privacy/content-filter';
import type { CapturePagePayload } from '@/types/messages';

export const MAX_EXTRACTED_CHARS = 80_000;

const NOISE_SELECTORS = [
  'script',
  'style',
  'noscript',
  'template',
  'iframe',
  'svg',
  'canvas',
  'video',
  'audio',
  'nav',
  'footer',
  'aside',
  'header',
  'form',
  'input',
  'textarea',
  'select',
  'button',
  '[contenteditable]',
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
  '[role="textbox"]',
  '[role="navigation"]',
  '[role="banner"]',
  '[role="complementary"]',
  '[role="dialog"]',
  '[aria-hidden="true"]',
  '[hidden]',
  '[style*="display:none"]',
  '[style*="display: none"]',
  '[style*="visibility:hidden"]',
  '[style*="visibility: hidden"]',
  '.sr-only',
  '.visually-hidden',
  '.cookie-banner',
  '.cookie-consent',
  '#cookie-banner',
  '.advertisement',
  '.ad-banner',
  '.ads',
  '.sidebar',
  '.nav',
  '.navbar',
  '.footer',
  '.reflist',
  '.mw-references-wrap',
  'ol.references',
  '.reference',
  '.navbox',
  '.vertical-navbox',
  '.sistersitebox',
  '.catlinks',
  '.mw-editsection',
  '[role="doc-bibliography"]',
  '.bibliography',
  '#References',
  '#Bibliography',
  '#External_links',
];

const PAYMENT_OR_AUTH_FIELD_HINTS =
  /\b(password|passcode|pin|otp|cvv|cvc|card-number|cardnumber|cc-number|routing-number|iban|ssn|social-security)\b/i;

/**
 * Inspects a live or parsed DOM safely without ever reading input field values,
 * cookies, or storage, checking whether password fields or auth/checkout forms exist.
 */
export function detectSensitivePageDom(doc: Document): {
  hasPasswordField: boolean;
  isLikelyAuthOrCheckout: boolean;
} {
  const passwordInputs = doc.querySelectorAll(
    'input[type="password"], input[autocomplete="current-password"], input[autocomplete="new-password"], input[autocomplete="one-time-code"]',
  );
  const hasPasswordField = passwordInputs.length > 0;

  let isLikelyAuthOrCheckout = false;
  const inputs = doc.querySelectorAll('input, select');
  for (const el of inputs) {
    const attrs = `${el.getAttribute('name') ?? ''} ${el.getAttribute('id') ?? ''} ${el.getAttribute('autocomplete') ?? ''} ${el.getAttribute('placeholder') ?? ''}`;
    if (PAYMENT_OR_AUTH_FIELD_HINTS.test(attrs)) {
      isLikelyAuthOrCheckout = true;
      break;
    }
  }

  return { hasPasswordField, isLikelyAuthOrCheckout };
}

function getMetaContent(doc: Document, selectors: string[]): string {
  for (const selector of selectors) {
    const el = doc.querySelector(selector);
    const val = el?.getAttribute('content')?.trim() || el?.getAttribute('href')?.trim();
    if (val) return val;
  }
  return '';
}

function extractStructuredJsonLdSummary(doc: Document): string {
  const scripts = doc.querySelectorAll('script[type="application/ld+json"]');
  const parts: string[] = [];

  for (const script of scripts) {
    const raw = script.textContent?.trim();
    if (!raw || raw.length > 50_000) continue;
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown> | Array<Record<string, unknown>>;
      const items = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const type = String(item['@type'] ?? '');
        if (/Product|JobPosting|Article|BlogPosting|RealEstateListing|Course|Event/i.test(type)) {
          const rawName =
            typeof item.name === 'string'
              ? item.name
              : typeof item.title === 'string'
                ? item.title
                : '';
          const name = normalizeHtmlEntitiesToPlainText(rawName);
          const desc =
            typeof item.description === 'string'
              ? normalizeHtmlEntitiesToPlainText(item.description)
              : '';
          const offers = item.offers as Record<string, unknown> | undefined;
          const price = offers?.price ? `${offers.priceCurrency ?? ''} ${offers.price}`.trim() : '';
          const salary = item.baseSalary ? JSON.stringify(item.baseSalary) : '';
          const loc = item.jobLocation ? JSON.stringify(item.jobLocation) : '';
          const line = [name, price, salary, loc, desc].filter(Boolean).join(' — ');
          if (line) parts.push(line);
        }
      }
    } catch {
      // Ignore invalid JSON-LD
    }
  }

  return parts.join('\n').slice(0, 4000);
}

function extractFallbackStructuredText(clonedDoc: Document): string {
  for (const selector of NOISE_SELECTORS) {
    const nodes = clonedDoc.querySelectorAll(selector);
    for (const node of nodes) {
      node.remove();
    }
  }

  const root =
    clonedDoc.querySelector('main, [role="main"], article, #content, .main-content') ??
    clonedDoc.body;
  if (!root) return '';

  const lines: string[] = [];
  const seen = new Set<string>();

  const blockEls = root.querySelectorAll('h1, h2, h3, h4, p, li, td, th, dt, dd, pre, blockquote');
  if (blockEls.length > 0) {
    for (const el of blockEls) {
      // Avoid double-capturing nested blocks if parent <p> or <li> already captured
      if (el.closest('pre') && el.tagName !== 'PRE') continue;
      const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (text.length < 3) continue;
      if (seen.has(text)) continue;
      seen.add(text);
      lines.push(text);
    }
  }

  const combined = lines.join('\n\n');
  if (combined.length >= 80) return combined;

  return (root.textContent ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function normalizeExtractedText(raw: string): string {
  const lines = raw
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim());

  const deduped: string[] = [];
  let prevBlank = false;
  for (const line of lines) {
    if (!line) {
      if (!prevBlank && deduped.length > 0) {
        deduped.push('');
        prevBlank = true;
      }
      continue;
    }
    prevBlank = false;
    // Skip short repetitive boilerplate lines
    if (deduped.length > 0 && deduped[deduped.length - 1] === line && line.length < 120) {
      continue;
    }
    deduped.push(line);
  }

  let result = deduped.join('\n').trim();
  // Strip trailing bibliography / references / external links sections when substantial article prose precedes them
  const trailingSectionMatch = result.match(
    /\n\n(?:References|Bibliography|Further reading|External links|Citations|Footnotes|Works cited)\s*:?\s*(?:\n|$)/i,
  );
  if (trailingSectionMatch && trailingSectionMatch.index !== undefined && trailingSectionMatch.index >= 350) {
    result = result.slice(0, trailingSectionMatch.index).trim();
  }
  return result;
}

function collectCssHiddenElementPaths(doc: Document): Set<Element> {
  const hiddenSet = new Set<Element>();
  const view = doc.defaultView;
  if (!view?.getComputedStyle) return hiddenSet;

  // Check common container/text nodes on live document without mutating live DOM
  const candidates = doc.querySelectorAll('div, section, article, aside, p, span, ul, ol, main');
  const limit = Math.min(candidates.length, 600);
  for (let i = 0; i < limit; i++) {
    const el = candidates[i]!;
    if (el === doc.body || el === doc.documentElement) continue;
    try {
      const style = view.getComputedStyle(el);
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        style.opacity === '0'
      ) {
        hiddenSet.add(el);
      }
    } catch {
      // Ignore detached/cross-origin style access errors
    }
  }
  return hiddenSet;
}

function cloneWithoutHiddenAndInputs(doc: Document): Document {
  const hiddenOriginals = collectCssHiddenElementPaths(doc);
  if (hiddenOriginals.size > 0) {
    // Pair nodes by pre-order index so we never mutate the live document
    const origAll = doc.querySelectorAll('*');
    const clone = doc.cloneNode(true) as Document;
    const cloneAll = clone.querySelectorAll('*');
    for (let i = 0; i < origAll.length && i < cloneAll.length; i++) {
      if (hiddenOriginals.has(origAll[i]!)) {
        cloneAll[i]?.setAttribute('data-rewind-hidden', '1');
      }
    }
    for (const el of clone.querySelectorAll('[data-rewind-hidden="1"]')) {
      el.remove();
    }
    return clone;
  }
  return doc.cloneNode(true) as Document;
}

/**
 * Extracts meaningful page content from a DOM Document using Mozilla Readability
 * when appropriate and a structured fallback for product/job/documentation/SPA pages.
 */
export function extractPageContent(
  doc: Document,
  url: string,
  options: { isSpaNavigation?: boolean; referrerDomain?: string } = {},
): CapturePagePayload {
  const domSensitivity = detectSensitivePageDom(doc);
  const rawTitle =
    doc.title?.trim() ||
    getMetaContent(doc, ['meta[property="og:title"]', 'meta[name="twitter:title"]']) ||
    url;
  const title = normalizeHtmlEntitiesToPlainText(rawTitle) || url;
  const description = normalizeHtmlEntitiesToPlainText(
    getMetaContent(doc, [
      'meta[name="description"]',
      'meta[property="og:description"]',
      'meta[name="twitter:description"]',
    ]),
  );
  const canonicalUrl = getMetaContent(doc, ['link[rel="canonical"]']) || undefined;
  const ogType = getMetaContent(doc, ['meta[property="og:type"]']);
  const language = doc.documentElement?.getAttribute('lang')?.trim() || undefined;

  // If password field or auth/checkout form is present, return minimal non-sensitive stub immediately
  if (domSensitivity.hasPasswordField || domSensitivity.isLikelyAuthOrCheckout) {
    return {
      url,
      canonicalUrl,
      title,
      description: '',
      text: '',
      language,
      originalCharCount: 0,
      isTruncated: false,
      hasPasswordField: domSensitivity.hasPasswordField,
      isLikelyAuthOrCheckout: domSensitivity.isLikelyAuthOrCheckout,
      referrerDomain: options.referrerDomain,
      isSpaNavigation: options.isSpaNavigation,
    };
  }

  const structuredSummary = extractStructuredJsonLdSummary(doc);
  let extractedText = '';

  try {
    const readabilityClone = cloneWithoutHiddenAndInputs(doc);
    // Remove forms, editable user areas, reference lists, and hidden DOM elements before Readability
    for (const el of readabilityClone.querySelectorAll(
      'form, input, textarea, select, [contenteditable], [role="textbox"], [hidden], [aria-hidden="true"], [style*="display:none"], [style*="display: none"], [style*="visibility:hidden"], [style*="visibility: hidden"], .sr-only, .visually-hidden, .reflist, .mw-references-wrap, ol.references, .navbox, .catlinks, .mw-editsection, [role="doc-bibliography"], .bibliography, #References, #Bibliography, #External_links',
    )) {
      el.remove();
    }
    const readerable = isProbablyReaderable(readabilityClone, { minContentLength: 140 });
    const parsed = new Readability(readabilityClone, { charThreshold: 120 }).parse();
    if (parsed?.textContent && (readerable || parsed.textContent.trim().length >= 300)) {
      extractedText = parsed.textContent;
    }
  } catch {
    // Fall through to structured fallback
  }

  if (extractedText.trim().length < 200) {
    const fallbackClone = cloneWithoutHiddenAndInputs(doc);
    const fallbackText = extractFallbackStructuredText(fallbackClone);
    if (fallbackText.length > extractedText.trim().length) {
      extractedText = fallbackText;
    }
  }

  const combinedRaw = [structuredSummary, extractedText].filter(Boolean).join('\n\n');
  const normalized = normalizeExtractedText(combinedRaw);
  const { sanitizedText } = redactSensitiveVisibleText(normalized);

  const originalCharCount = sanitizedText.length;
  const isTruncated = originalCharCount > MAX_EXTRACTED_CHARS;
  const finalText = isTruncated ? sanitizedText.slice(0, MAX_EXTRACTED_CHARS) : sanitizedText;

  let domain = '';
  try {
    domain = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    domain = '';
  }

  const categoryHint = classifyPageCategory({
    url,
    domain,
    title,
    description,
    text: finalText,
    ogType,
  });

  return {
    url,
    canonicalUrl,
    title,
    description,
    text: finalText,
    language,
    categoryHint,
    originalCharCount,
    isTruncated,
    hasPasswordField: false,
    isLikelyAuthOrCheckout: false,
    referrerDomain: options.referrerDomain,
    isSpaNavigation: options.isSpaNavigation,
  };
}
