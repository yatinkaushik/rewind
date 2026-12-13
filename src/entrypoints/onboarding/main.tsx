import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import '@/assets/tailwind.css';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { OnboardingView } from '@/components/OnboardingView';
import { useRewindStore } from '@/state/useRewindStore';

const OnboardingPage: React.FC = () => {
  const { bootstrap, initialized } = useRewindStore();
  const [done, setDone] = useState(false);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  if (!initialized) {
    return (
      <div className="min-h-screen flex items-center justify-center text-sm text-[var(--rw-text-muted)]">
        Loading…
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[var(--rw-bg)] text-[var(--rw-text)]">
      <ErrorBoundary>
        {done ? (
          <div className="max-w-md mx-auto py-16 px-6 text-center space-y-3">
            <h1 className="text-xl font-semibold">Rewind is ready</h1>
            <p className="text-sm text-[var(--rw-text-muted)]">
              You can now close this tab and click the Rewind icon in your browser toolbar (or press{' '}
              <code>Alt+Shift+R</code>) to open the side panel anytime.
            </p>
          </div>
        ) : (
          <OnboardingView onCompleted={() => setDone(true)} />
        )}
      </ErrorBoundary>
    </div>
  );
};

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <OnboardingPage />
  </React.StrictMode>,
);
