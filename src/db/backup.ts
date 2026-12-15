import { getEmbeddingModelSpec } from '@/ai/constants';
import { chunkDocumentText } from '@/capture/chunker';
import { computeContentHash, computeDocumentId } from '@/capture/hash';
import { isSafeHttpUrl } from '@/lib/url-guard';
import { normalizeDomainRule } from '@/privacy/sensitive-rules';
import { countTermFrequencies, tokenizeText } from '@/search/tokenizer';
import { decodeEmbeddingVector } from '@/search/quantization';
import { normalizeVector } from '@/search/vector';
import type {
  BlockedDomainRecord,
  ChatMessageRecord,
  ChunkRecord,
  CollectionItemRecord,
  CollectionRecord,
  ConversationRecord,
  DocumentRecord,
  DocumentVersionRecord,
  EmbeddingRecord,
  KeywordIndexEntry,
  PageCategory,
  RewindSettings,
  VisitRecord,
} from '@/types/domain';
import { DEFAULT_SETTINGS, type RewindDatabase } from './schema';
import { VaultLockedError, type VaultManager } from './vault-manager';

export const BACKUP_FORMAT = 'rewind-backup';
export const BACKUP_VERSION = 1;
export const MAX_BACKUP_BYTES = 50 * 1024 * 1024;
const MAX_DOCS = 25_000;
const MAX_VISITS = 100_000;
const MAX_COLLECTIONS = 500;
const MAX_MESSAGES = 10_000;

export interface ExportBackupOptions {
  includeEmbeddings: boolean;
  includeConversations: boolean;
}

export interface SerializedEmbeddingEntry {
  chunkId: string;
  documentId: string;
  model: string;
  dimensions: number;
  vector: number[];
}

export interface PortableBackupPayload {
  format: typeof BACKUP_FORMAT;
  backupVersion: typeof BACKUP_VERSION;
  schemaVersion: number;
  exportedAt: string;
  includesEmbeddings: boolean;
  includesConversations: boolean;
  privacyNotice: string;
  modelMetadata: {
    embeddingModel: string;
    dimensions: number;
  };
  settings: Omit<RewindSettings, 'geminiApiKey'> & { hasGeminiApiKey?: boolean };
  blockedDomains: BlockedDomainRecord[];
  documents: DocumentRecord[];
  visits: VisitRecord[];
  collections: Array<Omit<CollectionRecord, 'centroidVector'>>;
  collectionItems: CollectionItemRecord[];
  documentVersions?: DocumentVersionRecord[];
  conversations?: ConversationRecord[];
  messages?: ChatMessageRecord[];
  embeddings?: SerializedEmbeddingEntry[];
}

export interface BackupPreviewSummary {
  valid: boolean;
  errors: string[];
  warnings: string[];
  counts: {
    documents: number;
    visits: number;
    collections: number;
    conversations: number;
    embeddings: number;
    blockedDomains: number;
  };
  includesEmbeddings: boolean;
  includesConversations: boolean;
  modelId: string;
  exportedAt: string;
  payload?: PortableBackupPayload;
}

export interface RestoreBackupResult {
  restoredDocuments: number;
  skippedExisting: number;
  restoredVisits: number;
  restoredCollections: number;
  restoredEmbeddings: number;
  queuedReindexJobs: number;
  cancelled: boolean;
}

function isAllowedMemoryUrl(url: string): boolean {
  if (isSafeHttpUrl(url)) return true;
  return /^local-pdf:\/\/[a-z0-9_-]+\/[^\s<>]+$/i.test(url);
}

function hasUnsafeProtoKeys(obj: unknown, depth = 0): boolean {
  if (depth > 16) return true;
  if (!obj || typeof obj !== 'object') return false;
  if (Array.isArray(obj)) {
    const cap = Math.min(obj.length, 200_000);
    for (let i = 0; i < cap; i++) {
      if (hasUnsafeProtoKeys(obj[i], depth + 1)) return true;
    }
    return false;
  }
  if (
    Object.hasOwn(obj, '__proto__') ||
    Object.hasOwn(obj, 'constructor') ||
    Object.hasOwn(obj, 'prototype')
  ) {
    return true;
  }
  for (const val of Object.values(obj)) {
    if (typeof val === 'object' && val !== null && hasUnsafeProtoKeys(val, depth + 1)) {
      return true;
    }
  }
  return false;
}

