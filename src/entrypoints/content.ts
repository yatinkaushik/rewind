import { extractPageContent } from '@/capture/extractor';
import { isInternalOrUnsupportedUrl } from '@/privacy/url-sanitizer';
import type { RewindSettings } from '@/types/domain';
import type { RuntimeResponse } from '@/types/messages';

export default defineContentScript({
  matches: ['http://*/*', 'https://*/*'],
  runAt: 'document_idle',
  main() {
    let lastCapturedKey = '';
    let pendingTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduleCapture = (isSpaNavigation = false, delayMs = 1400) => {
      if (pendingTimer) clearTimeout(pendingTimer);
      pendingTimer = setTimeout(() => {
        void attemptCapture(isSpaNavigation);
      }, delayMs);
    };

    const attemptCapture = async (isSpaNavigation: boolean) => {
      const currentUrl = window.location.href;
      if (isInternalOrUnsupportedUrl(currentUrl)) return;

      // Never attempt to capture in incognito context if detectable
      if (chrome.extension?.inIncognitoContext) return;

      try {
        const stateRes = (await chrome.runtime.sendMessage({
          type: 'GET_RECORDING_STATE',
        })) as
          | RuntimeResponse<
              Pick<RewindSettings, 'onboardingCompleted' | 'recordingConsentGranted' | 'recordingEnabled'>
            >
          | undefined;

        const state = stateRes?.data;
        if (
          !stateRes?.ok ||
          !state ||
          !state.onboardingCompleted ||
          !state.recordingConsentGranted ||
          !state.recordingEnabled
        ) {
          return;
        }

        const captureKey = `${currentUrl}::${document.title}`;
        if (captureKey === lastCapturedKey) return;

        let referrerDomain: string | undefined;
        if (document.referrer) {
          try {
            referrerDomain = new URL(document.referrer).hostname.toLowerCase().replace(/^www\./, '');
          } catch {
            referrerDomain = undefined;
          }
        }

        const payload = extractPageContent(document, currentUrl, {
          isSpaNavigation,
          referrerDomain,
        });

        // If password field or auth/checkout detected, still notify background to record nothing
        // or skip immediately when text is empty.
        if (payload.hasPasswordField || payload.isLikelyAuthOrCheckout) {
          return;
        }
        if (payload.text.trim().length < 40) {
          return;
        }

        lastCapturedKey = captureKey;
        await chrome.runtime.sendMessage({
          type: 'CAPTURE_PAGE',
          payload,
        });
      } catch {
        // Extension context may be invalidated during update/reload; fail silently
      }
    };

    // Initial load capture
    scheduleCapture(false, 1200);

    // SPA navigation listeners (popstate / hashchange + background tab URL updates)
    window.addEventListener('popstate', () => scheduleCapture(true, 1500));
    window.addEventListener('hashchange', () => scheduleCapture(true, 1500));

    window.addEventListener('pagehide', () => {
      if (pendingTimer) {
        clearTimeout(pendingTimer);
        pendingTimer = null;
      }
    });

    chrome.runtime.onMessage.addListener((msg) => {
      if (msg && typeof msg === 'object' && msg.type === 'TAB_SPA_NAVIGATED') {
        scheduleCapture(true, 1600);
      }
      return false;
    });
  },
});
