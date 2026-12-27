import React, { useEffect, useRef, useState } from 'react';
import {
  ExternalLink,
  FileText,
  Filter,
  FolderPlus,
  Loader2,
  Network,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { cn } from '@/lib/cn';
import { isSafeHttpUrl } from '@/lib/url-guard';
import { useRewindStore } from '@/state/useRewindStore';
import type { IndexingStatus, PageCategory, RelatedMemoryItem } from '@/types/domain';
import { PdfImportDrawer } from './PdfImportDrawer';

const SUGGESTED_QUERIES = [
  'Kubernetes networking',
  'internship stipend',
  'black jacket under 2000',
  'Docker storage tutorials',
  'visited yesterday',
];

const CATEGORIES: Array<{ value: PageCategory; label: string }> = [
  { value: 'article', label: 'Article' },
  { value: 'documentation', label: 'Docs' },
  { value: 'blog', label: 'Blog' },
  { value: 'product', label: 'Product' },
  { value: 'job', label: 'Job' },
  { value: 'forum', label: 'Forum' },
  { value: 'reference', label: 'Reference' },
  { value: 'general', label: 'General' },
];

function formatRelativeDate(ts: number): string {
  const diffMs = Date.now() - ts;
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days}d ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function indexingLabel(status: IndexingStatus): string {
  switch (status) {
    case 'fully_indexed':
      return 'Semantic + Keyword';
    case 'keyword_indexed':
      return 'Keyword indexed';
    case 'metadata_only':
      return 'Title/URL only';
    case 'pending':
      return 'Indexing…';
    case 'failed':
      return 'Keyword only';
  }
}

function HighlightedText({ text, terms }: { text: string; terms: string[] }) {
  if (terms.length === 0) return <>{text}</>;
  const escaped = terms
    .filter((t) => t.length >= 2)
    .slice(0, 8)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (escaped.length === 0) return <>{text}</>;

  const regex = new RegExp(`(${escaped.join('|')})`, 'gi');
  const parts = text.split(regex);
  return (
    <>
      {parts.map((part, idx) =>
        idx % 2 === 1 ? (
          <mark
            key={idx}
            className="bg-amber-200/70 dark:bg-amber-500/25 text-inherit rounded px-0.5"
          >
            {part}
          </mark>
        ) : (
          <React.Fragment key={idx}>{part}</React.Fragment>
        ),
      )}
    </>
  );
}

export const SearchView: React.FC = () => {
  const {
    searchQuery,
    searchFilters,
    searchResults,
    searchDurationMs,
    usedSemantic,
    isSearching,
    searchError,
    modelStatus,
    indexingDiagnostics,
    isRepairingIndex,
    storageStats,
    collections,
    setSearchQuery,
    setSearchFilters,
    runSearch,
    deleteDocument,
    addToCollection,
    getRelatedMemories,
    setActiveTab,
    warmupEmbeddings,
    repairSemanticIndex,
    refreshStatsAndModel,
  } = useRewindStore();

  useEffect(() => {
    void refreshStatsAndModel();
  }, [refreshStatsAndModel]);

  const [showFilters, setShowFilters] = useState(false);
  const [showPdfDrawer, setShowPdfDrawer] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [topicPickerDocId, setTopicPickerDocId] = useState<string | null>(null);
  const [expandedRelatedDocId, setExpandedRelatedDocId] = useState<string | null>(null);
  const [relatedByDoc, setRelatedByDoc] = useState<Record<string, RelatedMemoryItem[]>>({});
  const [loadingRelatedDocId, setLoadingRelatedDocId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const toggleRelated = async (docId: string) => {
    if (expandedRelatedDocId === docId) {
      setExpandedRelatedDocId(null);
      return;
    }
    setExpandedRelatedDocId(docId);
    if (!relatedByDoc[docId]) {
      setLoadingRelatedDocId(docId);
      try {
        const items = await getRelatedMemories(docId, 4);
        setRelatedByDoc((prev) => ({ ...prev, [docId]: items }));
      } catch {
        setRelatedByDoc((prev) => ({ ...prev, [docId]: [] }));
      } finally {
        setLoadingRelatedDocId(null);
      }
    }
  };

  useEffect(() => {
    setSelectedIndex(0);
  }, [searchResults]);

  useEffect(() => {
    const onGlobalKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === '/' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k')) {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onGlobalKey);
    return () => window.removeEventListener('keydown', onGlobalKey);
  }, []);

  const openUrl = (url: string) => {
    if (!isSafeHttpUrl(url)) return;
    if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
      void chrome.tabs.create({ url });
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' && searchResults.length > 0) {
      e.preventDefault();
      setSelectedIndex((prev) => Math.min(searchResults.length - 1, prev + 1));
    } else if (e.key === 'ArrowUp' && searchResults.length > 0) {
      e.preventDefault();
      setSelectedIndex((prev) => Math.max(0, prev - 1));
    } else if (e.key === 'Enter') {
      if (e.metaKey || e.ctrlKey) {
        const chosen = searchResults[selectedIndex];
        if (chosen) openUrl(chosen.document.url);
      } else {
        e.preventDefault();
        void runSearch();
      }
    }
  };

  const setQuickDateFilter = (days: number | null) => {
    if (days === null) {
      const next = { ...searchFilters };
      delete next.dateFrom;
      delete next.dateTo;
      setSearchFilters(next);
    } else {
      const now = Date.now();
      setSearchFilters({
        ...searchFilters,
        dateFrom: now - days * 24 * 60 * 60 * 1000,
        dateTo: now,
      });
    }
  };

  const hasActiveFilters = Boolean(
    searchFilters.dateFrom ||
      searchFilters.domain ||
      (searchFilters.excludeDomains?.length ?? 0) > 0 ||
      (searchFilters.sourceType && searchFilters.sourceType !== 'all') ||
      searchFilters.category ||
      searchFilters.collectionId,
  );
  const activeCollectionFilter = collections.find((c) => c.id === searchFilters.collectionId);

  return (
    <div className="flex flex-col h-full min-w-0">
      <div className="p-2.5 sm:p-3 border-b border-[var(--rw-border)] bg-[var(--rw-surface)] min-w-0">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runSearch();
          }}
          className="relative flex items-center gap-1 sm:gap-1.5 min-w-0"
        >
          <div className="relative flex-1 min-w-0">
            <Search
              className="w-4 h-4 text-[var(--rw-text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              ref={inputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Search memories…"
              aria-label="Search browsing memories"
              className="w-full min-w-0 pl-8 pr-7 py-2 text-sm rounded-lg border border-[var(--rw-border)] bg-[var(--rw-bg)] text-[var(--rw-text)] placeholder:text-[var(--rw-text-muted)] focus:outline-none focus:ring-2 focus:ring-zinc-400 dark:focus:ring-zinc-600"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  inputRef.current?.focus();
                }}
                aria-label="Clear search query"
                className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-[var(--rw-text-muted)] hover:text-[var(--rw-text)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => setShowPdfDrawer((v) => !v)}
            title="Index a local or public PDF"
            aria-label="Toggle PDF indexer"
            aria-expanded={showPdfDrawer}
            className={cn(
              'p-2 rounded-lg border text-xs transition-colors cursor-pointer',
              showPdfDrawer
                ? 'border-zinc-900 dark:border-zinc-100 bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                : 'border-[var(--rw-border)] bg-[var(--rw-bg)] text-[var(--rw-text-muted)] hover:text-[var(--rw-text)]',
            )}
          >
            <FileText className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setShowFilters((v) => !v)}
            aria-label="Toggle search filters"
            aria-expanded={showFilters}
            className={cn(
              'p-2 rounded-lg border text-xs transition-colors cursor-pointer',
              hasActiveFilters || showFilters
                ? 'border-zinc-900 dark:border-zinc-100 bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                : 'border-[var(--rw-border)] bg-[var(--rw-bg)] text-[var(--rw-text-muted)] hover:text-[var(--rw-text)]',
            )}
          >
            <Filter className="w-4 h-4" />
          </button>
          <button
            type="submit"
            disabled={isSearching}
            className="px-2.5 sm:px-3 py-2 rounded-lg bg-[var(--rw-accent)] text-[var(--rw-accent-fg)] text-xs font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer shrink-0"
          >
            {isSearching ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Search'}
          </button>
        </form>

        {showFilters && (
          <div className="mt-2.5 pt-2.5 border-t border-[var(--rw-border)] grid grid-cols-2 gap-2 text-xs">
            <div>
              <label className="block text-[11px] text-[var(--rw-text-muted)] mb-1">Timeframe</label>
              <select
                aria-label="Filter by timeframe"
                value={
                  !searchFilters.dateFrom
                    ? ''
                    : Math.round((Date.now() - searchFilters.dateFrom) / 86_400_000) <= 1
                      ? '1'
                      : Math.round((Date.now() - searchFilters.dateFrom) / 86_400_000) <= 7
                        ? '7'
                        : '30'
                }
                onChange={(e) =>
                  setQuickDateFilter(e.target.value ? Number(e.target.value) : null)
                }
                className="w-full px-2 py-1.5 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)] text-[var(--rw-text)]"
              >
                <option value="">Any time</option>
                <option value="1">Last 24 hours</option>
                <option value="7">Last 7 days</option>
                <option value="30">Last 30 days</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-[var(--rw-text-muted)] mb-1">Category</label>
              <select
                aria-label="Filter by category"
                value={searchFilters.category ?? ''}
                onChange={(e) =>
                  setSearchFilters({
                    ...searchFilters,
                    category: (e.target.value || undefined) as PageCategory | undefined,
                  })
                }
                className="w-full px-2 py-1.5 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)] text-[var(--rw-text)]"
              >
                <option value="">All categories</option>
                {CATEGORIES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="col-span-2">
              <label className="block text-[11px] text-[var(--rw-text-muted)] mb-1">Source type</label>
              <select
                aria-label="Filter by source type"
                value={searchFilters.sourceType ?? 'all'}
                onChange={(e) =>
                  setSearchFilters({
                    ...searchFilters,
                    sourceType:
                      e.target.value === 'all'
                        ? undefined
                        : (e.target.value as 'pdf' | 'web'),
                  })
                }
                className="w-full px-2 py-1.5 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)] text-[var(--rw-text)]"
              >
                <option value="all">All sources (Web + PDFs)</option>
                <option value="web">Webpages only (-pdf)</option>
                <option value="pdf">PDF documents only (type:pdf)</option>
              </select>
            </div>
            <div className="col-span-2 flex gap-2 items-center">
              <input
                type="text"
                value={searchFilters.domain ?? ''}
                onChange={(e) =>
                  setSearchFilters({
                    ...searchFilters,
                    domain: e.target.value.trim() || undefined,
                  })
                }
                placeholder="Filter domain (e.g. github.com)"
                aria-label="Filter by domain"
                className="flex-1 min-w-0 px-2 py-1.5 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)] text-[var(--rw-text)]"
              />
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={() => setSearchFilters({})}
                  className="px-2 py-1.5 rounded border border-[var(--rw-border)] text-[var(--rw-text-muted)] hover:text-[var(--rw-text)] cursor-pointer"
                >
                  Clear
                </button>
              )}
            </div>
          </div>
        )}
        {showPdfDrawer && (
          <PdfImportDrawer
            onClose={() => setShowPdfDrawer(false)}
            onIndexed={(title) => {
              setSearchQuery(title);
              void runSearch(title);
            }}
          />
        )}
        {activeCollectionFilter && (
          <div className="mt-2 flex items-center justify-between gap-2 text-[11px] px-2 py-1 rounded bg-[var(--rw-surface-muted)]">
            <span className="truncate">
              Searching inside <strong>{activeCollectionFilter.name}</strong>
            </span>
            <button
              type="button"
              onClick={() => {
                const { collectionId: _removed, ...rest } = searchFilters;
                setSearchFilters(rest);
              }}
              className="underline cursor-pointer shrink-0"
            >
              Clear
            </button>
          </div>
        )}
        <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5 text-[11px] text-[var(--rw-text-muted)] min-w-0">
          <span className="truncate min-w-0">
            {modelStatus?.state === 'loading'
              ? modelStatus.message
              : modelStatus?.state === 'fallback_keyword'
                ? 'Keyword mode active · semantic runtime unavailable'
                : modelStatus?.state === 'ready'
                  ? indexingDiagnostics &&
                    indexingDiagnostics.eligibleChunks > 0 &&
                    indexingDiagnostics.embeddedChunks < indexingDiagnostics.eligibleChunks
                    ? `Semantic AI Ready (${modelStatus.backend === 'none' ? 'WASM' : modelStatus.backend.toUpperCase()}) · ${indexingDiagnostics.embeddedChunks}/${indexingDiagnostics.eligibleChunks} chunks (${indexingDiagnostics.progressPct}%)`
                    : `Semantic AI Ready (${modelStatus.backend === 'none' ? 'WASM' : modelStatus.backend.toUpperCase()})` +
                      (indexingDiagnostics && indexingDiagnostics.eligibleChunks > 0
                        ? ` · ${indexingDiagnostics.embeddedChunks}/${indexingDiagnostics.eligibleChunks} chunks indexed`
                        : '')
                  : (indexingDiagnostics?.embeddedChunks ?? storageStats?.embeddingCount ?? 0) > 0
                    ? `Hybrid search ready (${indexingDiagnostics?.embeddedChunks ?? storageStats?.embeddingCount ?? 0} embeddings · AI warms on search)`
                    : 'Keyword search active · Semantic AI initializes on demand'}
          </span>
          <div className="flex items-center gap-2 shrink-0">
            {modelStatus?.state === 'ready' &&
              indexingDiagnostics &&
              !indexingDiagnostics.vaultLocked &&
              indexingDiagnostics.eligibleChunks > 0 &&
              indexingDiagnostics.embeddedChunks < indexingDiagnostics.eligibleChunks &&
              !indexingDiagnostics.isRunning && (
                <button
                  type="button"
                  disabled={isRepairingIndex}
                  onClick={() => void repairSemanticIndex()}
                  className="underline hover:text-[var(--rw-text)] disabled:opacity-50 cursor-pointer"
                >
                  {isRepairingIndex ? 'Repairing…' : 'Repair Index'}
                </button>
              )}
            {(!modelStatus || modelStatus.state === 'idle') && (
              <button
                type="button"
                onClick={() => void warmupEmbeddings()}
                className="underline hover:text-[var(--rw-text)] cursor-pointer"
              >
                {(indexingDiagnostics?.embeddedChunks ?? storageStats?.embeddingCount ?? 0) > 0
                  ? 'Warm up AI'
                  : 'Enable AI'}
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
        {searchError && (
          <div className="p-2.5 rounded-lg border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300">
            {searchError}
          </div>
        )}

        {searchDurationMs !== null && !isSearching && (
          <div className="flex items-center justify-between text-[11px] text-[var(--rw-text-muted)] px-0.5">
            <span>
              {searchResults.length} result{searchResults.length === 1 ? '' : 's'} ({searchDurationMs} ms)
            </span>
            <span>{usedSemantic ? 'Hybrid (Semantic + BM25)' : 'BM25 Keyword'}</span>
          </div>
        )}

        {!isSearching && searchResults.length === 0 && !searchQuery && !hasActiveFilters && (
          <div className="py-6 px-2 space-y-4">
            <div className="text-center space-y-1">
              <p className="text-sm font-medium text-[var(--rw-text)]">
                Search your local browsing memory
              </p>
              <p className="text-xs text-[var(--rw-text-muted)]">
                Query by topic, price, stipend, date, or site — everything stays on your device.
              </p>
            </div>
            <div className="space-y-1.5">
              <p className="text-[11px] font-medium text-[var(--rw-text-muted)] uppercase tracking-wider">
                Try searching
              </p>
              <div className="flex flex-wrap gap-1.5">
                {SUGGESTED_QUERIES.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => void runSearch(q)}
                    className="px-2.5 py-1 rounded-full border border-[var(--rw-border)] bg-[var(--rw-surface)] text-xs text-[var(--rw-text)] hover:bg-[var(--rw-surface-muted)] transition-colors cursor-pointer"
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab('ask')}
              className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-lg border border-[var(--rw-border)] bg-[var(--rw-surface)] text-xs font-medium text-[var(--rw-text)] hover:bg-[var(--rw-surface-muted)] cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              Switch to Ask AI for conversational recall
            </button>
          </div>
        )}

        {!isSearching && searchResults.length === 0 && (searchQuery || hasActiveFilters) && searchDurationMs !== null && (
          <div className="py-10 text-center space-y-2">
            <p className="text-sm font-medium">No matching memories found</p>
            <p className="text-xs text-[var(--rw-text-muted)]">
              Try fewer keywords, clear active filters, or verify the page was captured in Timeline.
            </p>
          </div>
        )}

        {searchResults.map((res, idx) => {
          const isSelected = idx === selectedIndex;
          return (
            <article
              key={res.document.id}
              onClick={() => setSelectedIndex(idx)}
              className={cn(
                'group rounded-lg border p-3 bg-[var(--rw-surface)] transition-colors',
                isSelected
                  ? 'border-zinc-400 dark:border-zinc-500'
                  : 'border-[var(--rw-border)] hover:border-zinc-300 dark:hover:border-zinc-700',
              )}
            >
              <div className="flex items-start justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    if (res.document.source === 'pdf_url' && res.pageNumber) {
                      openUrl(`${res.document.url.split('#')[0]}#page=${res.pageNumber}`);
                    } else {
                      openUrl(res.document.url);
                    }
                  }}
                  className="text-left flex-1 min-w-0 cursor-pointer"
                >
                  <h3 className="text-sm font-medium text-[var(--rw-text)] leading-snug line-clamp-2 hover:underline">
                    <HighlightedText text={res.document.title} terms={res.matchedTerms} />
                  </h3>
                  <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--rw-text-muted)] truncate">
                    <span className="truncate font-medium">
                      {res.document.source === 'pdf_file' ? 'Local PDF' : res.document.domain}
                    </span>
                    {res.pageNumber && (
                      <>
                        <span>•</span>
                        <span>p. {res.pageNumber}</span>
                      </>
                    )}
                    <span>•</span>
                    <span>{formatRelativeDate(res.document.lastVisitedAt)}</span>
                  </div>
                </button>

                <div className="flex items-center gap-1 shrink-0">
                  {isSafeHttpUrl(res.document.url) && (
                    <button
                      type="button"
                      onClick={() => {
                        if (res.document.source === 'pdf_url' && res.pageNumber) {
                          openUrl(`${res.document.url.split('#')[0]}#page=${res.pageNumber}`);
                        } else {
                          openUrl(res.document.url);
                        }
                      }}
                      title="Open page"
                      aria-label={`Open ${res.document.title}`}
                      className="p-1.5 rounded text-[var(--rw-text-muted)] hover:text-[var(--rw-text)] hover:bg-[var(--rw-surface-muted)] cursor-pointer"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                  )}
                  {collections.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setTopicPickerDocId((prev) =>
                          prev === res.document.id ? null : res.document.id,
                        )
                      }
                      title="Add to topic collection"
                      aria-label={`Add ${res.document.title} to topic`}
                      aria-expanded={topicPickerDocId === res.document.id}
                      className={cn(
                        'p-1.5 rounded hover:bg-[var(--rw-surface-muted)] cursor-pointer',
                        topicPickerDocId === res.document.id
                          ? 'text-[var(--rw-text)] bg-[var(--rw-surface-muted)]'
                          : 'text-[var(--rw-text-muted)] hover:text-[var(--rw-text)]',
                      )}
                    >
                      <FolderPlus className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void deleteDocument(res.document.id)}
                    title="Delete memory"
                    aria-label={`Delete ${res.document.title}`}
                    className="p-1.5 rounded text-[var(--rw-text-muted)] hover:text-red-600 dark:hover:text-red-400 hover:bg-[var(--rw-surface-muted)] cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <p className="mt-2 text-xs text-[var(--rw-text-muted)] leading-relaxed line-clamp-3">
                <HighlightedText text={res.snippet} terms={res.matchedTerms} />
              </p>

              <div className="mt-2 flex items-center justify-between gap-2 text-[10px] text-[var(--rw-text-muted)] flex-wrap">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="px-1.5 py-0.5 rounded bg-[var(--rw-surface-muted)] capitalize">
                    {res.document.category}
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-[var(--rw-surface-muted)]">
                    {indexingLabel(res.document.indexingStatus)}
                  </span>
                  {res.matchReasons?.slice(0, 2).map((reason) => (
                    <span
                      key={reason}
                      className="px-1.5 py-0.5 rounded border border-[var(--rw-border)] text-[var(--rw-text-muted)]"
                    >
                      {reason}
                    </span>
                  ))}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void toggleRelated(res.document.id)}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-[var(--rw-border)] hover:bg-[var(--rw-surface-muted)] cursor-pointer"
                  >
                    <Network className="w-2.5 h-2.5" />
                    Related
                  </button>
                  {res.document.visitCount > 1 && (
                    <span>{res.document.visitCount} visits</span>
                  )}
                </div>
              </div>

              {topicPickerDocId === res.document.id && collections.length > 0 && (
                <div className="mt-2 pt-2 border-t border-[var(--rw-border)] space-y-1.5 text-[11px]">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-[var(--rw-text)]">Add to topic collection</span>
                    <button
                      type="button"
                      onClick={() => setTopicPickerDocId(null)}
                      aria-label="Close topic picker"
                      className="text-[var(--rw-text-muted)] hover:text-[var(--rw-text)] cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {collections.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => {
                          void addToCollection(c.id, res.document.id);
                          setTopicPickerDocId(null);
                        }}
                        className="px-2 py-0.5 rounded-full border border-[var(--rw-border)] bg-[var(--rw-bg)] hover:bg-[var(--rw-surface-muted)] cursor-pointer truncate max-w-[160px]"
                      >
                        + {c.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {expandedRelatedDocId === res.document.id && (
                <div className="mt-2 pt-2 border-t border-[var(--rw-border)] space-y-1.5 text-[11px]">
                  <p className="font-medium text-[var(--rw-text)]">Related memories</p>
                  {loadingRelatedDocId === res.document.id && (
                    <p className="text-[var(--rw-text-muted)]">Finding connected memories…</p>
                  )}
                  {loadingRelatedDocId !== res.document.id &&
                    (relatedByDoc[res.document.id]?.length ?? 0) === 0 && (
                      <p className="text-[var(--rw-text-muted)]">
                        No strongly connected pages found yet.
                      </p>
                    )}
                  {relatedByDoc[res.document.id]?.map((rel) => (
                    <button
                      key={rel.document.id}
                      type="button"
                      onClick={() => openUrl(rel.document.url)}
                      className="w-full text-left p-1.5 rounded bg-[var(--rw-surface-muted)] hover:opacity-85 cursor-pointer space-y-0.5"
                    >
                      <p className="font-medium text-[var(--rw-text)] truncate">{rel.document.title}</p>
                      <p className="text-[10px] text-[var(--rw-text-muted)] truncate">
                        {rel.document.domain} · {rel.reasons.slice(0, 2).join(' · ')}
                      </p>
                    </button>
                  ))}
                </div>
              )}
            </article>
          );
        })}
      </div>
    </div>
  );
};