function buildKeywordsForDoc(doc: DocumentRecord): KeywordIndexEntry[] {
  const titleCounts = countTermFrequencies(tokenizeText(doc.title));
  const bodyCounts = countTermFrequencies(
    tokenizeText(`${doc.description}\n${doc.text}\n${doc.domain}`),
  );
  const totalLength = Math.max(
    1,
    Array.from(bodyCounts.values()).reduce((s, c) => s + c, 0) +
      Array.from(titleCounts.values()).reduce((s, c) => s + c, 0),
  );
  const allTerms = new Set<string>([...titleCounts.keys(), ...bodyCounts.keys()]);
  const entries: KeywordIndexEntry[] = [];
  for (const term of allTerms) {
    entries.push({
      term,
      documentId: doc.id,
      tf: bodyCounts.get(term) ?? 0,
      titleTf: titleCounts.get(term) ?? 0,
      docLength: totalLength,
    });
  }
  return entries;
}

/**
 * Exports a portable backup without Gemini API keys, session secrets, or internal job locks.
 */
export async function createPortableBackup(
  db: RewindDatabase,
  options: ExportBackupOptions = { includeEmbeddings: false, includeConversations: true },
  vault?: VaultManager,
): Promise<PortableBackupPayload> {
  if (vault) {
    await vault.ensureSynced();
    vault.assertReadable();
  }
  const [
    rawSettingsRow,
    rawBlockedDomains,
    rawDocuments,
    rawVisits,
    rawCollections,
    rawCollectionItems,
    rawDocumentVersions,
  ] = await Promise.all([
    db.settings.get('singleton'),
    db.blockedDomains.toArray(),
    db.documents.toArray(),
    db.visits.toArray(),
    db.collections.toArray(),
    db.collectionItems.toArray(),
    db.documentVersions.toArray(),
  ]);

  if (!vault && rawDocuments.some((d) => Boolean(d.enc))) {
    throw new VaultLockedError();
  }

  const settingsRow = rawSettingsRow
    ? vault
      ? await vault.decodeSettingsSensitive(rawSettingsRow)
      : rawSettingsRow
    : undefined;
  const blockedDomains = vault
    ? await Promise.all(rawBlockedDomains.map((b) => vault.decodeBlockedDomain(b)))
    : rawBlockedDomains;
  const documents = vault ? await vault.decodeDocuments(rawDocuments) : rawDocuments;
  const visits = vault ? await Promise.all(rawVisits.map((v) => vault.decodeVisit(v))) : rawVisits;
  const collections = vault
    ? await Promise.all(rawCollections.map((c) => vault.decodeCollection(c)))
    : rawCollections;
  const collectionItems = vault
    ? await Promise.all(rawCollectionItems.map((ci) => vault.decodeCollectionItem(ci)))
    : rawCollectionItems;
  const documentVersions = vault
    ? await Promise.all(rawDocumentVersions.map((dv) => vault.decodeDocumentVersion(dv)))
    : rawDocumentVersions;

  const settings = settingsRow ?? { ...DEFAULT_SETTINGS, updatedAt: Date.now() };
  const { geminiApiKey: _redacted, enc: _dropSettingsEnc, ...safeSettings } = settings;
  const spec = getEmbeddingModelSpec(safeSettings.embeddingModel);

  const payload: PortableBackupPayload = {
    format: BACKUP_FORMAT,
    backupVersion: BACKUP_VERSION,
    schemaVersion: 6,
    exportedAt: new Date().toISOString(),
    includesEmbeddings: options.includeEmbeddings,
    includesConversations: options.includeConversations,
    privacyNotice:
      'Rewind backup contains browsing URLs, titles, and extracted text in plain JSON. API keys are omitted.',
    modelMetadata: {
      embeddingModel: safeSettings.embeddingModel,
      dimensions: spec.dimensions,
    },
    settings: {
      ...safeSettings,
      hasGeminiApiKey: false,
    },
    blockedDomains,
    documents,
    visits,
    collections: collections.map(({ centroidVector: _droppedBuf, enc: _dropColEnc, ...rest }) => rest),
    collectionItems,
    documentVersions,
  };

  if (options.includeConversations) {
    const [rawConversations, rawMessages] = await Promise.all([
      db.conversations.toArray(),
      db.messages.toArray(),
    ]);
    payload.conversations = vault
      ? await Promise.all(rawConversations.map((c) => vault.decodeConversation(c)))
      : rawConversations;
    payload.messages = vault
      ? await Promise.all(rawMessages.map((m) => vault.decodeChatMessage(m)))
      : rawMessages;
  }

  if (options.includeEmbeddings) {
    const rawEmbs = await db.embeddings.toArray();
    const embs = vault
      ? await Promise.all(rawEmbs.map((e) => vault.decodeEmbedding(e)))
      : rawEmbs;
    payload.embeddings = embs.map((e) => ({
      chunkId: e.chunkId,
      documentId: e.documentId,
      model: e.model,
      dimensions: e.dimensions,
      vector: Array.from(decodeEmbeddingVector(e)),
    }));
  }

  return payload;
}

