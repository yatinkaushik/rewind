import {
  buildRecordAad,
  createVaultHeader,
  decryptBytes,
  decryptJsonPayload,
  encryptBytes,
  encryptJsonPayload,
  hmacBlindToken,
  rewrapMasterWithNewPassword,
  rewrapVaultPassword,
  toBase64,
  fromBase64,
  unwrapVaultWithPassword,
  unwrapVaultWithRecoveryKey,
  zeroFill,
  type DerivedVaultKeys,
  type EncryptedEnvelope,
  type VaultHeaderRecord,
} from '@/crypto/vault-crypto';
import { countTermFrequencies, tokenizeText } from '@/search/tokenizer';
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
  GraphEdgeRecord,
  KeywordIndexEntry,
  RewindSettings,
  VaultState,
  VaultStatusPayload,
  VisitRecord,
} from '@/types/domain';
import type { RewindDatabase } from './schema';

export class VaultLockedError extends Error {
  constructor(message = 'Vault is locked. Unlock to access browsing memories.') {
    super(message);
    this.name = 'VaultLockedError';
  }
}

export const VAULT_META_STATE = 'vault_state';
export const VAULT_META_HEADER = 'vault_header';
export const VAULT_META_JOURNAL = 'vault_migration_journal';

interface MigrationJournal {
  target: 'encrypt' | 'decrypt';
  stage: string;
  done: number;
  total: number;
  startedAt: number;
}

interface SecretDocFields {
  url: string;
  canonicalUrl?: string;
  domain: string;
  title: string;
  description: string;
  text: string;
  language?: string;
  category: DocumentRecord['category'];
  contentHash: string;
  firstVisitedAt: number;
  lastVisitedAt: number;
  visitCount: number;
  wordCount: number;
  charCount: number;
  originalCharCount: number;
  isTruncated: boolean;
  source: DocumentRecord['source'];
  pdfMeta?: DocumentRecord['pdfMeta'];
  updatedAt: number;
}

interface SecretEmbeddingFields {
  model: string;
  dimensions: number;
  vectorFormat?: 'float32' | 'int8_q1';
  qScale?: number;
  vectorB64: string;
  createdAt: number;
}

export class VaultManager {
  private keys: DerivedVaultKeys | null = null;
  private cachedState: VaultState = 'unconfigured';
  private hasRecoveryKey = false;
  private autoLockMinutes = 15;
  private lastActivityAt = Date.now();
  private lastLockedReason: string | undefined;
  private migrationProgress: VaultStatusPayload['migrationProgress'] | undefined;
  private syncedOnce = false;
  private migrationInFlight = false;
  private lockEpoch = 0;
  private lifecycleChain: Promise<unknown> = Promise.resolve();
  private readonly lockListeners = new Set<(reason?: string) => void>();

  constructor(private readonly db: RewindDatabase) {}

