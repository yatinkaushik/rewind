import { normalizeDomainRule } from '@/privacy/sensitive-rules';
import type { PageCategory, SearchFilters } from '@/types/domain';

export interface SoftTimeWindow {
  startHour: number;
  endHour: number;
  label: string;
}

export interface ParsedNaturalQuery {
  originalQuery: string;
  cleanedQuery: string;
  extractedFilters: SearchFilters;
  categoryBoosts: PageCategory[];
  exactPhrases: string[];
  entityHints: string[];
  softTimeWindow?: SoftTimeWindow;
  hasExplicitDateFilter: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;

const SENTENCE_STARTER_STOP = new Set([
  'that',
  'the',
  'this',
  'which',
  'what',
  'when',
  'where',
  'who',
  'how',
  'find',
  'show',
  'search',
  'website',
  'article',
  'page',
  'something',
  'internship',
  'tutorial',
  'tutorials',
]);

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

function parseLocalIsoDate(isoDate: string): number | null {
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  const dt = new Date(year, month, day, 0, 0, 0, 0);
  if (
    Number.isNaN(dt.getTime()) ||
    dt.getFullYear() !== year ||
    dt.getMonth() !== month ||
    dt.getDate() !== day
  ) {
    return null;
  }
  return dt.getTime();
}

function applyHourWindowOnDay(dayStartMs: number, startHour: number, endHour: number): { from: number; to: number } {
  const from = new Date(dayStartMs);
  from.setHours(startHour, 0, 0, 0);
  const to = new Date(dayStartMs);
  if (endHour >= 24) {
    to.setHours(23, 59, 59, 999);
  } else {
    to.setHours(endHour, 0, 0, 0);
  }
  return { from: from.getTime(), to: to.getTime() };
}

/**
 * Extracts explicit temporal expressions (including Hinglish and local-timezone ranges),
 * time-of-day hints, site: domain filters, exact quoted phrases, entity hints,
 * and soft category hints without silently dropping ambiguous query terms.
 */
export function parseNaturalLanguageQuery(
  rawQuery: string,
  now = Date.now(),
): ParsedNaturalQuery {
  let working = rawQuery.trim();
  const extractedFilters: SearchFilters = {};
  const categoryBoosts: PageCategory[] = [];
  const exactPhrases: string[] = [];

  // 0. Extract quoted exact phrases while retaining their inner tokens for search
  working = working.replace(/"([^"]{2,100})"/g, (_full, phrase: string) => {
    const clean = phrase.trim();
    if (clean.length >= 2) exactPhrases.push(clean.toLowerCase());
    return clean;
  });

  // 1. Extract entity & product identifier hints before stripping prefixes/casing
  const entityHintsSet = new Set<string>();
  const rawWords = rawQuery.trim().split(/\s+/);
  rawWords.forEach((word, idx) => {
    const clean = word.replace(/^["'(]+|["'),.?!:;]+$/g, '');
    if (clean.length < 2) return;
    if (
      /^[A-Z0-9][A-Za-z0-9._-]{2,}$/.test(clean) &&
      (/[0-9]/.test(clean) || /[A-Z].*[a-z]|[A-Z]{2,}/.test(clean))
    ) {
      if (idx === 0 && SENTENCE_STARTER_STOP.has(clean.toLowerCase())) return;
      entityHintsSet.add(clean.toLowerCase());
    }
  });

  // 2a. Negative domain exclusions (-site:domain.tld or -domain.tld) & source filters (type:pdf / -pdf)
  const excludedDomains: string[] = [];
  working = working.replace(
    /(?:^|\s)-(?:site:)?([a-z0-9.-]+\.[a-z]{2,})(?=\s|$)/gi,
    (_full, dom: string) => {
      const norm = normalizeDomainRule(dom);
      if (norm && !excludedDomains.includes(norm)) excludedDomains.push(norm);
      return ' ';
    },
  );
  if (excludedDomains.length > 0) {
    extractedFilters.excludeDomains = excludedDomains;
  }

  if (/\b(?:type:pdf|in:pdf|pdf\s+only|from\s+pdf)\b/i.test(working)) {
    extractedFilters.sourceType = 'pdf';
    working = working.replace(/\b(?:type:pdf|in:pdf|pdf\s+only|from\s+pdf)\b/gi, ' ');
  } else if (/(?:^|\s)-pdf(?=\s|$)/i.test(working)) {
    extractedFilters.sourceType = 'web';
    working = working.replace(/(?:^|\s)-pdf(?=\s|$)/gi, ' ');
  }

  // 2b. Explicit site:<domain> or on/from <domain.tld>
  const siteMatch = working.match(/\bsite:([a-z0-9.-]+\.[a-z]{2,})\b/i);
  if (siteMatch?.[1]) {
    extractedFilters.domain = normalizeDomainRule(siteMatch[1]);
    working = working.replace(siteMatch[0], ' ');
  } else {
    const onDomainMatch = working.match(
      /\b(?:on|from)\s+([a-z0-9-]+\.(?:com|org|io|dev|in|net|co|edu|gov))\b/i,
    );
    if (onDomainMatch?.[1]) {
      extractedFilters.domain = normalizeDomainRule(onDomainMatch[1]);
      working = working.replace(onDomainMatch[0], ' ');
    }
  }

  // 3. Explicit category:<cat>
  const catFilterMatch = working.match(
    /\bcategory:(article|documentation|blog|product|job|forum|reference|general)\b/i,
  );
  if (catFilterMatch?.[1]) {
    extractedFilters.category = catFilterMatch[1].toLowerCase() as PageCategory;
    working = working.replace(catFilterMatch[0], ' ');
  }

  // 4. Local-timezone temporal parsing (English + Hinglish + ranges)
  const todayStart = startOfLocalDay(now);
  let singleDayStart: number | null = null;
  let hasExplicitDateFilter = false;

  const betweenMatch = working.match(
    /\b(?:between|from)\s+(20\d{2}-\d{2}-\d{2})\s+(?:and|to)\s+(20\d{2}-\d{2}-\d{2})\b/i,
  );
  const afterMatch = working.match(/\b(?:after|since)\s+(20\d{2}-\d{2}-\d{2})\b/i);
  const beforeMatch = working.match(/\bbefore\s+(20\d{2}-\d{2}-\d{2})\b/i);

  if (betweenMatch?.[1] && betweenMatch[2]) {
    const d1 = parseLocalIsoDate(betweenMatch[1]);
    const d2 = parseLocalIsoDate(betweenMatch[2]);
    if (d1 !== null && d2 !== null) {
      extractedFilters.dateFrom = Math.min(d1, d2);
      extractedFilters.dateTo = endOfLocalDay(Math.max(d1, d2));
      hasExplicitDateFilter = true;
      working = working.replace(betweenMatch[0], ' ');
    }
  } else if (afterMatch?.[1]) {
    const d1 = parseLocalIsoDate(afterMatch[1]);
    if (d1 !== null) {
      extractedFilters.dateFrom = d1;
      extractedFilters.dateTo = endOfLocalDay(now);
      hasExplicitDateFilter = true;
      working = working.replace(afterMatch[0], ' ');
    }
  } else if (beforeMatch?.[1]) {
    const d2 = parseLocalIsoDate(beforeMatch[1]);
    if (d2 !== null) {
      extractedFilters.dateTo = d2 - 1;
      hasExplicitDateFilter = true;
      working = working.replace(beforeMatch[0], ' ');
    }
  } else if (/\bday before yesterday\b|\bparso\b|\bparson\b/i.test(working)) {
    singleDayStart = todayStart - 2 * DAY_MS;
    extractedFilters.dateFrom = singleDayStart;
    extractedFilters.dateTo = todayStart - DAY_MS - 1;
    hasExplicitDateFilter = true;
    working = working.replace(/\bday before yesterday\b|\bparso(?:n)?\b/gi, ' ');
  } else if (/\byesterday\b|\bkal(?:\s+(?:ki|ka|ke|ko|wali|wala|wale))?\b/i.test(working)) {
    singleDayStart = todayStart - DAY_MS;
    extractedFilters.dateFrom = singleDayStart;
    extractedFilters.dateTo = todayStart - 1;
    hasExplicitDateFilter = true;
    working = working.replace(/\byesterday\b|\bkal(?:\s+(?:ki|ka|ke|ko|wali|wala|wale))?\b/gi, ' ');
  } else if (/\btoday\b|\baaj(?:\s+(?:ki|ka|ke|ko|wali|wala|wale))?\b/i.test(working)) {
    singleDayStart = todayStart;
    extractedFilters.dateFrom = todayStart;
    extractedFilters.dateTo = endOfLocalDay(now);
    hasExplicitDateFilter = true;
    working = working.replace(/\btoday\b|\baaj(?:\s+(?:ki|ka|ke|ko|wali|wala|wale))?\b/gi, ' ');
  } else if (/\bthis week\b|\b(?:is|iss)\s+hafte\b/i.test(working)) {
    extractedFilters.dateFrom = todayStart - 6 * DAY_MS;
    extractedFilters.dateTo = endOfLocalDay(now);
    hasExplicitDateFilter = true;
    working = working.replace(/\bthis week\b|\b(?:is|iss)\s+hafte\b/gi, ' ');
  } else if (/\blast week\b|\bpichh?le\s+hafte\b/i.test(working)) {
    extractedFilters.dateFrom = todayStart - 14 * DAY_MS;
    extractedFilters.dateTo = endOfLocalDay(now);
    hasExplicitDateFilter = true;
    working = working.replace(/\blast week\b|\bpichh?le\s+hafte\b/gi, ' ');
  } else if (/\b(?:this month|last month|past month)\b|\b(?:is|pichh?le)\s+mahine\b/i.test(working)) {
    extractedFilters.dateFrom = todayStart - 31 * DAY_MS;
    extractedFilters.dateTo = endOfLocalDay(now);
    hasExplicitDateFilter = true;
    working = working.replace(
      /\b(?:this month|last month|past month)\b|\b(?:is|pichh?le)\s+mahine\b/gi,
      ' ',
    );
  } else {
    const pastDaysMatch = working.match(/\b(?:last|past)\s+(\d{1,3})\s+days?\b/i);
    if (pastDaysMatch?.[1]) {
      const days = Math.min(365, Math.max(1, Number(pastDaysMatch[1])));
      extractedFilters.dateFrom = todayStart - days * DAY_MS;
      extractedFilters.dateTo = endOfLocalDay(now);
      hasExplicitDateFilter = true;
      working = working.replace(pastDaysMatch[0], ' ');
    } else {
      const isoDateMatch = working.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
      if (isoDateMatch?.[1]) {
        const parsedDate = parseLocalIsoDate(isoDateMatch[1]);
        if (parsedDate !== null) {
          singleDayStart = parsedDate;
          extractedFilters.dateFrom = startOfLocalDay(parsedDate);
          extractedFilters.dateTo = endOfLocalDay(parsedDate);
          hasExplicitDateFilter = true;
          working = working.replace(isoDateMatch[0], ' ');
        }
      }
    }
  }

  // 4b. Time-of-day hints: narrow single-day hard filter OR attach soft window so ambiguous days are never hidden
  let softTimeWindow: SoftTimeWindow | undefined;
  const timePatterns: Array<{ re: RegExp; startHour: number; endHour: number; label: string }> = [
    { re: /\bbefore lunch\b/i, startHour: 0, endHour: 13, label: 'before lunch' },
    { re: /\b(?:this\s+)?morning\b|\bsubah\b/i, startHour: 5, endHour: 12, label: 'morning' },
    { re: /\b(?:this\s+)?afternoon\b|\bdopahar\b/i, startHour: 12, endHour: 17, label: 'afternoon' },
    {
      re: /\b(?:this\s+)?(?:evening|night)\b|\bshaam\b|\braat\b/i,
      startHour: 17,
      endHour: 24,
      label: 'evening',
    },
  ];
  for (const tp of timePatterns) {
    if (tp.re.test(working)) {
      softTimeWindow = { startHour: tp.startHour, endHour: tp.endHour, label: tp.label };
      if (singleDayStart !== null) {
        const win = applyHourWindowOnDay(singleDayStart, tp.startHour, tp.endHour);
        extractedFilters.dateFrom = win.from;
        extractedFilters.dateTo = win.to;
      }
      working = working.replace(tp.re, ' ');
      break;
    }
  }

  // 5. Soft category boosts (never exclude results, only gently boost matching category)
  const lower = rawQuery.toLowerCase();
  if (/\b(job|jobs|internship|internships|stipend|hiring|career|salary|recruitment)\b/.test(lower)) {
    categoryBoosts.push('job');
  }
  if (/\b(docs|documentation|tutorial|tutorials|guide|manual|reference|postgres|postgresql|docker|react)\b/.test(lower)) {
    categoryBoosts.push('documentation');
  }
  if (/\b(jacket|shirt|shoes|laptop|price|rupees|rs|inr|buy|rental|bhk|apartment|cheapest|budget)\b/.test(lower)) {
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
    exactPhrases,
    entityHints: Array.from(entityHintsSet),
    softTimeWindow,
    hasExplicitDateFilter,
  };
}
