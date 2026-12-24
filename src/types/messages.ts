import type {
  AiProviderMode,
  ChatMessageRecord,
  DocumentRecord,
  ModelStatus,
  IndexingDiagnostics,
  PageCategory,
  RewindSettings,
  SearchFilters,
  SearchResult,
  StorageStats,
  VaultStatusPayload,
  VisitRecord,
} from './domain';

export interface CapturePagePayload {
  url: string;
  canonicalUrl?: string;
  title: string;
  description: string;
  text: string;
  language?: string;
  categoryHint?: PageCategory;
  originalCharCount: number;
  isTruncated: boolean;
  hasPasswordField: boolean;
  isLikelyAuthOrCheckout: boolean;
  referrerDomain?: string;
  isSpaNavigation?: boolean;
}

export type RuntimeRequest =
  | { type: 'PING' }
  | { type: 'GET_RECORDING_STATE' }
  | { type: 'CAPTURE_PAGE'; payload: CapturePagePayload }
  | { type: 'INDEX_PDF_DOCUMENT'; payload: IndexPdfPayload }
  | { type: 'GET_SETTINGS' }
  | { type: 'UPDATE_SETTINGS'; patch: Partial<Omit<RewindSettings, 'id'>> }
  | { type: 'SET_GEMINI_API_KEY'; apiKey: string; persistLocally: boolean }
  | { type: 'CLEAR_GEMINI_API_KEY' }
  | { type: 'TOGGLE_SITE_RECORDING'; domain: string; enabled: boolean }
  | { type: 'ADD_BLOCKED_DOMAIN'; domain: string }
  | { type: 'REMOVE_BLOCKED_DOMAIN'; domain: string }
  | { type: 'GET_BLOCKED_DOMAINS' }
  | { type: 'COUNT_DOMAIN_MEMORIES'; domain: string }
  | { type: 'DELETE_DOMAIN_MEMORIES'; domain: string }
  | { type: 'SEARCH_MEMORIES'; query: string; filters?: SearchFilters; limit?: number }
  | { type: 'GET_TIMELINE'; limit?: number; offset?: number; domain?: string; category?: PageCategory }
  | { type: 'DELETE_DOCUMENT'; documentId: string }
  | { type: 'CLEAR_ALL_DATA'; resetSettings?: boolean }
  | { type: 'EXPORT_DATA'; includeEmbeddings?: boolean; includeConversations?: boolean }
  | { type: 'GET_STORAGE_STATS' }
  | { type: 'GET_INDEXING_DIAGNOSTICS' }
  | { type: 'REPAIR_SEMANTIC_INDEX' }
  | { type: 'GET_MODEL_STATUS' }
  | { type: 'WARMUP_EMBEDDINGS' }
  | { type: 'SWITCH_EMBEDDING_MODEL'; modelId: string }
  | { type: 'IMPORT_BROWSER_HISTORY'; daysBack?: number }
  | {
      type: 'ASK_AI';
      question: string;
      conversationId?: string;
      modeOverride?: AiProviderMode;
      collectionId?: string;
    }
  | { type: 'GET_LOCAL_LLM_CAPABILITY' }
  | { type: 'LIST_CONVERSATIONS' }
  | { type: 'GET_CONVERSATION_MESSAGES'; conversationId: string }
  | { type: 'RENAME_CONVERSATION'; conversationId: string; title: string }
  | { type: 'DELETE_CONVERSATION'; conversationId: string }
  | { type: 'LIST_COLLECTIONS' }
  | { type: 'GET_COLLECTION_DOCUMENTS'; collectionId: string }
  | { type: 'CREATE_COLLECTION'; name: string }
  | { type: 'RENAME_COLLECTION'; collectionId: string; name: string }
  | { type: 'DELETE_COLLECTION'; collectionId: string; deleteMemories?: boolean }
  | { type: 'ADD_TO_COLLECTION'; collectionId: string; documentId: string }
  | { type: 'REMOVE_FROM_COLLECTION'; collectionId: string; documentId: string }
  | { type: 'MERGE_COLLECTIONS'; sourceId: string; targetId: string }
  | { type: 'SYNC_AUTO_COLLECTIONS' }
  | { type: 'GET_SESSIONS'; query?: string; limit?: number }
  | { type: 'GET_RELATED_MEMORIES'; documentId: string; limit?: number }
  | { type: 'GET_DOCUMENT_VERSIONS'; documentId: string }
  | { type: 'TRIGGER_QUEUE_PROCESSING' }
  | { type: 'GET_VAULT_STATUS' }
  | { type: 'ENABLE_VAULT'; password: string; includeRecoveryKey?: boolean }
  | { type: 'UNLOCK_VAULT'; password: string }
  | { type: 'LOCK_VAULT' }
  | { type: 'CHANGE_VAULT_PASSWORD'; oldPassword: string; newPassword: string }
  | { type: 'DISABLE_VAULT'; password: string }
  | { type: 'RECOVER_VAULT_WITH_KEY'; recoveryKey: string; newPassword: string }
  | {
      type: 'EXPORT_ENCRYPTED_BACKUP';
      passphrase: string;
      includeEmbeddings?: boolean;
      includeConversations?: boolean;
    }
  | { type: 'PREVIEW_ENCRYPTED_BACKUP'; rawJson: string; passphrase: string }
  | {
      type: 'RESTORE_ENCRYPTED_BACKUP';
      rawJson: string;
      passphrase: string;
      includeConversations?: boolean;
    }
  | { type: 'RESTORE_PLAINTEXT_BACKUP'; rawJson: string; includeConversations?: boolean }
  | { type: 'OFFSCREEN_INIT_EMBEDDER'; modelId: string }
  | { type: 'OFFSCREEN_GET_STATUS' }
  | { type: 'OFFSCREEN_EMBED_TEXTS'; texts: string[]; modelId: string; role?: 'query' | 'passage' }
  | { type: 'OFFSCREEN_MODEL_STATUS'; status: ModelStatus };

