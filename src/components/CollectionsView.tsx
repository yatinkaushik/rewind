import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Edit2,
  ExternalLink,
  FolderPlus,
  GitMerge,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { isSafeHttpUrl } from '@/lib/url-guard';
import { useRewindStore } from '@/state/useRewindStore';

export const CollectionsView: React.FC = () => {
  const {
    settings,
    collections,
    activeCollectionId,
    collectionDocs,
    isLoadingCollections,
    loadCollections,
    selectCollection,
    createCollection,
    renameCollection,
    deleteCollection,
    removeFromCollection,
    mergeCollections,
    syncAutoCollections,
    updateSettings,
    setSearchFilters,
    setAskCollectionId,
    setActiveTab,
    runSearch,
  } = useRewindStore();

  const [newName, setNewName] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [mergeTargetId, setMergeTargetId] = useState('');
  const [syncMsg, setSyncMsg] = useState<string | null>(null);

  useEffect(() => {
    void loadCollections();
  }, [loadCollections]);

  const activeCollection = collections.find((c) => c.id === activeCollectionId) ?? null;

  const openUrl = (url: string) => {
    if (!isSafeHttpUrl(url)) return;
    if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
      void chrome.tabs.create({ url });
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) return;
    await createCollection(trimmed);
    setNewName('');
  };

  const handleSearchInCollection = (collectionId: string) => {
    setSearchFilters({ collectionId });
    setActiveTab('search');
    void runSearch('');
  };

  if (activeCollection) {
    const otherCollections = collections.filter((c) => c.id !== activeCollection.id);
    return (
      <div className="flex flex-col h-full">
        <div className="p-3 border-b border-[var(--rw-border)] bg-[var(--rw-surface)] space-y-2">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => void selectCollection(null)}
              className="inline-flex items-center gap-1 text-xs text-[var(--rw-text-muted)] hover:text-[var(--rw-text)] cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              All collections
            </button>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setAskCollectionId(activeCollection.id);
                  setActiveTab('ask');
                }}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[var(--rw-border)] bg-[var(--rw-bg)] text-[11px] font-medium hover:bg-[var(--rw-surface-muted)] cursor-pointer"
              >
                <Sparkles className="w-3 h-3" />
                Ask AI
              </button>
              <button
                type="button"
                onClick={() => handleSearchInCollection(activeCollection.id)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[var(--rw-border)] bg-[var(--rw-bg)] text-[11px] font-medium hover:bg-[var(--rw-surface-muted)] cursor-pointer"
              >
                <Search className="w-3 h-3" />
                Search inside
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold">{activeCollection.name}</h2>
              <p className="text-[11px] text-[var(--rw-text-muted)]">
                {activeCollection.kind === 'auto' ? 'Auto-suggested topic' : 'Manual collection'} ·{' '}
                {collectionDocs.length} page{collectionDocs.length === 1 ? '' : 's'}
              </p>
            </div>
            {otherCollections.length > 0 && (
              <div className="flex items-center gap-1">
                <select
                  aria-label="Merge into collection"
                  value={mergeTargetId}
                  onChange={(e) => setMergeTargetId(e.target.value)}
                  className="px-1.5 py-1 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)] text-[11px] max-w-[115px]"
                >
                  <option value="">Merge into…</option>
                  {otherCollections.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                {mergeTargetId && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = mergeTargetId;
                      setMergeTargetId('');
                      void mergeCollections(activeCollection.id, target);
                    }}
                    title="Merge collection"
                    className="p-1 rounded border border-[var(--rw-border)] hover:bg-[var(--rw-surface-muted)] cursor-pointer"
                  >
                    <GitMerge className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-2">
          {isLoadingCollections && (
            <p className="text-xs text-[var(--rw-text-muted)] py-6 text-center">Loading items…</p>
          )}
          {!isLoadingCollections && collectionDocs.length === 0 && (
            <p className="text-xs text-[var(--rw-text-muted)] py-8 text-center">
              No memories in this collection yet. Add pages from Search results.
            </p>
          )}
          {collectionDocs.map((doc) => (
            <div
              key={doc.id}
              className="rounded-lg border border-[var(--rw-border)] bg-[var(--rw-surface)] p-2.5 flex items-start justify-between gap-2"
            >
              <button
                type="button"
                onClick={() => openUrl(doc.url)}
                className="flex-1 min-w-0 text-left cursor-pointer"
              >
                <p className="text-xs font-medium text-[var(--rw-text)] line-clamp-1 hover:underline">
                  {doc.title}
                </p>
                <p className="text-[11px] text-[var(--rw-text-muted)] truncate mt-0.5">
                  {doc.domain} · {doc.category}
                </p>
              </button>
              <div className="flex items-center gap-1 shrink-0">
                {isSafeHttpUrl(doc.url) && (
                  <button
                    type="button"
                    onClick={() => openUrl(doc.url)}
                    title="Open page"
                    className="p-1 rounded text-[var(--rw-text-muted)] hover:text-[var(--rw-text)] cursor-pointer"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void removeFromCollection(activeCollection.id, doc.id)}
                  title="Remove from collection"
                  aria-label={`Remove ${doc.title} from collection`}
                  className="p-1 rounded text-[var(--rw-text-muted)] hover:text-red-600 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      <div className="p-3 border-b border-[var(--rw-border)] bg-[var(--rw-surface)] space-y-2.5">
        <form onSubmit={(e) => void handleCreate(e)} className="flex gap-1.5 min-w-0">
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="New collection (e.g. Docker Reading)"
            aria-label="New collection name"
            className="flex-1 min-w-0 px-2.5 py-1.5 text-xs rounded-lg border border-[var(--rw-border)] bg-[var(--rw-bg)] text-[var(--rw-text)]"
          />
          <button
            type="submit"
            disabled={!newName.trim()}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[var(--rw-accent)] text-[var(--rw-accent-fg)] text-xs font-medium disabled:opacity-50 cursor-pointer"
          >
            <FolderPlus className="w-3.5 h-3.5" />
            Add
          </button>
        </form>

        <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--rw-text-muted)]">
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={settings?.autoCollectionsEnabled !== false}
              onChange={(e) => void updateSettings({ autoCollectionsEnabled: e.target.checked })}
            />
            <span>Auto-suggested topics</span>
          </label>

          {settings?.autoCollectionsEnabled !== false && (
            <button
              type="button"
              onClick={async () => {
                const count = await syncAutoCollections();
                setSyncMsg(`Organized ${count} memory item${count === 1 ? '' : 's'}.`);
              }}
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)] hover:bg-[var(--rw-surface-muted)] cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" />
              Cluster topics
            </button>
          )}
        </div>
        {syncMsg && <p className="text-[11px] text-[var(--rw-text-muted)]">{syncMsg}</p>}
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-2">
        {collections.length === 0 && (
          <div className="py-10 text-center space-y-2 text-xs text-[var(--rw-text-muted)]">
            <p className="font-medium text-[var(--rw-text)]">No collections yet</p>
            <p>
              Create a manual collection above, or index at least 2 related pages so Rewind groups them into a topic cluster.
            </p>
          </div>
        )}

        {collections.map((col) => (
          <div
            key={col.id}
            className="rounded-lg border border-[var(--rw-border)] bg-[var(--rw-surface)] p-2.5 space-y-1.5"
          >
            <div className="flex items-center justify-between gap-2">
              {editingId === col.id ? (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (editName.trim()) {
                      await renameCollection(col.id, editName.trim());
                    }
                    setEditingId(null);
                  }}
                  className="flex-1 flex items-center gap-1"
                >
                  <input
                    type="text"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    aria-label="Rename collection"
                    className="flex-1 px-2 py-1 text-xs rounded border border-[var(--rw-border)] bg-[var(--rw-bg)]"
                  />
                  <button type="submit" aria-label="Save name" className="p-1 cursor-pointer">
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => void selectCollection(col.id)}
                  className="flex-1 min-w-0 text-left cursor-pointer"
                >
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-medium text-[var(--rw-text)] truncate hover:underline">
                      {col.name}
                    </span>
                    <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[var(--rw-surface-muted)] text-[10px] text-[var(--rw-text-muted)] shrink-0">
                      {col.kind === 'auto' && <Sparkles className="w-2.5 h-2.5" />}
                      {col.kind === 'auto' ? 'Suggested' : 'Manual'}
                    </span>
                  </div>
                </button>
              )}

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setEditingId(col.id);
                    setEditName(col.name);
                  }}
                  title="Rename collection"
                  aria-label={`Rename ${col.name}`}
                  className="p-1 rounded text-[var(--rw-text-muted)] hover:text-[var(--rw-text)] cursor-pointer"
                >
                  <Edit2 className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => void deleteCollection(col.id, false)}
                  title="Remove collection (keeps memories)"
                  aria-label={`Delete collection ${col.name}`}
                  className="p-1 rounded text-[var(--rw-text-muted)] hover:text-red-600 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between text-[11px] text-[var(--rw-text-muted)]">
              <span>
                {col.documentCount} memor{col.documentCount === 1 ? 'y' : 'ies'}
              </span>
              {col.keywords.length > 0 && (
                <span className="truncate max-w-[180px]">{col.keywords.slice(0, 3).join(' · ')}</span>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
