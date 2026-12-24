import { create } from 'zustand';
import type { TextVersionDiff } from '@/capture/version-diff';
import { applyThemePreference } from '@/lib/browser-compat';
import { sendRuntimeMessage } from '@/lib/messaging';
import type {
  AiProviderMode,
  BlockedDomainRecord,
  ChatMessageRecord,
  CollectionRecord,
  ConversationRecord,
  DocumentRecord,
  DocumentVersionRecord,
  IndexingDiagnostics,
  ModelStatus,
  PageCategory,
  RelatedMemoryItem,
  RewindSettings,
  SearchFilters,
  SearchResult,
  StorageStats,
  VaultStatusPayload,
  VisitRecord,
} from '@/types/domain';
import type { BackupPreviewSummary, RestoreBackupResult } from '@/db/backup';
import type { BrowsingSession } from '@/search/sessions';
import type {
  AskAiResponsePayload,
  IndexPdfPayload,
  SearchResponsePayload,
  TimelineResponsePayload,
} from '@/types/messages';

export type SidePanelTab = 'search' | 'ask' | 'collections' | 'timeline' | 'settings';

function isVaultLockedState(status: VaultStatusPayload | null): boolean {
  return (
    status?.state === 'locked' ||
    status?.state === 'migrating_encrypt' ||
    status?.state === 'migrating_decrypt'
  );
}

interface RewindState {
  initialized: boolean;
  activeTab: SidePanelTab;
  settings: RewindSettings | null;
  vaultStatus: VaultStatusPayload | null;
  vaultEpoch: number;
  modelStatus: ModelStatus | null;
  indexingDiagnostics: IndexingDiagnostics | null;
  isRepairingIndex: boolean;
  storageStats: StorageStats | null;
  blockedDomains: BlockedDomainRecord[];
  activeTabDomain: string | null;

  // Search state
  searchQuery: string;
  searchFilters: SearchFilters;
  searchResults: SearchResult[];
  interpretedFilters: SearchFilters;
  searchDurationMs: number | null;
  usedSemantic: boolean;
  isSearching: boolean;
  searchError: string | null;
  searchSeq: number;

  // Ask AI state
  conversations: ConversationRecord[];
  activeConversationId: string | null;
  askCollectionId: string | null;
  messages: ChatMessageRecord[];
  isAsking: boolean;
  askError: string | null;

  // Timeline state
  timelineDocs: DocumentRecord[];
  visitsByDoc: Record<string, VisitRecord[]>;
  timelineTotal: number;
  isLoadingTimeline: boolean;

  // Collections state
  collections: CollectionRecord[];
  activeCollectionId: string | null;
  collectionDocs: DocumentRecord[];
  isLoadingCollections: boolean;

  // Sessions state
  sessions: BrowsingSession[];
  isLoadingSessions: boolean;

