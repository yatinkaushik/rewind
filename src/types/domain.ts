import type { EncryptedEnvelope } from '@/crypto/vault-crypto';

export type PageCategory =
  | 'article'
  | 'documentation'
  | 'blog'
  | 'product'
  | 'job'
  | 'forum'
  | 'reference'
  | 'general';

export type IndexingStatus =
  | 'pending'
  | 'keyword_indexed'
  | 'fully_indexed'
  | 'metadata_only'
  | 'failed';

export type DocumentSource = 'captured' | 'history_import' | 'pdf_file' | 'pdf_url';

export interface PdfMetadata {
  pageCount: number;
  indexedPages: number;
  fileSizeBytes: number;
  isScannedLikely: boolean;
}

export interface DocumentRecord {
  id: string; // Deterministic hash/id derived from normalized URL
  url: string; // Sanitized normalized URL (or local_pdf://<hash> for local user files)
  canonicalUrl?: string;
  domain: string;
  title: string;
  description: string;
  text: string;
  language?: string;
  category: PageCategory;
  contentHash: string;
  firstVisitedAt: number;
  lastVisitedAt: number;
  visitCount: number;
  wordCount: number;
  charCount: number;
  originalCharCount: number;
  isTruncated: boolean;
  source: DocumentSource;
  indexingStatus: IndexingStatus;
  chunkCount: number;
  embeddedChunkCount: number;
  pdfMeta?: PdfMetadata;
  updatedAt: number;
  enc?: EncryptedEnvelope;
}

export interface VisitRecord {
  id?: number;
  documentId: string;
  url: string;
  domain: string;
  visitedAt: number;
  referrerDomain?: string;
  source: DocumentSource;
  enc?: EncryptedEnvelope;
}

export interface ChunkRecord {
  id: string; // `${documentId}#${index}`
  documentId: string;
  chunkIndex: number;
  text: string;
  tokenCount: number;
  charStart: number;
  charEnd: number;
  heading?: string;
  pageNumber?: number;
  enc?: EncryptedEnvelope;
}

export interface EmbeddingRecord {
  chunkId: string;
  documentId: string;
  model: string;
  dimensions: number;
  vector: ArrayBuffer; // Float32Array or Int8Array quantized bytes
  vectorFormat?: 'float32' | 'int8_q1';
  qScale?: number;
  createdAt: number;
  enc?: EncryptedEnvelope;
}

export interface KeywordIndexEntry {
  term: string; // Plaintext term OR 64-hex HMAC(K_idx, term) when Vault is active
  documentId: string;
  tf: number; // Term frequency in document
  titleTf: number; // Term frequency in title
  docLength: number; // Total tokens in document
  enc?: EncryptedEnvelope;
}

export type JobStatus = 'queued' | 'processing' | 'completed' | 'failed' | 'cancelled';

export interface IndexingJobRecord {
  id: string;
  documentId: string;
  type: 'index_document' | 'reembed_document';
  status: JobStatus;
  attempts: number;
  maxAttempts: number;
  nextRunAt: number;
  lockedAt?: number;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
}

export interface CategoryRecord {
  id: PageCategory;
  label: string;
  documentCount: number;
  updatedAt: number;
}

export interface CollectionRecord {
  id: string;
  name: string;
  kind: 'manual' | 'auto';
  centroidVector?: ArrayBuffer;
  centroidModel?: string;
  keywords: string[];
  documentCount: number;
  createdAt: number;
  updatedAt: number;
  enc?: EncryptedEnvelope;
}

export interface CollectionItemRecord {
  collectionId: string;
  documentId: string;
  assignmentSource: 'manual' | 'auto';
  score?: number;
  addedAt: number;
  enc?: EncryptedEnvelope;
}

export interface GraphEdgeRecord {
  id: string; // `${sourceDocId}=>${targetDocId}`
  sourceDocId: string;
  targetDocId: string;
  weight: number;
  reasons: string[];
  sharedEntities: string[];
  similarity?: number;
  modelId?: string;
  updatedAt: number;
  enc?: EncryptedEnvelope;
}

export interface RelatedMemoryItem {
  document: DocumentRecord;
  weight: number;
  reasons: string[];
  sharedEntities: string[];
  similarity?: number;
}