  private withLifecycleLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lifecycleChain.then(fn, fn);
    this.lifecycleChain = run.catch(() => undefined);
    return run;
  }

  getLockEpoch(): number {
    return this.lockEpoch;
  }

  assertUnlockedEpoch(expectedEpoch: number): void {
    this.assertReadable();
    if (this.lockEpoch !== expectedEpoch) {
      throw new VaultLockedError('Vault session changed during operation.');
    }
  }

  async ensureSynced(): Promise<void> {
    if (!this.syncedOnce) {
      await this.syncStateFromDb();
    }
  }

  onLock(listener: (reason?: string) => void): () => void {
    this.lockListeners.add(listener);
    return () => this.lockListeners.delete(listener);
  }

  touchActivity(): void {
    this.lastActivityAt = Date.now();
  }

  getLastActivityAt(): number {
    return this.lastActivityAt;
  }

  getAutoLockMinutes(): number {
    return this.autoLockMinutes;
  }

  isConfigured(): boolean {
    return this.cachedState !== 'unconfigured';
  }

  isUnlocked(): boolean {
    return this.cachedState === 'unlocked' && this.keys !== null;
  }

  isLockedOrMigrating(): boolean {
    return (
      this.cachedState === 'locked' ||
      this.cachedState === 'migrating_encrypt' ||
      this.cachedState === 'migrating_decrypt'
    );
  }

  requireUnlockedKeys(): DerivedVaultKeys | null {
    if (this.cachedState === 'unconfigured') return null;
    if (!this.keys || (this.cachedState !== 'unlocked' && !this.migrationInFlight)) {
      throw new VaultLockedError();
    }
    this.touchActivity();
    return this.keys;
  }

  assertReadable(): void {
    if (this.cachedState === 'unconfigured') return;
    if (!this.keys || this.cachedState !== 'unlocked') {
      throw new VaultLockedError();
    }
    this.touchActivity();
  }

  async syncStateFromDb(): Promise<VaultStatusPayload> {
    if (this.migrationInFlight) {
      return this.getStatus();
    }
    const [stateRow, headerRow, journalRow, settingsRow] = await Promise.all([
      this.db.schemaMeta.get(VAULT_META_STATE),
      this.db.schemaMeta.get(VAULT_META_HEADER),
      this.db.schemaMeta.get(VAULT_META_JOURNAL),
      this.db.settings.get('singleton'),
    ]);

    this.autoLockMinutes = settingsRow?.vaultAutoLockMinutes ?? 15;
    if (headerRow?.value) {
      try {
        const hdr = JSON.parse(headerRow.value) as VaultHeaderRecord;
        this.hasRecoveryKey = Boolean(hdr.recoveryWrappedMasterB64);
      } catch {
        this.hasRecoveryKey = false;
      }
    } else {
      this.hasRecoveryKey = false;
    }

    const persisted = stateRow?.value;
    if (persisted === 'migrating_encrypt' || persisted === 'migrating_decrypt') {
      this.cachedState = persisted;
      if (journalRow?.value) {
        try {
          const j = JSON.parse(journalRow.value) as MigrationJournal;
          this.migrationProgress = { done: j.done, total: j.total, stage: j.stage };
        } catch {
          this.migrationProgress = undefined;
        }
      }
    } else if (persisted === 'enabled' && headerRow?.value) {
      this.cachedState = this.keys ? 'unlocked' : 'locked';
      this.migrationProgress = undefined;
    } else {
      this.cachedState = 'unconfigured';
      this.keys = null;
      this.migrationProgress = undefined;
    }

    this.syncedOnce = true;
    return this.getStatus();
  }

  getStatus(): VaultStatusPayload {
    return {
      state: this.cachedState,
      autoLockMinutes: this.autoLockMinutes,
      hasRecoveryKey: this.hasRecoveryKey,
      migrationProgress: this.migrationProgress,
      lastLockedReason: this.lastLockedReason,
    };
  }

  lock(reason = 'manual'): VaultStatusPayload {
    this.lockEpoch++;
    this.keys = null;
    if (this.cachedState === 'unlocked') {
      this.cachedState = 'locked';
    }
    this.lastLockedReason = reason;
    for (const fn of this.lockListeners) {
      try {
        fn(reason);
      } catch {
        // Isolate lock listeners cleanly
      }
    }
    return this.getStatus();
  }

  checkInactivityLock(now = Date.now()): boolean {
    if (!this.isUnlocked() || this.autoLockMinutes <= 0) return false;
    const elapsedMs = now - this.lastActivityAt;
    if (elapsedMs >= this.autoLockMinutes * 60_000) {
      this.lock('inactivity_timeout');
      return true;
    }
    return false;
  }

  private async readHeader(): Promise<VaultHeaderRecord> {
    const row = await this.db.schemaMeta.get(VAULT_META_HEADER);
    if (!row?.value) throw new Error('Vault header not found.');
    return JSON.parse(row.value) as VaultHeaderRecord;
  }

  async unlock(password: string): Promise<VaultStatusPayload> {
    return this.withLifecycleLock(async () => {
      await this.syncStateFromDb();
      if (this.cachedState === 'migrating_encrypt') {
        return this.resumeEncryptMigrationInternal(password);
      }
      if (this.cachedState === 'migrating_decrypt') {
        return this.resumeDecryptMigrationInternal(password);
      }
      if (this.cachedState === 'unconfigured') {
        return this.getStatus();
      }
      const header = await this.readHeader();
      const { keys } = await unwrapVaultWithPassword(header, password);
      this.lockEpoch++;
      this.keys = keys;
      this.cachedState = 'unlocked';
      this.lastLockedReason = undefined;
      this.touchActivity();
      return this.getStatus();
    });
  }

  async recoverWithKeyAndResetPassword(
    recoveryKey: string,
    newPassword: string,
  ): Promise<VaultStatusPayload> {
    return this.withLifecycleLock(async () => {
      await this.syncStateFromDb();
      const header = await this.readHeader();
      const { keys, recoveredMasterCopy } = await unwrapVaultWithRecoveryKey(header, recoveryKey);
      try {
        const updatedHeader = await rewrapMasterWithNewPassword(
          header,
          recoveredMasterCopy,
          newPassword,
        );
        await this.db.schemaMeta.put({
          key: VAULT_META_HEADER,
          value: JSON.stringify(updatedHeader),
          updatedAt: Date.now(),
        });
        this.lockEpoch++;
        this.keys = keys;
        if (this.cachedState === 'migrating_encrypt') {
          await this.runEncryptMigrationLoop(keys);
        } else {
          this.cachedState = 'unlocked';
        }
        this.lastLockedReason = undefined;
        this.touchActivity();
        return this.getStatus();
      } finally {
        zeroFill(recoveredMasterCopy);
      }
    });
  }

  async changePassword(oldPassword: string, newPassword: string): Promise<VaultStatusPayload> {
    return this.withLifecycleLock(async () => {
      await this.syncStateFromDb();
      const header = await this.readHeader();
      const { updatedHeader, keys } = await rewrapVaultPassword(header, oldPassword, newPassword);
      await this.db.schemaMeta.put({
        key: VAULT_META_HEADER,
        value: JSON.stringify(updatedHeader),
        updatedAt: Date.now(),
      });
      this.lockEpoch++;
      this.keys = keys;
      this.cachedState = 'unlocked';
      this.touchActivity();
      return this.getStatus();
    });
  }

  // ---- Per-table deterministic record codecs (no-op when unconfigured) ----

  async blindTerm(term: string): Promise<string> {
    const keys = this.requireUnlockedKeys();
    if (!keys) return term;
    return hmacBlindToken(keys.idxKey, term);
  }

  async encodeDocument(doc: DocumentRecord): Promise<DocumentRecord> {
    const keys = this.requireUnlockedKeys();
    if (!keys) return doc;
    const payload: SecretDocFields = {
      url: doc.url,
      canonicalUrl: doc.canonicalUrl,
      domain: doc.domain,
      title: doc.title,
      description: doc.description,
      text: doc.text,
      language: doc.language,
      category: doc.category,
      contentHash: doc.contentHash,
      firstVisitedAt: doc.firstVisitedAt,
      lastVisitedAt: doc.lastVisitedAt,
      visitCount: doc.visitCount,
      wordCount: doc.wordCount,
      charCount: doc.charCount,
      originalCharCount: doc.originalCharCount,
      isTruncated: doc.isTruncated,
      source: doc.source,
      pdfMeta: doc.pdfMeta,
      updatedAt: doc.updatedAt,
    };
    const enc = await encryptJsonPayload(
      keys.encKey,
      payload,
      buildRecordAad(6, 'documents', doc.id),
    );
    return {
      id: doc.id,
      url: '',
      domain: '',
      title: '',
      description: '',
      text: '',
      category: 'general',
      contentHash: '',
      firstVisitedAt: 0,
      lastVisitedAt: 0,
      visitCount: 0,
      wordCount: 0,
      charCount: 0,
      originalCharCount: 0,
      isTruncated: false,
      source: 'captured',
      indexingStatus: doc.indexingStatus,
      chunkCount: doc.chunkCount,
      embeddedChunkCount: doc.embeddedChunkCount,
      updatedAt: 0,
      enc,
    };
  }

  async decodeDocument(row: DocumentRecord): Promise<DocumentRecord> {
    const keys = this.requireUnlockedKeys();
    if (!keys || !row.enc) return row;
    const payload = await decryptJsonPayload<SecretDocFields>(
      keys.encKey,
      row.enc,
      buildRecordAad(6, 'documents', row.id),
    );
    return {
      id: row.id,
      ...payload,
      indexingStatus: row.indexingStatus,
      chunkCount: row.chunkCount,
      embeddedChunkCount: row.embeddedChunkCount,
    };
  }

  async decodeDocuments(rows: DocumentRecord[]): Promise<DocumentRecord[]> {
    this.assertReadable();
    if (!this.keys) return rows;
    return Promise.all(rows.map((r) => this.decodeDocument(r)));
  }

  async encodeVisit(v: VisitRecord): Promise<VisitRecord> {
    const keys = this.requireUnlockedKeys();
    if (!keys) return v;
    const enc = await encryptJsonPayload(
      keys.encKey,
      {
        url: v.url,
        domain: v.domain,
        visitedAt: v.visitedAt,
        referrerDomain: v.referrerDomain,
        source: v.source,
      },
      buildRecordAad(6, 'visits', v.documentId),
    );
    return {
      ...(v.id !== undefined ? { id: v.id } : {}),
      documentId: v.documentId,
      url: '',
      domain: '',
      visitedAt: 0,
      source: 'captured',
      enc,
    };
  }

  async decodeVisit(row: VisitRecord): Promise<VisitRecord> {
    const keys = this.requireUnlockedKeys();
    if (!keys || !row.enc) return row;
    const sec = await decryptJsonPayload<Pick<VisitRecord, 'url' | 'domain' | 'visitedAt' | 'referrerDomain' | 'source'>>(
      keys.encKey,
      row.enc,
      buildRecordAad(6, 'visits', row.documentId),
    );
    return {
      id: row.id,
      documentId: row.documentId,
      ...sec,
    };
  }

  async encodeChunk(c: ChunkRecord): Promise<ChunkRecord> {
    const keys = this.requireUnlockedKeys();
    if (!keys) return c;
    const enc = await encryptJsonPayload(
      keys.encKey,
      {
        chunkIndex: c.chunkIndex,
        text: c.text,
        tokenCount: c.tokenCount,
        charStart: c.charStart,
        charEnd: c.charEnd,
        heading: c.heading,
        pageNumber: c.pageNumber,
      },
      buildRecordAad(6, 'chunks', c.id),
    );
    return {
      id: c.id,
      documentId: c.documentId,
      chunkIndex: c.chunkIndex,
      text: '',
      tokenCount: 0,
      charStart: 0,
      charEnd: 0,
      enc,
    };
  }

  async decodeChunk(row: ChunkRecord): Promise<ChunkRecord> {
    const keys = this.requireUnlockedKeys();
    if (!keys || !row.enc) return row;
    const sec = await decryptJsonPayload<
      Pick<ChunkRecord, 'chunkIndex' | 'text' | 'tokenCount' | 'charStart' | 'charEnd' | 'heading' | 'pageNumber'>
    >(keys.encKey, row.enc, buildRecordAad(6, 'chunks', row.id));
    return {
      id: row.id,
      documentId: row.documentId,
      ...sec,
    };
  }

  async encodeEmbedding(emb: EmbeddingRecord): Promise<EmbeddingRecord> {
    const keys = this.requireUnlockedKeys();
    if (!keys) return emb;
    const secret: SecretEmbeddingFields = {
      model: emb.model,
      dimensions: emb.dimensions,
      vectorFormat: emb.vectorFormat,
      qScale: emb.qScale,
      vectorB64: toBase64(new Uint8Array(emb.vector)),
      createdAt: emb.createdAt,
    };
    const enc = await encryptJsonPayload(
      keys.encKey,
      secret,
      buildRecordAad(6, 'embeddings', emb.chunkId),
    );
    return {
      chunkId: emb.chunkId,
      documentId: emb.documentId,
      model: 'vault',
      dimensions: 0,
      vector: new ArrayBuffer(0),
      createdAt: 0,
      enc,
    };
  }

  async decodeEmbedding(row: EmbeddingRecord): Promise<EmbeddingRecord> {
    const keys = this.requireUnlockedKeys();
    if (!keys || !row.enc) return row;
    const sec = await decryptJsonPayload<SecretEmbeddingFields>(
      keys.encKey,
      row.enc,
      buildRecordAad(6, 'embeddings', row.chunkId),
    );
    const bytes = fromBase64(sec.vectorB64);
    const ab = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(ab).set(bytes);
    return {
      chunkId: row.chunkId,
      documentId: row.documentId,
      model: sec.model,
      dimensions: sec.dimensions,
      vectorFormat: sec.vectorFormat,
      qScale: sec.qScale,
      vector: ab,
      createdAt: sec.createdAt,
    };
  }

  async encodeKeywordEntry(entry: KeywordIndexEntry): Promise<KeywordIndexEntry> {
    const keys = this.requireUnlockedKeys();
    if (!keys) return entry;
    const blindedTerm = await hmacBlindToken(keys.idxKey, entry.term);
    const enc = await encryptJsonPayload(
      keys.encKey,
      { tf: entry.tf, titleTf: entry.titleTf, docLength: entry.docLength },
      buildRecordAad(6, 'keywordIndex', `${blindedTerm}:${entry.documentId}`),
    );
    return {
      term: blindedTerm,
      documentId: entry.documentId,
      tf: 0,
      titleTf: 0,
      docLength: 0,
      enc,
    };
  }

  async decodeKeywordEntry(row: KeywordIndexEntry): Promise<KeywordIndexEntry> {
    const keys = this.requireUnlockedKeys();
    if (!keys || !row.enc) return row;
    const sec = await decryptJsonPayload<{ tf: number; titleTf: number; docLength: number }>(
      keys.encKey,
      row.enc,
      buildRecordAad(6, 'keywordIndex', `${row.term}:${row.documentId}`),
    );
    return {
      term: row.term,
      documentId: row.documentId,
      ...sec,
    };
  }

  async encodeCollection(col: CollectionRecord): Promise<CollectionRecord> {
    const keys = this.requireUnlockedKeys();
    if (!keys) return col;
    const enc = await encryptJsonPayload(
      keys.encKey,
      {
        name: col.name,
        kind: col.kind,
        keywords: col.keywords,
        centroidB64: col.centroidVector ? toBase64(new Uint8Array(col.centroidVector)) : undefined,
        centroidModel: col.centroidModel,
        documentCount: col.documentCount,
        createdAt: col.createdAt,
        updatedAt: col.updatedAt,
      },
      buildRecordAad(6, 'collections', col.id),
    );
    return {
      id: col.id,
      name: '',
      kind: col.kind,
      keywords: [],
      documentCount: col.documentCount,
      createdAt: 0,
      updatedAt: 0,
      enc,
    };
  }

  async decodeCollection(row: CollectionRecord): Promise<CollectionRecord> {
    const keys = this.requireUnlockedKeys();
    if (!keys || !row.enc) return row;
    const sec = await decryptJsonPayload<{
      name: string;
      kind: 'manual' | 'auto';
      keywords: string[];
      centroidB64?: string;
      centroidModel?: string;
      documentCount: number;
      createdAt: number;
      updatedAt: number;
    }>(keys.encKey, row.enc, buildRecordAad(6, 'collections', row.id));
    let centroidVector: ArrayBuffer | undefined;
    if (sec.centroidB64) {
      const b = fromBase64(sec.centroidB64);
      centroidVector = new ArrayBuffer(b.byteLength);
      new Uint8Array(centroidVector).set(b);
    }
    return {
      id: row.id,
      name: sec.name,
      kind: sec.kind,
      keywords: sec.keywords,
      centroidVector,
      centroidModel: sec.centroidModel,
      documentCount: sec.documentCount,
      createdAt: sec.createdAt,
      updatedAt: sec.updatedAt,
    };
  }

  async encodeGraphEdge(edge: GraphEdgeRecord): Promise<GraphEdgeRecord> {
    const keys = this.requireUnlockedKeys();
    if (!keys) return edge;
    const enc = await encryptJsonPayload(
      keys.encKey,
      {
        weight: edge.weight,
        reasons: edge.reasons,
        sharedEntities: edge.sharedEntities,
        similarity: edge.similarity,
        modelId: edge.modelId,
        updatedAt: edge.updatedAt,
      },
      buildRecordAad(6, 'graphEdges', edge.id),
    );
    return {
      id: edge.id,
      sourceDocId: edge.sourceDocId,
      targetDocId: edge.targetDocId,
      weight: 0,
      reasons: [],
      sharedEntities: [],
      updatedAt: 0,
      enc,
    };
  }

  async decodeGraphEdge(row: GraphEdgeRecord): Promise<GraphEdgeRecord> {
    const keys = this.requireUnlockedKeys();
    if (!keys || !row.enc) return row;
    const sec = await decryptJsonPayload<
      Pick<GraphEdgeRecord, 'weight' | 'reasons' | 'sharedEntities' | 'similarity' | 'modelId' | 'updatedAt'>
    >(keys.encKey, row.enc, buildRecordAad(6, 'graphEdges', row.id));
    return {
      id: row.id,
      sourceDocId: row.sourceDocId,
      targetDocId: row.targetDocId,
      ...sec,
    };
  }

  async encodeDocumentVersion(ver: DocumentVersionRecord): Promise<DocumentVersionRecord> {
    const keys = this.requireUnlockedKeys();
    if (!keys) return ver;
    const enc = await encryptJsonPayload(
      keys.encKey,
      {
        title: ver.title,
        description: ver.description,
        text: ver.text,
        contentHash: ver.contentHash,
        charCount: ver.charCount,
        capturedAt: ver.capturedAt,
      },
      buildRecordAad(6, 'documentVersions', ver.id),
    );
    return {
      id: ver.id,
      documentId: ver.documentId,
      title: '',
      description: '',
      text: '',
      contentHash: '',
      charCount: 0,
      capturedAt: 0,
      enc,
    };
  }

  async decodeDocumentVersion(row: DocumentVersionRecord): Promise<DocumentVersionRecord> {
    const keys = this.requireUnlockedKeys();
    if (!keys || !row.enc) return row;
    const sec = await decryptJsonPayload<
      Pick<DocumentVersionRecord, 'title' | 'description' | 'text' | 'contentHash' | 'charCount' | 'capturedAt'>
    >(keys.encKey, row.enc, buildRecordAad(6, 'documentVersions', row.id));
    return {
      id: row.id,
      documentId: row.documentId,
      ...sec,
    };
  }

  async encodeBlockedDomain(rec: BlockedDomainRecord): Promise<BlockedDomainRecord> {
    const keys = this.requireUnlockedKeys();
    if (!keys) return rec;
    const pk = rec.domain.startsWith('enc_')
      ? rec.domain
      : `enc_${(await hmacBlindToken(keys.idxKey, rec.domain)).slice(0, 24)}`;
    const enc = await encryptJsonPayload(
      keys.encKey,
      { domain: rec.domain.replace(/^enc_/, ''), reason: rec.reason, addedAt: rec.addedAt },
      buildRecordAad(6, 'blockedDomains', pk),
    );
    return {
      domain: pk,
      reason: 'user',
      addedAt: 0,
      enc,
    };
  }

  async decodeBlockedDomain(row: BlockedDomainRecord): Promise<BlockedDomainRecord> {
    const keys = this.requireUnlockedKeys();
    if (!keys || !row.enc) return row;
    return decryptJsonPayload<BlockedDomainRecord>(
      keys.encKey,
      row.enc,
      buildRecordAad(6, 'blockedDomains', row.domain),
    );
  }

  async encodeConversation(conv: ConversationRecord): Promise<ConversationRecord> {
    const keys = this.requireUnlockedKeys();
    if (!keys) return conv;
    const enc = await encryptJsonPayload(
      keys.encKey,
      { title: conv.title, createdAt: conv.createdAt, updatedAt: conv.updatedAt },
      buildRecordAad(6, 'conversations', conv.id),
    );
    return { id: conv.id, title: '', createdAt: 0, updatedAt: 0, enc };
  }

  async decodeConversation(row: ConversationRecord): Promise<ConversationRecord> {
    const keys = this.requireUnlockedKeys();
    if (!keys || !row.enc) return row;
    const sec = await decryptJsonPayload<Pick<ConversationRecord, 'title' | 'createdAt' | 'updatedAt'>>(
      keys.encKey,
      row.enc,
      buildRecordAad(6, 'conversations', row.id),
    );
    return { id: row.id, ...sec };
  }

  async encodeChatMessage(msg: ChatMessageRecord): Promise<ChatMessageRecord> {
    const keys = this.requireUnlockedKeys();
    if (!keys) return msg;
    const enc = await encryptJsonPayload(
      keys.encKey,
      {
        content: msg.content,
        mode: msg.mode,
        citations: msg.citations,
        insufficientEvidence: msg.insufficientEvidence,
        createdAt: msg.createdAt,
      },
      buildRecordAad(6, 'messages', msg.id),
    );
    return {
      id: msg.id,
      conversationId: msg.conversationId,
      role: msg.role,
      content: '',
      mode: 'local_extractive',
      citations: [],
      createdAt: 0,
      enc,
    };
  }

  async decodeChatMessage(row: ChatMessageRecord): Promise<ChatMessageRecord> {
    const keys = this.requireUnlockedKeys();
    if (!keys || !row.enc) return row;
    const sec = await decryptJsonPayload<
      Pick<ChatMessageRecord, 'content' | 'mode' | 'citations' | 'insufficientEvidence' | 'createdAt'>
    >(keys.encKey, row.enc, buildRecordAad(6, 'messages', row.id));
    return {
      id: row.id,
      conversationId: row.conversationId,
      role: row.role,
      ...sec,
    };
  }

  async encodeCollectionItem(item: CollectionItemRecord): Promise<CollectionItemRecord> {
    const keys = this.requireUnlockedKeys();
    if (!keys) return item;
    const enc = await encryptJsonPayload(
      keys.encKey,
      {
        assignmentSource: item.assignmentSource,
        score: item.score,
        addedAt: item.addedAt,
      },
      buildRecordAad(6, 'collectionItems', `${item.collectionId}:${item.documentId}`),
    );
    return {
      collectionId: item.collectionId,
      documentId: item.documentId,
      assignmentSource: 'manual',
      addedAt: 0,
      enc,
    };
  }

  async decodeCollectionItem(row: CollectionItemRecord): Promise<CollectionItemRecord> {
    const keys = this.requireUnlockedKeys();
    if (!keys || !row.enc) return row;
    const sec = await decryptJsonPayload<Pick<CollectionItemRecord, 'assignmentSource' | 'score' | 'addedAt'>>(
      keys.encKey,
      row.enc,
      buildRecordAad(6, 'collectionItems', `${row.collectionId}:${row.documentId}`),
    );
    return {
      collectionId: row.collectionId,
      documentId: row.documentId,
      ...sec,
    };
  }

  async encodeSettingsSensitive(s: RewindSettings): Promise<RewindSettings> {
    const keys = this.requireUnlockedKeys();
    if (!keys) return s;
    const enc = await encryptJsonPayload(
      keys.encKey,
      {
        perSiteDisabledDomains: s.perSiteDisabledDomains,
        geminiApiKey: s.geminiApiKey,
      },
      buildRecordAad(6, 'settings', 'singleton'),
    );
    return {
      ...s,
      perSiteDisabledDomains: [],
      geminiApiKey: undefined,
      enc,
    };
  }

  async decodeSettingsSensitive(row: RewindSettings): Promise<RewindSettings> {
    if (!row.enc) return row;
    if (!this.keys || this.cachedState !== 'unlocked') {
      // Return safe non-sensitive UI settings even while locked so theme/onboarding/autoLock render cleanly
      return {
        ...row,
        perSiteDisabledDomains: [],
        geminiApiKey: undefined,
      };
    }
    const sec = await decryptJsonPayload<{
      perSiteDisabledDomains: string[];
      geminiApiKey?: string;
    }>(this.keys.encKey, row.enc, buildRecordAad(6, 'settings', 'singleton'));
    return {
      ...row,
      perSiteDisabledDomains: sec.perSiteDisabledDomains ?? [],
      geminiApiKey: sec.geminiApiKey,
    };
  }

  // ---- Resumable Crash-Safe v5/v6 Migration & Disablement ----

  async enableVaultWithMigration(
    password: string,
    options: {
      iterations?: number;
      includeRecoveryKey?: boolean;
      maxBatchesBeforeAbortForTest?: number;
    } = {},
  ): Promise<{ status: VaultStatusPayload; recoveryKey?: string }> {
    return this.withLifecycleLock(async () => {
      await this.syncStateFromDb();
      if (this.cachedState !== 'unconfigured') {
        throw new Error(`Vault cannot be enabled from state "${this.cachedState}".`);
      }

      // Check browser storage quota headroom before staging encryption (~20% temporary overhead margin)
      if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
        try {
          const est = await navigator.storage.estimate();
          if (
            typeof est.quota === 'number' &&
            typeof est.usage === 'number' &&
            est.quota > 0 &&
            est.quota - est.usage < 2 * 1024 * 1024
          ) {
            throw new Error('Insufficient browser storage quota remaining to safely migrate vault.');
          }
        } catch (err) {
          if (err instanceof Error && err.message.includes('Insufficient')) throw err;
        }
      }

      const { header, keys, recoveryKeyFormatted } = await createVaultHeader(password, {
        iterations: options.iterations,
        includeRecoveryKey: options.includeRecoveryKey,
      });

      const totalDocs = await this.db.documents.count();
      const now = Date.now();
      await this.db.transaction('rw', [this.db.schemaMeta], async () => {
        await this.db.schemaMeta.bulkPut([
          { key: VAULT_META_HEADER, value: JSON.stringify(header), updatedAt: now },
          { key: VAULT_META_STATE, value: 'migrating_encrypt', updatedAt: now },
          {
            key: VAULT_META_JOURNAL,
            value: JSON.stringify({
              target: 'encrypt',
              stage: 'starting',
              done: 0,
              total: totalDocs,
              startedAt: now,
            } satisfies MigrationJournal),
            updatedAt: now,
          },
        ]);
      });

      this.lockEpoch++;
      this.cachedState = 'migrating_encrypt';
      this.hasRecoveryKey = Boolean(recoveryKeyFormatted);
      this.keys = keys;
      await this.runEncryptMigrationLoop(keys, options.maxBatchesBeforeAbortForTest);

      return {
        status: this.getStatus(),
        recoveryKey: recoveryKeyFormatted,
      };
    });
  }

  async resumeEncryptMigration(password: string): Promise<VaultStatusPayload> {
    return this.withLifecycleLock(() => this.resumeEncryptMigrationInternal(password));
  }

  private async resumeEncryptMigrationInternal(password: string): Promise<VaultStatusPayload> {
    await this.syncStateFromDb();
    const header = await this.readHeader();
    const { keys } = await unwrapVaultWithPassword(header, password);
    this.lockEpoch++;
    this.keys = keys;
    await this.runEncryptMigrationLoop(keys);
    return this.getStatus();
  }

  private async runEncryptMigrationLoop(
    keys: DerivedVaultKeys,
    maxBatchesForTest?: number,
  ): Promise<void> {
    const prevState = this.cachedState;
    const prevKeys = this.keys;
    this.keys = keys;
    this.cachedState = 'migrating_encrypt';
    this.migrationInFlight = true;

    const BATCH = maxBatchesForTest ? 2 : 400;
    let batchesExecuted = 0;

    const updateJournal = async (stage: string, done: number, total: number) => {
      this.migrationProgress = { done, total, stage };
      await this.db.schemaMeta.put({
        key: VAULT_META_JOURNAL,
        value: JSON.stringify({
          target: 'encrypt',
          stage,
          done,
          total,
          startedAt: Date.now(),
        } satisfies MigrationJournal),
        updatedAt: Date.now(),
      });
    };

    try {
      const totalDocs = await this.db.documents.count();

      // 1. Documents (O(N) keyset pass; verify round-trip decrypt before committing plaintext wipe)
      const plainDocIds = await this.db.documents.filter((d) => !d.enc).primaryKeys();
      for (let i = 0; i < plainDocIds.length; i += BATCH) {
        if (!this.keys) {
          throw new VaultLockedError('Vault was locked during migration.');
        }
        if (maxBatchesForTest !== undefined && batchesExecuted >= maxBatchesForTest) {
          this.cachedState = 'migrating_encrypt';
          this.keys = null;
          return;
        }
        const chunkIds = plainDocIds.slice(i, i + BATCH);
        const rows = (await this.db.documents.bulkGet(chunkIds)).filter(Boolean) as DocumentRecord[];
        if (rows.length === 0) continue;

        const encoded = await Promise.all(rows.map((r) => this.encodeDocument(r)));
        for (let j = 0; j < encoded.length; j++) {
          const check = await this.decodeDocument(encoded[j]!);
          if (check.url !== rows[j]!.url || check.title !== rows[j]!.title) {
            throw new Error('Vault encryption verification failed for documents batch.');
          }
        }
        await this.db.documents.bulkPut(encoded);
        batchesExecuted++;
        const doneDocs = Math.min(totalDocs, totalDocs - plainDocIds.length + i + rows.length);
        await updateJournal('documents', doneDocs, totalDocs);
      }

      // Linear O(N) migration helper over primaryKeys() so already-encrypted rows are never re-scanned
      const migrateLinear = async <T, PK>(
        table: {
          filter: (fn: (r: T) => boolean) => { primaryKeys: () => Promise<PK[]> };
          bulkGet: (keys: PK[]) => Promise<Array<T | undefined>>;
          bulkPut: (rows: T[]) => Promise<unknown>;
        },
        isPlain: (r: T) => boolean,
        encode: (r: T) => Promise<T>,
      ) => {
        const pks = await table.filter(isPlain).primaryKeys();
        for (let i = 0; i < pks.length; i += 400) {
          if (!this.keys) throw new VaultLockedError('Vault was locked during migration.');
          const rows = (await table.bulkGet(pks.slice(i, i + 400))).filter(Boolean) as T[];
          if (rows.length > 0) {
            await table.bulkPut(await Promise.all(rows.map(encode)));
          }
        }
      };

      // 2. Visits, Chunks, Embeddings
      await migrateLinear(this.db.visits, (v) => !v.enc, (r) => this.encodeVisit(r));
      await migrateLinear(this.db.chunks, (c) => !c.enc, (r) => this.encodeChunk(r));
      await migrateLinear(this.db.embeddings, (e) => !e.enc, (r) => this.encodeEmbedding(r));

      // 3. Keyword Index (replaces plaintext primary key [term+documentId] with blinded [hmac+documentId])
      const plainKwKeys = await this.db.keywordIndex.filter((k) => !k.enc).primaryKeys();
      for (let i = 0; i < plainKwKeys.length; i += 400) {
        const keySlice = plainKwKeys.slice(i, i + 400);
        const rows = (await this.db.keywordIndex.bulkGet(keySlice)).filter(
          Boolean,
        ) as KeywordIndexEntry[];
        if (rows.length === 0) continue;
        const encoded = await Promise.all(rows.map((r) => this.encodeKeywordEntry(r)));
        const oldKeys = rows.map((r) => [r.term, r.documentId] as [string, string]);
        await this.db.transaction('rw', [this.db.keywordIndex], async () => {
          await this.db.keywordIndex.bulkDelete(oldKeys);
          await this.db.keywordIndex.bulkPut(encoded);
        });
      }

      // 4. Collections, CollectionItems, GraphEdges, DocumentVersions, Conversations, Messages, BlockedDomains, Settings
      await migrateLinear(this.db.collections, (c) => !c.enc, (r) => this.encodeCollection(r));
      await migrateLinear(
        this.db.collectionItems,
        (ci) => !ci.enc,
        (r) => this.encodeCollectionItem(r),
      );
      await migrateLinear(this.db.graphEdges, (g) => !g.enc, (r) => this.encodeGraphEdge(r));
      await migrateLinear(
        this.db.documentVersions,
        (dv) => !dv.enc,
        (r) => this.encodeDocumentVersion(r),
      );
      await migrateLinear(this.db.conversations, (c) => !c.enc, (r) => this.encodeConversation(r));
      await migrateLinear(this.db.messages, (m) => !m.enc, (r) => this.encodeChatMessage(r));

      const plainBlockedKeys = await this.db.blockedDomains.filter((b) => !b.enc).primaryKeys();
      if (plainBlockedKeys.length > 0) {
        const rows = (await this.db.blockedDomains.bulkGet(plainBlockedKeys)).filter(
          Boolean,
        ) as BlockedDomainRecord[];
        const encoded = await Promise.all(rows.map((r) => this.encodeBlockedDomain(r)));
        const oldPks = rows.map((r) => r.domain);
        await this.db.transaction('rw', [this.db.blockedDomains], async () => {
          await this.db.blockedDomains.bulkDelete(oldPks);
          await this.db.blockedDomains.bulkPut(encoded);
        });
      }

      const settingsRow = await this.db.settings.get('singleton');
      if (settingsRow && !settingsRow.enc) {
        await this.db.settings.put(await this.encodeSettingsSensitive(settingsRow));
      }

      // Final leakage gate BEFORE marking migration complete
      const leaks = await this.inspectUnencryptedRecordsCount();
      if (leaks > 0) {
        throw new Error(`Migration verification detected ${leaks} unencrypted record(s).`);
      }

      await this.db.transaction('rw', [this.db.schemaMeta], async () => {
        await this.db.schemaMeta.put({
          key: VAULT_META_STATE,
          value: 'enabled',
          updatedAt: Date.now(),
        });
        await this.db.schemaMeta.delete(VAULT_META_JOURNAL);
      });

      this.cachedState = 'unlocked';
      this.migrationProgress = undefined;
      this.touchActivity();
    } catch (err) {
      this.cachedState = prevState === 'unconfigured' ? 'migrating_encrypt' : prevState;
      if (this.cachedState !== 'unlocked') {
        this.keys = null;
      } else if (!this.keys && prevKeys) {
        this.keys = prevKeys;
      }
      throw err;
    } finally {
      this.migrationInFlight = false;
    }
  }

  async resumeDecryptMigration(password: string): Promise<VaultStatusPayload> {
    return this.withLifecycleLock(() => this.resumeDecryptMigrationInternal(password));
  }

  private async resumeDecryptMigrationInternal(password: string): Promise<VaultStatusPayload> {
    await this.syncStateFromDb();
    const header = await this.readHeader();
    const { keys } = await unwrapVaultWithPassword(header, password);
    this.lockEpoch++;
    return this.runDecryptMigrationLoop(keys);
  }

  async disableVaultAndDecrypt(password: string): Promise<VaultStatusPayload> {
    return this.withLifecycleLock(async () => {
      await this.syncStateFromDb();
      if (this.cachedState === 'unconfigured') return this.getStatus();
      const header = await this.readHeader();
      const { keys } = await unwrapVaultWithPassword(header, password);
      this.lockEpoch++;
      await this.db.schemaMeta.put({
        key: VAULT_META_STATE,
        value: 'migrating_decrypt',
        updatedAt: Date.now(),
      });
      return this.runDecryptMigrationLoop(keys);
    });
  }

  private async runDecryptMigrationLoop(keys: DerivedVaultKeys): Promise<VaultStatusPayload> {
    this.keys = keys;
    this.cachedState = 'migrating_decrypt';
    this.migrationInFlight = true;

    try {
      const BATCH = 400;

      // 1. Documents (O(N) keyset pass) + rebuild plaintext keywordIndex cleanly from decrypted docs
      const encDocIds = await this.db.documents.filter((d) => Boolean(d.enc)).primaryKeys();
      for (let i = 0; i < encDocIds.length; i += BATCH) {
        if (!this.keys) {
          throw new VaultLockedError('Vault was locked during decryption.');
        }
        const slice = (await this.db.documents.bulkGet(encDocIds.slice(i, i + BATCH))).filter(
          Boolean,
        ) as DocumentRecord[];
        const plainDocs = await Promise.all(slice.map((r) => this.decodeDocument(r)));
      const newKwRows: KeywordIndexEntry[] = [];
      for (const doc of plainDocs) {
        const titleCounts = countTermFrequencies(tokenizeText(doc.title));
        const bodyCounts = countTermFrequencies(
          tokenizeText(`${doc.description}\n${doc.text}\n${doc.domain}`),
        );
        const totalLength = Math.max(
          1,
          Array.from(bodyCounts.values()).reduce((s, c) => s + c, 0) +
            Array.from(titleCounts.values()).reduce((s, c) => s + c, 0),
        );
        for (const term of new Set([...titleCounts.keys(), ...bodyCounts.keys()])) {
          newKwRows.push({
            term,
            documentId: doc.id,
            tf: bodyCounts.get(term) ?? 0,
            titleTf: titleCounts.get(term) ?? 0,
            docLength: totalLength,
          });
        }
      }
      await this.db.transaction('rw', [this.db.documents, this.db.keywordIndex], async () => {
        await this.db.documents.bulkPut(plainDocs);
        const batchDocIds = plainDocs.map((d) => d.id);
        if (batchDocIds.length > 0) {
          await this.db.keywordIndex.where('documentId').anyOf(batchDocIds).delete();
        }
        if (newKwRows.length > 0) await this.db.keywordIndex.bulkPut(newKwRows);
      });
    }

    // Remaining encrypted keywordIndex entries if any
    const leftKw = await this.db.keywordIndex.filter((k) => Boolean(k.enc)).primaryKeys();
    if (leftKw.length > 0) await this.db.keywordIndex.bulkDelete(leftKw);

    const decryptLinear = async <T, PK>(
      table: {
        filter: (fn: (r: T) => boolean) => { primaryKeys: () => Promise<PK[]> };
        bulkGet: (keys: PK[]) => Promise<Array<T | undefined>>;
        bulkPut: (rows: T[]) => Promise<unknown>;
      },
      isEnc: (r: T) => boolean,
      decode: (r: T) => Promise<T>,
    ) => {
      const pks = await table.filter(isEnc).primaryKeys();
      for (let i = 0; i < pks.length; i += 400) {
        if (!this.keys) throw new VaultLockedError('Vault was locked during decryption.');
        const rows = (await table.bulkGet(pks.slice(i, i + 400))).filter(Boolean) as T[];
        if (rows.length > 0) {
          await table.bulkPut(await Promise.all(rows.map(decode)));
        }
      }
    };

    await decryptLinear(this.db.visits, (r) => Boolean(r.enc), (r) => this.decodeVisit(r));
    await decryptLinear(this.db.chunks, (r) => Boolean(r.enc), (r) => this.decodeChunk(r));
    await decryptLinear(this.db.embeddings, (r) => Boolean(r.enc), (r) => this.decodeEmbedding(r));
    await decryptLinear(this.db.collections, (r) => Boolean(r.enc), (r) => this.decodeCollection(r));
    await decryptLinear(
      this.db.collectionItems,
      (r) => Boolean(r.enc),
      (r) => this.decodeCollectionItem(r),
    );
    await decryptLinear(this.db.graphEdges, (r) => Boolean(r.enc), (r) => this.decodeGraphEdge(r));
    await decryptLinear(
      this.db.documentVersions,
      (r) => Boolean(r.enc),
      (r) => this.decodeDocumentVersion(r),
    );
    await decryptLinear(
      this.db.conversations,
      (r) => Boolean(r.enc),
      (r) => this.decodeConversation(r),
    );
    await decryptLinear(this.db.messages, (r) => Boolean(r.enc), (r) => this.decodeChatMessage(r));

    const encBlockedPks = await this.db.blockedDomains.filter((r) => Boolean(r.enc)).primaryKeys();
    if (encBlockedPks.length > 0) {
      const rows = (await this.db.blockedDomains.bulkGet(encBlockedPks)).filter(
        Boolean,
      ) as BlockedDomainRecord[];
      const decoded = await Promise.all(rows.map((r) => this.decodeBlockedDomain(r)));
      const oldPks = rows.map((r) => r.domain);
      await this.db.transaction('rw', [this.db.blockedDomains], async () => {
        await this.db.blockedDomains.bulkDelete(oldPks);
        await this.db.blockedDomains.bulkPut(decoded);
      });
    }

    const sRow = await this.db.settings.get('singleton');
    if (sRow?.enc) {
      const decodedS = await this.decodeSettingsSensitive(sRow);
      delete decodedS.enc;
      await this.db.settings.put(decodedS);
    }

    await this.db.transaction('rw', [this.db.schemaMeta], async () => {
      await this.db.schemaMeta.delete(VAULT_META_STATE);
      await this.db.schemaMeta.delete(VAULT_META_HEADER);
      await this.db.schemaMeta.delete(VAULT_META_JOURNAL);
    });

    this.lockEpoch++;
    this.keys = null;
    this.cachedState = 'unconfigured';
    this.hasRecoveryKey = false;
    this.migrationProgress = undefined;
    return this.getStatus();
    } catch (err) {
      this.keys = null;
      this.cachedState = 'migrating_decrypt';
      throw err;
    } finally {
      this.migrationInFlight = false;
    }
  }

  async inspectUnencryptedRecordsCount(): Promise<number> {
    const settingsRow = await this.db.settings.get('singleton');
    const settingsLeaks =
      settingsRow &&
      (!settingsRow.enc ||
        Boolean(settingsRow.geminiApiKey) ||
        settingsRow.perSiteDisabledDomains.length > 0)
        ? 1
        : 0;
    const counts = await Promise.all([
      this.db.documents.filter((r) => !r.enc || r.text.length > 0 || r.url.length > 0).count(),
      this.db.visits.filter((r) => !r.enc || r.url.length > 0 || r.visitedAt > 0).count(),
      this.db.chunks.filter((r) => !r.enc || r.text.length > 0).count(),
      this.db.embeddings.filter((r) => !r.enc || r.vector.byteLength > 0).count(),
      this.db.keywordIndex.filter((r) => !r.enc || r.tf > 0 || r.docLength > 0).count(),
      this.db.collections.filter((r) => !r.enc || r.name.length > 0).count(),
      this.db.collectionItems.filter((r) => !r.enc).count(),
      this.db.graphEdges.filter((r) => !r.enc || r.reasons.length > 0).count(),
      this.db.documentVersions.filter((r) => !r.enc || r.text.length > 0).count(),
      this.db.blockedDomains.filter((r) => !r.enc || !r.domain.startsWith('enc_')).count(),
      this.db.conversations.filter((r) => !r.enc || r.title.length > 0).count(),
      this.db.messages.filter((r) => !r.enc || r.content.length > 0).count(),
    ]);
    return settingsLeaks + counts.reduce((s, c) => s + c, 0);
  }
}

export { encryptBytes, decryptBytes };
export type { EncryptedEnvelope };