  // Actions
  setActiveTab: (tab: SidePanelTab) => void;
  bootstrap: () => Promise<void>;
  refreshVaultStatus: () => Promise<VaultStatusPayload>;
  enableVault: (
    password: string,
    includeRecoveryKey?: boolean,
  ) => Promise<{ status: VaultStatusPayload; recoveryKey?: string }>;
  unlockVault: (password: string) => Promise<VaultStatusPayload>;
  lockVault: () => Promise<void>;
  changeVaultPassword: (oldPassword: string, newPassword: string) => Promise<void>;
  disableVault: (password: string) => Promise<void>;
  recoverVaultWithKey: (recoveryKey: string, newPassword: string) => Promise<VaultStatusPayload>;
  exportEncryptedBackup: (
    passphrase: string,
    opts?: { includeEmbeddings?: boolean; includeConversations?: boolean },
  ) => Promise<Record<string, unknown>>;
  previewEncryptedBackup: (rawJson: string, passphrase: string) => Promise<BackupPreviewSummary>;
  restoreEncryptedBackup: (
    rawJson: string,
    passphrase: string,
    includeConversations?: boolean,
  ) => Promise<RestoreBackupResult>;
  restorePlaintextBackup: (
    rawJson: string,
    includeConversations?: boolean,
  ) => Promise<RestoreBackupResult>;
  refreshActiveTabDomain: () => Promise<void>;
  refreshStatsAndModel: () => Promise<void>;
  repairSemanticIndex: () => Promise<{
    requeuedFailed: number;
    backfilledDocs: number;
    diagnostics: IndexingDiagnostics;
  }>;
  countDomainMemories: (domain: string) => Promise<{ domain: string; documentCount: number }>;
  deleteDomainMemories: (domain: string) => Promise<{ domain: string; deletedDocuments: number }>;
  updateSettings: (patch: Partial<Omit<RewindSettings, 'id'>>) => Promise<void>;
  setGeminiApiKey: (apiKey: string, persistLocally: boolean) => Promise<void>;
  clearGeminiApiKey: () => Promise<void>;
  toggleSiteRecording: (domain: string, enabled: boolean) => Promise<void>;
  addBlockedDomain: (domain: string) => Promise<void>;
  removeBlockedDomain: (domain: string) => Promise<void>;
  setSearchQuery: (q: string) => void;
  setSearchFilters: (f: SearchFilters) => void;
  runSearch: (queryOverride?: string) => Promise<void>;
  loadTimeline: (domain?: string, category?: PageCategory) => Promise<void>;
  deleteDocument: (documentId: string) => Promise<void>;
  warmupEmbeddings: () => Promise<void>;
  switchEmbeddingModel: (modelId: string) => Promise<{ requeuedDocuments: number }>;
  askAi: (question: string, modeOverride?: AiProviderMode, collectionId?: string) => Promise<void>;
  setAskCollectionId: (collectionId: string | null) => void;
  selectConversation: (conversationId: string | null) => Promise<void>;
  renameConversation: (conversationId: string, title: string) => Promise<void>;
  deleteConversation: (conversationId: string) => Promise<void>;
  loadCollections: () => Promise<void>;
  selectCollection: (collectionId: string | null) => Promise<void>;
  createCollection: (name: string) => Promise<CollectionRecord>;
  renameCollection: (collectionId: string, name: string) => Promise<void>;
  deleteCollection: (collectionId: string, deleteMemories?: boolean) => Promise<void>;
  addToCollection: (collectionId: string, documentId: string) => Promise<void>;
  removeFromCollection: (collectionId: string, documentId: string) => Promise<void>;
  mergeCollections: (sourceId: string, targetId: string) => Promise<void>;
  syncAutoCollections: () => Promise<number>;
  loadSessions: (query?: string) => Promise<void>;
  getRelatedMemories: (documentId: string, limit?: number) => Promise<RelatedMemoryItem[]>;
  getDocumentVersions: (
    documentId: string,
  ) => Promise<Array<DocumentVersionRecord & { diffFromPreviousOrCurrent: TextVersionDiff }>>;
  importHistory: (daysBack?: number) => Promise<{ imported: number; skippedExisting: number }>;
  indexPdfPayload: (payload: IndexPdfPayload) => Promise<{ documentId: string; chunkCount: number }>;
  exportData: (opts?: { includeEmbeddings?: boolean; includeConversations?: boolean }) => Promise<Record<string, unknown>>;
  clearAllData: (resetSettings?: boolean) => Promise<void>;
}

