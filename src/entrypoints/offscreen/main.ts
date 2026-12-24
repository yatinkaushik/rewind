import { DEFAULT_EMBEDDING_MODEL, LocalEmbeddingEngine } from '@/ai/embeddings';
import { validateRuntimeRequest, type RuntimeResponse } from '@/types/messages';

const engine = new LocalEmbeddingEngine({
  onStatusChange: (status) => {
    // Broadcast latest model status to background and open UI views
    chrome.runtime.sendMessage({ type: 'OFFSCREEN_MODEL_STATUS', status }).catch(() => {
      // Ignore if no listeners currently open
    });
  },
});

chrome.runtime.onMessage.addListener((raw, sender, sendResponse) => {
  // Reject messages from webpages/content scripts or foreign extensions
  if (sender.id !== chrome.runtime.id || sender.tab) {
    return false;
  }

  // Only handle messages explicitly meant for offscreen inference
  if (
    !raw ||
    typeof raw !== 'object' ||
    (raw.type !== 'OFFSCREEN_INIT_EMBEDDER' &&
      raw.type !== 'OFFSCREEN_GET_STATUS' &&
      raw.type !== 'OFFSCREEN_EMBED_TEXTS')
  ) {
    return false;
  }

  const req = validateRuntimeRequest(raw);
  if (!req) {
    sendResponse({ ok: false, error: 'Invalid offscreen inference payload' } satisfies RuntimeResponse);
    return false;
  }

  (async () => {
    try {
      if (req.type === 'OFFSCREEN_GET_STATUS') {
        sendResponse({ ok: true, data: engine.getStatus() } satisfies RuntimeResponse);
        return;
      }

      if (req.type === 'OFFSCREEN_INIT_EMBEDDER') {
        await engine.init(req.modelId || DEFAULT_EMBEDDING_MODEL);
        sendResponse({ ok: true, data: engine.getStatus() } satisfies RuntimeResponse);
        return;
      }

      if (req.type === 'OFFSCREEN_EMBED_TEXTS') {
        const vectors = await engine.embedTexts(
          req.texts,
          req.modelId || DEFAULT_EMBEDDING_MODEL,
          req.role ?? 'passage',
        );
        // Serialize Float32Arrays to plain number[][] for Chrome runtime JSON messaging
        const serialized = vectors.map((v) => Array.from(v));
        sendResponse({
          ok: true,
          data: {
            model: req.modelId || DEFAULT_EMBEDDING_MODEL,
            vectors: serialized,
          },
        } satisfies RuntimeResponse);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      sendResponse({ ok: false, error: message } satisfies RuntimeResponse);
    }
  })();

  return true;
});
