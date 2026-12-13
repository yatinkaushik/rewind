import type { ThemePreference } from '@/types/domain';

export interface BrowserCapabilities {
  hasSidePanel: boolean;
  hasOffscreen: boolean;
  hasHistoryApi: boolean;
  hasOptionalPermissions: boolean;
  hasAlarms: boolean;
  browserGuess: 'chrome' | 'edge' | 'brave' | 'chromium';
}

export function detectBrowserCapabilities(): BrowserCapabilities {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  let browserGuess: BrowserCapabilities['browserGuess'] = 'chromium';
  if (/Edg\//.test(ua)) browserGuess = 'edge';
  else if ('brave' in (typeof navigator !== 'undefined' ? navigator : {})) browserGuess = 'brave';
  else if (/Chrome\//.test(ua)) browserGuess = 'chrome';

  const hasChrome = typeof chrome !== 'undefined';
  return {
    hasSidePanel: Boolean(hasChrome && chrome.sidePanel),
    hasOffscreen: Boolean(hasChrome && chrome.offscreen),
    hasHistoryApi: Boolean(hasChrome && chrome.history),
    hasOptionalPermissions: Boolean(hasChrome && chrome.permissions),
    hasAlarms: Boolean(hasChrome && chrome.alarms),
    browserGuess,
  };
}

export function applyThemePreference(theme: ThemePreference): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const prefersDark =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  const isDark = theme === 'dark' || (theme === 'system' && prefersDark);
  root.classList.toggle('dark', isDark);
}
