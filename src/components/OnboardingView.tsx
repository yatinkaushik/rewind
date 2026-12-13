import React, { useState } from 'react';
import { CheckCircle2, Cpu, History, Lock, ShieldCheck } from 'lucide-react';
import { useRewindStore } from '@/state/useRewindStore';

interface OnboardingViewProps {
  onCompleted?: () => void;
}

export const OnboardingView: React.FC<OnboardingViewProps> = ({ onCompleted }) => {
  const { updateSettings, importHistory, warmupEmbeddings, modelStatus } = useRewindStore();

  const [consentChecked, setConsentChecked] = useState(true);
  const [importOption, setImportOption] = useState<'fresh' | 'import'>('fresh');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [isFinishing, setIsFinishing] = useState(false);

  const handleFinish = async () => {
    if (!consentChecked) return;
    setIsFinishing(true);
    setStatusMessage(null);

    try {
      if (importOption === 'import') {
        if (typeof chrome !== 'undefined' && chrome.permissions?.request) {
          const granted = await chrome.permissions.request({ permissions: ['history'] });
          if (granted) {
            const res = await importHistory(30);
            setStatusMessage(`Imported ${res.imported} recent history titles/URLs.`);
          } else {
            setStatusMessage('History permission declined — starting fresh without history import.');
          }
        }
      }

      await updateSettings({
        onboardingCompleted: true,
        recordingConsentGranted: true,
        recordingEnabled: true,
      });

      onCompleted?.();
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Could not complete onboarding.');
    } finally {
      setIsFinishing(false);
    }
  };

  return (
    <div className="max-w-xl mx-auto p-6 space-y-6">
      <header className="space-y-2">
        <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-[var(--rw-surface-muted)] border border-[var(--rw-border)] text-xs font-medium">
          <Lock className="w-3.5 h-3.5" />
          Local-first AI Browser Memory
        </div>
        <h1 className="text-2xl font-semibold tracking-tight">Welcome to Rewind</h1>
        <p className="text-sm text-[var(--rw-text-muted)]">
          Never lose anything you find online. Rewind indexes the meaningful text of webpages you
          visit so you can search them later with natural language.
        </p>
      </header>

      <section className="rounded-xl border border-[var(--rw-border)] bg-[var(--rw-surface)] p-4 space-y-3">
        <div className="flex items-start gap-3">
          <ShieldCheck className="w-5 h-5 shrink-0 mt-0.5" />
          <div className="space-y-1 text-xs">
            <h2 className="text-sm font-semibold">Privacy & Exclusions by Default</h2>
            <ul className="list-disc pl-4 space-y-1 text-[var(--rw-text-muted)]">
              <li>All webpage content, embeddings, and searches stay in your browser&apos;s IndexedDB.</li>
              <li>Banking, webmail, private messaging, login/checkout pages, and password fields are excluded automatically.</li>
              <li>Incognito windows, browser internal pages, cookies, and keystrokes are never recorded.</li>
              <li>Cloud AI (Gemini) is disabled by default and requires explicit opt-in with your own key.</li>
            </ul>
          </div>
        </div>
      </section>

      <section className="rounded-xl border border-[var(--rw-border)] bg-[var(--rw-surface)] p-4 space-y-3">
        <div className="flex items-start gap-3">
          <History className="w-5 h-5 shrink-0 mt-0.5" />
          <div className="space-y-2 text-xs flex-1">
            <h2 className="text-sm font-semibold">Starting Memory</h2>
            <p className="text-[var(--rw-text-muted)]">
              Imported browser history initially contains only URLs, page titles, and timestamps — not
              historical page body text. Rewind will never automatically revisit old URLs in the background.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                onClick={() => setImportOption('fresh')}
                className={`p-3 rounded-lg border text-left cursor-pointer ${
                  importOption === 'fresh'
                    ? 'border-zinc-900 dark:border-zinc-100 bg-[var(--rw-surface-muted)]'
                    : 'border-[var(--rw-border)]'
                }`}
              >
                <p className="font-semibold">Start fresh</p>
                <p className="text-[11px] text-[var(--rw-text-muted)] mt-0.5">
                  Index pages starting from now.
                </p>
              </button>
              <button
                type="button"
                onClick={() => setImportOption('import')}
                className={`p-3 rounded-lg border text-left cursor-pointer ${
                  importOption === 'import'
                    ? 'border-zinc-900 dark:border-zinc-100 bg-[var(--rw-surface-muted)]'
                    : 'border-[var(--rw-border)]'
                }`}
              >
                <p className="font-semibold">Import last 30 days</p>
                <p className="text-[11px] text-[var(--rw-text-muted)] mt-0.5">
                  Requests optional history permission.
                </p>
              </button>
            </div>
          </div>
        </div>
      </section>

      <section className="rounded-xl border border-[var(--rw-border)] bg-[var(--rw-surface)] p-4 space-y-2.5">
        <div className="flex items-start gap-3">
          <Cpu className="w-5 h-5 shrink-0 mt-0.5" />
          <div className="space-y-1.5 text-xs flex-1">
            <h2 className="text-sm font-semibold">Local Semantic AI Model</h2>
            <p className="text-[var(--rw-text-muted)]">
              Rewind uses <code>all-MiniLM-L6-v2</code> locally via ONNX Runtime Web. Keyword search
              works immediately; semantic embeddings initialize on demand or you can pre-warm them now.
            </p>
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => void warmupEmbeddings()}
                className="px-3 py-1.5 rounded border border-[var(--rw-border)] hover:bg-[var(--rw-surface-muted)] font-medium cursor-pointer"
              >
                Initialize Local Model Now
              </button>
              {modelStatus && modelStatus.state !== 'idle' && (
                <span className="text-[11px] text-[var(--rw-text-muted)]">
                  {modelStatus.message}
                </span>
              )}
            </div>
          </div>
        </div>
      </section>

      <label className="flex items-start gap-2.5 p-3 rounded-lg border border-[var(--rw-border)] bg-[var(--rw-surface)] text-xs cursor-pointer">
        <input
          type="checkbox"
          checked={consentChecked}
          onChange={(e) => setConsentChecked(e.target.checked)}
          className="mt-0.5 w-4 h-4 accent-zinc-900 dark:accent-zinc-100"
        />
        <span>
          I grant permission for Rewind to capture and index eligible webpages locally on this device.
          I can pause, block sites, or delete data at any time.
        </span>
      </label>

      {statusMessage && (
        <div className="p-3 rounded-lg border border-[var(--rw-border)] bg-[var(--rw-surface)] text-xs">
          {statusMessage}
        </div>
      )}

      <button
        type="button"
        disabled={!consentChecked || isFinishing}
        onClick={() => void handleFinish()}
        className="w-full py-2.5 px-4 rounded-lg bg-[var(--rw-accent)] text-[var(--rw-accent-fg)] text-sm font-medium inline-flex items-center justify-center gap-2 disabled:opacity-40 cursor-pointer"
      >
        <CheckCircle2 className="w-4 h-4" />
        {isFinishing ? 'Setting up Rewind…' : 'Enable Rewind & Start'}
      </button>
    </div>
  );
};
