import React, { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, Clock, ExternalLink, History, Layers, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import type { TextVersionDiff } from '@/capture/version-diff';
import { cn } from '@/lib/cn';
import { isSafeHttpUrl } from '@/lib/url-guard';
import { useRewindStore } from '@/state/useRewindStore';
import type { DocumentRecord, DocumentVersionRecord, PageCategory } from '@/types/domain';

function formatDayGroup(ts: number): string {
  const d = new Date(ts);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);

  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

export const TimelineView: React.FC = () => {
  const {
    timelineDocs,
    timelineTotal,
    isLoadingTimeline,
    sessions,
    isLoadingSessions,
    loadTimeline,
    loadSessions,
    deleteDocument,
    getDocumentVersions,
  } = useRewindStore();

  const [viewMode, setViewMode] = useState<'visits' | 'sessions'>('visits');
  const [domainFilter, setDomainFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<PageCategory | ''>('');
  const [sessionSearch, setSessionSearch] = useState('');
  const [expandedSessionId, setExpandedSessionId] = useState<string | null>(null);
  const [selectedUrls, setSelectedUrls] = useState<Record<string, boolean>>({});
  const [confirmReopenSessionId, setConfirmReopenSessionId] = useState<string | null>(null);
  const [expandedVersionDocId, setExpandedVersionDocId] = useState<string | null>(null);
  const [versionsByDoc, setVersionsByDoc] = useState<
    Record<string, Array<DocumentVersionRecord & { diffFromPreviousOrCurrent: TextVersionDiff }>>
  >({});

  const toggleVersions = async (docId: string) => {
    if (expandedVersionDocId === docId) {
      setExpandedVersionDocId(null);
      return;
    }
    setExpandedVersionDocId(docId);
    const loaded = await getDocumentVersions(docId);
    setVersionsByDoc((prev) => ({ ...prev, [docId]: loaded }));
  };

  useEffect(() => {
    if (viewMode === 'visits') {
      void loadTimeline(
        domainFilter.trim() || undefined,
        (categoryFilter || undefined) as PageCategory | undefined,
      );
    } else {
      void loadSessions(sessionSearch.trim() || undefined);
    }
  }, [viewMode, domainFilter, categoryFilter, sessionSearch, loadTimeline, loadSessions]);

  const openUrl = (url: string) => {
    if (!isSafeHttpUrl(url)) return;
    if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
      void chrome.tabs.create({ url });
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  const toggleSelectUrl = (url: string) => {
    setSelectedUrls((prev) => ({ ...prev, [url]: !prev[url] }));
    setConfirmReopenSessionId(null);
  };

  const reopenUrls = (urls: string[]) => {
    const safe = urls.filter((u) => isSafeHttpUrl(u)).slice(0, 12);
    for (const u of safe) {
      openUrl(u);
    }
    setConfirmReopenSessionId(null);
  };

  // Group documents by day
  const groups: Array<{ label: string; items: DocumentRecord[] }> = [];
  const byLabel = new Map<string, DocumentRecord[]>();
  for (const doc of timelineDocs) {
    const label = formatDayGroup(doc.lastVisitedAt);
    let arr = byLabel.get(label);
    if (!arr) {
      arr = [];
      byLabel.set(label, arr);
      groups.push({ label, items: arr });
    }
    arr.push(doc);
  }

  return (
    <div className="flex flex-col h-full">
      <div className="p-3 border-b border-[var(--rw-border)] bg-[var(--rw-surface)] space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex rounded-lg border border-[var(--rw-border)] bg-[var(--rw-bg)] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setViewMode('visits')}
              className={cn(
                'px-2 py-1 rounded-md font-medium inline-flex items-center gap-1 cursor-pointer',
                viewMode === 'visits'
                  ? 'bg-[var(--rw-surface)] text-[var(--rw-text)] shadow-xs'
                  : 'text-[var(--rw-text-muted)]',
              )}
            >
              <Clock className="w-3 h-3" />
              Visits ({timelineTotal})
            </button>
            <button
              type="button"
              onClick={() => setViewMode('sessions')}
              className={cn(
                'px-2 py-1 rounded-md font-medium inline-flex items-center gap-1 cursor-pointer',
                viewMode === 'sessions'
                  ? 'bg-[var(--rw-surface)] text-[var(--rw-text)] shadow-xs'
                  : 'text-[var(--rw-text-muted)]',
              )}
            >
              <Layers className="w-3 h-3" />
              Sessions
            </button>
          </div>

          <button
            type="button"
            onClick={() =>
              viewMode === 'visits'
                ? void loadTimeline(
                    domainFilter.trim() || undefined,
                    (categoryFilter || undefined) as PageCategory | undefined,
                  )
                : void loadSessions(sessionSearch.trim() || undefined)
            }
            aria-label="Refresh timeline or sessions"
            className="p-1.5 rounded border border-[var(--rw-border)] text-[var(--rw-text-muted)] hover:text-[var(--rw-text)] cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>

        {viewMode === 'visits' ? (
          <div className="flex gap-1.5 text-xs min-w-0">
            <input
              type="text"
              value={domainFilter}
              onChange={(e) => setDomainFilter(e.target.value)}
              placeholder="Filter by domain…"
              aria-label="Timeline domain filter"
              className="flex-1 min-w-0 px-2.5 py-1.5 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)] text-[var(--rw-text)]"
            />
            <select
              aria-label="Timeline category filter"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value as PageCategory | '')}
              className="px-2 py-1.5 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)] text-[var(--rw-text)]"
            >
              <option value="">All types</option>
              <option value="article">Article</option>
              <option value="documentation">Docs</option>
              <option value="blog">Blog</option>
              <option value="product">Product</option>
              <option value="job">Job</option>
              <option value="forum">Forum</option>
              <option value="reference">Reference</option>
              <option value="general">General</option>
            </select>
          </div>
        ) : (
          <input
            type="text"
            value={sessionSearch}
            onChange={(e) => setSessionSearch(e.target.value)}
            placeholder="Filter sessions by topic, domain, or title…"
            aria-label="Filter browsing sessions"
            className="w-full px-2.5 py-1.5 text-xs rounded border border-[var(--rw-border)] bg-[var(--rw-bg)] text-[var(--rw-text)]"
          />
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-4">
        {viewMode === 'visits' ? (
          <>
            {isLoadingTimeline && (
              <div className="py-10 flex items-center justify-center gap-2 text-xs text-[var(--rw-text-muted)]">
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Loading timeline…</span>
              </div>
            )}

            {!isLoadingTimeline && timelineDocs.length === 0 && (
              <div className="py-10 text-center space-y-2">
                <Clock className="w-6 h-6 mx-auto text-[var(--rw-text-muted)]" />
                <p className="text-sm font-medium">No memories recorded yet</p>
                <p className="text-xs text-[var(--rw-text-muted)]">
                  Browse eligible pages with recording enabled, or import history metadata in Settings.
                </p>
              </div>
            )}

            {groups.map((group) => (
              <section key={group.label} className="space-y-2">
                <h2 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--rw-text-muted)] px-0.5">
                  {group.label}
                </h2>
                <div className="space-y-1.5">
                  {group.items.map((doc) => (
                    <div
                      key={doc.id}
                      className="rounded-lg border border-[var(--rw-border)] bg-[var(--rw-surface)] p-2.5 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => openUrl(doc.url)}
                          className="text-left flex-1 min-w-0 cursor-pointer"
                        >
                          <p className="text-xs font-medium text-[var(--rw-text)] truncate hover:underline">
                            {doc.title}
                          </p>
                          <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--rw-text-muted)]">
                            <span className="truncate">{doc.domain}</span>
                            <span>•</span>
                            <span>
                              {new Date(doc.lastVisitedAt).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </span>
                            <span>•</span>
                            <span className="capitalize">{doc.category}</span>
                          </div>
                        </button>
                        <div className="flex items-center gap-1 shrink-0">
                          {doc.visitCount > 1 && doc.source === 'captured' && (
                            <button
                              type="button"
                              onClick={() => void toggleVersions(doc.id)}
                              title="View captured page changes"
                              aria-label={`Versions for ${doc.title}`}
                              className="p-1.5 rounded text-[var(--rw-text-muted)] hover:text-[var(--rw-text)] hover:bg-[var(--rw-surface-muted)] cursor-pointer"
                            >
                              <History className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {isSafeHttpUrl(doc.url) && (
                            <button
                              type="button"
                              onClick={() => openUrl(doc.url)}
                              aria-label={`Open ${doc.title}`}
                              className="p-1.5 rounded text-[var(--rw-text-muted)] hover:text-[var(--rw-text)] hover:bg-[var(--rw-surface-muted)] cursor-pointer"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void deleteDocument(doc.id)}
                            aria-label={`Delete ${doc.title}`}
                            className="p-1.5 rounded text-[var(--rw-text-muted)] hover:text-red-600 hover:bg-[var(--rw-surface-muted)] cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {expandedVersionDocId === doc.id && (
                        <div className="pt-2 border-t border-[var(--rw-border)] space-y-2 text-[11px]">
                          {(versionsByDoc[doc.id]?.length ?? 0) === 0 ? (
                            <p className="text-[var(--rw-text-muted)]">
                              No content changes detected across visits.
                            </p>
                          ) : (
                            versionsByDoc[doc.id]!.map((ver) => (
                              <div key={ver.id} className="space-y-1">
                                <p className="font-medium text-[var(--rw-text)]">
                                  Previous snapshot ({new Date(ver.capturedAt).toLocaleString([], {
                                    month: 'short',
                                    day: 'numeric',
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  })})
                                </p>
                                {ver.diffFromPreviousOrCurrent.added.slice(0, 4).map((line, i) => (
                                  <p key={`a-${i}`} className="text-emerald-700 dark:text-emerald-300 line-clamp-2">
                                    + {line}
                                  </p>
                                ))}
                                {ver.diffFromPreviousOrCurrent.removed.slice(0, 4).map((line, i) => (
                                  <p key={`r-${i}`} className="text-red-700 dark:text-red-300 line-clamp-2">
                                    - {line}
                                  </p>
                                ))}
                              </div>
                            ))
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            ))}
          </>
        ) : (
          <>
            {isLoadingSessions && (
              <div className="py-10 flex items-center justify-center gap-2 text-xs text-[var(--rw-text-muted)]">
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Reconstructing browsing sessions…</span>
              </div>
            )}

            {!isLoadingSessions && sessions.length === 0 && (
              <div className="py-10 text-center space-y-2">
                <Layers className="w-6 h-6 mx-auto text-[var(--rw-text-muted)]" />
                <p className="text-sm font-medium">No browsing sessions found</p>
                <p className="text-xs text-[var(--rw-text-muted)]">
                  Sessions group consecutive visits automatically while respecting exclusions and deletions.
                </p>
              </div>
            )}

            <div className="space-y-2">
              {sessions.map((sess) => {
                const isExpanded = expandedSessionId === sess.id;
                const safePageUrls = sess.pages
                  .map((p) => p.document.url)
                  .filter((u) => isSafeHttpUrl(u));
                const chosenUrls = safePageUrls.filter((u) => selectedUrls[u]);
                const reopenCount = chosenUrls.length;

                return (
                  <div
                    key={sess.id}
                    className="rounded-lg border border-[var(--rw-border)] bg-[var(--rw-surface)] p-2.5 space-y-2"
                  >
                    <button
                      type="button"
                      onClick={() => setExpandedSessionId(isExpanded ? null : sess.id)}
                      className="w-full text-left flex items-start justify-between gap-2 cursor-pointer"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-medium text-[var(--rw-text)] leading-snug">
                          {sess.label}
                        </p>
                        <p className="text-[11px] text-[var(--rw-text-muted)] truncate mt-0.5">
                          {sess.domains.slice(0, 3).join(', ')}
                          {sess.domains.length > 3 ? ` +${sess.domains.length - 3}` : ''}
                        </p>
                      </div>
                      {isExpanded ? (
                        <ChevronDown className="w-4 h-4 text-[var(--rw-text-muted)] shrink-0" />
                      ) : (
                        <ChevronRight className="w-4 h-4 text-[var(--rw-text-muted)] shrink-0" />
                      )}
                    </button>

                    {isExpanded && (
                      <div className="pt-2 border-t border-[var(--rw-border)] space-y-2">
                        <div className="space-y-1.5">
                          {sess.pages.map((entry) => {
                            const safe = isSafeHttpUrl(entry.document.url);
                            return (
                              <div key={entry.document.id} className="flex items-center gap-2 text-xs">
                                {safe && (
                                  <input
                                    type="checkbox"
                                    checked={Boolean(selectedUrls[entry.document.url])}
                                    onChange={() => toggleSelectUrl(entry.document.url)}
                                    aria-label={`Select ${entry.document.title}`}
                                  />
                                )}
                                <button
                                  type="button"
                                  onClick={() => openUrl(entry.document.url)}
                                  className="flex-1 min-w-0 text-left truncate hover:underline cursor-pointer"
                                >
                                  {entry.document.title}
                                </button>
                                <span className="text-[10px] text-[var(--rw-text-muted)] shrink-0">
                                  {entry.document.domain}
                                </span>
                              </div>
                            );
                          })}
                        </div>

                        {reopenCount > 0 && (
                          <div className="flex items-center justify-between gap-2 pt-1 text-[11px]">
                            {confirmReopenSessionId === sess.id ? (
                              <>
                                <span className="text-[var(--rw-text-muted)]">
                                  Open {reopenCount} tab{reopenCount === 1 ? '' : 's'}?
                                </span>
                                <div className="flex gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => reopenUrls(chosenUrls)}
                                    className="px-2 py-1 rounded bg-[var(--rw-accent)] text-[var(--rw-accent-fg)] font-medium cursor-pointer"
                                  >
                                    Confirm Open
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmReopenSessionId(null)}
                                    className="px-2 py-1 rounded border border-[var(--rw-border)] cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </>
                            ) : (
                              <button
                                type="button"
                                onClick={() =>
                                  reopenCount === 1
                                    ? reopenUrls(chosenUrls)
                                    : setConfirmReopenSessionId(sess.id)
                                }
                                className="px-2.5 py-1 rounded border border-[var(--rw-border)] hover:bg-[var(--rw-surface-muted)] font-medium cursor-pointer"
                              >
                                Reopen Selected ({reopenCount})
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
