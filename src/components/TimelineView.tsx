import React, { useEffect, useState } from 'react';
import { Clock, ExternalLink, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import { isSafeHttpUrl } from '@/lib/url-guard';
import { useRewindStore } from '@/state/useRewindStore';
import type { DocumentRecord, PageCategory } from '@/types/domain';

function formatDayGroup(ts: number): string {
  const d = new Date(ts);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);

  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

export const TimelineView: React.FC = () => {
  const { timelineDocs, timelineTotal, isLoadingTimeline, loadTimeline, deleteDocument } =
    useRewindStore();

  const [domainFilter, setDomainFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<PageCategory | ''>('');

  useEffect(() => {
    void loadTimeline(
      domainFilter.trim() || undefined,
      (categoryFilter || undefined) as PageCategory | undefined,
    );
  }, [domainFilter, categoryFilter, loadTimeline]);

  const openUrl = (url: string) => {
    if (!isSafeHttpUrl(url)) return;
    if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
      void chrome.tabs.create({ url });
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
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
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-[var(--rw-text-muted)]">
            {timelineTotal} saved memor{timelineTotal === 1 ? 'y' : 'ies'}
          </span>
          <button
            type="button"
            onClick={() =>
              void loadTimeline(
                domainFilter.trim() || undefined,
                (categoryFilter || undefined) as PageCategory | undefined,
              )
            }
            aria-label="Refresh timeline"
            className="p-1.5 rounded border border-[var(--rw-border)] text-[var(--rw-text-muted)] hover:text-[var(--rw-text)] cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
        <div className="flex gap-2 text-xs">
          <input
            type="text"
            value={domainFilter}
            onChange={(e) => setDomainFilter(e.target.value)}
            placeholder="Filter by domain…"
            aria-label="Timeline domain filter"
            className="flex-1 px-2.5 py-1.5 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)] text-[var(--rw-text)]"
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
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-4">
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
                  className="rounded-lg border border-[var(--rw-border)] bg-[var(--rw-surface)] p-2.5 flex items-start justify-between gap-2"
                >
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
                    <button
                      type="button"
                      onClick={() => openUrl(doc.url)}
                      aria-label={`Open ${doc.title}`}
                      className="p-1.5 rounded text-[var(--rw-text-muted)] hover:text-[var(--rw-text)] hover:bg-[var(--rw-surface-muted)] cursor-pointer"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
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
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
};
