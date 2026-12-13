import type { PageCategory, SearchFilters } from '@/types/domain';
import { normalizeDomainRule } from '@/privacy/sensitive-rules';

export interface ParsedNaturalQuery {
  originalQuery: string;
  cleanedQuery: string;
  extractedFilters: SearchFilters;
  categoryBoosts: PageCategory[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

function startOfLocalDay(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function endOfLocalDay(ts: number): number {
  const d = new Date(ts);
  d.setHours(23, 59, 59, 999);
  return d.getTime();
}

/**
 * Extracts explicit temporal expressions, site: domain filters, and soft category hints
 * from natural language queries without silently discarding ambiguous query words.
 */
export function parseNaturalLanguageQuery(
  rawQuery: string,
  now = Date.now(),
): ParsedNaturalQuery {
  let working = rawQuery.trim();
  const extractedFilters: SearchFilters = {};
  const categoryBoosts: PageCategory[] = [];

  // 1. Explicit site:<domain> or from <domain.tld>
  const siteMatch = working.match(/\bsite:([a-z0-9.-]+\.[a-z]{2,})\b/i);
  if (siteMatch?.[1]) {
    extractedFilters.domain = normalizeDomainRule(siteMatch[1]);
    working = working.replace(siteMatch[0], ' ');
  } else {
    const onDomainMatch = working.match(/\b(?:on|from)\s+([a-z0-9-]+\.(?:com|org|io|dev|in|net|co|edu|gov))\b/i);
    if (onDomainMatch?.[1]) {
      extractedFilters.domain = normalizeDomainRule(onDomainMatch[1]);
      working = working.replace(onDomainMatch[0], ' ');
    }
  }

  // 2. Explicit category:<cat>
  const catFilterMatch = working.match(
    /\bcategory:(article|documentation|blog|product|job|forum|reference|general)\b/i,
  );
  if (catFilterMatch?.[1]) {
    extractedFilters.category = catFilterMatch[1].toLowerCase() as PageCategory;
    working = working.replace(catFilterMatch[0], ' ');
  }

  // 3. Temporal expressions
  const todayStart = startOfLocalDay(now);

  if (/\byesterday\b/i.test(working)) {
    extractedFilters.dateFrom = todayStart - DAY_MS;
    extractedFilters.dateTo = todayStart - 1;
    working = working.replace(/\byesterday\b/gi, ' ');
  } else if (/\btoday\b/i.test(working)) {
    extractedFilters.dateFrom = todayStart;
    extractedFilters.dateTo = endOfLocalDay(now);
    working = working.replace(/\btoday\b/gi, ' ');
  } else if (/\bthis week\b/i.test(working)) {
    extractedFilters.dateFrom = todayStart - 6 * DAY_MS;
    extractedFilters.dateTo = endOfLocalDay(now);
    working = working.replace(/\bthis week\b/gi, ' ');
  } else if (/\blast week\b/i.test(working)) {
    extractedFilters.dateFrom = todayStart - 14 * DAY_MS;
    extractedFilters.dateTo = endOfLocalDay(now);
    working = working.replace(/\blast week\b/gi, ' ');
  } else if (/\b(?:this month|last month|past month)\b/i.test(working)) {
    extractedFilters.dateFrom = todayStart - 31 * DAY_MS;
    extractedFilters.dateTo = endOfLocalDay(now);
    working = working.replace(/\b(?:this month|last month|past month)\b/gi, ' ');
  } else {
    const pastDaysMatch = working.match(/\b(?:last|past)\s+(\d{1,3})\s+days?\b/i);
    if (pastDaysMatch?.[1]) {
      const days = Math.min(365, Math.max(1, Number(pastDaysMatch[1])));
      extractedFilters.dateFrom = todayStart - days * DAY_MS;
      extractedFilters.dateTo = endOfLocalDay(now);
      working = working.replace(pastDaysMatch[0], ' ');
    } else {
      const isoDateMatch = working.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
      if (isoDateMatch?.[1]) {
        const parsedDate = Date.parse(`${isoDateMatch[1]}T00:00:00`);
        if (!Number.isNaN(parsedDate)) {
          extractedFilters.dateFrom = startOfLocalDay(parsedDate);
          extractedFilters.dateTo = endOfLocalDay(parsedDate);
          working = working.replace(isoDateMatch[0], ' ');
        }
      }
    }
  }

  // 4. Soft category boosts (never exclude results, only gently boost matching category)
  const lower = rawQuery.toLowerCase();
  if (/\b(job|jobs|internship|internships|stipend|hiring|career|salary)\b/.test(lower)) {
    categoryBoosts.push('job');
  }
  if (/\b(docs|documentation|tutorial|tutorials|guide|manual|reference)\b/.test(lower)) {
    categoryBoosts.push('documentation');
  }
  if (/\b(jacket|shirt|shoes|laptop|price|rupees|rs|inr|buy|rental|bhk|apartment)\b/.test(lower)) {
    categoryBoosts.push('product');
  }
  if (/\b(article|blog|post|essay)\b/.test(lower)) {
    categoryBoosts.push('article', 'blog');
  }

  const cleanedQuery = working.replace(/\s+/g, ' ').trim() || rawQuery.trim();

  return {
    originalQuery: rawQuery,
    cleanedQuery,
    extractedFilters,
    categoryBoosts,
  };
}
