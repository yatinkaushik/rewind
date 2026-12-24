import React, { useEffect } from 'react';
import { Clock, FolderKanban, Lock, Pause, Play, Search, Settings, Sparkles } from 'lucide-react';
import { AskAiView } from '@/components/AskAiView';
import { CollectionsView } from '@/components/CollectionsView';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { OnboardingView } from '@/components/OnboardingView';
import { SearchView } from '@/components/SearchView';
import { SettingsView } from '@/components/SettingsView';
import { TimelineView } from '@/components/TimelineView';
import { VaultLockView } from '@/components/VaultLockView';
import { cn } from '@/lib/cn';
import { useRewindStore, type SidePanelTab } from '@/state/useRewindStore';
import type { ModelStatus } from '@/types/domain';

const TABS: Array<{ id: SidePanelTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'search', label: 'Search', icon: Search },
  { id: 'ask', label: 'Ask AI', icon: Sparkles },
  { id: 'collections', label: 'Topics', icon: FolderKanban },
  { id: 'timeline', label: 'Timeline', icon: Clock },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export const SidePanelApp: React.FC = () => {
  const {
    initialized,
    activeTab,
    settings,
    vaultStatus,
    setActiveTab,
    bootstrap,
    updateSettings,
    lockVault,
    refreshActiveTabDomain,
  } = useRewindStore();

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    if (typeof chrome === 'undefined' || !chrome.tabs?.onActivated) return;
    const onActivated = () => void refreshActiveTabDomain();
    chrome.tabs.onActivated.addListener(onActivated);
    return () => chrome.tabs.onActivated.removeListener(onActivated);
  }, [refreshActiveTabDomain]);

  if (!initialized) {
    return (
      <div className="h-screen flex items-center justify-center text-xs text-[var(--rw-text-muted)]">
        Loading Rewind…
      </div>
    );
  }

  if (settings && !settings.onboardingCompleted) {
    return (
      <div className="min-h-screen overflow-y-auto bg-[var(--rw-bg)]">
        <ErrorBoundary>
          <OnboardingView onCompleted={() => void bootstrap()} />
        </ErrorBoundary>
      </div>
    );
  }

  if (
    vaultStatus &&
    (vaultStatus.state === 'locked' ||
      vaultStatus.state === 'migrating_encrypt' ||
      vaultStatus.state === 'migrating_decrypt')
  ) {
    return (
      <ErrorBoundary>
        <VaultLockView vaultStatus={vaultStatus} />
      </ErrorBoundary>
    );
  }

  const isRecording = Boolean(settings?.recordingEnabled && settings?.recordingConsentGranted);
  const isVaultUnlocked = vaultStatus?.state === 'unlocked';

  return (
    <div className="h-screen w-full max-w-full overflow-x-hidden flex flex-col bg-[var(--rw-bg)] text-[var(--rw-text)]">
      <header className="px-2.5 sm:px-3 py-2 border-b border-[var(--rw-border)] bg-[var(--rw-surface)] flex flex-wrap items-center justify-between gap-1.5 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-sm font-semibold tracking-tight truncate">Rewind</span>
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--rw-surface-muted)] text-[var(--rw-text-muted)] shrink-0">
            {isVaultUnlocked ? 'Vault' : 'Local'}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isVaultUnlocked && (
            <button
              type="button"
              onClick={() => void lockVault()}
              title="Lock Encrypted Vault now"
              aria-label="Lock Encrypted Vault"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium border border-[var(--rw-border)] bg-[var(--rw-surface-muted)] hover:bg-[var(--rw-border)]/40 text-[var(--rw-text)] cursor-pointer shrink-0"
            >
              <Lock className="w-3 h-3 shrink-0" />
              <span>Lock</span>
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              void updateSettings({
                recordingEnabled: !isRecording,
                recordingConsentGranted: true,
              })
            }
            title={isRecording ? 'Pause recording' : 'Resume recording'}
            className={cn(
              'inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium border transition-colors cursor-pointer shrink-0',
              isRecording
                ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                : 'border-[var(--rw-border)] bg-[var(--rw-surface-muted)] text-[var(--rw-text-muted)]',
            )}
          >
            {isRecording ? <Pause className="w-3 h-3 shrink-0" /> : <Play className="w-3 h-3 shrink-0" />}
            <span>{isRecording ? 'Recording' : 'Paused'}</span>
          </button>
        </div>
      </header>

      <nav
        aria-label="Primary navigation"
        className="grid grid-cols-5 border-b border-[var(--rw-border)] bg-[var(--rw-surface)] w-full min-w-0"
      >
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'min-w-0 flex flex-col min-[420px]:flex-row items-center justify-center gap-0.5 min-[420px]:gap-1 py-1.5 min-[420px]:py-2 px-0.5 text-[10px] min-[420px]:text-[11px] font-medium border-b-2 transition-colors duration-75 cursor-pointer',
                active
                  ? 'border-[var(--rw-accent)] text-[var(--rw-text)]'
                  : 'border-transparent text-[var(--rw-text-muted)] hover:text-[var(--rw-text)]',
              )}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate max-w-full leading-tight">{tab.label}</span>
            </button>
          );
        })}
      </nav>

      <main className="flex-1 min-h-0 min-w-0 overflow-hidden">
        <ErrorBoundary>
          {activeTab === 'search' && <SearchView />}
          {activeTab === 'ask' && <AskAiView />}
          {activeTab === 'collections' && <CollectionsView />}
          {activeTab === 'timeline' && <TimelineView />}
          {activeTab === 'settings' && <SettingsView />}
        </ErrorBoundary>
      </main>
    </div>
  );
};