export const useRewindStore = create<RewindState>((set, get) => ({
  initialized: false,
  activeTab: 'search',
  settings: null,
  vaultStatus: null,
  vaultEpoch: 0,
  modelStatus: null,
  indexingDiagnostics: null,
  isRepairingIndex: false,
  storageStats: null,
  blockedDomains: [],
  activeTabDomain: null,

  searchQuery: '',
  searchFilters: {},
  searchResults: [],
  interpretedFilters: {},
  searchDurationMs: null,
  usedSemantic: false,
  isSearching: false,
  searchError: null,
  searchSeq: 0,

  conversations: [],
  activeConversationId: null,
  askCollectionId: null,
  messages: [],
  isAsking: false,
  askError: null,

  timelineDocs: [],
  visitsByDoc: {},
  timelineTotal: 0,
  isLoadingTimeline: false,

  collections: [],
  activeCollectionId: null,
  collectionDocs: [],
  isLoadingCollections: false,

  sessions: [],
  isLoadingSessions: false,

  setActiveTab: (tab) => set({ activeTab: tab }),

  bootstrap: async () => {
    if (
      typeof chrome !== 'undefined' &&
      chrome.runtime?.onMessage &&
      !(globalThis as { __rewindStatusListenerBound?: boolean }).__rewindStatusListenerBound
    ) {
      (globalThis as { __rewindStatusListenerBound?: boolean }).__rewindStatusListenerBound = true;
      chrome.runtime.onMessage.addListener((msg: unknown) => {
        if (msg && typeof msg === 'object') {
          const type = (msg as { type?: string }).type;
          if (type === 'OFFSCREEN_MODEL_STATUS') {
            const status = (msg as { status?: ModelStatus }).status;
            if (status) {
              set({ modelStatus: status });
            }
          } else if (type === 'INDEXING_STATUS_BROADCAST') {
            const diagnostics = (msg as { diagnostics?: IndexingDiagnostics }).diagnostics;
            if (diagnostics) {
              set({ indexingDiagnostics: diagnostics });
            }
          } else if (type === 'VAULT_STATUS_BROADCAST') {
            const status = (msg as { status?: VaultStatusPayload }).status;
            if (status) {
              const isLocked = isVaultLockedState(status);
              set((prev) => ({
                vaultStatus: status,
                vaultEpoch: prev.vaultEpoch + 1,
                ...(isLocked
                  ? {
                      blockedDomains: [],
                      indexingDiagnostics: null,
                      searchResults: [],
                      isSearching: false,
                      conversations: [],
                      activeConversationId: null,
                      messages: [],
                      isAsking: false,
                      askError: null,
                      timelineDocs: [],
                      visitsByDoc: {},
                      timelineTotal: 0,
                      isLoadingTimeline: false,
                      collections: [],
                      activeCollectionId: null,
                      collectionDocs: [],
                      isLoadingCollections: false,
                      sessions: [],
                      isLoadingSessions: false,
                      settings: prev.settings
                        ? { ...prev.settings, perSiteDisabledDomains: [], hasGeminiApiKey: false }
                        : null,
                    }
                  : {}),
              }));
            }
          }
        }
        return false;
      });
    }

    try {
      const startVaultEpoch = get().vaultEpoch;
      const [vaultStatus, settings, modelStatus, storageStats, indexingDiagnostics] =
        await Promise.all([
          sendRuntimeMessage<VaultStatusPayload>({ type: 'GET_VAULT_STATUS' }),
          sendRuntimeMessage<RewindSettings>({ type: 'GET_SETTINGS' }),
          sendRuntimeMessage<ModelStatus>({ type: 'GET_MODEL_STATUS' }),
          sendRuntimeMessage<StorageStats>({ type: 'GET_STORAGE_STATS' }),
          sendRuntimeMessage<IndexingDiagnostics>({ type: 'GET_INDEXING_DIAGNOSTICS' }).catch(
            () => null,
          ),
        ]);
      applyThemePreference(settings.theme);

      const readable =
        vaultStatus.state === 'unconfigured' || vaultStatus.state === 'unlocked';
      const [blockedDomains, conversations, collections] = readable
        ? await Promise.all([
            sendRuntimeMessage<BlockedDomainRecord[]>({ type: 'GET_BLOCKED_DOMAINS' }),
            sendRuntimeMessage<ConversationRecord[]>({ type: 'LIST_CONVERSATIONS' }),
            sendRuntimeMessage<CollectionRecord[]>({ type: 'LIST_COLLECTIONS' }),
          ])
        : [[], [], []];

      if (get().vaultEpoch !== startVaultEpoch && isVaultLockedState(get().vaultStatus)) {
        set({ initialized: true });
        return;
      }

      set({
        initialized: true,
        vaultStatus,
        settings,
        modelStatus,
        indexingDiagnostics,
        storageStats,
        blockedDomains,
        conversations,
        collections,
        ...(readable
          ? {}
          : {
              searchResults: [],
              timelineDocs: [],
              visitsByDoc: {},
              timelineTotal: 0,
              sessions: [],
              messages: [],
            }),
      });
      await get().refreshActiveTabDomain();
      if (readable && typeof window !== 'undefined' && window.location.search) {
        const params = new URLSearchParams(window.location.search);
        const initialQ = params.get('q')?.trim();
        if (initialQ) {
          set({ activeTab: 'search', searchQuery: initialQ });
          void get().runSearch(initialQ);
        }
      }
    } catch {
      set({ initialized: true });
    }
  },

  refreshActiveTabDomain: async () => {
    if (typeof chrome === 'undefined' || !chrome.tabs?.query) return;
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const url = tabs[0]?.url;
      if (!url || !/^https?:\/\//i.test(url)) {
        set({ activeTabDomain: null });
        return;
      }
      const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
      set({ activeTabDomain: host });
    } catch {
      set({ activeTabDomain: null });
    }
  },

  refreshStatsAndModel: async () => {
    const [modelStatus, storageStats, indexingDiagnostics] = await Promise.all([
      sendRuntimeMessage<ModelStatus>({ type: 'GET_MODEL_STATUS' }),
      sendRuntimeMessage<StorageStats>({ type: 'GET_STORAGE_STATS' }),
      sendRuntimeMessage<IndexingDiagnostics>({ type: 'GET_INDEXING_DIAGNOSTICS' }).catch(
        () => null,
      ),
    ]);
    set({ modelStatus, storageStats, indexingDiagnostics });
  },

  repairSemanticIndex: async () => {
    set({ isRepairingIndex: true });
    try {
      const res = await sendRuntimeMessage<{
        enqueueResult: { requeuedFailed: number; backfilledDocs: number };
        diagnostics: IndexingDiagnostics;
      }>({ type: 'REPAIR_SEMANTIC_INDEX' });
      set({ indexingDiagnostics: res.diagnostics });
      await get().refreshStatsAndModel();
      return {
        ...res.enqueueResult,
        diagnostics: res.diagnostics,
      };
    } finally {
      set({ isRepairingIndex: false });
    }
  },

  countDomainMemories: async (domain) => {
    return sendRuntimeMessage<{ domain: string; documentCount: number }>({
      type: 'COUNT_DOMAIN_MEMORIES',
      domain,
    });
  },

  deleteDomainMemories: async (domain) => {
    const res = await sendRuntimeMessage<{ domain: string; deletedDocuments: number }>({
      type: 'DELETE_DOMAIN_MEMORIES',
      domain,
    });
    if (res.deletedDocuments > 0) {
      set((s) => ({
        searchResults: s.searchResults.filter(
          (r) => r.document.domain !== res.domain && !r.document.domain.endsWith(`.${res.domain}`),
        ),
        timelineDocs: s.timelineDocs.filter(
          (d) => d.domain !== res.domain && !d.domain.endsWith(`.${res.domain}`),
        ),
      }));
      await Promise.all([get().refreshStatsAndModel(), get().loadCollections()]);
    }
    return res;
  },

  updateSettings: async (patch) => {
    const updated = await sendRuntimeMessage<RewindSettings>({
      type: 'UPDATE_SETTINGS',
      patch,
    });
    applyThemePreference(updated.theme);
    set({ settings: updated });
  },

  setGeminiApiKey: async (apiKey, persistLocally) => {
    const updated = await sendRuntimeMessage<RewindSettings>({
      type: 'SET_GEMINI_API_KEY',
      apiKey,
      persistLocally,
    });
    set({ settings: updated });
  },

  clearGeminiApiKey: async () => {
    const updated = await sendRuntimeMessage<RewindSettings>({
      type: 'CLEAR_GEMINI_API_KEY',
    });
    set({ settings: updated });
  },

  toggleSiteRecording: async (domain, enabled) => {
    const updated = await sendRuntimeMessage<RewindSettings>({
      type: 'TOGGLE_SITE_RECORDING',
      domain,
      enabled,
    });
    set({ settings: updated });
  },

  addBlockedDomain: async (domain) => {
    await sendRuntimeMessage({ type: 'ADD_BLOCKED_DOMAIN', domain });
    const blockedDomains = await sendRuntimeMessage<BlockedDomainRecord[]>({
      type: 'GET_BLOCKED_DOMAINS',
    });
    set({ blockedDomains });
  },

  removeBlockedDomain: async (domain) => {
    await sendRuntimeMessage({ type: 'REMOVE_BLOCKED_DOMAIN', domain });
    const blockedDomains = await sendRuntimeMessage<BlockedDomainRecord[]>({
      type: 'GET_BLOCKED_DOMAINS',
    });
    set({ blockedDomains });
  },

  setSearchQuery: (q) => set({ searchQuery: q }),
  setSearchFilters: (f) => set({ searchFilters: f }),

  runSearch: async (queryOverride) => {
    const query = (queryOverride ?? get().searchQuery).trim();
    const filters = get().searchFilters;
    if (queryOverride !== undefined) {
      set({ searchQuery: queryOverride });
    }
    if (!query && !filters.domain && !filters.category && !filters.dateFrom) {
      set((s) => ({
        searchSeq: s.searchSeq + 1,
        searchResults: [],
        searchError: null,
        searchDurationMs: null,
        isSearching: false,
      }));
      return;
    }

    const startVaultEpoch = get().vaultEpoch;
    const requestSeq = get().searchSeq + 1;
    set({ searchSeq: requestSeq, isSearching: true, searchError: null });
    try {
      const res = await sendRuntimeMessage<SearchResponsePayload>({
        type: 'SEARCH_MEMORIES',
        query,
        filters,
        limit: 25,
      });
      // Ignore stale responses if user triggered a newer search or vault locked while awaiting
      if (
        get().searchSeq !== requestSeq ||
        get().vaultEpoch !== startVaultEpoch ||
        isVaultLockedState(get().vaultStatus)
      ) {
        return;
      }
      set({
        searchResults: res.results,
        interpretedFilters: res.interpretedFilters,
        searchDurationMs: res.durationMs,
        usedSemantic: res.usedSemantic,
        isSearching: false,
      });
    } catch (err) {
      if (
        get().searchSeq !== requestSeq ||
        get().vaultEpoch !== startVaultEpoch ||
        isVaultLockedState(get().vaultStatus)
      ) {
        return;
      }
      set({
        isSearching: false,
        searchError: err instanceof Error ? err.message : 'Search failed.',
      });
    }
  },

  loadTimeline: async (domain, category) => {
    const startVaultEpoch = get().vaultEpoch;
    set({ isLoadingTimeline: true });
    try {
      const res = await sendRuntimeMessage<TimelineResponsePayload>({
        type: 'GET_TIMELINE',
        limit: 80,
        offset: 0,
        domain,
        category,
      });
      if (get().vaultEpoch !== startVaultEpoch || isVaultLockedState(get().vaultStatus)) {
        return;
      }
      set({
        timelineDocs: res.documents,
        visitsByDoc: res.visitsByDoc,
        timelineTotal: res.total,
        isLoadingTimeline: false,
      });
    } catch {
      if (get().vaultEpoch !== startVaultEpoch) return;
      set({ isLoadingTimeline: false });
    }
  },

  deleteDocument: async (documentId) => {
    await sendRuntimeMessage({ type: 'DELETE_DOCUMENT', documentId });
    set((s) => ({
      searchResults: s.searchResults.filter((r) => r.document.id !== documentId),
      timelineDocs: s.timelineDocs.filter((d) => d.id !== documentId),
      timelineTotal: Math.max(0, s.timelineTotal - 1),
    }));
    await get().refreshStatsAndModel();
  },

  warmupEmbeddings: async () => {
    const status = await sendRuntimeMessage<ModelStatus>({ type: 'WARMUP_EMBEDDINGS' });
    set({ modelStatus: status });
    await get().refreshStatsAndModel();
  },

  switchEmbeddingModel: async (modelId) => {
    const res = await sendRuntimeMessage<{
      settings: RewindSettings;
      modelStatus: ModelStatus;
      migration: { requeuedDocuments: number };
    }>({
      type: 'SWITCH_EMBEDDING_MODEL',
      modelId,
    });
    set({ settings: res.settings, modelStatus: res.modelStatus });
    await get().refreshStatsAndModel();
    return res.migration;
  },

  setAskCollectionId: (collectionId) => set({ askCollectionId: collectionId }),

  askAi: async (question, modeOverride, collectionIdOverride) => {
    const startVaultEpoch = get().vaultEpoch;
    const scopedCollectionId = collectionIdOverride ?? get().askCollectionId ?? undefined;
    set({ isAsking: true, askError: null });
    try {
      const res = await sendRuntimeMessage<AskAiResponsePayload>({
        type: 'ASK_AI',
        question,
        conversationId: get().activeConversationId ?? undefined,
        collectionId: scopedCollectionId,
        modeOverride,
      });
      if (get().vaultEpoch !== startVaultEpoch || isVaultLockedState(get().vaultStatus)) {
        return;
      }
      const conversations = await sendRuntimeMessage<ConversationRecord[]>({
        type: 'LIST_CONVERSATIONS',
      });
      if (get().vaultEpoch !== startVaultEpoch || isVaultLockedState(get().vaultStatus)) {
        return;
      }
      set((s) => ({
        isAsking: false,
        activeConversationId: res.conversationId,
        conversations,
        messages: [...s.messages, res.userMessage, res.assistantMessage],
      }));
    } catch (err) {
      if (get().vaultEpoch !== startVaultEpoch || isVaultLockedState(get().vaultStatus)) {
        return;
      }
      set({
        isAsking: false,
        askError: err instanceof Error ? err.message : 'Failed to answer question.',
      });
    }
  },

  selectConversation: async (conversationId) => {
    if (!conversationId) {
      set({ activeConversationId: null, messages: [], askError: null });
      return;
    }
    const startVaultEpoch = get().vaultEpoch;
    const msgs = await sendRuntimeMessage<ChatMessageRecord[]>({
      type: 'GET_CONVERSATION_MESSAGES',
      conversationId,
    });
    if (get().vaultEpoch !== startVaultEpoch || isVaultLockedState(get().vaultStatus)) {
      return;
    }
    set({ activeConversationId: conversationId, messages: msgs, askError: null });
  },

  deleteConversation: async (conversationId) => {
    await sendRuntimeMessage({ type: 'DELETE_CONVERSATION', conversationId });
    const conversations = await sendRuntimeMessage<ConversationRecord[]>({
      type: 'LIST_CONVERSATIONS',
    });
    set((s) => ({
      conversations,
      activeConversationId: s.activeConversationId === conversationId ? null : s.activeConversationId,
      messages: s.activeConversationId === conversationId ? [] : s.messages,
    }));
  },

  renameConversation: async (conversationId, title) => {
    await sendRuntimeMessage({ type: 'RENAME_CONVERSATION', conversationId, title });
    const conversations = await sendRuntimeMessage<ConversationRecord[]>({
      type: 'LIST_CONVERSATIONS',
    });
    set({ conversations });
  },

  loadCollections: async () => {
    const startVaultEpoch = get().vaultEpoch;
    set({ isLoadingCollections: true });
    try {
      const collections = await sendRuntimeMessage<CollectionRecord[]>({ type: 'LIST_COLLECTIONS' });
      if (get().vaultEpoch !== startVaultEpoch || isVaultLockedState(get().vaultStatus)) {
        return;
      }
      set({ collections, isLoadingCollections: false });
    } catch {
      if (get().vaultEpoch !== startVaultEpoch) return;
      set({ isLoadingCollections: false });
    }
  },

  selectCollection: async (collectionId) => {
    if (!collectionId) {
      set({ activeCollectionId: null, collectionDocs: [] });
      return;
    }
    const startVaultEpoch = get().vaultEpoch;
    set({ activeCollectionId: collectionId, isLoadingCollections: true });
    try {
      const docs = await sendRuntimeMessage<DocumentRecord[]>({
        type: 'GET_COLLECTION_DOCUMENTS',
        collectionId,
      });
      if (get().vaultEpoch !== startVaultEpoch || isVaultLockedState(get().vaultStatus)) {
        return;
      }
      set({ collectionDocs: docs, isLoadingCollections: false });
    } catch {
      if (get().vaultEpoch !== startVaultEpoch) return;
      set({ isLoadingCollections: false });
    }
  },

  createCollection: async (name) => {
    const created = await sendRuntimeMessage<CollectionRecord>({ type: 'CREATE_COLLECTION', name });
    await get().loadCollections();
    return created;
  },

  renameCollection: async (collectionId, name) => {
    await sendRuntimeMessage({ type: 'RENAME_COLLECTION', collectionId, name });
    await get().loadCollections();
  },

  deleteCollection: async (collectionId, deleteMemories = false) => {
    await sendRuntimeMessage({ type: 'DELETE_COLLECTION', collectionId, deleteMemories });
    set((s) => ({
      activeCollectionId: s.activeCollectionId === collectionId ? null : s.activeCollectionId,
      collectionDocs: s.activeCollectionId === collectionId ? [] : s.collectionDocs,
    }));
    await Promise.all([get().loadCollections(), get().refreshStatsAndModel()]);
  },

  addToCollection: async (collectionId, documentId) => {
    await sendRuntimeMessage({ type: 'ADD_TO_COLLECTION', collectionId, documentId });
    await get().loadCollections();
    if (get().activeCollectionId === collectionId) {
      await get().selectCollection(collectionId);
    }
  },

  removeFromCollection: async (collectionId, documentId) => {
    await sendRuntimeMessage({ type: 'REMOVE_FROM_COLLECTION', collectionId, documentId });
    await get().loadCollections();
    if (get().activeCollectionId === collectionId) {
      await get().selectCollection(collectionId);
    }
  },

  mergeCollections: async (sourceId, targetId) => {
    await sendRuntimeMessage({ type: 'MERGE_COLLECTIONS', sourceId, targetId });
    set((s) => ({
      activeCollectionId: s.activeCollectionId === sourceId ? targetId : s.activeCollectionId,
    }));
    await get().loadCollections();
    if (get().activeCollectionId) {
      await get().selectCollection(get().activeCollectionId);
    }
  },

  syncAutoCollections: async () => {
    const startVaultEpoch = get().vaultEpoch;
    const res = await sendRuntimeMessage<{ assigned: number; collections: CollectionRecord[] }>({
      type: 'SYNC_AUTO_COLLECTIONS',
    });
    if (get().vaultEpoch !== startVaultEpoch || isVaultLockedState(get().vaultStatus)) {
      return 0;
    }
    set({ collections: res.collections });
    return res.assigned;
  },

  loadSessions: async (query) => {
    const startVaultEpoch = get().vaultEpoch;
    set({ isLoadingSessions: true });
    try {
      const sessions = await sendRuntimeMessage<BrowsingSession[]>({
        type: 'GET_SESSIONS',
        query,
        limit: 40,
      });
      if (get().vaultEpoch !== startVaultEpoch || isVaultLockedState(get().vaultStatus)) {
        return;
      }
      set({ sessions, isLoadingSessions: false });
    } catch {
      if (get().vaultEpoch !== startVaultEpoch) return;
      set({ isLoadingSessions: false });
    }
  },

  getRelatedMemories: async (documentId, limit = 4) => {
    return sendRuntimeMessage<RelatedMemoryItem[]>({
      type: 'GET_RELATED_MEMORIES',
      documentId,
      limit,
    });
  },

  getDocumentVersions: async (documentId) => {
    const res = await sendRuntimeMessage<{
      versions: Array<DocumentVersionRecord & { diffFromPreviousOrCurrent: TextVersionDiff }>;
    }>({
      type: 'GET_DOCUMENT_VERSIONS',
      documentId,
    });
    return res.versions;
  },

  importHistory: async (daysBack = 30) => {
    const result = await sendRuntimeMessage<{ imported: number; skippedExisting: number }>({
      type: 'IMPORT_BROWSER_HISTORY',
      daysBack,
    });
    await get().refreshStatsAndModel();
    return result;
  },

  indexPdfPayload: async (payload) => {
    const res = await sendRuntimeMessage<{ documentId: string; chunkCount: number }>({
      type: 'INDEX_PDF_DOCUMENT',
      payload,
    });
    await get().refreshStatsAndModel();
    return res;
  },

  exportData: async (opts = {}) => {
    return sendRuntimeMessage<Record<string, unknown>>({
      type: 'EXPORT_DATA',
      includeEmbeddings: opts.includeEmbeddings,
      includeConversations: opts.includeConversations,
    });
  },

  refreshVaultStatus: async () => {
    const status = await sendRuntimeMessage<VaultStatusPayload>({ type: 'GET_VAULT_STATUS' });
    set({ vaultStatus: status });
    return status;
  },

  enableVault: async (password, includeRecoveryKey = true) => {
    const res = await sendRuntimeMessage<{ status: VaultStatusPayload; recoveryKey?: string }>({
      type: 'ENABLE_VAULT',
      password,
      includeRecoveryKey,
    });
    set({ vaultStatus: res.status });
    await get().bootstrap();
    return res;
  },

  unlockVault: async (password) => {
    const status = await sendRuntimeMessage<VaultStatusPayload>({
      type: 'UNLOCK_VAULT',
      password,
    });
    set({ vaultStatus: status });
    await get().bootstrap();
    return status;
  },

  lockVault: async () => {
    const status = await sendRuntimeMessage<VaultStatusPayload>({ type: 'LOCK_VAULT' });
    set({
      vaultStatus: status,
      blockedDomains: [],
      searchResults: [],
      conversations: [],
      activeConversationId: null,
      messages: [],
      timelineDocs: [],
      visitsByDoc: {},
      timelineTotal: 0,
      collections: [],
      activeCollectionId: null,
      collectionDocs: [],
      sessions: [],
    });
  },

  changeVaultPassword: async (oldPassword, newPassword) => {
    const status = await sendRuntimeMessage<VaultStatusPayload>({
      type: 'CHANGE_VAULT_PASSWORD',
      oldPassword,
      newPassword,
    });
    set({ vaultStatus: status });
  },

  disableVault: async (password) => {
    const status = await sendRuntimeMessage<VaultStatusPayload>({
      type: 'DISABLE_VAULT',
      password,
    });
    set({ vaultStatus: status });
    await get().bootstrap();
  },

  recoverVaultWithKey: async (recoveryKey, newPassword) => {
    const status = await sendRuntimeMessage<VaultStatusPayload>({
      type: 'RECOVER_VAULT_WITH_KEY',
      recoveryKey,
      newPassword,
    });
    set({ vaultStatus: status });
    await get().bootstrap();
    return status;
  },

  exportEncryptedBackup: async (passphrase, opts = {}) => {
    return sendRuntimeMessage<Record<string, unknown>>({
      type: 'EXPORT_ENCRYPTED_BACKUP',
      passphrase,
      includeEmbeddings: opts.includeEmbeddings,
      includeConversations: opts.includeConversations ?? true,
    });
  },

  previewEncryptedBackup: async (rawJson, passphrase) => {
    return sendRuntimeMessage<BackupPreviewSummary>({
      type: 'PREVIEW_ENCRYPTED_BACKUP',
      rawJson,
      passphrase,
    });
  },

  restoreEncryptedBackup: async (rawJson, passphrase, includeConversations = true) => {
    const res = await sendRuntimeMessage<RestoreBackupResult>({
      type: 'RESTORE_ENCRYPTED_BACKUP',
      rawJson,
      passphrase,
      includeConversations,
    });
    await get().bootstrap();
    return res;
  },

  restorePlaintextBackup: async (rawJson, includeConversations = true) => {
    const res = await sendRuntimeMessage<RestoreBackupResult>({
      type: 'RESTORE_PLAINTEXT_BACKUP',
      rawJson,
      includeConversations,
    });
    await get().bootstrap();
    return res;
  },

  clearAllData: async (resetSettings = false) => {
    await sendRuntimeMessage({ type: 'CLEAR_ALL_DATA', resetSettings });
    set({
      searchResults: [],
      timelineDocs: [],
      timelineTotal: 0,
      conversations: [],
      activeConversationId: null,
      messages: [],
    });
    await get().bootstrap();
  },
}));
