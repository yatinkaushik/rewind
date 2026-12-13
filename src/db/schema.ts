import Dexie, { type Table } from 'dexie';
import type {
  BlockedDomainRecord,
  CategoryRecord,
  ChatMessageRecord,
  ChunkRecord,
  ConversationRecord,
  DocumentRecord,
  EmbeddingRecord,
  IndexingJobRecord,
  KeywordIndexEntry,
  RewindSettings,
  SchemaMetaRecord,
  VisitRecord,
} from '@/types/domain';

export const CURRENT_SCHEMA_VERSION = 2;

export const DEFAULT_SETTINGS: RewindSettings = {
  id: 'singleton',
  onboardingCompleted: false,
  recordingConsentGranted: false,
  recordingEnabled: false,
  incognitoRecordingEnabled: false,
  sensitiveExclusionsEnabled: true,
  retentionDays: 90,
  storageBudgetMb: 500,
  theme: 'system',
  aiMode: 'local_extractive',
  cloudOptInConfirmed: false,
  persistGeminiKeyLocally: false,
  geminiModel: 'gemini-2.5-flash',
  embeddingModel: 'Xenova/all-MiniLM-L6-v2',
  perSiteDisabledDomains: [],
  updatedAt: 0,
};

export class RewindDatabase extends Dexie {
  documents!: Table<DocumentRecord, string>;
  visits!: Table<VisitRecord, number>;
  chunks!: Table<ChunkRecord, string>;
  embeddings!: Table<EmbeddingRecord, string>;
  keywordIndex!: Table<KeywordIndexEntry, [string, string]>;
  indexingJobs!: Table<IndexingJobRecord, string>;
  categories!: Table<CategoryRecord, string>;
  blockedDomains!: Table<BlockedDomainRecord, string>;
  conversations!: Table<ConversationRecord, string>;
  messages!: Table<ChatMessageRecord, string>;
  settings!: Table<RewindSettings, string>;
  schemaMeta!: Table<SchemaMetaRecord, string>;

  constructor(dbName = 'rewind-memory-db') {
    super(dbName);

    this.version(1).stores({
      documents: 'id, url, domain, category, lastVisitedAt, firstVisitedAt, contentHash, indexingStatus, source',
      visits: '++id, documentId, domain, visitedAt, [documentId+visitedAt]',
      chunks: 'id, documentId, chunkIndex, [documentId+chunkIndex]',
      embeddings: 'chunkId, documentId, model, createdAt',
      keywordIndex: '[term+documentId], term, documentId',
      indexingJobs: 'id, documentId, status, nextRunAt, [status+nextRunAt], updatedAt',
      categories: 'id, documentCount',
      blockedDomains: 'domain, reason, addedAt',
      conversations: 'id, updatedAt',
      messages: 'id, conversationId, createdAt, [conversationId+createdAt]',
      settings: 'id',
      schemaMeta: 'key',
    });

    // v2: adds explicit updatedAt index on documents for incremental sync & cleanup
    this.version(2)
      .stores({
        documents:
          'id, url, domain, category, lastVisitedAt, firstVisitedAt, updatedAt, contentHash, indexingStatus, source',
      })
      .upgrade(async (tx) => {
        await tx
          .table('documents')
          .toCollection()
          .modify((doc: Partial<DocumentRecord>) => {
            if (!doc.updatedAt) {
              doc.updatedAt = doc.lastVisitedAt ?? Date.now();
            }
          });
      });
  }
}

let sharedDb: RewindDatabase | null = null;

export function getDb(dbName = 'rewind-memory-db'): RewindDatabase {
  if (!sharedDb || sharedDb.name !== dbName) {
    sharedDb = new RewindDatabase(dbName);
  }
  return sharedDb;
}

export async function initializeDatabaseMetadata(db: RewindDatabase): Promise<void> {
  const now = Date.now();
  await db.transaction('rw', db.settings, db.schemaMeta, async () => {
    const existingSettings = await db.settings.get('singleton');
    if (!existingSettings) {
      await db.settings.put({ ...DEFAULT_SETTINGS, updatedAt: now });
    }
    await db.schemaMeta.put({
      key: 'schema_version',
      value: String(CURRENT_SCHEMA_VERSION),
      updatedAt: now,
    });
  });
}
