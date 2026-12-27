import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Cpu,
  Download,
  History,
  KeyRound,
  Lock,
  Plus,
  RotateCcw,
  Shield,
  ShieldCheck,
  Trash2,
  Unlock,
  Upload,
  X,
} from 'lucide-react';
import { EMBEDDING_MODEL_REGISTRY, getEmbeddingModelSpec } from '@/ai/constants';
import { MIN_VAULT_PASSWORD_LENGTH } from '@/crypto/vault-crypto';
import {
  parseAndPreviewBackup,
  type BackupPreviewSummary,
} from '@/db/backup';
import { useRewindStore } from '@/state/useRewindStore';
import type { ThemePreference } from '@/types/domain';

function evaluatePasswordStrength(pw: string): { label: string; colorClass: string } {
  if (!pw) return { label: '', colorClass: '' };
  if (pw.length < MIN_VAULT_PASSWORD_LENGTH) {
    return { label: `Too short (min ${MIN_VAULT_PASSWORD_LENGTH})`, colorClass: 'text-red-600 dark:text-red-400' };
  }
  let score = 0;
  if (pw.length >= 12) score++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
  if (/\d/.test(pw)) score++;
  if (/[^A-Za-z0-9]/.test(pw)) score++;
  if (score >= 3) return { label: 'Strong', colorClass: 'text-emerald-600 dark:text-emerald-400' };
  if (score >= 2) return { label: 'Good', colorClass: 'text-amber-600 dark:text-amber-400' };
  return { label: 'Fair — consider 12+ chars', colorClass: 'text-amber-600 dark:text-amber-400' };
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const SettingsView: React.FC = () => {
  const {
    settings,
    vaultStatus,
    modelStatus,
    indexingDiagnostics,
    isRepairingIndex,
    storageStats,
    blockedDomains,
    activeTabDomain,
    updateSettings,
    setGeminiApiKey,
    clearGeminiApiKey,
    toggleSiteRecording,
    addBlockedDomain,
    removeBlockedDomain,
    countDomainMemories,
    deleteDomainMemories,
    warmupEmbeddings,
    repairSemanticIndex,
    switchEmbeddingModel,
    importHistory,
    exportData,
    exportEncryptedBackup,
    previewEncryptedBackup,
    restoreEncryptedBackup,
    restorePlaintextBackup,
    enableVault,
    lockVault,
    changeVaultPassword,
    disableVault,
    clearAllData,
    refreshStatsAndModel,
  } = useRewindStore();

  const [newBlockDomain, setNewBlockDomain] = useState('');
  const [pendingDomainCleanup, setPendingDomainCleanup] = useState<{
    domain: string;
    documentCount: number;
  } | null>(null);
  const [deletingDomain, setDeletingDomain] = useState(false);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [persistKey, setPersistKey] = useState(Boolean(settings?.persistGeminiKeyLocally));
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [exportIncludeEmbeddings, setExportIncludeEmbeddings] = useState(false);
  const [exportIncludeChats, setExportIncludeChats] = useState(true);
  const [backupPreview, setBackupPreview] = useState<BackupPreviewSummary | null>(null);
  const [pendingRawBackupText, setPendingRawBackupText] = useState<string | null>(null);
  const [pendingBackupIsEncrypted, setPendingBackupIsEncrypted] = useState(false);
  const [restorePassphraseInput, setRestorePassphraseInput] = useState('');
  const [showEncryptedExportPrompt, setShowEncryptedExportPrompt] = useState(false);
  const [exportPassphrase, setExportPassphrase] = useState('');
  const [isRestoring, setIsRestoring] = useState(false);
  const [restoreProgress, setRestoreProgress] = useState<string | null>(null);
  const backupFileRef = useRef<HTMLInputElement>(null);

  // Vault UI state
  const [vaultPwInput, setVaultPwInput] = useState('');
  const [vaultPwConfirm, setVaultPwConfirm] = useState('');
  const [vaultIncludeRecovery, setVaultIncludeRecovery] = useState(true);
  const [revealedRecoveryKey, setRevealedRecoveryKey] = useState<string | null>(null);
  const [copiedRecovery, setCopiedRecovery] = useState(false);
  const [vaultBusy, setVaultBusy] = useState(false);
  const [showChangeVaultPw, setShowChangeVaultPw] = useState(false);
  const [oldVaultPw, setOldVaultPw] = useState('');
  const [newVaultPw, setNewVaultPw] = useState('');
  const [confirmNewVaultPw, setConfirmNewVaultPw] = useState('');
  const [showDisableVault, setShowDisableVault] = useState(false);
  const [disableVaultPw, setDisableVaultPw] = useState('');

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
    const candidate = newBlockDomain.trim();
    if (!candidate) return;
    await addBlockedDomain(candidate);
    setNewBlockDomain('');
    try {
      const check = await countDomainMemories(candidate);
      if (check.documentCount > 0) {
        setPendingDomainCleanup(check);
      }
    } catch {
      // Ignore if vault is locked or count unavailable
    }
  };

  const handleInspectDomainCleanup = async (rawDomain: string) => {
    const clean = rawDomain.trim();
    if (!clean) return;
    try {
      const check = await countDomainMemories(clean);
      setPendingDomainCleanup(check);
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : 'Unable to inspect domain memories.');
    }
  };

  const handleConfirmDeleteDomain = async () => {
    if (!pendingDomainCleanup) return;
    setDeletingDomain(true);
    try {
      const res = await deleteDomainMemories(pendingDomainCleanup.domain);
      setStatusNote(
        `Deleted ${res.deletedDocuments} saved page(s), visits, chunks, embeddings, versions, and related citations for ${res.domain}.`,
      );
      setPendingDomainCleanup(null);
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : 'Failed to delete domain memories.');
    } finally {
      setDeletingDomain(false);
    }
  };

  const handleRepairIndex = async () => {
    setStatusNote(null);
    try {
      const res = await repairSemanticIndex();
      setStatusNote(
        `Semantic index check complete: ${res.requeuedFailed} failed job(s) reset, ${res.backfilledDocs} unembedded page(s) queued. Progress: ${res.diagnostics.embeddedChunks}/${res.diagnostics.eligibleChunks} chunks.`,
      );
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : 'Semantic index repair failed.');
    }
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

  const handleExportEncrypted = async (e: React.FormEvent) => {
    e.preventDefault();
    if (exportPassphrase.length < MIN_VAULT_PASSWORD_LENGTH) {
      setStatusNote(`Backup passphrase must be at least ${MIN_VAULT_PASSWORD_LENGTH} characters.`);
      return;
    }
    try {
      const envelope = await exportEncryptedBackup(exportPassphrase, {
        includeEmbeddings: exportIncludeEmbeddings,
        includeConversations: exportIncludeChats,
      });
      const blob = new Blob([JSON.stringify(envelope, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `rewind-encrypted-${new Date().toISOString().slice(0, 10)}.rwvault`;
      a.click();
      URL.revokeObjectURL(url);
      setExportPassphrase('');
      setShowEncryptedExportPrompt(false);
      setStatusNote('Exported AES-GCM-256 encrypted .rwvault backup (API keys excluded).');
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : 'Encrypted export failed.');
    }
  };

  const handleBackupFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 70 * 1024 * 1024) {
      setStatusNote('Backup file exceeds 70 MB limit.');
      return;
    }
    const text = await file.text();
    setPendingRawBackupText(text);
    setRestorePassphraseInput('');
    if (backupFileRef.current) backupFileRef.current.value = '';

    try {
      const parsedHead = JSON.parse(text) as { format?: string };
      if (parsedHead?.format === 'rewind-encrypted-backup') {
        setPendingBackupIsEncrypted(true);
        setBackupPreview(null);
        return;
      }
    } catch {
      // Fall through to plaintext preview error message
    }
    setPendingBackupIsEncrypted(false);
    const preview = parseAndPreviewBackup(text);
    setBackupPreview(preview);
  };

  const handleDecryptPreview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingRawBackupText || !restorePassphraseInput) return;
    try {
      const preview = await previewEncryptedBackup(pendingRawBackupText, restorePassphraseInput);
      setBackupPreview(preview);
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : 'Failed to decrypt backup.');
    }
  };

  const handleRunRestore = async () => {
    if (!backupPreview?.valid || !pendingRawBackupText) return;
    setIsRestoring(true);
    setRestoreProgress('Validating & restoring memories…');
    try {
      const res = pendingBackupIsEncrypted
        ? await restoreEncryptedBackup(
            pendingRawBackupText,
            restorePassphraseInput,
            backupPreview.includesConversations,
          )
        : await restorePlaintextBackup(
            pendingRawBackupText,
            backupPreview.includesConversations,
          );
      setBackupPreview(null);
      setPendingRawBackupText(null);
      setPendingBackupIsEncrypted(false);
      setRestorePassphraseInput('');
      setRestoreProgress(null);
      setStatusNote(
        `Restored ${res.restoredDocuments} page(s), ${res.restoredCollections} collection(s), ${res.queuedReindexJobs} queued for semantic re-indexing (${res.skippedExisting} preserved).`,
      );
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : 'Backup restore failed.');
    } finally {
      setIsRestoring(false);
    }
  };

  const handleEnableVault = async (e: React.FormEvent) => {
    e.preventDefault();
    if (vaultPwInput.length < MIN_VAULT_PASSWORD_LENGTH) {
      setStatusNote(`Vault password must be at least ${MIN_VAULT_PASSWORD_LENGTH} characters.`);
      return;
    }
    if (vaultPwInput !== vaultPwConfirm) {
      setStatusNote('Vault passwords do not match.');
      return;
    }
    setVaultBusy(true);
    try {
      const res = await enableVault(vaultPwInput, vaultIncludeRecovery);
      setVaultPwInput('');
      setVaultPwConfirm('');
      if (res.recoveryKey) {
        setRevealedRecoveryKey(res.recoveryKey);
        setCopiedRecovery(false);
      }
      setStatusNote('Encrypted Memory Vault enabled and all stored records migrated.');
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : 'Failed to enable Encrypted Vault.');
    } finally {
      setVaultBusy(false);
    }
  };

  const handleChangeVaultPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newVaultPw.length < MIN_VAULT_PASSWORD_LENGTH) {
      setStatusNote(`New vault password must be at least ${MIN_VAULT_PASSWORD_LENGTH} characters.`);
      return;
    }
    if (newVaultPw !== confirmNewVaultPw) {
      setStatusNote('New vault passwords do not match.');
      return;
    }
    setVaultBusy(true);
    try {
      await changeVaultPassword(oldVaultPw, newVaultPw);
      setOldVaultPw('');
      setNewVaultPw('');
      setConfirmNewVaultPw('');
      setShowChangeVaultPw(false);
      setStatusNote('Vault password updated cleanly.');
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : 'Password change failed.');
    } finally {
      setVaultBusy(false);
    }
  };

  const handleDisableVault = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!disableVaultPw) return;
    setVaultBusy(true);
    try {
      await disableVault(disableVaultPw);
      setDisableVaultPw('');
      setShowDisableVault(false);
      setStatusNote('Encrypted Vault disabled; records decrypted to standard local storage.');
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : 'Failed to disable vault.');
    } finally {
      setVaultBusy(false);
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

      {/* Security & Encrypted Vault */}
      <section className="rounded-lg border border-[var(--rw-border)] bg-[var(--rw-surface)] p-3 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {vaultStatus?.state === 'unlocked' ? (
              <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <Lock className="w-4 h-4 text-[var(--rw-text-muted)]" />
            )}
            <h2 className="text-sm font-semibold">Encrypted Memory Vault</h2>
          </div>
          <span className="px-2 py-0.5 rounded-full bg-[var(--rw-surface-muted)] text-[10px] font-medium">
            {vaultStatus?.state === 'unlocked' ? 'AES-GCM-256 Active' : 'Optional'}
          </span>
        </div>

        <p className="text-[11px] text-[var(--rw-text-muted)] leading-relaxed">
          Encrypts saved URLs, titles, page text, embeddings, conversations, and keyword indexes in
          IndexedDB with AES-GCM-256 (PBKDF2-SHA256). Unlocked keys stay only in memory and clear on
          lock or browser restart. Record counts remain observable on disk.
        </p>

        {revealedRecoveryKey && (
          <div className="p-2.5 rounded border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 space-y-2">
            <p className="text-[11px] font-semibold text-amber-900 dark:text-amber-200">
              Save Your One-Time Recovery Key
            </p>
            <p className="text-[10px] text-amber-800 dark:text-amber-300 leading-relaxed">
              This key is shown once and is never stored in plaintext. Save it offline to recover access if you forget your password.
            </p>
            <code className="block p-2 rounded bg-[var(--rw-bg)] border border-[var(--rw-border)] font-mono text-[10px] break-all select-all">
              {revealedRecoveryKey}
            </code>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard?.writeText(revealedRecoveryKey);
                  setCopiedRecovery(true);
                }}
                className="flex-1 py-1 px-2 rounded border border-[var(--rw-border)] bg-[var(--rw-surface)] inline-flex items-center justify-center gap-1 cursor-pointer"
              >
                {copiedRecovery ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                <span>{copiedRecovery ? 'Copied' : 'Copy Key'}</span>
              </button>
              <button
                type="button"
                onClick={() => setRevealedRecoveryKey(null)}
                className="px-2.5 py-1 rounded bg-[var(--rw-accent)] text-[var(--rw-accent-fg)] font-medium cursor-pointer"
              >
                I Saved It
              </button>
            </div>
          </div>
        )}

        {vaultStatus?.state !== 'unlocked' ? (
          <form onSubmit={(e) => void handleEnableVault(e)} className="space-y-2">
            <div className="space-y-1">
              <input
                type="password"
                value={vaultPwInput}
                onChange={(e) => setVaultPwInput(e.target.value)}
                placeholder={`New vault password (min ${MIN_VAULT_PASSWORD_LENGTH} chars)`}
                aria-label="New vault password"
                className="w-full px-2.5 py-1.5 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)]"
              />
              {vaultPwInput && (
                <p className={`text-[10px] ${evaluatePasswordStrength(vaultPwInput).colorClass}`}>
                  Strength: {evaluatePasswordStrength(vaultPwInput).label}
                </p>
              )}
            </div>
            <input
              type="password"
              value={vaultPwConfirm}
              onChange={(e) => setVaultPwConfirm(e.target.value)}
              placeholder="Confirm vault password"
              aria-label="Confirm vault password"
              className="w-full px-2.5 py-1.5 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)]"
            />
            <label className="flex items-center gap-2 cursor-pointer text-[11px]">
              <input
                type="checkbox"
                checked={vaultIncludeRecovery}
                onChange={(e) => setVaultIncludeRecovery(e.target.checked)}
              />
              <span>Generate one-time 256-bit recovery key (recommended)</span>
            </label>
            <button
              type="submit"
              disabled={vaultBusy || vaultPwInput.length < MIN_VAULT_PASSWORD_LENGTH}
              className="w-full py-2 rounded bg-[var(--rw-accent)] text-[var(--rw-accent-fg)] font-medium disabled:opacity-50 cursor-pointer"
            >
              {vaultBusy ? 'Encrypting Memories…' : 'Enable Encrypted Vault'}
            </button>
          </form>
        ) : (
          <div className="space-y-2.5">
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => void lockVault()}
                className="py-1.5 px-2 rounded bg-[var(--rw-accent)] text-[var(--rw-accent-fg)] font-medium inline-flex items-center justify-center gap-1 cursor-pointer"
              >
                <Lock className="w-3.5 h-3.5" />
                <span>Lock Vault Now</span>
              </button>
              <button
                type="button"
                onClick={() => setShowChangeVaultPw((v) => !v)}
                className="py-1.5 px-2 rounded border border-[var(--rw-border)] hover:bg-[var(--rw-surface-muted)] inline-flex items-center justify-center gap-1 cursor-pointer"
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span>Change Password</span>
              </button>
            </div>

            <label className="block space-y-1">
              <span className="text-[11px] text-[var(--rw-text-muted)]">Auto-lock inactivity timeout</span>
              <select
                value={settings.vaultAutoLockMinutes ?? 15}
                onChange={(e) =>
                  void updateSettings({ vaultAutoLockMinutes: Number(e.target.value) })
                }
                className="w-full px-2 py-1.5 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)]"
              >
                <option value={5}>5 minutes</option>
                <option value={15}>15 minutes</option>
                <option value={30}>30 minutes</option>
                <option value={60}>60 minutes</option>
                <option value={0}>Browser restart / service worker sleep only</option>
              </select>
            </label>

            {showChangeVaultPw && (
              <form
                onSubmit={(e) => void handleChangeVaultPassword(e)}
                className="p-2.5 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)] space-y-2"
              >
                <input
                  type="password"
                  value={oldVaultPw}
                  onChange={(e) => setOldVaultPw(e.target.value)}
                  placeholder="Current vault password"
                  className="w-full px-2 py-1.5 rounded border border-[var(--rw-border)] bg-[var(--rw-surface)]"
                />
                <input
                  type="password"
                  value={newVaultPw}
                  onChange={(e) => setNewVaultPw(e.target.value)}
                  placeholder={`New password (min ${MIN_VAULT_PASSWORD_LENGTH} chars)`}
                  className="w-full px-2 py-1.5 rounded border border-[var(--rw-border)] bg-[var(--rw-surface)]"
                />
                <input
                  type="password"
                  value={confirmNewVaultPw}
                  onChange={(e) => setConfirmNewVaultPw(e.target.value)}
                  placeholder="Confirm new password"
                  className="w-full px-2 py-1.5 rounded border border-[var(--rw-border)] bg-[var(--rw-surface)]"
                />
                <div className="flex gap-1.5">
                  <button
                    type="submit"
                    disabled={vaultBusy}
                    className="flex-1 py-1.5 rounded bg-[var(--rw-accent)] text-[var(--rw-accent-fg)] font-medium cursor-pointer"
                  >
                    Update Password
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowChangeVaultPw(false)}
                    className="px-2.5 py-1.5 rounded border border-[var(--rw-border)] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}

            {!showDisableVault ? (
              <button
                type="button"
                onClick={() => setShowDisableVault(true)}
                className="inline-flex items-center gap-1 text-[11px] text-[var(--rw-text-muted)] hover:text-red-600 cursor-pointer"
              >
                <Unlock className="w-3 h-3" />
                <span>Disable Vault Encryption…</span>
              </button>
            ) : (
              <form
                onSubmit={(e) => void handleDisableVault(e)}
                className="p-2.5 rounded border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 space-y-2"
              >
                <p className="text-[11px] text-red-800 dark:text-red-300">
                  Disabling decrypts stored records back to standard local storage. Enter your password to confirm:
                </p>
                <input
                  type="password"
                  value={disableVaultPw}
                  onChange={(e) => setDisableVaultPw(e.target.value)}
                  placeholder="Confirm current password"
                  className="w-full px-2 py-1.5 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)]"
                />
                <div className="flex gap-1.5">
                  <button
                    type="submit"
                    disabled={vaultBusy || !disableVaultPw}
                    className="flex-1 py-1.5 rounded bg-red-600 text-white font-medium cursor-pointer"
                  >
                    Disable & Decrypt
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowDisableVault(false)}
                    className="px-2.5 py-1.5 rounded border border-[var(--rw-border)] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </section>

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
          <div className="min-w-0">
            <p className="font-medium">Automatic sensitive-site exclusions</p>
            <p className="text-[11px] text-[var(--rw-text-muted)]">
              Excludes private AI chats (ChatGPT, Claude, Gemini, Copilot, Perplexity, etc.), banking,
              webmail, private messaging, auth, checkout, and password fields. Incognito windows are
              never recorded.
            </p>
          </div>
          <input
            type="checkbox"
            checked={settings.sensitiveExclusionsEnabled}
            onChange={(e) => void updateSettings({ sensitiveExclusionsEnabled: e.target.checked })}
            className="w-4 h-4 accent-zinc-900 dark:accent-zinc-100 shrink-0"
          />
        </label>

        <form onSubmit={handleAddBlock} className="flex gap-1.5 min-w-0">
          <input
            type="text"
            value={newBlockDomain}
            onChange={(e) => setNewBlockDomain(e.target.value)}
            placeholder="Block domain (e.g. chatgpt.com)"
            aria-label="Add blocked domain"
            className="flex-1 min-w-0 px-2.5 py-1.5 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)] text-[var(--rw-text)]"
          />
          <button
            type="submit"
            className="px-2.5 py-1.5 rounded bg-[var(--rw-accent)] text-[var(--rw-accent-fg)] font-medium inline-flex items-center gap-1 cursor-pointer shrink-0"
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
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--rw-surface-muted)] border border-[var(--rw-border)] text-[11px] max-w-full"
              >
                <span className="truncate">{b.domain}</span>
                <button
                  type="button"
                  onClick={() => void handleInspectDomainCleanup(b.domain)}
                  title={`Delete previously captured pages for ${b.domain}`}
                  aria-label={`Delete stored memories for ${b.domain}`}
                  className="text-[var(--rw-text-muted)] hover:text-red-600 cursor-pointer shrink-0"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => void removeBlockedDomain(b.domain)}
                  aria-label={`Remove ${b.domain}`}
                  className="text-[var(--rw-text-muted)] hover:text-[var(--rw-text)] cursor-pointer shrink-0"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
          </div>
        )}

        {pendingDomainCleanup && (
          <div className="p-2.5 rounded border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 space-y-2 text-[11px]">
            <p className="text-red-900 dark:text-red-200 leading-relaxed">
              {pendingDomainCleanup.documentCount > 0 ? (
                <>
                  Found <strong>{pendingDomainCleanup.documentCount}</strong> saved page(s) matching{' '}
                  <strong className="break-all">{pendingDomainCleanup.domain}</strong>. Removing a domain
                  deletes its captured documents, visits, chunks, embeddings, page versions, and linked
                  Ask AI citations permanently.
                </>
              ) : (
                <>
                  No previously captured pages found for{' '}
                  <strong className="break-all">{pendingDomainCleanup.domain}</strong>. Future captures
                  remain blocked.
                </>
              )}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {pendingDomainCleanup.documentCount > 0 && (
                <button
                  type="button"
                  disabled={deletingDomain}
                  onClick={() => void handleConfirmDeleteDomain()}
                  className="px-2.5 py-1 rounded bg-red-600 text-white font-medium hover:bg-red-700 disabled:opacity-50 cursor-pointer"
                >
                  {deletingDomain
                    ? 'Deleting…'
                    : `Delete ${pendingDomainCleanup.documentCount} Page(s)`}
                </button>
              )}
              <button
                type="button"
                onClick={() => setPendingDomainCleanup(null)}
                className="px-2.5 py-1 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)] cursor-pointer"
              >
                {pendingDomainCleanup.documentCount > 0 ? 'Keep Existing' : 'Dismiss'}
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Local AI & Storage */}
      <section className="rounded-lg border border-[var(--rw-border)] bg-[var(--rw-surface)] p-3 space-y-3">
        <div className="flex items-center gap-2">
          <Cpu className="w-4 h-4 text-[var(--rw-text-muted)]" />
          <h2 className="text-sm font-semibold">Local AI & Storage</h2>
        </div>

        <div className="p-2.5 rounded bg-[var(--rw-surface-muted)] space-y-1.5 text-[11px] min-w-0">
          <div className="flex items-start justify-between gap-2 min-w-0">
            <span className="text-[var(--rw-text-muted)] shrink-0">Embedding model</span>
            <span className="font-medium text-right break-all">
              {indexingDiagnostics?.modelVersion ?? modelStatus?.modelId ?? settings.embeddingModel}
              {indexingDiagnostics?.vectorDimensions ? ` · ${indexingDiagnostics.vectorDimensions}-d INT8` : ''}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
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
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--rw-text-muted)]">Saved pages / chunks</span>
                <span className="text-right">
                  {storageStats.documentCount} pages · {storageStats.chunkCount} chunks (
                  {indexingDiagnostics && !indexingDiagnostics.vaultLocked
                    ? indexingDiagnostics.embeddedChunks
                    : storageStats.embeddingCount}{' '}
                  embedded)
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--rw-text-muted)]">Storage usage</span>
                <span className="text-right">
                  {formatBytes(storageStats.estimatedBytes)} / {settings.storageBudgetMb} MB budget
                </span>
              </div>
            </>
          )}
          {indexingDiagnostics && (
            <div className="pt-1.5 mt-1 border-t border-[var(--rw-border)] space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--rw-text-muted)]">Semantic coverage</span>
                <span className="font-medium">
                  {indexingDiagnostics.embeddedChunks}/{indexingDiagnostics.eligibleChunks} eligible (
                  {indexingDiagnostics.progressPct}%)
                </span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-[var(--rw-border)] overflow-hidden">
                <div
                  className="h-full bg-[var(--rw-accent)] transition-all duration-200"
                  style={{ width: `${indexingDiagnostics.progressPct}%` }}
                />
              </div>
              <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-[10px] text-[var(--rw-text-muted)]">
                <span>Pending: {indexingDiagnostics.pendingChunks}</span>
                <span>Processing: {indexingDiagnostics.processingChunks}</span>
                <span>Failed: {indexingDiagnostics.failedChunks}</span>
                <span>Skipped chunks: {indexingDiagnostics.skippedChunks}</span>
              </div>
              {Object.keys(indexingDiagnostics.skippedReasons).length > 0 && (
                <p className="text-[10px] text-[var(--rw-text-muted)]">
                  Skipped breakdown:{' '}
                  {Object.entries(indexingDiagnostics.skippedReasons)
                    .map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`)
                    .join(' · ')}
                </p>
              )}
              {indexingDiagnostics.lastSuccessAt && (
                <p className="text-[10px] text-[var(--rw-text-muted)]">
                  Last indexed: {new Date(indexingDiagnostics.lastSuccessAt).toLocaleString()}
                </p>
              )}
              {indexingDiagnostics.sanitizedLastError && (
                <p className="text-[10px] text-amber-700 dark:text-amber-300 break-words">
                  Diagnostic note: {indexingDiagnostics.sanitizedLastError}
                </p>
              )}
            </div>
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

        <div className="grid grid-cols-1 min-[400px]:grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => void warmupEmbeddings()}
            className="py-1.5 px-2.5 rounded border border-[var(--rw-border)] hover:bg-[var(--rw-surface-muted)] font-medium cursor-pointer text-[11px]"
          >
            Warm Up Model
          </button>
          <button
            type="button"
            disabled={isRepairingIndex || Boolean(indexingDiagnostics?.vaultLocked)}
            onClick={() => void handleRepairIndex()}
            className="py-1.5 px-2.5 rounded bg-[var(--rw-accent)] text-[var(--rw-accent-fg)] font-medium disabled:opacity-50 inline-flex items-center justify-center gap-1 cursor-pointer text-[11px]"
          >
            <RotateCcw className="w-3 h-3 shrink-0" />
            <span>{isRepairingIndex ? 'Repairing…' : 'Repair Semantic Index'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 min-[380px]:grid-cols-3 gap-2">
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

      {/* Optional Local Generative & Cloud AI (Gemini) */}
      <section className="rounded-lg border border-[var(--rw-border)] bg-[var(--rw-surface)] p-3 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Ask AI Engine & Optional Cloud AI</h2>
          {settings.hasGeminiApiKey && (
            <span className="px-2 py-0.5 rounded-full bg-[var(--rw-surface-muted)] text-[10px] font-medium">
              Key configured ({settings.persistGeminiKeyLocally ? 'persistent' : 'session-only'})
            </span>
          )}
        </div>

        <label className="block space-y-1">
          <span className="text-[11px] text-[var(--rw-text-muted)]">Preferred answer engine</span>
          <select
            aria-label="Ask AI provider mode"
            value={settings.aiMode}
            onChange={(e) =>
              void updateSettings({
                aiMode: e.target.value as 'local_extractive' | 'local_generative' | 'cloud_gemini',
              })
            }
            className="w-full px-2 py-1.5 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)]"
          >
            <option value="local_extractive">Local Extractive Synthesis (Default · Zero LLM download)</option>
            <option value="local_generative">
              Local Built-in Chrome AI (LanguageModel API · falls back cleanly if unavailable)
            </option>
            <option value="cloud_gemini">Optional Cloud Gemini (requires opt-in & API key below)</option>
          </select>
        </label>

        <p className="text-[11px] text-[var(--rw-text-muted)] leading-relaxed">
          Cloud Gemini is disabled by default. If enabled, only your question and top matching sanitized memory
          snippets (up to 5 pages) are sent to Google Gemini when you explicitly submit in Ask AI.
          Keys default to session-only memory and are cleared on Vault lock or browser close unless you
          opt in to local persistence. Keys are always excluded from exports and logs.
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

        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => void handleImportHistory()}
            className="flex items-center justify-center gap-1 py-2 px-1.5 rounded border border-[var(--rw-border)] hover:bg-[var(--rw-surface-muted)] cursor-pointer text-[11px]"
          >
            <History className="w-3.5 h-3.5 shrink-0" />
            <span>Import History</span>
          </button>
          <label className="flex items-center justify-center gap-1 py-2 px-1.5 rounded border border-[var(--rw-border)] hover:bg-[var(--rw-surface-muted)] cursor-pointer text-[11px]">
            <Upload className="w-3.5 h-3.5 shrink-0" />
            <span>Restore Backup</span>
            <input
              ref={backupFileRef}
              type="file"
              accept=".rwvault,application/json,.json"
              onChange={(e) => void handleBackupFileSelected(e)}
              className="hidden"
            />
          </label>
          <button
            type="button"
            onClick={() => setShowEncryptedExportPrompt((v) => !v)}
            className="flex items-center justify-center gap-1 py-2 px-1.5 rounded bg-[var(--rw-accent)] text-[var(--rw-accent-fg)] font-medium cursor-pointer text-[11px]"
          >
            <Lock className="w-3.5 h-3.5 shrink-0" />
            <span>Export Encrypted</span>
          </button>
          <button
            type="button"
            onClick={() => void handleExport()}
            title="Plaintext JSON contains sensitive unencrypted browsing history"
            className="flex items-center justify-center gap-1 py-2 px-1.5 rounded border border-[var(--rw-border)] hover:bg-[var(--rw-surface-muted)] cursor-pointer text-[11px]"
          >
            <Download className="w-3.5 h-3.5 shrink-0" />
            <span>Export JSON</span>
          </button>
        </div>

        {showEncryptedExportPrompt && (
          <form
            onSubmit={(e) => void handleExportEncrypted(e)}
            className="p-2.5 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)] space-y-2 text-[11px]"
          >
            <p className="text-[var(--rw-text-muted)]">
              Choose an export passphrase (independent from your vault password; min{' '}
              {MIN_VAULT_PASSWORD_LENGTH} characters).
            </p>
            <input
              type="password"
              value={exportPassphrase}
              onChange={(e) => setExportPassphrase(e.target.value)}
              placeholder="Backup encryption passphrase"
              className="w-full px-2 py-1.5 rounded border border-[var(--rw-border)] bg-[var(--rw-surface)]"
            />
            <div className="flex gap-1.5">
              <button
                type="submit"
                disabled={exportPassphrase.length < MIN_VAULT_PASSWORD_LENGTH}
                className="flex-1 py-1.5 rounded bg-[var(--rw-accent)] text-[var(--rw-accent-fg)] font-medium disabled:opacity-50 cursor-pointer"
              >
                Download .rwvault
              </button>
              <button
                type="button"
                onClick={() => setShowEncryptedExportPrompt(false)}
                className="px-2.5 py-1.5 rounded border border-[var(--rw-border)] cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {pendingBackupIsEncrypted && !backupPreview && (
          <form
            onSubmit={(e) => void handleDecryptPreview(e)}
            className="p-2.5 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)] space-y-2 text-[11px]"
          >
            <p className="font-medium">Encrypted Backup (.rwvault)</p>
            <p className="text-[var(--rw-text-muted)]">
              Enter the backup passphrase to verify integrity and preview contents before restoring.
            </p>
            <input
              type="password"
              value={restorePassphraseInput}
              onChange={(e) => setRestorePassphraseInput(e.target.value)}
              placeholder="Backup passphrase"
              className="w-full px-2 py-1.5 rounded border border-[var(--rw-border)] bg-[var(--rw-surface)]"
            />
            <div className="flex gap-1.5">
              <button
                type="submit"
                disabled={!restorePassphraseInput}
                className="flex-1 py-1.5 rounded bg-[var(--rw-accent)] text-[var(--rw-accent-fg)] font-medium disabled:opacity-50 cursor-pointer"
              >
                Decrypt & Preview
              </button>
              <button
                type="button"
                onClick={() => {
                  setPendingRawBackupText(null);
                  setPendingBackupIsEncrypted(false);
                }}
                className="px-2.5 py-1.5 rounded border border-[var(--rw-border)] cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </form>
        )}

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
                  onClick={() => {
                    setBackupPreview(null);
                    setPendingRawBackupText(null);
                    setPendingBackupIsEncrypted(false);
                  }}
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
                    onClick={() => void handleRunRestore()}
                    className="flex-1 py-1.5 px-2 rounded bg-[var(--rw-accent)] text-[var(--rw-accent-fg)] font-medium disabled:opacity-50 cursor-pointer"
                  >
                    Merge Missing
                  </button>
                  <button
                    type="button"
                    disabled={isRestoring}
                    onClick={() => {
                      setBackupPreview(null);
                      setPendingRawBackupText(null);
                      setPendingBackupIsEncrypted(false);
                    }}
                    className="px-2 py-1.5 rounded border border-[var(--rw-border)] cursor-pointer"
                  >
                    Cancel
                  </button>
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