export interface DocumentVersionRecord {
  id: string;
  documentId: string;
  title: string;
  description: string;
  text: string;
  contentHash: string;
  charCount: number;
  capturedAt: number;
  enc?: EncryptedEnvelope;
}

export interface BlockedDomainRecord {
  domain: string; // normalized lowercase hostname or 'enc_<hmac>' in Vault mode
  reason: 'user' | 'default_sensitive';
  addedAt: number;
  enc?: EncryptedEnvelope;
}

export interface ConversationRecord {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  enc?: EncryptedEnvelope;
}

export interface Citation {
  documentId: string;
  url: string;
  title: string;
  domain: string;
  snippet: string;
  visitedAt: number;
  pageNumber?: number;
}

export interface ChatMessageRecord {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant';
  content: string;
  mode: 'local_extractive' | 'local_generative' | 'cloud_gemini';
  citations: Citation[];
  insufficientEvidence?: boolean;
  createdAt: number;
  enc?: EncryptedEnvelope;
}

export type ThemePreference = 'system' | 'light' | 'dark';
export type AiProviderMode = 'local_extractive' | 'local_generative' | 'cloud_gemini';

export interface RewindSettings {
  id: 'singleton';
  onboardingCompleted: boolean;
  recordingConsentGranted: boolean;
  recordingEnabled: boolean;
  incognitoRecordingEnabled: boolean; // Always forced false by default
  sensitiveExclusionsEnabled: boolean;
  retentionDays: number; // Default 90
  storageBudgetMb: number; // Default 500
  theme: ThemePreference;
  aiMode: AiProviderMode;
  cloudOptInConfirmed: boolean;
  persistGeminiKeyLocally: boolean; // Default false: session storage only
  geminiApiKey?: string; // Stored only if persistGeminiKeyLocally is true; stripped from exports/logs
  hasGeminiApiKey?: boolean; // Derived status flag for UI without exposing key unnecessarily
  geminiModel: string;
  embeddingModel: string;
  autoCollectionsEnabled: boolean;
  maxVersionsPerDoc?: number;
  vaultAutoLockMinutes?: number;
  perSiteDisabledDomains: string[];
  updatedAt: number;
  enc?: EncryptedEnvelope;
}

export type VaultState =
  | 'unconfigured'
  | 'locked'
  | 'unlocked'
  | 'migrating_encrypt'
  | 'migrating_decrypt';

export interface VaultStatusPayload {
  state: VaultState;
  autoLockMinutes: number;
  hasRecoveryKey: boolean;
  migrationProgress?: {
    done: number;
    total: number;
    stage: string;
  };
  lastLockedReason?: string;
}

export interface SchemaMetaRecord {
  key: string;
  value: string;
  updatedAt: number;
}

export interface ModelStatus {
  state: 'idle' | 'loading' | 'ready' | 'fallback_keyword' | 'error';
  modelId: string;
  backend: 'webgpu' | 'wasm' | 'none';
  progress: number; // 0..100
  message: string;
  lastError?: string;
}

export interface SearchFilters {
  dateFrom?: number;
  dateTo?: number;
  domain?: string;
  excludeDomains?: string[];
  sourceType?: 'all' | 'pdf' | 'web';
  category?: PageCategory;
  collectionId?: string;
}

export interface SearchResult {
  document: DocumentRecord;
  score: number;
  keywordScore: number;
  semanticScore: number;
  snippet: string;
  matchedTerms: string[];
  matchReasons?: string[];
  pageNumber?: number;
  matchSource: 'hybrid' | 'keyword' | 'semantic';
}

export interface StorageStats {
  documentCount: number;
  visitCount: number;
  chunkCount: number;
  embeddingCount: number;
  pendingJobs: number;
  failedJobs: number;
  estimatedBytes: number;
  quotaBytes: number;
  budgetBytes: number;
}

export interface IndexingDiagnostics {
  modelId: string;
  modelVersion?: string;
  vectorDimensions?: number;
  totalDocuments: number;
  totalChunks: number;
  eligibleChunks: number;
  embeddedChunks: number;
  pendingChunks: number;
  processingChunks: number;
  failedChunks: number;
  skippedChunks: number;
  skippedReasons: Record<string, number>;
  pendingJobs: number;
  processingJobs: number;
  failedJobs: number;
  progressPct: number;
  isRunning: boolean;
  vaultLocked?: boolean;
  lastSuccessAt?: number;
  sanitizedLastError?: string;
}