/**
 * Validates untrusted JSON backup data strictly against caps, prototype pollution,
 * and unsafe URL schemes before allowing restore.
 */
export function parseAndPreviewBackup(rawJsonText: string): BackupPreviewSummary {
  const emptyCounts = {
    documents: 0,
    visits: 0,
    collections: 0,
    conversations: 0,
    embeddings: 0,
    blockedDomains: 0,
  };

  if (!rawJsonText || rawJsonText.length > MAX_BACKUP_BYTES) {
    return {
      valid: false,
      errors: [`Backup exceeds maximum ${Math.round(MAX_BACKUP_BYTES / (1024 * 1024))} MB limit.`],
      warnings: [],
      counts: emptyCounts,
      includesEmbeddings: false,
      includesConversations: false,
      modelId: DEFAULT_SETTINGS.embeddingModel,
      exportedAt: '',
    };
  }

  let rawObj: unknown;
  try {
    rawObj = JSON.parse(rawJsonText);
  } catch {
    return {
      valid: false,
      errors: ['Backup file is not valid JSON.'],
      warnings: [],
      counts: emptyCounts,
      includesEmbeddings: false,
      includesConversations: false,
      modelId: DEFAULT_SETTINGS.embeddingModel,
      exportedAt: '',
    };
  }

  if (!rawObj || typeof rawObj !== 'object' || Array.isArray(rawObj)) {
    return {
      valid: false,
      errors: ['Backup root must be a JSON object.'],
      warnings: [],
      counts: emptyCounts,
      includesEmbeddings: false,
      includesConversations: false,
      modelId: DEFAULT_SETTINGS.embeddingModel,
      exportedAt: '',
    };
  }

  if (hasUnsafeProtoKeys(rawObj)) {
    return {
      valid: false,
      errors: ['Rejected backup containing unsafe prototype keys.'],
      warnings: [],
      counts: emptyCounts,
      includesEmbeddings: false,
      includesConversations: false,
      modelId: DEFAULT_SETTINGS.embeddingModel,
      exportedAt: '',
    };
  }

  const obj = rawObj as Record<string, unknown>;
  const warnings: string[] = [];

  if (obj.format !== undefined && obj.format !== BACKUP_FORMAT) {
    return {
      valid: false,
      errors: ['Unsupported backup format identifier.'],
      warnings: [],
      counts: emptyCounts,
      includesEmbeddings: false,
      includesConversations: false,
      modelId: DEFAULT_SETTINGS.embeddingModel,
      exportedAt: '',
    };
  }

  const rawDocs = Array.isArray(obj.documents) ? obj.documents : [];
  const rawVisits = Array.isArray(obj.visits) ? obj.visits : [];
  const rawCollections = Array.isArray(obj.collections) ? obj.collections : [];
  const rawCollectionItems = Array.isArray(obj.collectionItems) ? obj.collectionItems : [];
  const rawBlocked = Array.isArray(obj.blockedDomains) ? obj.blockedDomains : [];
  const rawConvs = Array.isArray(obj.conversations) ? obj.conversations : [];
  const rawMsgs = Array.isArray(obj.messages) ? obj.messages : [];
  const rawEmbs = Array.isArray(obj.embeddings) ? obj.embeddings : [];

  if (rawDocs.length > MAX_DOCS) {
    return {
      valid: false,
      errors: [`Document count (${rawDocs.length}) exceeds limit of ${MAX_DOCS}.`],
      warnings: [],
      counts: emptyCounts,
      includesEmbeddings: false,
      includesConversations: false,
      modelId: DEFAULT_SETTINGS.embeddingModel,
      exportedAt: '',
    };
  }

  let skippedUnsafeUrls = 0;
  const safeDocs: DocumentRecord[] = [];
  const allowedDocIds = new Set<string>();

  for (const d of rawDocs) {
    if (!d || typeof d !== 'object') continue;
    const item = d as Record<string, unknown>;
    const url = typeof item.url === 'string' ? item.url : '';
    const title = typeof item.title === 'string' ? item.title.slice(0, 500) : '';
    if (!url || !isAllowedMemoryUrl(url) || !title) {
      skippedUnsafeUrls++;
      continue;
    }

    const domain =
      typeof item.domain === 'string' && item.domain
        ? item.domain.slice(0, 255).toLowerCase()
        : 'unknown';
    const text = typeof item.text === 'string' ? item.text.slice(0, 250_000) : '';
    const id = typeof item.id === 'string' && item.id ? item.id.slice(0, 128) : `imp_${safeDocs.length}`;
    allowedDocIds.add(id);

    safeDocs.push({
      id,
      url,
      canonicalUrl:
        typeof item.canonicalUrl === 'string' && isAllowedMemoryUrl(item.canonicalUrl)
          ? item.canonicalUrl
          : undefined,
      domain,
      title,
      description: typeof item.description === 'string' ? item.description.slice(0, 2000) : '',
      text,
      language: typeof item.language === 'string' ? item.language.slice(0, 32) : undefined,
      category: (typeof item.category === 'string' ? item.category : 'general') as PageCategory,
      contentHash: typeof item.contentHash === 'string' ? item.contentHash : '',
      firstVisitedAt:
        typeof item.firstVisitedAt === 'number' && Number.isFinite(item.firstVisitedAt)
          ? item.firstVisitedAt
          : Date.now(),
      lastVisitedAt:
        typeof item.lastVisitedAt === 'number' && Number.isFinite(item.lastVisitedAt)
          ? item.lastVisitedAt
          : Date.now(),
      visitCount:
        typeof item.visitCount === 'number' && Number.isFinite(item.visitCount)
          ? Math.max(1, Math.floor(item.visitCount))
          : 1,
      wordCount: typeof item.wordCount === 'number' ? item.wordCount : 0,
      charCount: text.length,
      originalCharCount:
        typeof item.originalCharCount === 'number' ? item.originalCharCount : text.length,
      isTruncated: Boolean(item.isTruncated),
      source:
        item.source === 'history_import' ||
        item.source === 'pdf_file' ||
        item.source === 'pdf_url'
          ? item.source
          : 'captured',
      indexingStatus: text.length > 0 ? 'keyword_indexed' : 'metadata_only',
      chunkCount: typeof item.chunkCount === 'number' ? item.chunkCount : 0,
      embeddedChunkCount: 0,
      pdfMeta:
        item.pdfMeta && typeof item.pdfMeta === 'object'
          ? (item.pdfMeta as DocumentRecord['pdfMeta'])
          : undefined,
      updatedAt:
        typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt)
          ? item.updatedAt
          : Date.now(),
    });
  }

  if (skippedUnsafeUrls > 0) {
    warnings.push(`Filtered out ${skippedUnsafeUrls} record(s) with invalid or unsafe URLs.`);
  }

  const safeVisits: VisitRecord[] = [];
  for (const v of rawVisits.slice(0, MAX_VISITS)) {
    if (!v || typeof v !== 'object') continue;
    const item = v as Record<string, unknown>;
    if (
      typeof item.documentId !== 'string' ||
      !allowedDocIds.has(item.documentId) ||
      typeof item.url !== 'string' ||
      !isAllowedMemoryUrl(item.url)
    ) {
      continue;
    }
    safeVisits.push({
      documentId: item.documentId,
      url: item.url,
      domain: typeof item.domain === 'string' ? item.domain.slice(0, 255) : 'unknown',
      visitedAt:
        typeof item.visitedAt === 'number' && Number.isFinite(item.visitedAt)
          ? item.visitedAt
          : Date.now(),
      referrerDomain:
        typeof item.referrerDomain === 'string' ? item.referrerDomain.slice(0, 255) : undefined,
      source:
        item.source === 'history_import' ||
        item.source === 'pdf_file' ||
        item.source === 'pdf_url'
          ? item.source
          : 'captured',
    });
  }

  const safeCollections: Array<Omit<CollectionRecord, 'centroidVector'>> = [];
  const validColIds = new Set<string>();
  for (const c of rawCollections.slice(0, MAX_COLLECTIONS)) {
    if (!c || typeof c !== 'object') continue;
    const item = c as Record<string, unknown>;
    if (typeof item.id !== 'string' || typeof item.name !== 'string' || !item.name.trim()) continue;
    validColIds.add(item.id);
    safeCollections.push({
      id: item.id.slice(0, 128),
      name: item.name.trim().slice(0, 80),
      kind: item.kind === 'auto' ? 'auto' : 'manual',
      keywords: Array.isArray(item.keywords)
        ? item.keywords.filter((k): k is string => typeof k === 'string').slice(0, 8)
        : [],
      documentCount: typeof item.documentCount === 'number' ? item.documentCount : 0,
      createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now(),
      updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : Date.now(),
    });
  }

  const safeColItems: CollectionItemRecord[] = [];
  for (const ci of rawCollectionItems) {
    if (!ci || typeof ci !== 'object') continue;
    const item = ci as Record<string, unknown>;
    if (
      typeof item.collectionId !== 'string' ||
      !validColIds.has(item.collectionId) ||
      typeof item.documentId !== 'string' ||
      !allowedDocIds.has(item.documentId)
    ) {
      continue;
    }
    safeColItems.push({
      collectionId: item.collectionId,
      documentId: item.documentId,
      assignmentSource: item.assignmentSource === 'auto' ? 'auto' : 'manual',
      addedAt: typeof item.addedAt === 'number' ? item.addedAt : Date.now(),
    });
  }

  const safeBlocked: BlockedDomainRecord[] = [];
  for (const b of rawBlocked) {
    if (!b || typeof b !== 'object') continue;
    const item = b as Record<string, unknown>;
    const dom = typeof item.domain === 'string' ? normalizeDomainRule(item.domain) : '';
    if (!dom) continue;
    safeBlocked.push({
      domain: dom,
      reason: item.reason === 'default_sensitive' ? 'default_sensitive' : 'user',
      addedAt: typeof item.addedAt === 'number' ? item.addedAt : Date.now(),
    });
  }

  const safeEmbs: SerializedEmbeddingEntry[] = [];
  for (const e of rawEmbs) {
    if (!e || typeof e !== 'object') continue;
    const item = e as Record<string, unknown>;
    if (
      typeof item.chunkId !== 'string' ||
      typeof item.documentId !== 'string' ||
      !allowedDocIds.has(item.documentId) ||
      typeof item.model !== 'string' ||
      !Array.isArray(item.vector) ||
      item.vector.length === 0 ||
      item.vector.length > 2048 ||
      !item.vector.every((n) => typeof n === 'number' && Number.isFinite(n))
    ) {
      continue;
    }
    safeEmbs.push({
      chunkId: item.chunkId,
      documentId: item.documentId,
      model: item.model,
      dimensions: item.vector.length,
      vector: item.vector,
    });
  }

  const safeConvs: ConversationRecord[] = [];
  const validConvIds = new Set<string>();
  for (const c of rawConvs.slice(0, 500)) {
    if (!c || typeof c !== 'object') continue;
    const item = c as Record<string, unknown>;
    if (typeof item.id !== 'string' || typeof item.title !== 'string') continue;
    validConvIds.add(item.id);
    safeConvs.push({
      id: item.id.slice(0, 128),
      title: item.title.slice(0, 200),
      createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now(),
      updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : Date.now(),
    });
  }

  const safeMsgs: ChatMessageRecord[] = [];
  for (const m of rawMsgs.slice(0, MAX_MESSAGES)) {
    if (!m || typeof m !== 'object') continue;
    const item = m as Record<string, unknown>;
    if (
      typeof item.id !== 'string' ||
      typeof item.conversationId !== 'string' ||
      !validConvIds.has(item.conversationId) ||
      (item.role !== 'user' && item.role !== 'assistant') ||
      typeof item.content !== 'string'
    ) {
      continue;
    }
    const citations = Array.isArray(item.citations)
      ? item.citations.filter(
          (cit) =>
            cit &&
            typeof cit === 'object' &&
            typeof (cit as Record<string, unknown>).url === 'string' &&
            isAllowedMemoryUrl((cit as Record<string, unknown>).url as string),
        )
      : [];
    safeMsgs.push({
      id: item.id.slice(0, 128),
      conversationId: item.conversationId,
      role: item.role,
      content: item.content.slice(0, 16_000),
      mode: item.mode === 'cloud_gemini' ? 'cloud_gemini' : 'local_extractive',
      citations: citations as ChatMessageRecord['citations'],
      insufficientEvidence: Boolean(item.insufficientEvidence),
      createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now(),
    });
  }

  const rawDocVersions = Array.isArray(obj.documentVersions) ? obj.documentVersions : [];
  const safeDocVersions: DocumentVersionRecord[] = [];
  for (const dv of rawDocVersions.slice(0, 50_000)) {
    if (!dv || typeof dv !== 'object') continue;
    const item = dv as Record<string, unknown>;
    if (
      typeof item.id !== 'string' ||
      typeof item.documentId !== 'string' ||
      !allowedDocIds.has(item.documentId) ||
      typeof item.text !== 'string'
    ) {
      continue;
    }
    const text = item.text.slice(0, 250_000);
    safeDocVersions.push({
      id: item.id.slice(0, 128),
      documentId: item.documentId,
      title: typeof item.title === 'string' ? item.title.slice(0, 500) : '',
      description: typeof item.description === 'string' ? item.description.slice(0, 2000) : '',
      text,
      contentHash: typeof item.contentHash === 'string' ? item.contentHash.slice(0, 128) : '',
      charCount: typeof item.charCount === 'number' ? item.charCount : text.length,
      capturedAt:
        typeof item.capturedAt === 'number' && Number.isFinite(item.capturedAt)
          ? item.capturedAt
          : Date.now(),
    });
  }

  const modelMeta =
    obj.modelMetadata && typeof obj.modelMetadata === 'object'
      ? (obj.modelMetadata as Record<string, unknown>)
      : null;
  const modelId =
    typeof modelMeta?.embeddingModel === 'string'
      ? modelMeta.embeddingModel
      : DEFAULT_SETTINGS.embeddingModel;

  const rawSettings =
    obj.settings && typeof obj.settings === 'object' ? (obj.settings as Record<string, unknown>) : {};
  const { geminiApiKey: _stripped, enc: _dropEnc, ...restSettings } = rawSettings;

  const payload: PortableBackupPayload = {
    format: BACKUP_FORMAT,
    backupVersion: BACKUP_VERSION,
    schemaVersion: typeof obj.schemaVersion === 'number' ? obj.schemaVersion : 3,
    exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : new Date().toISOString(),
    includesEmbeddings: safeEmbs.length > 0,
    includesConversations: safeConvs.length > 0,
    privacyNotice: '',
    modelMetadata: {
      embeddingModel: modelId,
      dimensions: getEmbeddingModelSpec(modelId).dimensions,
    },
    settings: {
      ...DEFAULT_SETTINGS,
      ...(restSettings as Partial<RewindSettings>),
      id: 'singleton',
      incognitoRecordingEnabled: false,
      hasGeminiApiKey: false,
    },
    blockedDomains: safeBlocked,
    documents: safeDocs,
    visits: safeVisits,
    collections: safeCollections,
    collectionItems: safeColItems,
    documentVersions: safeDocVersions,
    conversations: safeConvs,
    messages: safeMsgs,
    embeddings: safeEmbs,
  };

  if (safeDocs.length > 0 && safeEmbs.length === 0) {
    warnings.push(
      'Backup has no vector embeddings; semantic vectors will be rebuilt asynchronously in the background queue.',
    );
  }

  return {
    valid: true,
    errors: [],
    warnings,
    counts: {
      documents: safeDocs.length,
      visits: safeVisits.length,
      collections: safeCollections.length,
      conversations: safeConvs.length,
      embeddings: safeEmbs.length,
      blockedDomains: safeBlocked.length,
    },
    includesEmbeddings: safeEmbs.length > 0,
    includesConversations: safeConvs.length > 0,
    modelId,
    exportedAt: payload.exportedAt,
    payload,
  };
}

