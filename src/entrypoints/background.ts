import { DEFAULT_EMBEDDING_MODEL } from '@/ai/constants';
import {
  boundConversationHistory,
  resolveFollowUpQuery,
} from '@/ai/conversation-context';
import { synthesizeExtractiveAnswer } from '@/ai/extractive-qa';
import { generateGeminiGroundedAnswer } from '@/ai/gemini-adapter';
import {
  generateLocalLlmGroundedAnswer,
  probeLocalGenerativeCapability,
} from '@/ai/local-llm';
import { buildOmniboxSuggestions, resolveOmniboxTargetUrl } from '@/search/omnibox';
import { parseAndPreviewBackup, restorePortableBackup } from '@/db/backup';
import {
  decryptAndPreviewEncryptedBackup,
  exportEncryptedBackup,
  restoreEncryptedBackup,
} from '@/db/encrypted-backup';
import { DurableIndexingQueue } from '@/db/queue';
import { RewindRepository } from '@/db/repository';
import { getDb } from '@/db/schema';
import { evaluatePagePrivacy } from '@/privacy/sensitive-rules';
import { sanitizeAndNormalizeUrl } from '@/privacy/url-sanitizer';
import { syncAutoCollections } from '@/search/clustering';
import { KeywordPostingCache } from '@/search/bm25';
import { executeHybridSearch } from '@/search/hybrid-search';
import { getRelatedMemories } from '@/search/knowledge-graph';
import { reconstructBrowsingSessions } from '@/search/sessions';
import { VectorIndexCache } from '@/search/vector';
import type { ChatMessageRecord, DocumentRecord, ModelStatus, RewindSettings } from '@/types/domain';
import {
  isAuthorizedSenderForRequest,
  validateRuntimeRequest,
  type RuntimeResponse,
} from '@/types/messages';

const SESSION_GEMINI_KEY = 'rewind_session_gemini_api_key';

async function getSessionGeminiKey(): Promise<string | undefined> {
  if (!chrome.storage?.session) return undefined;
  const res = await chrome.storage.session.get(SESSION_GEMINI_KEY);
  const val = res[SESSION_GEMINI_KEY];
  return typeof val === 'string' && val.trim() ? val.trim() : undefined;
}

async function setSessionGeminiKey(key: string | undefined): Promise<void> {
  if (!chrome.storage?.session) return;
  if (!key) {
    await chrome.storage.session.remove(SESSION_GEMINI_KEY);
  } else {
    await chrome.storage.session.set({ [SESSION_GEMINI_KEY]: key });
  }
}

async function resolveEffectiveGeminiKey(settings: RewindSettings): Promise<string | undefined> {
  const sessionKey = await getSessionGeminiKey();
  if (sessionKey) return sessionKey;
  if (settings.persistGeminiKeyLocally && settings.geminiApiKey?.trim()) {
    return settings.geminiApiKey.trim();
  }
  return undefined;
}

function sanitizeSettingsForUi(
  settings: RewindSettings,
  hasKey: boolean,
): RewindSettings {
  const { geminiApiKey: _redacted, ...rest } = settings;
  return {
    ...rest,
    hasGeminiApiKey: hasKey,
  };
}

