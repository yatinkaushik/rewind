import React, { useState } from 'react';
import { Eye, EyeOff, KeyRound, Lock, RotateCcw, ShieldAlert } from 'lucide-react';
import { MIN_VAULT_PASSWORD_LENGTH } from '@/crypto/vault-crypto';
import { useRewindStore } from '@/state/useRewindStore';
import type { VaultStatusPayload } from '@/types/domain';

interface VaultLockViewProps {
  vaultStatus: VaultStatusPayload;
}

export const VaultLockView: React.FC<VaultLockViewProps> = ({ vaultStatus }) => {
  const { unlockVault, recoverVaultWithKey, clearAllData } = useRewindStore();

  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [showRecovery, setShowRecovery] = useState(false);
  const [recoveryKey, setRecoveryKey] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');

  const [confirmEmergencyReset, setConfirmEmergencyReset] = useState(false);

  const isMigrating =
    vaultStatus.state === 'migrating_encrypt' || vaultStatus.state === 'migrating_decrypt';

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) return;
    setError(null);
    setBusy(true);
    try {
      await unlockVault(password);
      setPassword('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to unlock vault.');
    } finally {
      setBusy(false);
    }
  };

  const handleRecover = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!recoveryKey.trim()) {
      setError('Enter your 256-bit recovery key.');
      return;
    }
    if (newPassword.length < MIN_VAULT_PASSWORD_LENGTH) {
      setError(`New password must be at least ${MIN_VAULT_PASSWORD_LENGTH} characters.`);
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setError('New passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      await recoverVaultWithKey(recoveryKey.trim(), newPassword);
      setRecoveryKey('');
      setNewPassword('');
      setConfirmNewPassword('');
      setShowRecovery(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Recovery key verification failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="h-screen flex flex-col bg-[var(--rw-bg)] text-[var(--rw-text)] p-4 overflow-y-auto">
      <div className="my-auto max-w-sm w-full mx-auto space-y-4 rounded-xl border border-[var(--rw-border)] bg-[var(--rw-surface)] p-4">
        <div className="flex items-start gap-2.5">
          <div className="p-2 rounded-lg bg-[var(--rw-surface-muted)] text-[var(--rw-text)] shrink-0">
            <Lock className="w-4 h-4" />
          </div>
          <div>
            <h1 className="text-sm font-semibold">
              {isMigrating ? 'Resume Vault Encryption' : 'Rewind Vault is Locked'}
            </h1>
            <p className="text-[11px] text-[var(--rw-text-muted)] mt-0.5 leading-relaxed">
              {isMigrating
                ? `A previous encryption step paused (${vaultStatus.migrationProgress?.done ?? 0}/${vaultStatus.migrationProgress?.total ?? '?'} pages). Enter your password to safely resume without data loss.`
                : 'Your saved pages, semantic vectors, conversations, and page capture are paused while locked.'}
            </p>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="p-2 rounded border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-[11px] text-red-700 dark:text-red-300"
          >
            {error}
          </div>
        )}

        {!showRecovery ? (
          <form onSubmit={(e) => void handleUnlock(e)} className="space-y-3">
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-[var(--rw-text-muted)]">
                Vault Password
              </span>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoFocus
                  placeholder="Enter vault password"
                  aria-label="Vault password"
                  className="w-full pr-8 pl-2.5 py-2 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)] text-xs"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--rw-text-muted)] cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
            </label>

            <button
              type="submit"
              disabled={busy || !password}
              className="w-full py-2 rounded bg-[var(--rw-accent)] text-[var(--rw-accent-fg)] text-xs font-medium disabled:opacity-50 cursor-pointer"
            >
              {busy ? 'Unlocking…' : isMigrating ? 'Unlock & Resume Encryption' : 'Unlock Vault'}
            </button>
          </form>
        ) : (
          <form onSubmit={(e) => void handleRecover(e)} className="space-y-2.5">
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-[var(--rw-text-muted)]">
                Recovery Key
              </span>
              <input
                type="text"
                value={recoveryKey}
                onChange={(e) => setRecoveryKey(e.target.value)}
                placeholder="XXXX-XXXX-XXXX-..."
                aria-label="Recovery key"
                className="w-full px-2.5 py-1.5 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)] font-mono text-[11px]"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-[var(--rw-text-muted)]">
                New Vault Password
              </span>
              <input
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                aria-label="New vault password"
                placeholder={`Min ${MIN_VAULT_PASSWORD_LENGTH} characters`}
                className="w-full px-2.5 py-1.5 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)] text-xs"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-[var(--rw-text-muted)]">
                Confirm New Password
              </span>
              <input
                type="password"
                value={confirmNewPassword}
                onChange={(e) => setConfirmNewPassword(e.target.value)}
                aria-label="Confirm new vault password"
                placeholder="Re-enter new password"
                className="w-full px-2.5 py-1.5 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)] text-xs"
              />
            </label>
            <p className="text-[10px] text-[var(--rw-text-muted)] leading-snug">
              Note: Recovery rewraps your password only; your 256-bit recovery key stays active until you disable Vault.
            </p>
            <div className="flex gap-2 pt-1">
              <button
                type="submit"
                disabled={busy}
                className="flex-1 py-1.5 rounded bg-[var(--rw-accent)] text-[var(--rw-accent-fg)] text-xs font-medium disabled:opacity-50 cursor-pointer"
              >
                {busy ? 'Recovering…' : 'Reset Password & Unlock'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowRecovery(false);
                  setError(null);
                }}
                className="px-2.5 py-1.5 rounded border border-[var(--rw-border)] text-xs cursor-pointer"
              >
                Back
              </button>
            </div>
          </form>
        )}

        <div className="pt-2 border-t border-[var(--rw-border)] space-y-2 text-[11px] text-[var(--rw-text-muted)]">
          <p className="leading-relaxed">
            No backdoor exists: without your password or saved recovery key, encrypted memories cannot be recovered.
          </p>

          <div className="flex items-center justify-between gap-2 flex-wrap">
            {vaultStatus.hasRecoveryKey && !showRecovery && (
              <button
                type="button"
                onClick={() => {
                  setShowRecovery(true);
                  setError(null);
                }}
                className="inline-flex items-center gap-1 underline hover:text-[var(--rw-text)] cursor-pointer"
              >
                <KeyRound className="w-3 h-3" />
                Use Recovery Key
              </button>
            )}
            {!confirmEmergencyReset ? (
              <button
                type="button"
                onClick={() => setConfirmEmergencyReset(true)}
                className="inline-flex items-center gap-1 text-red-600 dark:text-red-400 hover:underline cursor-pointer ml-auto"
              >
                <ShieldAlert className="w-3 h-3" />
                Forgot Password? Reset
              </button>
            ) : (
              <div className="w-full p-2 rounded border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 space-y-2">
                <p className="text-[11px] text-red-800 dark:text-red-300">
                  Full reset permanently deletes all encrypted memories and removes the vault lock.
                </p>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={async () => {
                      setBusy(true);
                      await clearAllData(true);
                      setConfirmEmergencyReset(false);
                      setBusy(false);
                    }}
                    className="flex-1 py-1 rounded bg-red-600 text-white font-medium inline-flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Delete All & Reset
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmEmergencyReset(false)}
                    className="px-2 py-1 rounded border border-[var(--rw-border)] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
