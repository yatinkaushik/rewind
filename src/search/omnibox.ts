import type { RewindDatabase } from '@/db/schema';
import type { VaultManager } from '@/db/vault-manager';
import { isSafeHttpUrl } from '@/lib/url-guard';
import { executeHybridSearch } from './hybrid-search';

export interface OmniboxSuggestion {
  content: string;
  description: string;
}

/**
 * Escapes Chrome omnibox XML description markup characters cleanly so untrusted webpage
 * titles or URLs cannot break Chrome's XML parser inside suggest descriptions.
 */
export function escapeOmniboxXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Generates bounded, XML-safe omnibox suggestions from local Rewind memories using
 * fast BM25 keyword retrieval (zero external network calls).
 */
export async function buildOmniboxSuggestions(
  db: RewindDatabase,
  rawInput: string,
  limit = 6,
  vault?: VaultManager,
): Promise<OmniboxSuggestion[]> {
  if (vault) {
    await vault.ensureSynced();
    if (vault.isLockedOrMigrating()) return [];
  }
  const query = rawInput.trim();
  if (!query) return [];

  const boundedLimit = Math.max(1, Math.min(6, limit));
  const res = await executeHybridSearch(db, query, { limit: boundedLimit * 2, vault });
  const suggestions: OmniboxSuggestion[] = [];
  const seenUrls = new Set<string>();

  for (const item of res.results) {
    if (suggestions.length >= boundedLimit) break;
    const url = item.document.url;
    if (!isSafeHttpUrl(url) || seenUrls.has(url)) continue;
    seenUrls.add(url);

    const title = escapeOmniboxXml((item.document.title || item.document.domain).slice(0, 90));
    const domain = escapeOmniboxXml(item.document.domain.slice(0, 50));
    const dateStr = new Date(item.document.lastVisitedAt).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
    });

    suggestions.push({
      content: url,
      description: `<match>${title}</match> <dim>— ${domain} (${escapeOmniboxXml(dateStr)})</dim> <url>${escapeOmniboxXml(url.slice(0, 120))}</url>`,
    });
  }

  return suggestions;
}

/**
 * Resolves the target URL when user selects an omnibox suggestion or presses Enter on raw query.
 */
export async function resolveOmniboxTargetUrl(
  db: RewindDatabase,
  rawText: string,
  fallbackSearchPageBaseUrl: string,
  vault?: VaultManager,
): Promise<string> {
  if (vault) {
    await vault.ensureSynced();
    if (vault.isLockedOrMigrating()) {
      return fallbackSearchPageBaseUrl;
    }
  }
  const trimmed = rawText.trim();
  if (isSafeHttpUrl(trimmed)) {
    return trimmed;
  }

  if (trimmed.length > 0) {
    const res = await executeHybridSearch(db, trimmed, { limit: 3, vault });
    const firstSafe = res.results.find((r) => isSafeHttpUrl(r.document.url));
    if (firstSafe) {
      return firstSafe.document.url;
    }
    return `${fallbackSearchPageBaseUrl}?q=${encodeURIComponent(trimmed)}`;
  }

  return fallbackSearchPageBaseUrl;
}