export default defineBackground(() => {
  const db = getDb();
  const repo = new RewindRepository(db);
  const vectorCache = new VectorIndexCache();
  const keywordCache = new KeywordPostingCache();

  function invalidateSearchCaches(): void {
    vectorCache.invalidate();
    keywordCache.invalidate();
  }

  function invalidateDocumentSearchCaches(documentId: string): void {
    vectorCache.removeDocument(documentId);
    keywordCache.invalidateDocument(documentId);
  }

  function broadcastVaultStatus(): void {
    chrome.runtime
      .sendMessage({
        type: 'VAULT_STATUS_BROADCAST',
        status: repo.vault.getStatus(),
      })
      .catch(() => {
        // UI pane may be closed
      });
  }

  repo.vault.onLock(() => {
    invalidateSearchCaches();
    void setSessionGeminiKey(undefined);
    broadcastVaultStatus();
  });

  let modelStatus: ModelStatus = {
    state: 'idle',
    modelId: DEFAULT_EMBEDDING_MODEL,
    backend: 'none',
    progress: 0,
    message: 'Local embedding model will initialize when first needed.',
  };

  let offscreenCreating: Promise<void> | null = null;

  async function ensureOffscreenDocument(): Promise<boolean> {
    if (!chrome.offscreen) return false;
    try {
      const contexts = await chrome.runtime.getContexts({
        contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
      });
      if (contexts.length > 0) return true;

      if (!offscreenCreating) {
        offscreenCreating = chrome.offscreen
          .createDocument({
            url: 'offscreen.html',
            reasons: [chrome.offscreen.Reason.WORKERS],
            justification: 'Run local Transformers.js ONNX embeddings outside the service worker.',
          })
          .finally(() => {
            offscreenCreating = null;
          });
      }
      await offscreenCreating;
      return true;
    } catch {
      return false;
    }
  }

  function broadcastModelStatus(status: ModelStatus = modelStatus): void {
    chrome.runtime
      .sendMessage({
        type: 'OFFSCREEN_MODEL_STATUS',
        status,
      })
      .catch(() => {
        // UI pane may be closed
      });
  }

  let diagnosticsBroadcastRunning = false;
  async function broadcastIndexingDiagnostics(forceQueueRunning?: boolean): Promise<void> {
    if (diagnosticsBroadcastRunning) return;
    diagnosticsBroadcastRunning = true;
    try {
      const diagnostics = await repo.getIndexingDiagnostics(
        forceQueueRunning ?? queue.isDraining(),
      );
      chrome.runtime
        .sendMessage({
          type: 'INDEXING_STATUS_BROADCAST',
          diagnostics,
        })
        .catch(() => {
          // UI pane may be closed
        });
    } catch {
      // Ignore broadcast errors when DB is initializing or closed
    } finally {
      diagnosticsBroadcastRunning = false;
    }
  }

  async function syncModelStatusFromOffscreen(): Promise<ModelStatus> {
    if (!chrome.offscreen || !chrome.runtime?.getContexts) {
      return modelStatus;
    }
    try {
      const contexts = await chrome.runtime.getContexts({
        contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
      });
      if (contexts.length === 0) return modelStatus;

      const res = (await chrome.runtime.sendMessage({
        type: 'OFFSCREEN_GET_STATUS',
      })) as RuntimeResponse<ModelStatus> | undefined;
      if (res?.ok && res.data) {
        modelStatus = res.data;
      }
    } catch {
      // Offscreen listener may not be ready yet; keep existing status
    }
    return modelStatus;
  }

  const MAX_IPC_EMBED_BATCH = 16;

  async function embedTextsViaOffscreen(
    texts: string[],
    modelId = DEFAULT_EMBEDDING_MODEL,
    role: 'query' | 'passage' = 'passage',
  ): Promise<{ model: string; vectors: Float32Array[] }> {
    if (texts.length === 0) {
      return { model: modelId, vectors: [] };
    }
    const ok = await ensureOffscreenDocument();
    if (!ok) {
      throw new Error('Offscreen inference context is unavailable in this browser.');
    }

    const allVectors: Float32Array[] = [];
    let resolvedModel = modelId;

    // Split large documents (e.g., 93-chunk Wikipedia pages) into <= 16-chunk IPC batches
    // so validateRuntimeRequest's 64-text payload cap is never exceeded.
    for (let offset = 0; offset < texts.length; offset += MAX_IPC_EMBED_BATCH) {
      const batch = texts.slice(offset, offset + MAX_IPC_EMBED_BATCH);
      const res = (await chrome.runtime.sendMessage({
        type: 'OFFSCREEN_EMBED_TEXTS',
        texts: batch,
        modelId,
        role,
      })) as RuntimeResponse<{ model: string; vectors: number[][] }> | undefined;

      if (!res?.ok || !res.data) {
        throw new Error(res?.error ?? 'Failed to generate embeddings in offscreen document.');
      }
      resolvedModel = res.data.model || resolvedModel;
      for (const arr of res.data.vectors) {
        allVectors.push(new Float32Array(arr));
      }
    }

    return {
      model: resolvedModel,
      vectors: allVectors,
    };
  }

  const queue = new DurableIndexingQueue(
    db,
    repo,
    async (documentId, chunks, ctx) => {
      const settings = await repo.getSettings();
      const allVectors: Float32Array[] = [];
      let resolvedModel = settings.embeddingModel;
      const savedPairs: Array<{ chunkId: string; vector: Float32Array }> = [];

      for (let offset = 0; offset < chunks.length; offset += MAX_IPC_EMBED_BATCH) {
        await ctx?.touchLock();
        const sliceChunks = chunks.slice(offset, offset + MAX_IPC_EMBED_BATCH);
        const batchRes = await embedTextsViaOffscreen(
          sliceChunks.map((c) => c.text),
          settings.embeddingModel,
          'passage',
        );
        resolvedModel = batchRes.model || resolvedModel;
        const pairs = sliceChunks.map((chunk, idx) => ({
          chunkId: chunk.id,
          vector: batchRes.vectors[idx]!,
        }));
        for (const v of batchRes.vectors) allVectors.push(v);
        for (const p of pairs) savedPairs.push(p);
        await ctx?.saveBatch(resolvedModel, pairs);
      }

      const doc = await db.documents.get(documentId);
      if (doc && savedPairs.length >= doc.chunkCount) {
        vectorCache.upsertDocumentVectors(documentId, resolvedModel, savedPairs);
      } else {
        vectorCache.removeDocument(documentId);
      }
      keywordCache.invalidateDocument(documentId);
      return { model: resolvedModel, vectors: allVectors };
    },
    { concurrency: 1, staleLockMs: 45_000, baseBackoffMs: 2_500 },
  );

  let activeDrainPromise: Promise<{ processed: number; succeeded: number; failed: number }> | null =
    null;

  async function drainEmbeddingQueue(options: {
    sliceSize?: number;
    maxSlices?: number;
  } = {}): Promise<{ processed: number; succeeded: number; failed: number }> {
    if (activeDrainPromise) return activeDrainPromise;

    const sliceSize = options.sliceSize ?? 3;
    const maxSlices = options.maxSlices ?? 60;

    activeDrainPromise = (async () => {
      let processed = 0;
      let succeeded = 0;
      let failed = 0;

      for (let i = 0; i < maxSlices; i++) {
        if (repo.vault.isLockedOrMigrating()) break;
        const res = await queue.processAvailableJobs(sliceSize);
        processed += res.processed;
        succeeded += res.succeeded;
        failed += res.failed;
        if (res.processed > 0) {
          void broadcastIndexingDiagnostics(res.processed === sliceSize);
        }
        if (res.processed === 0) break;

        const now = Date.now();
        const remainingReady = await db.indexingJobs
          .where('status')
          .equals('queued')
          .and((j) => j.nextRunAt <= now)
          .count();
        if (remainingReady === 0) break;
      }
      await syncModelStatusFromOffscreen();
      void broadcastIndexingDiagnostics(false);
      return { processed, succeeded, failed };
    })().finally(() => {
      activeDrainPromise = null;
    });

    return activeDrainPromise;
  }

  async function initExtension(): Promise<void> {
    await repo.init();
    if (chrome.sidePanel?.setPanelBehavior) {
      chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {
        // Fallback handled gracefully on unsupported builds
      });
    }
    if (chrome.alarms) {
      chrome.alarms.create('rewind-queue-tick', { periodInMinutes: 1 });
      chrome.alarms.create('rewind-retention-tick', { periodInMinutes: 360 });
    }
    if (!repo.vault.isLockedOrMigrating()) {
      await repo.enqueueMissingEmbeddings({
        retryFailed: true,
        retryRecoverableOnly: true,
      });
      void drainEmbeddingQueue();
    }
  }

  chrome.runtime.onInstalled.addListener((details) => {
    void (async () => {
      await initExtension();
      if (details.reason === 'install') {
        const settings = await repo.getSettings();
        if (!settings.onboardingCompleted) {
          await chrome.tabs.create({ url: chrome.runtime.getURL('onboarding.html') });
        }
      }
    })();
  });

  chrome.runtime.onStartup.addListener(() => {
    void initExtension();
  });

  if (chrome.alarms) {
    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === 'rewind-queue-tick') {
        void (async () => {
          await repo.init();
          repo.vault.checkInactivityLock();
          if (!repo.vault.isLockedOrMigrating()) {
            await repo.enqueueMissingEmbeddings({ retryFailed: false });
            await drainEmbeddingQueue();
          }
        })();
      } else if (alarm.name === 'rewind-retention-tick') {
        void (async () => {
          await repo.init();
          repo.vault.checkInactivityLock();
          if (!repo.vault.isLockedOrMigrating()) {
            const { deletedCount } = await repo.enforceRetentionAndBudget();
            if (deletedCount > 0) invalidateSearchCaches();
          }
        })();
      }
    });
  }

  // Detect SPA route updates cleanly via tabs.onUpdated without page script injection
  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (tab.incognito) return;
    if (changeInfo.url && /^https?:\/\//i.test(changeInfo.url)) {
      chrome.tabs.sendMessage(tabId, { type: 'TAB_SPA_NAVIGATED', url: changeInfo.url }).catch(() => {
        // Content script may not be attached yet; ignore
      });
    }
  });

  // Address bar omnibox integration (`rw <query>`) with debounce, stale cancellation & safe URLs
  if (chrome.omnibox) {
    chrome.omnibox.setDefaultSuggestion({
      description: 'Search Rewind local memory for <match>%s</match>',
    });

    let omniboxSeq = 0;
    let omniboxTimer: ReturnType<typeof setTimeout> | null = null;

    chrome.omnibox.onInputChanged.addListener((text, suggest) => {
      const seq = ++omniboxSeq;
      if (omniboxTimer) clearTimeout(omniboxTimer);
      omniboxTimer = setTimeout(() => {
        void (async () => {
          try {
            await repo.init();
            repo.vault.checkInactivityLock();
            const suggestions = await buildOmniboxSuggestions(db, text, 6, repo.vault);
            if (seq !== omniboxSeq) return;
            suggest(suggestions);
          } catch {
            if (seq === omniboxSeq) suggest([]);
          }
        })();
      }, 110);
    });

    chrome.omnibox.onInputEntered.addListener((text, disposition) => {
      void (async () => {
        await repo.init();
        repo.vault.checkInactivityLock();
        const url = await resolveOmniboxTargetUrl(
          db,
          text,
          chrome.runtime.getURL('sidepanel.html'),
          repo.vault,
        );
        if (disposition === 'currentTab') {
          await chrome.tabs.update({ url });
        } else {
          await chrome.tabs.create({ url, active: disposition === 'newForegroundTab' });
        }
      })();
    });
  }

  chrome.runtime.onMessage.addListener((raw, sender, sendResponse) => {
    // Ignore offscreen-targeted or broadcast messages
    if (
      raw &&
      typeof raw === 'object' &&
      (raw.type === 'OFFSCREEN_INIT_EMBEDDER' ||
        raw.type === 'OFFSCREEN_GET_STATUS' ||
        raw.type === 'OFFSCREEN_EMBED_TEXTS' ||
        raw.type === 'INDEXING_STATUS_BROADCAST' ||
        raw.type === 'VAULT_STATUS_BROADCAST')
    ) {
      return false;
    }

    const req = validateRuntimeRequest(raw);
    if (!req) {
      sendResponse({ ok: false, error: 'Rejected malformed or oversized runtime message.' } satisfies RuntimeResponse);
      return false;
    }

    if (!isAuthorizedSenderForRequest(req.type, sender, chrome.runtime.id)) {
      sendResponse({ ok: false, error: 'Unauthorized sender context for this operation.' } satisfies RuntimeResponse);
      return false;
    }

    (async () => {
      try {
        await repo.init();
        repo.vault.checkInactivityLock();

        switch (req.type) {
          case 'PING': {
            sendResponse({ ok: true, data: { pong: true } } satisfies RuntimeResponse);
            return;
          }

          case 'GET_VAULT_STATUS': {
            sendResponse({ ok: true, data: repo.vault.getStatus() } satisfies RuntimeResponse);
            return;
          }

          case 'ENABLE_VAULT': {
            const res = await repo.vault.enableVaultWithMigration(req.password, {
              includeRecoveryKey: req.includeRecoveryKey ?? true,
            });
            invalidateSearchCaches();
            broadcastVaultStatus();
            sendResponse({ ok: true, data: res } satisfies RuntimeResponse);
            return;
          }

          case 'UNLOCK_VAULT': {
            const curState = repo.vault.getStatus().state;
            const status =
              curState === 'migrating_encrypt'
                ? await repo.vault.resumeEncryptMigration(req.password)
                : await repo.vault.unlock(req.password);
            invalidateSearchCaches();
            broadcastVaultStatus();
            void repo
              .enqueueMissingEmbeddings({ retryFailed: false })
              .then(() => drainEmbeddingQueue())
              .catch(() => undefined);
            sendResponse({ ok: true, data: status } satisfies RuntimeResponse);
            return;
          }

          case 'LOCK_VAULT': {
            const status = repo.vault.lock('manual');
            sendResponse({ ok: true, data: status } satisfies RuntimeResponse);
            return;
          }

          case 'CHANGE_VAULT_PASSWORD': {
            const status = await repo.vault.changePassword(req.oldPassword, req.newPassword);
            broadcastVaultStatus();
            sendResponse({ ok: true, data: status } satisfies RuntimeResponse);
            return;
          }

          case 'DISABLE_VAULT': {
            const status = await repo.vault.disableVaultAndDecrypt(req.password);
            invalidateSearchCaches();
            broadcastVaultStatus();
            sendResponse({ ok: true, data: status } satisfies RuntimeResponse);
            return;
          }

          case 'RECOVER_VAULT_WITH_KEY': {
            const status = await repo.vault.recoverWithKeyAndResetPassword(
              req.recoveryKey,
              req.newPassword,
            );
            invalidateSearchCaches();
            broadcastVaultStatus();
            sendResponse({ ok: true, data: status } satisfies RuntimeResponse);
            return;
          }

          case 'EXPORT_ENCRYPTED_BACKUP': {
            const startEpoch = repo.vault.getLockEpoch();
            const envelope = await exportEncryptedBackup(
              db,
              req.passphrase,
              {
                includeEmbeddings: Boolean(req.includeEmbeddings),
                includeConversations: req.includeConversations ?? true,
              },
              repo.vault,
            );
            repo.vault.assertUnlockedEpoch(startEpoch);
            sendResponse({ ok: true, data: envelope } satisfies RuntimeResponse);
            return;
          }

          case 'PREVIEW_ENCRYPTED_BACKUP': {
            const preview = await decryptAndPreviewEncryptedBackup(req.rawJson, req.passphrase);
            const { payload: _omitPayload, ...safeSummary } = preview;
            sendResponse({ ok: true, data: safeSummary } satisfies RuntimeResponse);
            return;
          }

          case 'RESTORE_ENCRYPTED_BACKUP': {
            const startEpoch = repo.vault.getLockEpoch();
            repo.vault.assertReadable();
            const { preview, result } = await restoreEncryptedBackup(
              db,
              req.rawJson,
              req.passphrase,
              {
                mode: 'merge',
                includeConversations: req.includeConversations ?? true,
                vault: repo.vault,
              },
            );
            repo.vault.assertUnlockedEpoch(startEpoch);
            if (!preview.valid || !result) {
              sendResponse({
                ok: false,
                error: preview.errors[0] ?? 'Failed to restore encrypted backup.',
              } satisfies RuntimeResponse);
              return;
            }
            invalidateSearchCaches();
            void drainEmbeddingQueue();
            sendResponse({ ok: true, data: result } satisfies RuntimeResponse);
            return;
          }

          case 'RESTORE_PLAINTEXT_BACKUP': {
            const preview = parseAndPreviewBackup(req.rawJson);
            if (!preview.valid || !preview.payload) {
              sendResponse({
                ok: false,
                error: preview.errors[0] ?? 'Invalid backup JSON.',
              } satisfies RuntimeResponse);
              return;
            }
            const result = await restorePortableBackup(db, preview.payload, {
              mode: 'merge',
              includeConversations: req.includeConversations ?? true,
              vault: repo.vault,
            });
            invalidateSearchCaches();
            void drainEmbeddingQueue();
            sendResponse({ ok: true, data: result } satisfies RuntimeResponse);
            return;
          }

          case 'OFFSCREEN_MODEL_STATUS': {
            modelStatus = req.status;
            sendResponse({ ok: true } satisfies RuntimeResponse);
            return;
          }

          case 'GET_MODEL_STATUS': {
            await syncModelStatusFromOffscreen();
            sendResponse({ ok: true, data: modelStatus } satisfies RuntimeResponse);
            return;
          }

          case 'WARMUP_EMBEDDINGS': {
            const settings = await repo.getSettings();
            const hasOffscreen = await ensureOffscreenDocument();
            if (!hasOffscreen) {
              modelStatus = {
                state: 'fallback_keyword',
                modelId: settings.embeddingModel,
                backend: 'none',
                progress: 0,
                message: 'Offscreen context unavailable; keyword search active.',
              };
              broadcastModelStatus(modelStatus);
              sendResponse({ ok: true, data: modelStatus } satisfies RuntimeResponse);
              return;
            }
            const res = (await chrome.runtime.sendMessage({
              type: 'OFFSCREEN_INIT_EMBEDDER',
              modelId: settings.embeddingModel,
            })) as RuntimeResponse<ModelStatus> | undefined;
            if (res?.ok && res.data) {
              modelStatus = res.data;
            } else {
              modelStatus = {
                state: 'fallback_keyword',
                modelId: settings.embeddingModel,
                backend: 'none',
                progress: 0,
                message: 'Semantic model unavailable; using keyword retrieval.',
                lastError: res?.error,
              };
            }
            broadcastModelStatus(modelStatus);
            if (modelStatus.state === 'ready' && !repo.vault.isLockedOrMigrating()) {
              await repo.enqueueMissingEmbeddings({
                retryFailed: true,
                retryRecoverableOnly: true,
              });
              void drainEmbeddingQueue();
            }
            sendResponse({ ok: true, data: modelStatus } satisfies RuntimeResponse);
            return;
          }

          case 'SWITCH_EMBEDDING_MODEL': {
            const migration = await repo.migrateEmbeddingModel(req.modelId);
            invalidateSearchCaches();
            const hasOffscreen = await ensureOffscreenDocument();
            if (hasOffscreen) {
              const res = (await chrome.runtime.sendMessage({
                type: 'OFFSCREEN_INIT_EMBEDDER',
                modelId: req.modelId,
              })) as RuntimeResponse<ModelStatus> | undefined;
              if (res?.ok && res.data) {
                modelStatus = res.data;
              } else {
                modelStatus = {
                  state: 'fallback_keyword',
                  modelId: req.modelId,
                  backend: 'none',
                  progress: 0,
                  message: 'Semantic model unavailable; using keyword retrieval.',
                  lastError: res?.error,
                };
              }
            }
            invalidateSearchCaches();
            broadcastModelStatus(modelStatus);
            void drainEmbeddingQueue();
            const updatedSettings = await repo.getSettings();
            const effectiveKey = await resolveEffectiveGeminiKey(updatedSettings);
            sendResponse({
              ok: true,
              data: {
                settings: sanitizeSettingsForUi(updatedSettings, Boolean(effectiveKey)),
                modelStatus,
                migration,
              },
            } satisfies RuntimeResponse);
            return;
          }

          case 'GET_RECORDING_STATE': {
            const settings = await repo.getSettings();
            const vaultLocked = repo.vault.isLockedOrMigrating();
            sendResponse({
              ok: true,
              data: {
                onboardingCompleted: settings.onboardingCompleted,
                recordingConsentGranted: settings.recordingConsentGranted,
                recordingEnabled: settings.recordingEnabled && !vaultLocked,
                vaultLocked,
              },
            } satisfies RuntimeResponse);
            return;
          }

          case 'GET_SETTINGS': {
            const settings = await repo.getSettings();
            const effectiveKey = await resolveEffectiveGeminiKey(settings);
            sendResponse({
              ok: true,
              data: sanitizeSettingsForUi(settings, Boolean(effectiveKey)),
            } satisfies RuntimeResponse);
            return;
          }

          case 'UPDATE_SETTINGS': {
            // Disallow setting raw geminiApiKey via generic UPDATE_SETTINGS; use SET_GEMINI_API_KEY
            const { geminiApiKey: _ignoredKey, hasGeminiApiKey: _ignoredFlag, ...safePatch } = req.patch;
            if (safePatch.persistGeminiKeyLocally === false) {
              // Move any previously persisted key out of IndexedDB if user switches to session-only
              const cur = await repo.getSettings();
              if (cur.geminiApiKey?.trim()) {
                await setSessionGeminiKey(cur.geminiApiKey.trim());
              }
              (safePatch as Partial<RewindSettings>).geminiApiKey = undefined;
            }
            const updated = await repo.updateSettings(safePatch);
            const effectiveKey = await resolveEffectiveGeminiKey(updated);
            sendResponse({
              ok: true,
              data: sanitizeSettingsForUi(updated, Boolean(effectiveKey)),
            } satisfies RuntimeResponse);
            return;
          }

          case 'SET_GEMINI_API_KEY': {
            repo.vault.assertReadable();
            const key = req.apiKey.trim();
            if (!key) {
              await setSessionGeminiKey(undefined);
              const updated = await repo.updateSettings({
                geminiApiKey: undefined,
                persistGeminiKeyLocally: false,
                aiMode: 'local_extractive',
              });
              sendResponse({
                ok: true,
                data: sanitizeSettingsForUi(updated, false),
              } satisfies RuntimeResponse);
              return;
            }
            await setSessionGeminiKey(key);
            const cur = await repo.getSettings();
            const updated = await repo.updateSettings({
              persistGeminiKeyLocally: req.persistLocally,
              geminiApiKey: req.persistLocally ? key : undefined,
              aiMode: cur.cloudOptInConfirmed ? 'cloud_gemini' : cur.aiMode,
            });
            sendResponse({
              ok: true,
              data: sanitizeSettingsForUi(updated, true),
            } satisfies RuntimeResponse);
            return;
          }

          case 'CLEAR_GEMINI_API_KEY': {
            await setSessionGeminiKey(undefined);
            const updated = await repo.updateSettings({
              geminiApiKey: undefined,
              aiMode: 'local_extractive',
            });
            sendResponse({
              ok: true,
              data: sanitizeSettingsForUi(updated, false),
            } satisfies RuntimeResponse);
            return;
          }

          case 'TOGGLE_SITE_RECORDING': {
            const settings = await repo.getSettings();
            const normalized = req.domain.trim().toLowerCase().replace(/^www\./, '');
            const set = new Set(settings.perSiteDisabledDomains);
            if (req.enabled) set.delete(normalized);
            else set.add(normalized);
            const updated = await repo.updateSettings({
              perSiteDisabledDomains: Array.from(set),
            });
            const effectiveKey = await resolveEffectiveGeminiKey(updated);
            sendResponse({
              ok: true,
              data: sanitizeSettingsForUi(updated, Boolean(effectiveKey)),
            } satisfies RuntimeResponse);
            return;
          }

          case 'GET_BLOCKED_DOMAINS': {
            const domains = await repo.getBlockedDomains();
            sendResponse({ ok: true, data: domains } satisfies RuntimeResponse);
            return;
          }

          case 'ADD_BLOCKED_DOMAIN': {
            const added = await repo.addBlockedDomain(req.domain, 'user');
            sendResponse({ ok: true, data: added } satisfies RuntimeResponse);
            return;
          }

          case 'REMOVE_BLOCKED_DOMAIN': {
            await repo.removeBlockedDomain(req.domain);
            sendResponse({ ok: true, data: true } satisfies RuntimeResponse);
            return;
          }

          case 'COUNT_DOMAIN_MEMORIES': {
            const counts = await repo.countDomainDocuments(req.domain);
            sendResponse({ ok: true, data: counts } satisfies RuntimeResponse);
            return;
          }

          case 'DELETE_DOMAIN_MEMORIES': {
            const result = await repo.deleteDomainCascade(req.domain);
            if (result.deletedDocuments > 0) {
              invalidateSearchCaches();
              void broadcastIndexingDiagnostics();
            }
            sendResponse({ ok: true, data: result } satisfies RuntimeResponse);
            return;
          }

          case 'CAPTURE_PAGE': {
            // Never capture incognito tabs or while encrypted vault is locked/migrating
            if (sender.tab?.incognito) {
              sendResponse({ ok: true, data: { skipped: true, reason: 'incognito' } } satisfies RuntimeResponse);
              return;
            }
            if (repo.vault.isLockedOrMigrating()) {
              sendResponse({ ok: true, data: { skipped: true, reason: 'vault_locked' } } satisfies RuntimeResponse);
              return;
            }

            const settings = await repo.getSettings();
            if (
              !settings.onboardingCompleted ||
              !settings.recordingConsentGranted ||
              !settings.recordingEnabled
            ) {
              sendResponse({ ok: true, data: { skipped: true, reason: 'recording_disabled' } } satisfies RuntimeResponse);
              return;
            }

            const blockedRows = await repo.getBlockedDomains();
            const privacy = evaluatePagePrivacy({
              url: req.payload.url,
              title: req.payload.title,
              hasPasswordField: req.payload.hasPasswordField,
              isLikelyAuthOrCheckout: req.payload.isLikelyAuthOrCheckout,
              sensitiveExclusionsEnabled: settings.sensitiveExclusionsEnabled,
              userBlockedDomains: blockedRows.map((b) => b.domain),
              perSiteDisabledDomains: settings.perSiteDisabledDomains,
            });

            if (!privacy.allowed) {
              sendResponse({ ok: true, data: { skipped: true, reason: privacy.reason } } satisfies RuntimeResponse);
              return;
            }

            const upsertResult = await repo.upsertCapturedPage({
              normalizedUrl: privacy.normalizedUrl,
              canonicalUrl: req.payload.canonicalUrl,
              domain: privacy.normalizedDomain,
              title: req.payload.title,
              description: req.payload.description,
              text: req.payload.text,
              language: req.payload.language,
              categoryHint: req.payload.categoryHint,
              originalCharCount: req.payload.originalCharCount,
              isTruncated: req.payload.isTruncated,
              referrerDomain: req.payload.referrerDomain,
            });

            invalidateDocumentSearchCaches(upsertResult.documentId);
            // Trigger background embedding asynchronously without blocking content script response
            void drainEmbeddingQueue();
            sendResponse({ ok: true, data: { skipped: false, ...upsertResult } } satisfies RuntimeResponse);
            return;
          }

          case 'INDEX_PDF_DOCUMENT': {
            const startEpoch = repo.vault.getLockEpoch();
            repo.vault.assertReadable();
            const p = req.payload;
            if (p.sourceType === 'pdf_url') {
              const settings = await repo.getSettings();
              const blockedRows = await repo.getBlockedDomains();
              const privacy = evaluatePagePrivacy({
                url: p.normalizedUrl,
                title: p.title,
                sensitiveExclusionsEnabled: settings.sensitiveExclusionsEnabled,
                userBlockedDomains: blockedRows.map((b) => b.domain),
                perSiteDisabledDomains: settings.perSiteDisabledDomains,
              });
              if (!privacy.allowed) {
                sendResponse({
                  ok: false,
                  error: `Skipped PDF due to privacy exclusion (${privacy.reason}).`,
                } satisfies RuntimeResponse);
                return;
              }
            }
            repo.vault.assertUnlockedEpoch(startEpoch);
            const upsertResult = await repo.upsertPdfDocument({
              normalizedUrl: p.normalizedUrl,
              domain: p.domain,
              title: p.title,
              fileName: p.fileName,
              sourceType: p.sourceType,
              pages: p.pages,
              pageCount: p.pageCount,
              indexedPages: p.indexedPages,
              fileSizeBytes: p.fileSizeBytes,
              isScannedLikely: p.isScannedLikely,
              isTruncated: p.isTruncated,
              originalCharCount: p.originalCharCount,
            });
            invalidateDocumentSearchCaches(upsertResult.documentId);
            void drainEmbeddingQueue();
            sendResponse({ ok: true, data: upsertResult } satisfies RuntimeResponse);
            return;
          }

          case 'SEARCH_MEMORIES': {
            const startEpoch = repo.vault.getLockEpoch();
            repo.vault.assertReadable();
            const settings = await repo.getSettings();
            const response = await executeHybridSearch(db, req.query, {
              explicitFilters: req.filters,
              limit: req.limit ?? 20,
              vectorCache,
              keywordCache,
              modelId: settings.embeddingModel,
              vault: repo.vault,
              embedQuery: async (query) => {
                // Only attempt semantic query embedding if embeddings exist or model is ready
                await syncModelStatusFromOffscreen();
                const embeddingCount = await db.embeddings.count();
                if (embeddingCount === 0 && modelStatus.state !== 'ready') return null;
                try {
                  const res = await embedTextsViaOffscreen([query], settings.embeddingModel, 'query');
                  return res.vectors[0] ?? null;
                } catch {
                  return null;
                }
              },
            });
            repo.vault.assertUnlockedEpoch(startEpoch);
            sendResponse({ ok: true, data: response } satisfies RuntimeResponse);
            return;
          }

          case 'GET_TIMELINE': {
            const startEpoch = repo.vault.getLockEpoch();
            const timeline = await repo.getTimeline({
              limit: req.limit,
              offset: req.offset,
              domain: req.domain,
              category: req.category,
            });
            repo.vault.assertUnlockedEpoch(startEpoch);
            sendResponse({ ok: true, data: timeline } satisfies RuntimeResponse);
            return;
          }

          case 'DELETE_DOCUMENT': {
            const deleted = await repo.deleteDocumentCascade(req.documentId);
            if (deleted) invalidateDocumentSearchCaches(req.documentId);
            sendResponse({ ok: true, data: { deleted } } satisfies RuntimeResponse);
            return;
          }

          case 'CLEAR_ALL_DATA': {
            await repo.clearAllData(req.resetSettings);
            if (req.resetSettings) {
              await setSessionGeminiKey(undefined);
              broadcastVaultStatus();
            }
            invalidateSearchCaches();
            sendResponse({ ok: true, data: true } satisfies RuntimeResponse);
            return;
          }

          case 'EXPORT_DATA': {
            const startEpoch = repo.vault.getLockEpoch();
            const exported = await repo.exportDataSafe({
              includeEmbeddings: req.includeEmbeddings,
              includeConversations: req.includeConversations,
            });
            repo.vault.assertUnlockedEpoch(startEpoch);
            sendResponse({ ok: true, data: exported } satisfies RuntimeResponse);
            return;
          }

          case 'GET_STORAGE_STATS': {
            const stats = await repo.getStorageStats();
            sendResponse({ ok: true, data: stats } satisfies RuntimeResponse);
            return;
          }

          case 'GET_INDEXING_DIAGNOSTICS': {
            const diagnostics = await repo.getIndexingDiagnostics(
              Boolean(activeDrainPromise) || queue.isDraining(),
            );
            sendResponse({ ok: true, data: diagnostics } satisfies RuntimeResponse);
            return;
          }

          case 'REPAIR_SEMANTIC_INDEX': {
            repo.vault.assertReadable();
            invalidateSearchCaches();
            const settings = await repo.getSettings();
            const hasOffscreen = await ensureOffscreenDocument();
            if (hasOffscreen) {
              const initRes = (await chrome.runtime.sendMessage({
                type: 'OFFSCREEN_INIT_EMBEDDER',
                modelId: settings.embeddingModel,
              })) as RuntimeResponse<ModelStatus> | undefined;
              if (initRes?.ok && initRes.data) {
                modelStatus = initRes.data;
              }
            }
            broadcastModelStatus(modelStatus);

            if (!queue.isDraining()) {
              await queue.recoverInterruptedJobs(Date.now() + 120_000);
            }
            const enqueueResult = await repo.enqueueMissingEmbeddings({
              retryFailed: true,
              retryRecoverableOnly: false,
            });
            const drainPromise = drainEmbeddingQueue();
            // Wait briefly for small repairs to finish inline; large libraries continue in background with live broadcasts
            await Promise.race([
              drainPromise,
              new Promise((resolve) => setTimeout(resolve, 400)),
            ]);
            const diagnostics = await repo.getIndexingDiagnostics(
              Boolean(activeDrainPromise) || queue.isDraining(),
            );
            sendResponse({
              ok: true,
              data: {
                enqueueResult,
                diagnostics,
              },
            } satisfies RuntimeResponse);
            return;
          }

          case 'TRIGGER_QUEUE_PROCESSING': {
            invalidateSearchCaches();
            await repo.enqueueMissingEmbeddings({ retryFailed: false });
            const result = await drainEmbeddingQueue();
            sendResponse({ ok: true, data: result } satisfies RuntimeResponse);
            return;
          }

          case 'IMPORT_BROWSER_HISTORY': {
            if (!chrome.history) {
              sendResponse({
                ok: false,
                error: 'Browser history permission is not granted yet.',
              } satisfies RuntimeResponse);
              return;
            }

            const settings = await repo.getSettings();
            const blockedRows = await repo.getBlockedDomains();
            const daysBack = req.daysBack ?? 30;
            const startTime = Date.now() - daysBack * 24 * 60 * 60 * 1000;

            const historyItems = await chrome.history.search({
              text: '',
              startTime,
              maxResults: 1500,
            });

            const eligible: Array<{
              normalizedUrl: string;
              domain: string;
              title: string;
              visitedAt: number;
              visitCount?: number;
            }> = [];

            for (const item of historyItems) {
              if (!item.url) continue;
              const urlInfo = sanitizeAndNormalizeUrl(item.url);
              if (!urlInfo.isSupported) continue;
              const privacy = evaluatePagePrivacy({
                url: item.url,
                title: item.title,
                sensitiveExclusionsEnabled: settings.sensitiveExclusionsEnabled,
                userBlockedDomains: blockedRows.map((b) => b.domain),
                perSiteDisabledDomains: settings.perSiteDisabledDomains,
              });
              if (!privacy.allowed) continue;

              eligible.push({
                normalizedUrl: privacy.normalizedUrl,
                domain: privacy.normalizedDomain,
                title: item.title ?? privacy.normalizedDomain,
                visitedAt: item.lastVisitTime ?? Date.now(),
                visitCount: item.visitCount ?? 1,
              });
            }

            const importResult = await repo.importHistoryMetadata(eligible);
            sendResponse({ ok: true, data: importResult } satisfies RuntimeResponse);
            return;
          }

          case 'GET_LOCAL_LLM_CAPABILITY': {
            const cap = await probeLocalGenerativeCapability();
            sendResponse({ ok: true, data: cap } satisfies RuntimeResponse);
            return;
          }

          case 'ASK_AI': {
            const startEpoch = repo.vault.getLockEpoch();
            repo.vault.assertReadable();
            const askAbort = new AbortController();
            const unsubAskLock = repo.vault.onLock(() => askAbort.abort());
            try {
              const settings = await repo.getSettings();
              const conversationId = req.conversationId ?? `conv_${crypto.randomUUID()}`;
              const allPrior = req.conversationId
                ? await repo.getConversationMessages(req.conversationId)
                : [];
              repo.vault.assertUnlockedEpoch(startEpoch);
              const priorMessages = boundConversationHistory(allPrior, 8);
              const followUp = resolveFollowUpQuery(req.question, priorMessages);

              const searchRes = await executeHybridSearch(db, followUp.retrievalQuery, {
                explicitFilters: req.collectionId ? { collectionId: req.collectionId } : undefined,
                limit: 8,
                vectorCache,
                keywordCache,
                modelId: settings.embeddingModel,
                vault: repo.vault,
                embedQuery: async (query) => {
                  await syncModelStatusFromOffscreen();
                  const embeddingCount = await db.embeddings.count();
                  if (embeddingCount === 0 && modelStatus.state !== 'ready') return null;
                  try {
                    const res = await embedTextsViaOffscreen([query], settings.embeddingModel, 'query');
                    return res.vectors[0] ?? null;
                  } catch {
                    return null;
                  }
                },
              });
              repo.vault.assertUnlockedEpoch(startEpoch);

              // Merge directly resolved follow-up cited docs (if not deleted) before hybrid candidates
              let candidateResults = searchRes.results;
              if (followUp.preferredDocumentIds.length > 0) {
                const rawDirectDocs = (await db.documents.bulkGet(followUp.preferredDocumentIds)).filter(
                  (d): d is DocumentRecord => Boolean(d),
                );
                const directDocs = await repo.vault.decodeDocuments(rawDirectDocs);
                const existingIds = new Set(candidateResults.map((r) => r.document.id));
                const pinned = directDocs
                  .filter((doc) => !existingIds.has(doc.id))
                  .map((doc) => ({
                    document: doc,
                    score: 1,
                    keywordScore: 0.5,
                    semanticScore: 0.5,
                    snippet: (doc.description || doc.text || doc.title).slice(0, 220),
                    matchedTerms: [],
                    matchSource: 'keyword' as const,
                  }));
                if (pinned.length > 0) {
                  candidateResults = [...pinned, ...candidateResults];
                }
              }

              const effectiveMode = req.modeOverride ?? settings.aiMode;
              const effectiveApiKey = await resolveEffectiveGeminiKey(settings);
              repo.vault.assertUnlockedEpoch(startEpoch);
              const useGemini =
                effectiveMode === 'cloud_gemini' &&
                settings.cloudOptInConfirmed &&
                Boolean(effectiveApiKey);
              const tryLocalGen = !useGemini && effectiveMode === 'local_generative';

              let actualResponseMode: ChatMessageRecord['mode'] = 'local_extractive';
              let generated: { answer: string; citations: ChatMessageRecord['citations']; insufficientEvidence: boolean };

              if (useGemini) {
                actualResponseMode = 'cloud_gemini';
                generated = await generateGeminiGroundedAnswer({
                  apiKey: effectiveApiKey!,
                  model: settings.geminiModel,
                  question: req.question,
                  retrievedResults: candidateResults,
                  priorMessages,
                  signal: askAbort.signal,
                });
              } else if (tryLocalGen) {
                const localOut = await generateLocalLlmGroundedAnswer({
                  question: req.question,
                  retrievedResults: candidateResults,
                  priorMessages,
                  preferredDocumentIds: followUp.preferredDocumentIds,
                  resolvedReferenceLabel: followUp.resolvedReferenceLabel,
                  signal: askAbort.signal,
                });
                actualResponseMode = localOut.usedGenerative ? 'local_generative' : 'local_extractive';
                generated = localOut;
              } else {
                generated = synthesizeExtractiveAnswer({
                  question: req.question,
                  retrievedResults: candidateResults,
                  priorMessages,
                  preferredDocumentIds: followUp.preferredDocumentIds,
                  resolvedReferenceLabel: followUp.resolvedReferenceLabel,
                });
              }

              repo.vault.assertUnlockedEpoch(startEpoch);

              const now = Date.now();
              const userMsg: ChatMessageRecord = {
                id: `msg_${crypto.randomUUID()}`,
                conversationId,
                role: 'user',
                content: req.question,
                mode: actualResponseMode,
                citations: [],
                createdAt: now,
              };
              const assistantMsg: ChatMessageRecord = {
                id: `msg_${crypto.randomUUID()}`,
                conversationId,
                role: 'assistant',
                content: generated.answer,
                mode: actualResponseMode,
                citations: generated.citations,
                insufficientEvidence: generated.insufficientEvidence,
                createdAt: now + 1,
              };

              await repo.saveConversationTurn(conversationId, req.question, userMsg, assistantMsg);
              repo.vault.assertUnlockedEpoch(startEpoch);

              sendResponse({
                ok: true,
                data: {
                  conversationId,
                  userMessage: userMsg,
                  assistantMessage: assistantMsg,
                },
              } satisfies RuntimeResponse);
            } finally {
              unsubAskLock();
            }
            return;
          }

          case 'LIST_CONVERSATIONS': {
            const list = await repo.listConversations();
            sendResponse({ ok: true, data: list } satisfies RuntimeResponse);
            return;
          }

          case 'GET_CONVERSATION_MESSAGES': {
            const msgs = await repo.getConversationMessages(req.conversationId);
            sendResponse({ ok: true, data: msgs } satisfies RuntimeResponse);
            return;
          }

          case 'RENAME_CONVERSATION': {
            const updated = await repo.renameConversation(req.conversationId, req.title);
            sendResponse({ ok: true, data: updated } satisfies RuntimeResponse);
            return;
          }

          case 'DELETE_CONVERSATION': {
            await repo.deleteConversation(req.conversationId);
            sendResponse({ ok: true, data: true } satisfies RuntimeResponse);
            return;
          }

          case 'LIST_COLLECTIONS': {
            const list = await repo.listCollections();
            sendResponse({ ok: true, data: list } satisfies RuntimeResponse);
            return;
          }

          case 'GET_COLLECTION_DOCUMENTS': {
            const docs = await repo.getCollectionDocuments(req.collectionId);
            sendResponse({ ok: true, data: docs } satisfies RuntimeResponse);
            return;
          }

          case 'CREATE_COLLECTION': {
            const created = await repo.createCollection(req.name);
            sendResponse({ ok: true, data: created } satisfies RuntimeResponse);
            return;
          }

          case 'RENAME_COLLECTION': {
            const updated = await repo.renameCollection(req.collectionId, req.name);
            sendResponse({ ok: true, data: updated } satisfies RuntimeResponse);
            return;
          }

          case 'DELETE_COLLECTION': {
            await repo.deleteCollection(req.collectionId, Boolean(req.deleteMemories));
            if (req.deleteMemories) invalidateSearchCaches();
            sendResponse({ ok: true, data: true } satisfies RuntimeResponse);
            return;
          }

          case 'ADD_TO_COLLECTION': {
            await repo.addDocumentToCollection(req.collectionId, req.documentId);
            sendResponse({ ok: true, data: true } satisfies RuntimeResponse);
            return;
          }

          case 'REMOVE_FROM_COLLECTION': {
            await repo.removeDocumentFromCollection(req.collectionId, req.documentId);
            sendResponse({ ok: true, data: true } satisfies RuntimeResponse);
            return;
          }

          case 'MERGE_COLLECTIONS': {
            await repo.mergeCollections(req.sourceId, req.targetId);
            sendResponse({ ok: true, data: true } satisfies RuntimeResponse);
            return;
          }

          case 'SYNC_AUTO_COLLECTIONS': {
            const startEpoch = repo.vault.getLockEpoch();
            const assigned = await syncAutoCollections(db, 80, repo.vault);
            const list = await repo.listCollections();
            repo.vault.assertUnlockedEpoch(startEpoch);
            sendResponse({ ok: true, data: { assigned, collections: list } } satisfies RuntimeResponse);
            return;
          }

          case 'GET_SESSIONS': {
            const startEpoch = repo.vault.getLockEpoch();
            const sessions = await reconstructBrowsingSessions(db, {
              query: req.query,
              limit: req.limit,
              vault: repo.vault,
            });
            repo.vault.assertUnlockedEpoch(startEpoch);
            sendResponse({ ok: true, data: sessions } satisfies RuntimeResponse);
            return;
          }

          case 'GET_RELATED_MEMORIES': {
            const startEpoch = repo.vault.getLockEpoch();
            const related = await getRelatedMemories(db, req.documentId, req.limit, repo.vault);
            repo.vault.assertUnlockedEpoch(startEpoch);
            sendResponse({ ok: true, data: related } satisfies RuntimeResponse);
            return;
          }

          case 'GET_DOCUMENT_VERSIONS': {
            const startEpoch = repo.vault.getLockEpoch();
            const history = await repo.getDocumentVersions(req.documentId);
            repo.vault.assertUnlockedEpoch(startEpoch);
            sendResponse({ ok: true, data: history } satisfies RuntimeResponse);
            return;
          }
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        sendResponse({ ok: false, error: message } satisfies RuntimeResponse);
      }
    })();

    return true;
  });
});
