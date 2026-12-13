import React, { useEffect } from 'react';
import { Clock, Pause, Play, Search, Settings, Sparkles } from 'lucide-react';
import { AskAiView } from '@/components/AskAiView';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { OnboardingView } from '@/components/OnboardingView';
import { SearchView } from '@/components/SearchView';
import { SettingsView } from '@/components/SettingsView';
import { TimelineView } from '@/components/TimelineView';
import { cn } from '@/lib/cn';
import { useRewindStore, type SidePanelTab } from '@/state/useRewindStore';
import type { ModelStatus } from '@/types/domain';

const TABS: Array<{ id: SidePanelTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'search', label: 'Search', icon: Search },
  { id: 'ask', label: 'Ask AI', icon: Sparkles },
  { id: 'timeline', label: 'Timeline', icon: Clock },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export const SidePanelApp: React.FC = () => {
  const {
    initialized,
    activeTab,
    settings,
    setActiveTab,
    bootstrap,
    updateSettings,
    refreshActiveTabDomain,
  } = useRewindStore();

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.onMessage) return;
    const listener = (msg: unknown) => {
      if (
        msg &&
        typeof msg === 'object' &&
        (msg as { type?: string }).type === 'OFFSCREEN_MODEL_STATUS'
      ) {
        const status = (msg as { status?: ModelStatus }).status;
        if (status) {
          useRewindStore.setState({ modelStatus: status });
        }
      }
      return false;
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, []);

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

  const isRecording = Boolean(settings?.recordingEnabled && settings?.recordingConsentGranted);

  return (
    <div className="h-screen flex flex-col bg-[var(--rw-bg)] text-[var(--rw-text)]">
      <header className="px-3 py-2.5 border-b border-[var(--rw-border)] bg-[var(--rw-surface)] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold tracking-tight">Rewind</span>
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--rw-surface-muted)] text-[var(--rw-text-muted)]">
            Local
          </span>
        </div>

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
            'inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium border transition-colors cursor-pointer',
            isRecording
              ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
              : 'border-[var(--rw-border)] bg-[var(--rw-surface-muted)] text-[var(--rw-text-muted)]',
          )}
        >
          {isRecording ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
          {isRecording ? 'Recording' : 'Paused'}
        </button>
      </header>

      <nav
        aria-label="Primary navigation"
        className="grid grid-cols-4 border-b border-[var(--rw-border)] bg-[var(--rw-surface)]"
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
                'flex items-center justify-center gap-1.5 py-2 text-xs font-medium border-b-2 transition-colors cursor-pointer',
                active
                  ? 'border-[var(--rw-accent)] text-[var(--rw-text)]'
                  : 'border-transparent text-[var(--rw-text-muted)] hover:text-[var(--rw-text)]',
              )}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </nav>

      <main className="flex-1 min-h-0">
        <ErrorBoundary>
          {activeTab === 'search' && <SearchView />}
          {activeTab === 'ask' && <AskAiView />}
          {activeTab === 'timeline' && <TimelineView />}
          {activeTab === 'settings' && <SettingsView />}
        </ErrorBoundary>
      </main>
    </div>
  );
};
