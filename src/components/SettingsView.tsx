import React, { useEffect, useRef, useState } from 'react';
import {
  Cpu,
  Download,
  History,
  Plus,
  RotateCcw,
  Shield,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { EMBEDDING_MODEL_REGISTRY, getEmbeddingModelSpec } from '@/ai/constants';
import {
  parseAndPreviewBackup,
  restorePortableBackup,
  type BackupPreviewSummary,
} from '@/db/backup';
import { getDb } from '@/db/schema';
import { sendRuntimeMessage } from '@/lib/messaging';
import { useRewindStore } from '@/state/useRewindStore';
import type { ThemePreference } from '@/types/domain';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const SettingsView: React.FC = () => {
  const {
    settings,
    modelStatus,
    storageStats,
    blockedDomains,
    activeTabDomain,
    updateSettings,
    setGeminiApiKey,
    clearGeminiApiKey,
    toggleSiteRecording,
    addBlockedDomain,
    removeBlockedDomain,
    warmupEmbeddings,
    switchEmbeddingModel,
    importHistory,
    exportData,
    clearAllData,
    refreshStatsAndModel,
  } = useRewindStore();

  const [newBlockDomain, setNewBlockDomain] = useState('');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [persistKey, setPersistKey] = useState(Boolean(settings?.persistGeminiKeyLocally));
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [exportIncludeEmbeddings, setExportIncludeEmbeddings] = useState(false);
  const [exportIncludeChats, setExportIncludeChats] = useState(true);
  const [backupPreview, setBackupPreview] = useState<BackupPreviewSummary | null>(null);
  const [isRestoring, setIsRestoring] = useState(false);
  const [restoreProgress, setRestoreProgress] = useState<string | null>(null);
  const restoreAbortRef = useRef<AbortController | null>(null);
  const backupFileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void refreshStatsAndModel();
  }, [refreshStatsAndModel]);

  useEffect(() => {
    setPersistKey(Boolean(settings?.persistGeminiKeyLocally));
  }, [settings?.persistGeminiKeyLocally]);

  if (!settings) return null;

  const isSiteDisabled = activeTabDomain
    ? settings.perSiteDisabledDomains.includes(activeTabDomain)
    : false;

  const handleAddBlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBlockDomain.trim()) return;
    await addBlockedDomain(newBlockDomain.trim());
    setNewBlockDomain('');
  };

  const handleImportHistory = async () => {
    setStatusNote(null);
    try {
      if (typeof chrome !== 'undefined' && chrome.permissions?.request) {
        const granted = await chrome.permissions.request({ permissions: ['history'] });
        if (!granted) {
          setStatusNote('History permission was not granted.');
          return;
        }
      }
      const res = await importHistory(30);
      setStatusNote(
        `Imported ${res.imported} history metadata entries (${res.skippedExisting} already captured).`,
      );
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : 'History import failed.');
    }
  };

  const handleExport = async () => {
    const data = await exportData({
      includeEmbeddings: exportIncludeEmbeddings,
      includeConversations: exportIncludeChats,
    });
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `rewind-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setStatusNote('Exported portable backup JSON (API keys excluded).');
  };

  const handleBackupFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 50 * 1024 * 1024) {
      setStatusNote('Backup file exceeds 50 MB limit.');
      return;
    }
    const text = await file.text();
    const preview = parseAndPreviewBackup(text);
    setBackupPreview(preview);
    if (backupFileRef.current) backupFileRef.current.value = '';
  };

  const handleRunRestore = async (mode: 'merge' | 'skip_existing') => {
    if (!backupPreview?.valid || !backupPreview.payload) return;
    const ctrl = new AbortController();
    restoreAbortRef.current = ctrl;
    setIsRestoring(true);
    setRestoreProgress('Validating & restoring memories…');
    try {
      const res = await restorePortableBackup(getDb(), backupPreview.payload, {
        mode,
        includeConversations: backupPreview.includesConversations,
        signal: ctrl.signal,
        onProgress: (pct, msg) => setRestoreProgress(`${pct}% — ${msg}`),
      });
      await sendRuntimeMessage({ type: 'TRIGGER_QUEUE_PROCESSING' }).catch(() => undefined);
      await refreshStatsAndModel();
      setBackupPreview(null);
      setRestoreProgress(null);
      setStatusNote(
        res.cancelled
          ? `Restore cancelled after ${res.restoredDocuments} page(s).`
          : `Restored ${res.restoredDocuments} page(s), ${res.restoredCollections} collection(s), ${res.queuedReindexJobs} queued for semantic re-indexing (${res.skippedExisting} preserved).`,
      );
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : 'Backup restore failed.');
    } finally {
      setIsRestoring(false);
    }
  };

  const handleSaveCloudConfig = async () => {
    if (apiKeyInput.trim()) {
      await setGeminiApiKey(apiKeyInput.trim(), persistKey);
      setApiKeyInput('');
      setStatusNote(
        persistKey
          ? 'Gemini API key saved locally in browser IndexedDB.'
          : 'Gemini API key stored for this browser session only.',
      );
    } else {
      await updateSettings({ persistGeminiKeyLocally: persistKey });
      setStatusNote('Cloud AI storage preference updated.');
    }
  };

  return (
    <div className="h-full overflow-y-auto p-3 space-y-4 text-xs">
      {statusNote && (
        <div className="p-2.5 rounded-lg border border-[var(--rw-border)] bg-[var(--rw-surface)] text-[var(--rw-text)]">
          {statusNote}
        </div>
      )}

      {/* Recording Controls */}
      <section className="rounded-lg border border-[var(--rw-border)] bg-[var(--rw-surface)] p-3 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold">Recording</h2>
            <p className="text-[11px] text-[var(--rw-text-muted)]">
              Capture eligible webpages locally while browsing
            </p>
          </div>
          <input
            type="checkbox"
            aria-label="Enable recording"
            checked={settings.recordingEnabled}
            onChange={(e) =>
              void updateSettings({
                recordingEnabled: e.target.checked,
                recordingConsentGranted: settings.recordingConsentGranted || e.target.checked,
              })
            }
            className="w-4 h-4 accent-zinc-900 dark:accent-zinc-100 cursor-pointer"
          />
        </div>

        {activeTabDomain && (
          <div className="pt-2 border-t border-[var(--rw-border)] flex items-center justify-between gap-2">
            <span className="truncate text-[11px]">
              Current site: <strong>{activeTabDomain}</strong>
            </span>
            <button
              type="button"
              onClick={() => void toggleSiteRecording(activeTabDomain, isSiteDisabled)}
              className="px-2.5 py-1 rounded border border-[var(--rw-border)] hover:bg-[var(--rw-surface-muted)] text-[11px] font-medium cursor-pointer shrink-0"
            >
              {isSiteDisabled ? 'Resume on this site' : 'Pause on this site'}
            </button>
          </div>
        )}
      </section>

      {/* Privacy & Sensitive Exclusions */}
      <section className="rounded-lg border border-[var(--rw-border)] bg-[var(--rw-surface)] p-3 space-y-3">
        <div className="flex items-center gap-2">
          <Shield className="w-4 h-4 text-[var(--rw-text-muted)]" />
          <h2 className="text-sm font-semibold">Privacy & Exclusions</h2>
        </div>

        <label className="flex items-center justify-between gap-2 cursor-pointer">
          <div>
            <p className="font-medium">Automatic sensitive-site exclusions</p>
            <p className="text-[11px] text-[var(--rw-text-muted)]">
              Excludes banking, webmail, private messaging, auth, checkout, and password fields.
              Incognito windows are never recorded.
            </p>
          </div>
          <input
            type="checkbox"
            checked={settings.sensitiveExclusionsEnabled}
            onChange={(e) => void updateSettings({ sensitiveExclusionsEnabled: e.target.checked })}
            className="w-4 h-4 accent-zinc-900 dark:accent-zinc-100 shrink-0"
          />
        </label>

        <form onSubmit={handleAddBlock} className="flex gap-1.5">
          <input
            type="text"
            value={newBlockDomain}
            onChange={(e) => setNewBlockDomain(e.target.value)}
            placeholder="Block domain (e.g. internal.corp)"
            aria-label="Add blocked domain"
            className="flex-1 px-2.5 py-1.5 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)] text-[var(--rw-text)]"
          />
          <button
            type="submit"
            className="px-2.5 py-1.5 rounded bg-[var(--rw-accent)] text-[var(--rw-accent-fg)] font-medium inline-flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            Add
          </button>
        </form>

        {blockedDomains.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {blockedDomains.map((b) => (
              <span
                key={b.domain}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--rw-surface-muted)] border border-[var(--rw-border)] text-[11px]"
              >
                {b.domain}
                <button
                  type="button"
                  onClick={() => void removeBlockedDomain(b.domain)}
                  aria-label={`Remove ${b.domain}`}
                  className="text-[var(--rw-text-muted)] hover:text-[var(--rw-text)] cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
          </div>
        )}
      </section>

      {/* Local AI & Storage */}
      <section className="rounded-lg border border-[var(--rw-border)] bg-[var(--rw-surface)] p-3 space-y-3">
        <div className="flex items-center gap-2">
          <Cpu className="w-4 h-4 text-[var(--rw-text-muted)]" />
          <h2 className="text-sm font-semibold">Local AI & Storage</h2>
        </div>

        <div className="p-2.5 rounded bg-[var(--rw-surface-muted)] space-y-1 text-[11px]">
          <div className="flex justify-between">
            <span className="text-[var(--rw-text-muted)]">Embedding model</span>
            <span className="font-medium">{modelStatus?.modelId ?? settings.embeddingModel}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-[var(--rw-text-muted)]">Model status</span>
            <span className="font-medium capitalize">
              {modelStatus?.state.replace('_', ' ') ?? 'idle'}
              {modelStatus?.backend && modelStatus.backend !== 'none'
                ? ` (${modelStatus.backend})`
                : ''}
            </span>
          </div>
          {storageStats && (
            <>
              <div className="flex justify-between">
                <span className="text-[var(--rw-text-muted)]">Saved pages / chunks</span>
                <span>
                  {storageStats.documentCount} pages · {storageStats.chunkCount} chunks (
                  {storageStats.embeddingCount} embedded)
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--rw-text-muted)]">Storage usage</span>
                <span>
                  {formatBytes(storageStats.estimatedBytes)} / {settings.storageBudgetMb} MB budget
                </span>
              </div>
            </>
          )}
        </div>

        <div className="space-y-1.5">
          <label className="block space-y-1">
            <span className="text-[11px] text-[var(--rw-text-muted)]">Local AI Embedding Model</span>
            <select
              aria-label="Select local embedding model"
              value={settings.embeddingModel}
              onChange={async (e) => {
                const nextId = e.target.value;
                const spec = getEmbeddingModelSpec(nextId);
                setStatusNote(
                  `Switching to ${spec.id} (~${spec.approxDownloadMb} MB download). Re-indexing queued in background...`,
                );
                const mig = await switchEmbeddingModel(nextId);
                setStatusNote(
                  `Active model: ${spec.id}. ${mig.requeuedDocuments} existing page(s) queued for background re-embedding; keyword search remains active.`,
                );
              }}
              className="w-full px-2 py-1.5 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)]"
            >
              {Object.values(EMBEDDING_MODEL_REGISTRY).map((spec) => (
                <option key={spec.id} value={spec.id}>
                  {spec.label}
                </option>
              ))}
            </select>
          </label>
          <p className="text-[10px] text-[var(--rw-text-muted)]">
            {getEmbeddingModelSpec(settings.embeddingModel).description}
          </p>
        </div>

        <button
          type="button"
          onClick={() => void warmupEmbeddings()}
          className="w-full py-1.5 px-3 rounded border border-[var(--rw-border)] hover:bg-[var(--rw-surface-muted)] font-medium cursor-pointer"
        >
          Initialize / Warm Up Local Embedding Model
        </button>

        <div className="grid grid-cols-3 gap-2">
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--rw-text-muted)]">Retention (days)</span>
            <input
              type="number"
              min={7}
              max={3650}
              value={settings.retentionDays}
              onChange={(e) =>
                void updateSettings({
                  retentionDays: Math.max(7, Math.min(3650, Number(e.target.value) || 90)),
                })
              }
              className="w-full px-2 py-1.5 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--rw-text-muted)]">Budget (MB)</span>
            <input
              type="number"
              min={50}
              max={5000}
              value={settings.storageBudgetMb}
              onChange={(e) =>
                void updateSettings({
                  storageBudgetMb: Math.max(50, Math.min(5000, Number(e.target.value) || 500)),
                })
              }
              className="w-full px-2 py-1.5 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--rw-text-muted)]">Page Versions</span>
            <input
              type="number"
              min={0}
              max={20}
              value={settings.maxVersionsPerDoc ?? 5}
              onChange={(e) =>
                void updateSettings({
                  maxVersionsPerDoc: Math.max(0, Math.min(20, Number(e.target.value) || 0)),
                })
              }
              className="w-full px-2 py-1.5 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)]"
            />
          </label>
        </div>

        <label className="block space-y-1">
          <span className="text-[11px] text-[var(--rw-text-muted)]">Theme</span>
          <select
            value={settings.theme}
            onChange={(e) => void updateSettings({ theme: e.target.value as ThemePreference })}
            className="w-full px-2 py-1.5 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)]"
          >
            <option value="system">System default</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </label>
      </section>

      {/* Optional Cloud AI (Gemini) */}
      <section className="rounded-lg border border-[var(--rw-border)] bg-[var(--rw-surface)] p-3 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Optional Cloud AI (Gemini)</h2>
          {settings.hasGeminiApiKey && (
            <span className="px-2 py-0.5 rounded-full bg-[var(--rw-surface-muted)] text-[10px] font-medium">
              Key configured ({settings.persistGeminiKeyLocally ? 'persistent' : 'session-only'})
            </span>
          )}
        </div>
        <p className="text-[11px] text-[var(--rw-text-muted)] leading-relaxed">
          Disabled by default. If enabled, only your question and top matching sanitized memory
          snippets (up to 5 pages) are sent to Google Gemini when you explicitly submit in Ask AI.
          Keys default to session-only memory and are cleared when the browser closes unless you
          opt in to local persistence (IndexedDB is unencrypted beyond OS profile isolation). Keys
          are always excluded from exports and logs.
        </p>

        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={settings.cloudOptInConfirmed}
            onChange={(e) =>
              void updateSettings({
                cloudOptInConfirmed: e.target.checked,
                aiMode: e.target.checked && settings.hasGeminiApiKey ? 'cloud_gemini' : 'local_extractive',
              })
            }
          />
          <span>I opt in to sending bounded query context to Gemini</span>
        </label>

        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={persistKey}
            onChange={(e) => {
              const checked = e.target.checked;
              setPersistKey(checked);
              void updateSettings({ persistGeminiKeyLocally: checked });
            }}
          />
          <span>Remember API key across browser restarts (optional)</span>
        </label>

        <input
          type="password"
          value={apiKeyInput}
          onChange={(e) => setApiKeyInput(e.target.value)}
          placeholder={settings.hasGeminiApiKey ? 'Enter new key to replace existing key' : 'Paste your Gemini API key (optional)'}
          aria-label="Gemini API key"
          className="w-full px-2.5 py-1.5 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)]"
        />

        <div className="flex flex-wrap gap-2">
          <select
            aria-label="Gemini model"
            value={settings.geminiModel}
            onChange={(e) => void updateSettings({ geminiModel: e.target.value })}
            className="flex-1 min-w-[140px] px-2 py-1.5 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)]"
          >
            <option value="gemini-2.5-flash">gemini-2.5-flash</option>
            <option value="gemini-2.5-pro">gemini-2.5-pro</option>
          </select>
          <button
            type="button"
            onClick={() => void handleSaveCloudConfig()}
            className="px-3 py-1.5 rounded bg-[var(--rw-accent)] text-[var(--rw-accent-fg)] font-medium cursor-pointer"
          >
            Save
          </button>
          {settings.hasGeminiApiKey && (
            <button
              type="button"
              onClick={async () => {
                await clearGeminiApiKey();
                setApiKeyInput('');
                setStatusNote('Gemini API key cleared.');
              }}
              className="px-2.5 py-1.5 rounded border border-[var(--rw-border)] hover:bg-[var(--rw-surface-muted)] cursor-pointer"
            >
              Clear Key
            </button>
          )}
        </div>
      </section>

      {/* Data Management & Portable Backup */}
      <section className="rounded-lg border border-[var(--rw-border)] bg-[var(--rw-surface)] p-3 space-y-2.5">
        <h2 className="text-sm font-semibold">Backup, Restore & History</h2>
        <p className="text-[11px] text-[var(--rw-text-muted)] leading-relaxed">
          Exported backups contain plain-text titles, URLs, and captured text (sensitive! Store securely). API keys and tokens are always excluded.
        </p>

        <div className="space-y-1 text-[11px]">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={exportIncludeEmbeddings}
              onChange={(e) => setExportIncludeEmbeddings(e.target.checked)}
            />
            <span>Include vector embeddings (larger file, instant restore)</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={exportIncludeChats}
              onChange={(e) => setExportIncludeChats(e.target.checked)}
            />
            <span>Include Ask AI conversation history</span>
          </label>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          <button
            type="button"
            onClick={() => void handleImportHistory()}
            className="flex items-center justify-center gap-1 py-2 px-1.5 rounded border border-[var(--rw-border)] hover:bg-[var(--rw-surface-muted)] cursor-pointer text-[11px]"
          >
            <History className="w-3.5 h-3.5 shrink-0" />
            <span>History</span>
          </button>
          <button
            type="button"
            onClick={() => void handleExport()}
            className="flex items-center justify-center gap-1 py-2 px-1.5 rounded border border-[var(--rw-border)] hover:bg-[var(--rw-surface-muted)] cursor-pointer text-[11px]"
          >
            <Download className="w-3.5 h-3.5 shrink-0" />
            <span>Export</span>
          </button>
          <label className="flex items-center justify-center gap-1 py-2 px-1.5 rounded border border-[var(--rw-border)] hover:bg-[var(--rw-surface-muted)] cursor-pointer text-[11px]">
            <Upload className="w-3.5 h-3.5 shrink-0" />
            <span>Restore</span>
            <input
              ref={backupFileRef}
              type="file"
              accept="application/json,.json"
              onChange={(e) => void handleBackupFileSelected(e)}
              className="hidden"
            />
          </label>
        </div>

        {backupPreview && (
          <div className="p-2.5 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)] space-y-2 text-[11px]">
            {!backupPreview.valid ? (
              <div className="space-y-1 text-red-600 dark:text-red-400">
                <p className="font-semibold">Invalid backup file</p>
                {backupPreview.errors.map((err) => (
                  <p key={err}>{err}</p>
                ))}
                <button
                  type="button"
                  onClick={() => setBackupPreview(null)}
                  className="underline cursor-pointer text-[var(--rw-text-muted)]"
                >
                  Dismiss
                </button>
              </div>
            ) : (
              <>
                <div className="font-medium">
                  Backup preview ({backupPreview.exportedAt.slice(0, 10)})
                </div>
                <p className="text-[var(--rw-text-muted)]">
                  {backupPreview.counts.documents} pages · {backupPreview.counts.visits} visits ·{' '}
                  {backupPreview.counts.collections} collections · {backupPreview.counts.embeddings} vectors
                </p>
                {backupPreview.warnings.map((w) => (
                  <p key={w} className="text-amber-700 dark:text-amber-400">
                    {w}
                  </p>
                ))}
                {restoreProgress && <p className="text-[var(--rw-text-muted)]">{restoreProgress}</p>}
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    disabled={isRestoring}
                    onClick={() => void handleRunRestore('merge')}
                    className="flex-1 py-1.5 px-2 rounded bg-[var(--rw-accent)] text-[var(--rw-accent-fg)] font-medium disabled:opacity-50 cursor-pointer"
                  >
                    Merge Missing
                  </button>
                  <button
                    type="button"
                    disabled={isRestoring}
                    onClick={() => setBackupPreview(null)}
                    className="px-2 py-1.5 rounded border border-[var(--rw-border)] cursor-pointer"
                  >
                    Cancel
                  </button>
                  {isRestoring && (
                    <button
                      type="button"
                      onClick={() => restoreAbortRef.current?.abort()}
                      className="px-2 py-1.5 rounded border border-red-400 text-red-600 cursor-pointer"
                    >
                      Abort
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {!confirmReset ? (
          <button
            type="button"
            onClick={() => setConfirmReset(true)}
            className="w-full flex items-center justify-center gap-1.5 py-2 px-2 rounded border border-red-300 dark:border-red-900 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Delete All Memories or Reset Extension
          </button>
        ) : (
          <div className="p-2.5 rounded border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 space-y-2">
            <p className="text-[11px] text-red-800 dark:text-red-300">
              This permanently removes all captured pages, chunks, embeddings, and chat history.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={async () => {
                  await clearAllData(false);
                  setConfirmReset(false);
                  setStatusNote('All saved memories cleared.');
                }}
                className="flex-1 py-1.5 rounded bg-red-600 text-white font-medium cursor-pointer"
              >
                Delete Memories
              </button>
              <button
                type="button"
                onClick={async () => {
                  await clearAllData(true);
                  setConfirmReset(false);
                  setStatusNote('Extension reset to initial state.');
                }}
                className="flex-1 py-1.5 rounded bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 font-medium inline-flex items-center justify-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                Full Reset
              </button>
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                className="px-2.5 py-1.5 rounded border border-[var(--rw-border)] cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