export interface IndexPdfPayload {
  normalizedUrl: string;
  domain: string;
  title: string;
  fileName: string;
  sourceType: 'pdf_file' | 'pdf_url';
  pages: Array<{ pageNumber: number; text: string }>;
  pageCount: number;
  indexedPages: number;
  fileSizeBytes: number;
  isScannedLikely: boolean;
  isTruncated: boolean;
  originalCharCount: number;
}

export interface RuntimeResponse<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
}

const VALID_TYPES = new Set<string>([
  'PING',
  'GET_RECORDING_STATE',
  'CAPTURE_PAGE',
  'INDEX_PDF_DOCUMENT',
  'GET_SETTINGS',
  'UPDATE_SETTINGS',
  'SET_GEMINI_API_KEY',
  'CLEAR_GEMINI_API_KEY',
  'TOGGLE_SITE_RECORDING',
  'ADD_BLOCKED_DOMAIN',
  'REMOVE_BLOCKED_DOMAIN',
  'GET_BLOCKED_DOMAINS',
  'COUNT_DOMAIN_MEMORIES',
  'DELETE_DOMAIN_MEMORIES',
  'SEARCH_MEMORIES',
  'GET_TIMELINE',
  'DELETE_DOCUMENT',
  'CLEAR_ALL_DATA',
  'EXPORT_DATA',
  'GET_STORAGE_STATS',
  'GET_INDEXING_DIAGNOSTICS',
  'REPAIR_SEMANTIC_INDEX',
  'GET_MODEL_STATUS',
  'WARMUP_EMBEDDINGS',
  'SWITCH_EMBEDDING_MODEL',
  'IMPORT_BROWSER_HISTORY',
  'ASK_AI',
  'GET_LOCAL_LLM_CAPABILITY',
  'LIST_CONVERSATIONS',
  'GET_CONVERSATION_MESSAGES',
  'RENAME_CONVERSATION',
  'DELETE_CONVERSATION',
  'LIST_COLLECTIONS',
  'GET_COLLECTION_DOCUMENTS',
  'CREATE_COLLECTION',
  'RENAME_COLLECTION',
  'DELETE_COLLECTION',
  'ADD_TO_COLLECTION',
  'REMOVE_FROM_COLLECTION',
  'MERGE_COLLECTIONS',
  'SYNC_AUTO_COLLECTIONS',
  'GET_SESSIONS',
  'GET_RELATED_MEMORIES',
  'GET_DOCUMENT_VERSIONS',
  'TRIGGER_QUEUE_PROCESSING',
  'GET_VAULT_STATUS',
  'ENABLE_VAULT',
  'UNLOCK_VAULT',
  'LOCK_VAULT',
  'CHANGE_VAULT_PASSWORD',
  'DISABLE_VAULT',
  'RECOVER_VAULT_WITH_KEY',
  'EXPORT_ENCRYPTED_BACKUP',
  'PREVIEW_ENCRYPTED_BACKUP',
  'RESTORE_ENCRYPTED_BACKUP',
  'RESTORE_PLAINTEXT_BACKUP',
  'OFFSCREEN_INIT_EMBEDDER',
  'OFFSCREEN_GET_STATUS',
  'OFFSCREEN_EMBED_TEXTS',
  'OFFSCREEN_MODEL_STATUS',
]);

