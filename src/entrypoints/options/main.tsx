import React, { useEffect } from 'react';
import ReactDOM from 'react-dom/client';
import '@/assets/tailwind.css';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { SettingsView } from '@/components/SettingsView';
import { useRewindStore } from '@/state/useRewindStore';

const OptionsPage: React.FC = () => {
  const { bootstrap, initialized } = useRewindStore();

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  return (
    <div className="min-h-screen bg-[var(--rw-bg)] text-[var(--rw-text)]">
      <div className="max-w-2xl mx-auto py-6 px-4">
        <h1 className="text-xl font-semibold mb-4 px-3">Rewind Settings & Privacy</h1>
        <ErrorBoundary>
          {initialized ? <SettingsView /> : <p className="px-3 text-sm">Loading settings…</p>}
        </ErrorBoundary>
      </div>
    </div>
  );
};

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <OptionsPage />
  </React.StrictMode>,
);