/**
 * Restores a validated backup payload cleanly into IndexedDB using non-destructive merge
 * semantics, rebuilding keyword indexes and queuing missing embeddings.
 */
export async function restorePortableBackup(
  db: RewindDatabase,
  payload: PortableBackupPayload,
  options: {
    mode?: 'merge' | 'skip_existing';
    includeConversations?: boolean;
    signal?: AbortSignal;
    onProgress?: (pct: number, message: string) => void;
    vault?: VaultManager;
  } = {},
): Promise<RestoreBackupResult> {
  const vault = options.vault;
  let startVaultEpoch: number | undefined;
  if (vault) {
    await vault.ensureSynced();
    vault.assertReadable();
    startVaultEpoch = vault.getLockEpoch();
  }
  const mode = options.mode ?? 'merge';
  let restoredDocuments = 0;
  let skippedExisting = 0;
  let restoredVisits = 0;
  let restoredCollections = 0;
  let restoredEmbeddings = 0;
  let queuedReindexJobs = 0;

  // Group imported embeddings by documentId cleanly
  const embByDoc = new Map<string, SerializedEmbeddingEntry[]>();
  for (const e of payload.embeddings ?? []) {
    const arr = embByDoc.get(e.documentId);
    if (arr) arr.push(e);
    else embByDoc.set(e.documentId, [e]);
  }

  const rawCurrentSettings = await db.settings.get('singleton');
  const currentSettings = rawCurrentSettings
    ? vault
      ? await vault.decodeSettingsSensitive(rawCurrentSettings)
      : rawCurrentSettings
    : undefined;
  const activeModelId = currentSettings?.embeddingModel ?? DEFAULT_SETTINGS.embeddingModel;

  if (payload.blockedDomains.length > 0) {
    const storedBlocked = vault
      ? await Promise.all(payload.blockedDomains.map((b) => vault.encodeBlockedDomain(b)))
      : payload.blockedDomains;
    await db.blockedDomains.bulkPut(storedBlocked);
  }

  const totalDocs = payload.documents.length;
  for (let i = 0; i < totalDocs; i++) {
    if (vault && startVaultEpoch !== undefined) {
      vault.assertUnlockedEpoch(startVaultEpoch);
    }
    if (options.signal?.aborted) {
      return {
        restoredDocuments,
        skippedExisting,
        restoredVisits,
        restoredCollections,
        restoredEmbeddings,
        queuedReindexJobs,
        cancelled: true,
      };
    }

    const doc = payload.documents[i]!;
    const docId = doc.id || (await computeDocumentId(doc.url));
    const existingRaw = await db.documents.get(docId);
    if (existingRaw?.enc && !vault) throw new VaultLockedError();
    const existing = existingRaw
      ? vault
        ? await vault.decodeDocument(existingRaw)
        : existingRaw
      : undefined;

    if (existing && (mode === 'skip_existing' || existing.source === 'captured')) {
      skippedExisting++;
      continue;
    }

    const contentHash = doc.contentHash || (await computeContentHash(doc.title, doc.text));
    const rawChunks =
      doc.text.length > 0
        ? chunkDocumentText(doc.title, doc.text, { targetTokens: 256, overlapTokens: 32 })
        : [];

    const chunks: ChunkRecord[] = rawChunks.map((c) => ({
      id: `${docId}#${c.chunkIndex}`,
      documentId: docId,
      chunkIndex: c.chunkIndex,
      text: c.text,
      tokenCount: c.tokenCount,
      charStart: c.charStart,
      charEnd: c.charEnd,
      heading: c.heading,
    }));

    const normalizedDoc: DocumentRecord = {
      ...doc,
      id: docId,
      contentHash,
      chunkCount: chunks.length,
      embeddedChunkCount: 0,
      indexingStatus: chunks.length > 0 ? 'keyword_indexed' : 'metadata_only',
      updatedAt: Date.now(),
    };

    const docEmbs = (embByDoc.get(docId) ?? []).filter(
      (e) => e.model === activeModelId && chunks.some((c) => c.id === e.chunkId),
    );

    const embRecords: EmbeddingRecord[] = docEmbs.map((e) => {
      const vec = normalizeVector(e.vector);
      const copy = new Float32Array(vec.length);
      copy.set(vec);
      return {
        chunkId: e.chunkId,
        documentId: docId,
        model: e.model,
        dimensions: vec.length,
        vectorFormat: 'float32',
        vector: copy.buffer,
        createdAt: Date.now(),
      };
    });

    if (chunks.length > 0 && embRecords.length >= chunks.length) {
      normalizedDoc.embeddedChunkCount = embRecords.length;
      normalizedDoc.indexingStatus = 'fully_indexed';
    }

    const kwEntries = buildKeywordsForDoc(normalizedDoc);

    const [docStored, chunksStored, kwStored, embStored] = vault
      ? await Promise.all([
          vault.encodeDocument(normalizedDoc),
          Promise.all(chunks.map((c) => vault.encodeChunk(c))),
          Promise.all(kwEntries.map((k) => vault.encodeKeywordEntry(k))),
          Promise.all(embRecords.map((e) => vault.encodeEmbedding(e))),
        ])
      : [normalizedDoc, chunks, kwEntries, embRecords];

    await db.transaction(
      'rw',
      [db.documents, db.chunks, db.embeddings, db.keywordIndex, db.indexingJobs],
      async () => {
        await db.documents.put(docStored);
        await db.chunks.where('documentId').equals(docId).delete();
        await db.embeddings.where('documentId').equals(docId).delete();
        await db.keywordIndex.where('documentId').equals(docId).delete();

        if (chunksStored.length > 0) await db.chunks.bulkPut(chunksStored);
        if (kwStored.length > 0) await db.keywordIndex.bulkPut(kwStored);

        if (embStored.length > 0) {
          await db.embeddings.bulkPut(embStored);
          restoredEmbeddings += embStored.length;
        }

        if (chunksStored.length > 0 && embStored.length < chunksStored.length) {
          const now = Date.now();
          await db.indexingJobs.put({
            id: `restore_${docId}_${contentHash.slice(0, 8)}`,
            documentId: docId,
            type: 'index_document',
            status: 'queued',
            attempts: 0,
            maxAttempts: 4,
            nextRunAt: now,
            createdAt: now,
            updatedAt: now,
          });
          queuedReindexJobs++;
        }
      },
    );

    restoredDocuments++;
    if (i % 10 === 0 || i === totalDocs - 1) {
      options.onProgress?.(
        Math.round(((i + 1) / Math.max(1, totalDocs)) * 100),
        `Restored ${i + 1}/${totalDocs} pages`,
      );
    }
  }

  if (payload.visits.length > 0) {
    const cleanVisits = payload.visits.map(({ id: _dropId, ...rest }) => rest);
    const storedVisits = vault
      ? await Promise.all(cleanVisits.map((v) => vault.encodeVisit(v)))
      : cleanVisits;
    await db.visits.bulkAdd(storedVisits);
    restoredVisits = storedVisits.length;
  }

  if (payload.collections.length > 0) {
    for (const c of payload.collections) {
      const existingCol = await db.collections.get(c.id);
      if (!existingCol) {
        const storedCol = vault ? await vault.encodeCollection(c) : c;
        await db.collections.put(storedCol);
        restoredCollections++;
      }
    }
    if (payload.collectionItems.length > 0) {
      const storedItems = vault
        ? await Promise.all(payload.collectionItems.map((ci) => vault.encodeCollectionItem(ci)))
        : payload.collectionItems;
      await db.collectionItems.bulkPut(storedItems);
    }
  }

  if (payload.documentVersions?.length) {
    const storedVersions = vault
      ? await Promise.all(payload.documentVersions.map((dv) => vault.encodeDocumentVersion(dv)))
      : payload.documentVersions;
    await db.documentVersions.bulkPut(storedVersions);
  }

  if (options.includeConversations && payload.conversations?.length) {
    const storedConvs = vault
      ? await Promise.all(payload.conversations.map((c) => vault.encodeConversation(c)))
      : payload.conversations;
    await db.conversations.bulkPut(storedConvs);
    if (payload.messages?.length) {
      const storedMsgs = vault
        ? await Promise.all(payload.messages.map((m) => vault.encodeChatMessage(m)))
        : payload.messages;
      await db.messages.bulkPut(storedMsgs);
    }
  }

  return {
    restoredDocuments,
    skippedExisting,
    restoredVisits,
    restoredCollections,
    restoredEmbeddings,
    queuedReindexJobs,
    cancelled: false,
  };
}