const MAX_TEXT_CHARS = 250_000;
const MAX_URL_CHARS = 4_096;
const MAX_QUERY_CHARS = 2_000;
const MAX_BACKUP_TEXT_CHARS = 75 * 1024 * 1024;
const MAX_PASSWORD_CHARS = 512;

const CONTENT_SCRIPT_ALLOWED_TYPES = new Set<RuntimeRequest['type']>([
  'CAPTURE_PAGE',
  'GET_RECORDING_STATE',
]);

/**
 * Enforces cross-context privilege boundaries:
 * - Rejects messages from other extensions (sender.id !== runtimeId).
 * - Content scripts (sender.url on http/https or non-extension origin) can ONLY invoke CAPTURE_PAGE and GET_RECORDING_STATE.
 * - Extension pages (sidepanel, onboarding, options, offscreen — even when opened in a tab with sender.tab set)
 *   must originate from chrome-extension://<runtimeId>/ to access privileged endpoints.
 */
export function isAuthorizedSenderForRequest(
  reqType: RuntimeRequest['type'],
  sender: { id?: string; tab?: unknown; url?: string; origin?: string },
  runtimeId: string,
): boolean {
  if (!sender || sender.id !== runtimeId) {
    return false;
  }
  const extPrefix = `chrome-extension://${runtimeId}/`;
  const isExtensionUrl =
    typeof sender.url === 'string' && sender.url.startsWith(extPrefix);
  const isExtensionOrigin =
    typeof sender.origin === 'string' && sender.origin === `chrome-extension://${runtimeId}`;

  if (isExtensionUrl || (isExtensionOrigin && !sender.url)) {
    return true;
  }

  // Fallback for background/service-worker internal sends with neither tab nor external url
  if (!sender.tab && !sender.url && !sender.origin) {
    return true;
  }

  return CONTENT_SCRIPT_ALLOWED_TYPES.has(reqType);
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Runtime validation of incoming cross-context messages to defend against
 * malformed payloads, prototype pollution, or oversized spoofed inputs.
 */
export function validateRuntimeRequest(raw: unknown): RuntimeRequest | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.type !== 'string' || !VALID_TYPES.has(raw.type)) return null;

  switch (raw.type) {
    case 'PING':
    case 'GET_RECORDING_STATE':
    case 'GET_SETTINGS':
    case 'GET_BLOCKED_DOMAINS':
    case 'GET_STORAGE_STATS':
    case 'GET_INDEXING_DIAGNOSTICS':
    case 'REPAIR_SEMANTIC_INDEX':
    case 'GET_MODEL_STATUS':
    case 'OFFSCREEN_GET_STATUS':
    case 'WARMUP_EMBEDDINGS':
    case 'LIST_CONVERSATIONS':
    case 'LIST_COLLECTIONS':
    case 'SYNC_AUTO_COLLECTIONS':
    case 'TRIGGER_QUEUE_PROCESSING':
    case 'CLEAR_GEMINI_API_KEY':
      return { type: raw.type } as RuntimeRequest;

    case 'EXPORT_DATA':
      return {
        type: 'EXPORT_DATA',
        includeEmbeddings: Boolean(raw.includeEmbeddings),
        includeConversations:
          raw.includeConversations === undefined ? true : Boolean(raw.includeConversations),
      };

    case 'SET_GEMINI_API_KEY': {
      if (typeof raw.apiKey !== 'string' || raw.apiKey.trim().length > 512) return null;
      return {
        type: 'SET_GEMINI_API_KEY',
        apiKey: raw.apiKey.trim(),
        persistLocally: Boolean(raw.persistLocally),
      };
    }

    case 'CAPTURE_PAGE': {
      if (!isPlainObject(raw.payload)) return null;
      const p = raw.payload;
      if (
        typeof p.url !== 'string' ||
        p.url.length === 0 ||
        p.url.length > MAX_URL_CHARS ||
        typeof p.title !== 'string' ||
        typeof p.description !== 'string' ||
        typeof p.text !== 'string' ||
        p.text.length > MAX_TEXT_CHARS ||
        typeof p.originalCharCount !== 'number' ||
        !Number.isFinite(p.originalCharCount) ||
        typeof p.isTruncated !== 'boolean' ||
        typeof p.hasPasswordField !== 'boolean' ||
        typeof p.isLikelyAuthOrCheckout !== 'boolean'
      ) {
        return null;
      }
      return {
        type: 'CAPTURE_PAGE',
        payload: {
          url: p.url,
          canonicalUrl: typeof p.canonicalUrl === 'string' ? p.canonicalUrl.slice(0, MAX_URL_CHARS) : undefined,
          title: p.title.slice(0, 500),
          description: p.description.slice(0, 2000),
          text: p.text,
          language: typeof p.language === 'string' ? p.language.slice(0, 32) : undefined,
          categoryHint: typeof p.categoryHint === 'string' ? (p.categoryHint as PageCategory) : undefined,
          originalCharCount: p.originalCharCount,
          isTruncated: p.isTruncated,
          hasPasswordField: p.hasPasswordField,
          isLikelyAuthOrCheckout: p.isLikelyAuthOrCheckout,
          referrerDomain: typeof p.referrerDomain === 'string' ? p.referrerDomain.slice(0, 255) : undefined,
          isSpaNavigation: typeof p.isSpaNavigation === 'boolean' ? p.isSpaNavigation : undefined,
        },
      };
    }

    case 'INDEX_PDF_DOCUMENT': {
      if (!isPlainObject(raw.payload)) return null;
      const p = raw.payload;
      if (
        typeof p.normalizedUrl !== 'string' ||
        p.normalizedUrl.length === 0 ||
        p.normalizedUrl.length > MAX_URL_CHARS ||
        typeof p.domain !== 'string' ||
        typeof p.title !== 'string' ||
        typeof p.fileName !== 'string' ||
        (p.sourceType !== 'pdf_file' && p.sourceType !== 'pdf_url') ||
        !Array.isArray(p.pages) ||
        p.pages.length > 120 ||
        typeof p.pageCount !== 'number' ||
        typeof p.indexedPages !== 'number' ||
        typeof p.fileSizeBytes !== 'number' ||
        typeof p.isScannedLikely !== 'boolean' ||
        typeof p.isTruncated !== 'boolean' ||
        typeof p.originalCharCount !== 'number'
      ) {
        return null;
      }
      const validPages = p.pages.filter(
        (pg): pg is { pageNumber: number; text: string } =>
          isPlainObject(pg) &&
          typeof pg.pageNumber === 'number' &&
          Number.isFinite(pg.pageNumber) &&
          pg.pageNumber >= 1 &&
          typeof pg.text === 'string' &&
          pg.text.length <= MAX_TEXT_CHARS,
      );
      if (validPages.length !== p.pages.length) return null;
      return {
        type: 'INDEX_PDF_DOCUMENT',
        payload: {
          normalizedUrl: p.normalizedUrl,
          domain: p.domain.slice(0, 255),
          title: p.title.slice(0, 300),
          fileName: p.fileName.slice(0, 260),
          sourceType: p.sourceType,
          pages: validPages,
          pageCount: p.pageCount,
          indexedPages: p.indexedPages,
          fileSizeBytes: p.fileSizeBytes,
          isScannedLikely: p.isScannedLikely,
          isTruncated: p.isTruncated,
          originalCharCount: p.originalCharCount,
        },
      };
    }

    case 'UPDATE_SETTINGS': {
      if (!isPlainObject(raw.patch)) return null;
      // Reject own prototype-polluting keys without triggering inherited Object.prototype checks
      if (
        Object.hasOwn(raw.patch, '__proto__') ||
        Object.hasOwn(raw.patch, 'constructor') ||
        Object.hasOwn(raw.patch, 'prototype') ||
        Object.hasOwn(raw.patch, 'id')
      ) {
        return null;
      }
      return { type: 'UPDATE_SETTINGS', patch: raw.patch as Partial<Omit<RewindSettings, 'id'>> };
    }

    case 'TOGGLE_SITE_RECORDING': {
      if (typeof raw.domain !== 'string' || raw.domain.length === 0 || typeof raw.enabled !== 'boolean') {
        return null;
      }
      return { type: 'TOGGLE_SITE_RECORDING', domain: raw.domain.slice(0, 255), enabled: raw.enabled };
    }

    case 'ADD_BLOCKED_DOMAIN':
    case 'REMOVE_BLOCKED_DOMAIN':
    case 'COUNT_DOMAIN_MEMORIES':
    case 'DELETE_DOMAIN_MEMORIES': {
      if (typeof raw.domain !== 'string' || raw.domain.trim().length === 0 || raw.domain.length > 255) {
        return null;
      }
      return { type: raw.type, domain: raw.domain.trim() };
    }

    case 'SEARCH_MEMORIES': {
      if (typeof raw.query !== 'string' || raw.query.length > MAX_QUERY_CHARS) return null;
      const limit =
        typeof raw.limit === 'number' && Number.isFinite(raw.limit)
          ? Math.max(1, Math.min(100, Math.floor(raw.limit)))
          : undefined;
      return {
        type: 'SEARCH_MEMORIES',
        query: raw.query,
        filters: isPlainObject(raw.filters) ? (raw.filters as SearchFilters) : undefined,
        limit,
      };
    }

    case 'GET_TIMELINE': {
      return {
        type: 'GET_TIMELINE',
        limit: typeof raw.limit === 'number' ? Math.max(1, Math.min(200, Math.floor(raw.limit))) : 50,
        offset: typeof raw.offset === 'number' ? Math.max(0, Math.floor(raw.offset)) : 0,
        domain: typeof raw.domain === 'string' ? raw.domain.slice(0, 255) : undefined,
        category: typeof raw.category === 'string' ? (raw.category as PageCategory) : undefined,
      };
    }

    case 'DELETE_DOCUMENT': {
      if (typeof raw.documentId !== 'string' || raw.documentId.length === 0 || raw.documentId.length > 128) {
        return null;
      }
      return { type: 'DELETE_DOCUMENT', documentId: raw.documentId };
    }

    case 'CLEAR_ALL_DATA': {
      return { type: 'CLEAR_ALL_DATA', resetSettings: Boolean(raw.resetSettings) };
    }

    case 'IMPORT_BROWSER_HISTORY': {
      const daysBack =
        typeof raw.daysBack === 'number' && Number.isFinite(raw.daysBack)
          ? Math.max(1, Math.min(365, Math.floor(raw.daysBack)))
          : 30;
      return { type: 'IMPORT_BROWSER_HISTORY', daysBack };
    }

    case 'GET_LOCAL_LLM_CAPABILITY': {
      return { type: 'GET_LOCAL_LLM_CAPABILITY' };
    }

    case 'ASK_AI': {
      if (typeof raw.question !== 'string' || raw.question.trim().length === 0 || raw.question.length > MAX_QUERY_CHARS) {
        return null;
      }
      return {
        type: 'ASK_AI',
        question: raw.question.trim(),
        conversationId: typeof raw.conversationId === 'string' ? raw.conversationId.slice(0, 128) : undefined,
        collectionId: typeof raw.collectionId === 'string' ? raw.collectionId.slice(0, 128) : undefined,
        modeOverride:
          raw.modeOverride === 'local_extractive' ||
          raw.modeOverride === 'local_generative' ||
          raw.modeOverride === 'cloud_gemini'
            ? raw.modeOverride
            : undefined,
      };
    }

    case 'GET_CONVERSATION_MESSAGES':
    case 'DELETE_CONVERSATION': {
      if (typeof raw.conversationId !== 'string' || raw.conversationId.length === 0) return null;
      return { type: raw.type, conversationId: raw.conversationId.slice(0, 128) };
    }

    case 'RENAME_CONVERSATION': {
      if (
        typeof raw.conversationId !== 'string' ||
        raw.conversationId.length === 0 ||
        typeof raw.title !== 'string' ||
        raw.title.trim().length === 0 ||
        raw.title.length > 120
      ) {
        return null;
      }
      return {
        type: 'RENAME_CONVERSATION',
        conversationId: raw.conversationId.slice(0, 128),
        title: raw.title.trim(),
      };
    }

    case 'GET_COLLECTION_DOCUMENTS': {
      if (typeof raw.collectionId !== 'string' || raw.collectionId.length === 0) return null;
      return { type: 'GET_COLLECTION_DOCUMENTS', collectionId: raw.collectionId.slice(0, 128) };
    }

    case 'CREATE_COLLECTION': {
      if (typeof raw.name !== 'string' || raw.name.trim().length === 0 || raw.name.length > 100) {
        return null;
      }
      return { type: 'CREATE_COLLECTION', name: raw.name.trim() };
    }

    case 'RENAME_COLLECTION': {
      if (
        typeof raw.collectionId !== 'string' ||
        raw.collectionId.length === 0 ||
        typeof raw.name !== 'string' ||
        raw.name.trim().length === 0 ||
        raw.name.length > 100
      ) {
        return null;
      }
      return {
        type: 'RENAME_COLLECTION',
        collectionId: raw.collectionId.slice(0, 128),
        name: raw.name.trim(),
      };
    }

    case 'DELETE_COLLECTION': {
      if (typeof raw.collectionId !== 'string' || raw.collectionId.length === 0) return null;
      return {
        type: 'DELETE_COLLECTION',
        collectionId: raw.collectionId.slice(0, 128),
        deleteMemories: Boolean(raw.deleteMemories),
      };
    }

    case 'ADD_TO_COLLECTION':
    case 'REMOVE_FROM_COLLECTION': {
      if (
        typeof raw.collectionId !== 'string' ||
        raw.collectionId.length === 0 ||
        typeof raw.documentId !== 'string' ||
        raw.documentId.length === 0
      ) {
        return null;
      }
      return {
        type: raw.type,
        collectionId: raw.collectionId.slice(0, 128),
        documentId: raw.documentId.slice(0, 128),
      };
    }

    case 'MERGE_COLLECTIONS': {
      if (
        typeof raw.sourceId !== 'string' ||
        raw.sourceId.length === 0 ||
        typeof raw.targetId !== 'string' ||
        raw.targetId.length === 0
      ) {
        return null;
      }
      return {
        type: 'MERGE_COLLECTIONS',
        sourceId: raw.sourceId.slice(0, 128),
        targetId: raw.targetId.slice(0, 128),
      };
    }

    case 'GET_SESSIONS': {
      const q = typeof raw.query === 'string' ? raw.query.slice(0, MAX_QUERY_CHARS) : undefined;
      const limit =
        typeof raw.limit === 'number' && Number.isFinite(raw.limit)
          ? Math.max(1, Math.min(100, Math.floor(raw.limit)))
          : 30;
      return { type: 'GET_SESSIONS', query: q, limit };
    }

    case 'GET_RELATED_MEMORIES': {
      if (typeof raw.documentId !== 'string' || raw.documentId.length === 0) return null;
      const limit =
        typeof raw.limit === 'number' && Number.isFinite(raw.limit)
          ? Math.max(1, Math.min(10, Math.floor(raw.limit)))
          : 5;
      return {
        type: 'GET_RELATED_MEMORIES',
        documentId: raw.documentId.slice(0, 128),
        limit,
      };
    }

    case 'GET_DOCUMENT_VERSIONS': {
      if (typeof raw.documentId !== 'string' || raw.documentId.length === 0) return null;
      return { type: 'GET_DOCUMENT_VERSIONS', documentId: raw.documentId.slice(0, 128) };
    }

    case 'GET_VAULT_STATUS':
    case 'LOCK_VAULT': {
      return { type: raw.type };
    }

    case 'ENABLE_VAULT': {
      if (typeof raw.password !== 'string' || raw.password.length === 0 || raw.password.length > MAX_PASSWORD_CHARS) {
        return null;
      }
      return {
        type: 'ENABLE_VAULT',
        password: raw.password,
        includeRecoveryKey: Boolean(raw.includeRecoveryKey),
      };
    }

    case 'UNLOCK_VAULT':
    case 'DISABLE_VAULT': {
      if (typeof raw.password !== 'string' || raw.password.length === 0 || raw.password.length > MAX_PASSWORD_CHARS) {
        return null;
      }
      return { type: raw.type, password: raw.password };
    }

    case 'CHANGE_VAULT_PASSWORD': {
      if (
        typeof raw.oldPassword !== 'string' ||
        raw.oldPassword.length === 0 ||
        raw.oldPassword.length > MAX_PASSWORD_CHARS ||
        typeof raw.newPassword !== 'string' ||
        raw.newPassword.length === 0 ||
        raw.newPassword.length > MAX_PASSWORD_CHARS
      ) {
        return null;
      }
      return {
        type: 'CHANGE_VAULT_PASSWORD',
        oldPassword: raw.oldPassword,
        newPassword: raw.newPassword,
      };
    }

    case 'RECOVER_VAULT_WITH_KEY': {
      if (
        typeof raw.recoveryKey !== 'string' ||
        raw.recoveryKey.trim().length === 0 ||
        raw.recoveryKey.length > 256 ||
        typeof raw.newPassword !== 'string' ||
        raw.newPassword.length === 0 ||
        raw.newPassword.length > MAX_PASSWORD_CHARS
      ) {
        return null;
      }
      return {
        type: 'RECOVER_VAULT_WITH_KEY',
        recoveryKey: raw.recoveryKey.trim(),
        newPassword: raw.newPassword,
      };
    }

    case 'EXPORT_ENCRYPTED_BACKUP': {
      if (typeof raw.passphrase !== 'string' || raw.passphrase.length === 0 || raw.passphrase.length > MAX_PASSWORD_CHARS) {
        return null;
      }
      return {
        type: 'EXPORT_ENCRYPTED_BACKUP',
        passphrase: raw.passphrase,
        includeEmbeddings: Boolean(raw.includeEmbeddings),
        includeConversations: raw.includeConversations ?? true ? true : false,
      };
    }

    case 'PREVIEW_ENCRYPTED_BACKUP': {
      if (
        typeof raw.rawJson !== 'string' ||
        raw.rawJson.length === 0 ||
        raw.rawJson.length > MAX_BACKUP_TEXT_CHARS ||
        typeof raw.passphrase !== 'string' ||
        raw.passphrase.length === 0 ||
        raw.passphrase.length > MAX_PASSWORD_CHARS
      ) {
        return null;
      }
      return {
        type: 'PREVIEW_ENCRYPTED_BACKUP',
        rawJson: raw.rawJson,
        passphrase: raw.passphrase,
      };
    }

    case 'RESTORE_ENCRYPTED_BACKUP': {
      if (
        typeof raw.rawJson !== 'string' ||
        raw.rawJson.length === 0 ||
        raw.rawJson.length > MAX_BACKUP_TEXT_CHARS ||
        typeof raw.passphrase !== 'string' ||
        raw.passphrase.length === 0 ||
        raw.passphrase.length > MAX_PASSWORD_CHARS
      ) {
        return null;
      }
      return {
        type: 'RESTORE_ENCRYPTED_BACKUP',
        rawJson: raw.rawJson,
        passphrase: raw.passphrase,
        includeConversations: raw.includeConversations ?? true ? true : false,
      };
    }

    case 'RESTORE_PLAINTEXT_BACKUP': {
      if (
        typeof raw.rawJson !== 'string' ||
        raw.rawJson.length === 0 ||
        raw.rawJson.length > MAX_BACKUP_TEXT_CHARS
      ) {
        return null;
      }
      return {
        type: 'RESTORE_PLAINTEXT_BACKUP',
        rawJson: raw.rawJson,
        includeConversations: raw.includeConversations ?? true ? true : false,
      };
    }

    case 'OFFSCREEN_INIT_EMBEDDER':
    case 'SWITCH_EMBEDDING_MODEL': {
      if (typeof raw.modelId !== 'string' || raw.modelId.length === 0) return null;
      return { type: raw.type, modelId: raw.modelId.slice(0, 200) };
    }

    case 'OFFSCREEN_EMBED_TEXTS': {
      if (
        !Array.isArray(raw.texts) ||
        raw.texts.length > 64 ||
        !raw.texts.every((t) => typeof t === 'string' && t.length <= 16_000) ||
        typeof raw.modelId !== 'string'
      ) {
        return null;
      }
      const role = raw.role === 'query' || raw.role === 'passage' ? raw.role : 'passage';
      return { type: 'OFFSCREEN_EMBED_TEXTS', texts: raw.texts, modelId: raw.modelId, role };
    }

    case 'OFFSCREEN_MODEL_STATUS': {
      if (!isPlainObject(raw.status)) return null;
      return { type: 'OFFSCREEN_MODEL_STATUS', status: raw.status as unknown as ModelStatus };
    }

    default:
      return null;
  }
}

export interface SearchResponsePayload {
  results: SearchResult[];
  interpretedFilters: SearchFilters;
  cleanedQuery: string;
  durationMs: number;
  usedSemantic: boolean;
}

export interface TimelineResponsePayload {
  documents: DocumentRecord[];
  visitsByDoc: Record<string, VisitRecord[]>;
  total: number;
}

export interface AskAiResponsePayload {
  conversationId: string;
  userMessage: ChatMessageRecord;
  assistantMessage: ChatMessageRecord;
}

export type { IndexingDiagnostics, StorageStats, VaultStatusPayload };
