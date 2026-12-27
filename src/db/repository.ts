import { getEmbeddingModelSpec } from '@/ai/constants';
import { chunkDocumentText, chunkPdfPages } from '@/capture/chunker';
import { computeTextDiff, type TextVersionDiff } from '@/capture/version-diff';
import { computeContentHash, computeDocumentId } from '@/capture/hash';
import { classifyPageCategory } from '@/capture/categorizer';
import { domainMatchesRule, normalizeDomainRule } from '@/privacy/sensitive-rules';
import { quantizeFloat32ToInt8 } from '@/search/quantization';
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
  IndexingDiagnostics,
  IndexingJobRecord,
  KeywordIndexEntry,
  PageCategory,
  RewindSettings,
  StorageStats,
  VisitRecord,
} from '@/types/domain';
import { createPortableBackup } from './backup';
import { DEFAULT_SETTINGS, initializeDatabaseMetadata, type RewindDatabase } from './schema';
import { VaultLockedError, VaultManager } from './vault-manager';

export interface UpsertCapturedPageInput {
  normalizedUrl: string;
  canonicalUrl?: string;
  domain: string;
  title: string;
  description: string;
  text: string;
  language?: string;
  categoryHint?: PageCategory;
  originalCharCount: number;
  isTruncated: boolean;
  referrerDomain?: string;
  visitedAt?: number;
}

export interface UpsertPdfDocumentInput {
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
  visitedAt?: number;
}

export interface UpsertCapturedPageResult {
  documentId: string;
  deduplicatedContent: boolean;
  enqueuedJobId?: string;
  chunkCount: number;
}

function sanitizeDiagnosticError(raw?: string): string | undefined {
  if (!raw || !raw.trim()) return undefined;
  let cleaned = raw
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[redacted-url]')
    .replace(/[a-z0-9.-]+\.(com|org|net|io|dev|in|co|edu|gov|ai)(\/[^\s"'<>]*)?/gi, '[redacted-host]')
    .replace(/["'`][^"'`]{12,}["'`]/g, '"[redacted]"')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length > 140) {
    cleaned = `${cleaned.slice(0, 137)}...`;
  }
  return cleaned || undefined;
}

function buildKeywordEntries(
  documentId: string,
  title: string,
  text: string,
  domain: string,
): KeywordIndexEntry[] {
  const titleTokens = tokenizeText(`${title} ${domain}`);
  const bodyTokens = tokenizeText(text);
  const titleTf = countTermFrequencies(titleTokens);
  const bodyTf = countTermFrequencies(bodyTokens);
  const allTerms = new Set([...titleTf.keys(), ...bodyTf.keys()]);
  const docLength = Math.max(1, titleTokens.length + bodyTokens.length);

  const entries: KeywordIndexEntry[] = [];
  for (const term of allTerms) {
    entries.push({
      term,
      documentId,
      tf: (bodyTf.get(term) ?? 0) + (titleTf.get(term) ?? 0),
      titleTf: titleTf.get(term) ?? 0,
      docLength,
    });
  }
  return entries;
}

export class RewindRepository {
  public readonly vault: VaultManager;
  private readonly docWriteLocks = new Map<string, Promise<unknown>>();

  constructor(private readonly db: RewindDatabase, vault?: VaultManager) {
    this.vault = vault ?? new VaultManager(db);
  }

  private async withDocumentWriteLock<T>(documentId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.docWriteLocks.get(documentId) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(fn);
    this.docWriteLocks.set(documentId, run);
    try {
      return await run;
    } finally {
      if (this.docWriteLocks.get(documentId) === run) {
        this.docWriteLocks.delete(documentId);
      }
    }
  }

  async init(): Promise<void> {
    await initializeDatabaseMetadata(this.db);
    await this.vault.syncStateFromDb();
  }

  async getSettings(): Promise<RewindSettings> {
    await this.vault.ensureSynced();
    const existing = await this.db.settings.get('singleton');
    if (existing) {
      return this.vault.decodeSettingsSensitive(existing);
    }
    const created: RewindSettings = { ...DEFAULT_SETTINGS, updatedAt: Date.now() };
    await this.db.settings.put(created);
    return created;
  }

  async updateSettings(patch: Partial<Omit<RewindSettings, 'id'>>): Promise<RewindSettings> {
    await this.vault.ensureSynced();
    const patchKeys = Object.keys(patch).filter(
      (k) => (patch as Record<string, unknown>)[k] !== undefined,
    );
    // While vault is locked or migrating, only theme switching is permitted so locked callers
    // cannot alter auto-lock, retention limits, model config, privacy filters, or API keys.
    const nonThemeTouch = patchKeys.some((k) => k !== 'theme');
    if (nonThemeTouch) {
      this.vault.assertReadable();
    }
    const current = await this.getSettings();
    const sanitizedPatch = { ...patch };
    // Incognito recording remains disabled per privacy policy
    if ('incognitoRecordingEnabled' in sanitizedPatch) {
      sanitizedPatch.incognitoRecordingEnabled = false;
    }
    const next: RewindSettings = {
      ...current,
      ...sanitizedPatch,
      id: 'singleton',
      updatedAt: Date.now(),
    };
    const stored = this.vault.isUnlocked()
      ? await this.vault.encodeSettingsSensitive(next)
      : next;
    await this.db.settings.put(stored);
    await this.vault.syncStateFromDb();
    return next;
  }

  async getBlockedDomains(): Promise<BlockedDomainRecord[]> {
    await this.vault.ensureSynced();
    this.vault.assertReadable();
    const rows = await this.db.blockedDomains.toArray();
    const decoded = await Promise.all(rows.map((r) => this.vault.decodeBlockedDomain(r)));
    decoded.sort((a, b) => b.addedAt - a.addedAt);
    return decoded;
  }

  async addBlockedDomain(rawDomain: string, reason: 'user' | 'default_sensitive' = 'user'): Promise<BlockedDomainRecord | null> {
    await this.vault.ensureSynced();
    this.vault.assertReadable();
    const domain = normalizeDomainRule(rawDomain);
    if (!domain) return null;
    const record: BlockedDomainRecord = { domain, reason, addedAt: Date.now() };
    const stored = await this.vault.encodeBlockedDomain(record);
    await this.db.blockedDomains.put(stored);
    return record;
  }

  async removeBlockedDomain(rawDomain: string): Promise<void> {
    await this.vault.ensureSynced();
    this.vault.assertReadable();
    const domain = normalizeDomainRule(rawDomain);
    if (!domain) return;
    if (this.vault.isConfigured()) {
      const blinded = await this.vault.blindTerm(domain);
      await this.db.blockedDomains.delete(`enc_${blinded.slice(0, 24)}`);
    }
    await this.db.blockedDomains.delete(domain);
  }

  async upsertCapturedPage(input: UpsertCapturedPageInput): Promise<UpsertCapturedPageResult> {
    await this.vault.ensureSynced();
    this.vault.assertReadable();
    const documentId = await computeDocumentId(input.normalizedUrl);
    return this.withDocumentWriteLock(documentId, () =>
      this.upsertCapturedPageUnlocked(documentId, input),
    );
  }

  private async upsertCapturedPageUnlocked(
    documentId: string,
    input: UpsertCapturedPageInput,
  ): Promise<UpsertCapturedPageResult> {
    this.vault.assertReadable();
    const now = input.visitedAt ?? Date.now();
    const contentHash = await computeContentHash(input.title, input.text);
    const category =
      input.categoryHint ??
      classifyPageCategory({
        url: input.normalizedUrl,
        domain: input.domain,
        title: input.title,
        description: input.description,
        text: input.text,
      });

    const [existingRaw, settingsRow, existingVersionsRaw] = await Promise.all([
      this.db.documents.get(documentId),
      this.getSettings(),
      this.db.documentVersions.where('documentId').equals(documentId).toArray(),
    ]);
    const existing = existingRaw ? await this.vault.decodeDocument(existingRaw) : undefined;
    const maxVersions = Math.max(0, Math.min(20, settingsRow.maxVersionsPerDoc ?? 5));

    const visitPlain: VisitRecord = {
      documentId,
      url: input.normalizedUrl,
      domain: input.domain,
      visitedAt: now,
      referrerDomain: input.referrerDomain,
      source: 'captured',
    };
    const visitStored = await this.vault.encodeVisit(visitPlain);

    if (
      existing &&
      existing.source === 'captured' &&
      existing.contentHash === contentHash &&
      existing.chunkCount > 0
    ) {
      const updatedDocStored = await this.vault.encodeDocument({
        ...existing,
        lastVisitedAt: Math.max(existing.lastVisitedAt, now),
        visitCount: existing.visitCount + 1,
        updatedAt: now,
      });
      await this.db.transaction('rw', [this.db.documents, this.db.visits], async () => {
        await this.db.visits.add(visitStored);
        await this.db.documents.put(updatedDocStored);
      });
      return {
        documentId,
        deduplicatedContent: true,
        chunkCount: existing.chunkCount,
      };
    }

    let snapshotStored: DocumentVersionRecord | undefined;
    let excessVersionIds: string[] = [];
    if (
      existing &&
      existing.source === 'captured' &&
      existing.contentHash !== contentHash &&
      existing.text.trim().length > 0 &&
      maxVersions > 0
    ) {
      const snapshotPlain: DocumentVersionRecord = {
        id: `ver_${documentId}_${existing.lastVisitedAt}_${existing.contentHash.slice(0, 8)}`,
        documentId,
        title: existing.title,
        description: existing.description,
        text: existing.text,
        contentHash: existing.contentHash,
        charCount: existing.charCount,
        capturedAt: existing.lastVisitedAt,
      };
      snapshotStored = await this.vault.encodeDocumentVersion(snapshotPlain);
      const decodedVersions = await Promise.all(
        existingVersionsRaw.map((v) => this.vault.decodeDocumentVersion(v)),
      );
      decodedVersions.push(snapshotPlain);
      decodedVersions.sort((a, b) => a.capturedAt - b.capturedAt);
      if (decodedVersions.length > maxVersions) {
        excessVersionIds = decodedVersions
          .slice(0, decodedVersions.length - maxVersions)
          .map((v) => v.id);
      }
    }

    const rawChunks = chunkDocumentText(input.title, input.text, {
      targetTokens: 256,
      overlapTokens: 32,
    });

    const chunkRecordsPlain: ChunkRecord[] = rawChunks.map((c) => ({
      id: `${documentId}#${c.chunkIndex}`,
      documentId,
      chunkIndex: c.chunkIndex,
      text: c.text,
      tokenCount: c.tokenCount,
      charStart: c.charStart,
      charEnd: c.charEnd,
      heading: c.heading,
    }));

    const keywordEntriesPlain = buildKeywordEntries(
      documentId,
      input.title,
      `${input.description}\n${input.text}`,
      input.domain,
    );

    const wordCount = input.text.trim() ? input.text.trim().split(/\s+/).length : 0;

    const docRecordPlain: DocumentRecord = {
      id: documentId,
      url: input.normalizedUrl,
      canonicalUrl: input.canonicalUrl,
      domain: input.domain,
      title: input.title,
      description: input.description,
      text: input.text,
      language: input.language,
      category,
      contentHash,
      firstVisitedAt: existing ? Math.min(existing.firstVisitedAt, now) : now,
      lastVisitedAt: existing ? Math.max(existing.lastVisitedAt, now) : now,
      visitCount: existing ? existing.visitCount + 1 : 1,
      wordCount,
      charCount: input.text.length,
      originalCharCount: input.originalCharCount,
      isTruncated: input.isTruncated,
      source: 'captured',
      indexingStatus: chunkRecordsPlain.length > 0 ? 'keyword_indexed' : 'fully_indexed',
      chunkCount: chunkRecordsPlain.length,
      embeddedChunkCount: 0,
      updatedAt: now,
    };

    const [docStored, chunksStored, keywordEntriesStored] = await Promise.all([
      this.vault.encodeDocument(docRecordPlain),
      Promise.all(chunkRecordsPlain.map((c) => this.vault.encodeChunk(c))),
      Promise.all(keywordEntriesPlain.map((k) => this.vault.encodeKeywordEntry(k))),
    ]);

    return this.db.transaction(
      'rw',
      [
        this.db.documents,
        this.db.visits,
        this.db.chunks,
        this.db.embeddings,
        this.db.keywordIndex,
        this.db.indexingJobs,
        this.db.documentVersions,
      ],
      async () => {
        await this.db.visits.add(visitStored);
        if (snapshotStored) {
          await this.db.documentVersions.put(snapshotStored);
          if (excessVersionIds.length > 0) {
            await this.db.documentVersions.bulkDelete(excessVersionIds);
          }
        }

        await this.db.chunks.where('documentId').equals(documentId).delete();
        await this.db.embeddings.where('documentId').equals(documentId).delete();
        await this.db.keywordIndex.where('documentId').equals(documentId).delete();
        await this.db.indexingJobs
          .where('documentId')
          .equals(documentId)
          .and((job) => job.status === 'queued' || job.status === 'processing')
          .modify({ status: 'cancelled', updatedAt: now });

        await this.db.documents.put(docStored);
        if (chunksStored.length > 0) {
          await this.db.chunks.bulkPut(chunksStored);
        }
        if (keywordEntriesStored.length > 0) {
          await this.db.keywordIndex.bulkPut(keywordEntriesStored);
        }

        let enqueuedJobId: string | undefined;
        if (chunksStored.length > 0) {
          enqueuedJobId = `job_${documentId}_${contentHash.slice(0, 8)}`;
          const job: IndexingJobRecord = {
            id: enqueuedJobId,
            documentId,
            type: 'index_document',
            status: 'queued',
            attempts: 0,
            maxAttempts: 4,
            nextRunAt: now,
            createdAt: now,
            updatedAt: now,
          };
          await this.db.indexingJobs.put(job);
        }

        return {
          documentId,
          deduplicatedContent: false,
          enqueuedJobId,
          chunkCount: chunksStored.length,
        };
      },
    );
  }

  /**
   * Stores an extracted local or public HTTP/HTTPS PDF document with page-numbered chunks,
   * keyword index entries, and an asynchronous embedding job.
   */
  async upsertPdfDocument(input: UpsertPdfDocumentInput): Promise<UpsertCapturedPageResult> {
    await this.vault.ensureSynced();
    this.vault.assertReadable();
    const now = input.visitedAt ?? Date.now();
    const fullText = input.pages.map((p) => `[Page ${p.pageNumber}]\n${p.text}`).join('\n\n');
    const contentHash = await computeContentHash(input.title, fullText);
    const effectiveUrl =
      input.sourceType === 'pdf_file'
        ? `local-pdf://${contentHash.slice(0, 16)}/${encodeURIComponent(input.fileName)}`
        : input.normalizedUrl;
    const documentId = await computeDocumentId(effectiveUrl);

    const existingRaw = await this.db.documents.get(documentId);
    const existing = existingRaw ? await this.vault.decodeDocument(existingRaw) : undefined;
    const visitStored = await this.vault.encodeVisit({
      documentId,
      url: effectiveUrl,
      domain: input.domain,
      visitedAt: now,
      source: input.sourceType,
    });

    if (existing && existing.contentHash === contentHash && existing.chunkCount > 0) {
      const updatedDocStored = await this.vault.encodeDocument({
        ...existing,
        lastVisitedAt: Math.max(existing.lastVisitedAt, now),
        visitCount: existing.visitCount + 1,
        updatedAt: now,
      });
      await this.db.transaction('rw', [this.db.documents, this.db.visits], async () => {
        await this.db.visits.add(visitStored);
        await this.db.documents.put(updatedDocStored);
      });
      return {
        documentId,
        deduplicatedContent: true,
        chunkCount: existing.chunkCount,
      };
    }

    const rawChunks = chunkPdfPages(input.title, input.pages, {
      targetTokens: 256,
      overlapTokens: 32,
      maxChunksPerDocument: 120,
    });

    const chunkRecordsPlain: ChunkRecord[] = rawChunks.map((c) => ({
      id: `${documentId}#${c.chunkIndex}`,
      documentId,
      chunkIndex: c.chunkIndex,
      text: c.text,
      tokenCount: c.tokenCount,
      charStart: c.charStart,
      charEnd: c.charEnd,
      heading: c.heading,
      pageNumber: c.pageNumber,
    }));

    const keywordEntriesPlain = buildKeywordEntries(documentId, input.title, fullText, input.domain);
    const wordCount = fullText.trim() ? fullText.trim().split(/\s+/).length : 0;

    const docRecordPlain: DocumentRecord = {
      id: documentId,
      url: effectiveUrl,
      domain: input.domain,
      title: input.title,
      description: `PDF · ${input.pageCount} page${input.pageCount === 1 ? '' : 's'}`,
      text: fullText,
      category: 'documentation',
      contentHash,
      firstVisitedAt: existing ? Math.min(existing.firstVisitedAt, now) : now,
      lastVisitedAt: existing ? Math.max(existing.lastVisitedAt, now) : now,
      visitCount: existing ? existing.visitCount + 1 : 1,
      wordCount,
      charCount: fullText.length,
      originalCharCount: input.originalCharCount,
      isTruncated: input.isTruncated,
      source: input.sourceType,
      indexingStatus: chunkRecordsPlain.length > 0 ? 'keyword_indexed' : 'metadata_only',
      chunkCount: chunkRecordsPlain.length,
      embeddedChunkCount: 0,
      pdfMeta: {
        pageCount: input.pageCount,
        indexedPages: input.indexedPages,
        fileSizeBytes: input.fileSizeBytes,
        isScannedLikely: input.isScannedLikely,
      },
      updatedAt: now,
    };

    const [docStored, chunksStored, keywordEntriesStored] = await Promise.all([
      this.vault.encodeDocument(docRecordPlain),
      Promise.all(chunkRecordsPlain.map((c) => this.vault.encodeChunk(c))),
      Promise.all(keywordEntriesPlain.map((k) => this.vault.encodeKeywordEntry(k))),
    ]);

    return this.db.transaction(
      'rw',
      [
        this.db.documents,
        this.db.visits,
        this.db.chunks,
        this.db.embeddings,
        this.db.keywordIndex,
        this.db.indexingJobs,
      ],
      async () => {
        await this.db.visits.add(visitStored);
        await this.db.chunks.where('documentId').equals(documentId).delete();
        await this.db.embeddings.where('documentId').equals(documentId).delete();
        await this.db.keywordIndex.where('documentId').equals(documentId).delete();
        await this.db.indexingJobs
          .where('documentId')
          .equals(documentId)
          .and((job) => job.status === 'queued' || job.status === 'processing')
          .modify({ status: 'cancelled', updatedAt: now });

        await this.db.documents.put(docStored);
        if (chunksStored.length > 0) {
          await this.db.chunks.bulkPut(chunksStored);
        }
        if (keywordEntriesStored.length > 0) {
          await this.db.keywordIndex.bulkPut(keywordEntriesStored);
        }

        let enqueuedJobId: string | undefined;
        if (chunksStored.length > 0) {
          enqueuedJobId = `job_${documentId}_${contentHash.slice(0, 8)}`;
          await this.db.indexingJobs.put({
            id: enqueuedJobId,
            documentId,
            type: 'index_document',
            status: 'queued',
            attempts: 0,
            maxAttempts: 4,
            nextRunAt: now,
            createdAt: now,
            updatedAt: now,
          });
        }

        return {
          documentId,
          deduplicatedContent: false,
          enqueuedJobId,
          chunkCount: chunksStored.length,
        };
      },
    );
  }

  /**
   * Imports browser history metadata (URL + title + timestamp) without revisiting URLs
   * or scraping remote pages. Keyword-indexes title and URL domain so imported history
   * is immediately discoverable alongside captured memories.
   */
  async importHistoryMetadata(
    items: Array<{
      normalizedUrl: string;
      domain: string;
      title: string;
      visitedAt: number;
      visitCount?: number;
    }>,
  ): Promise<{ imported: number; skippedExisting: number }> {
    await this.vault.ensureSynced();
    this.vault.assertReadable();
    let imported = 0;
    let skippedExisting = 0;

    for (const item of items) {
      const documentId = await computeDocumentId(item.normalizedUrl);
      const existingRaw = await this.db.documents.get(documentId);
      const existing = existingRaw ? await this.vault.decodeDocument(existingRaw) : undefined;
      if (existing && existing.source === 'captured') {
        skippedExisting++;
        continue;
      }

      const title = item.title.trim() || item.normalizedUrl;
      const contentHash = await computeContentHash(title, item.normalizedUrl);
      const category = classifyPageCategory({
        url: item.normalizedUrl,
        domain: item.domain,
        title,
        text: '',
      });
      const keywordEntriesPlain = buildKeywordEntries(documentId, title, '', item.domain);

      const docPlain: DocumentRecord = {
        id: documentId,
        url: item.normalizedUrl,
        domain: item.domain,
        title,
        description: 'Imported from browser history (metadata only — no historical page body).',
        text: '',
        category,
        contentHash,
        firstVisitedAt: existing ? Math.min(existing.firstVisitedAt, item.visitedAt) : item.visitedAt,
        lastVisitedAt: existing ? Math.max(existing.lastVisitedAt, item.visitedAt) : item.visitedAt,
        visitCount: Math.max(existing?.visitCount ?? 0, item.visitCount ?? 1),
        wordCount: 0,
        charCount: 0,
        originalCharCount: 0,
        isTruncated: false,
        source: 'history_import',
        indexingStatus: 'metadata_only',
        chunkCount: 0,
        embeddedChunkCount: 0,
        updatedAt: Date.now(),
      };
      const visitPlain: VisitRecord = {
        documentId,
        url: item.normalizedUrl,
        domain: item.domain,
        visitedAt: item.visitedAt,
        source: 'history_import',
      };

      const [docStored, visitStored, keywordEntriesStored] = await Promise.all([
        this.vault.encodeDocument(docPlain),
        this.vault.encodeVisit(visitPlain),
        Promise.all(keywordEntriesPlain.map((k) => this.vault.encodeKeywordEntry(k))),
      ]);

      await this.db.transaction(
        'rw',
        [this.db.documents, this.db.visits, this.db.keywordIndex],
        async () => {
          await this.db.documents.put(docStored);
          await this.db.visits.add(visitStored);
          await this.db.keywordIndex.where('documentId').equals(documentId).delete();
          if (keywordEntriesStored.length > 0) {
            await this.db.keywordIndex.bulkPut(keywordEntriesStored);
          }
        },
      );
      imported++;
    }

    return { imported, skippedExisting };
  }

  async saveChunkEmbeddings(
    documentId: string,
    model: string,
    embeddings: Array<{ chunkId: string; vector: Float32Array }>,
  ): Promise<void> {
    await this.vault.ensureSynced();
    this.vault.assertReadable();
    const now = Date.now();
    const doc = await this.db.documents.get(documentId);
    if (!doc) return;

    const rawRecords: EmbeddingRecord[] = embeddings.map((e) => {
      const { qVec, scale } = quantizeFloat32ToInt8(e.vector);
      const qCopy = new Int8Array(qVec);
      return {
        chunkId: e.chunkId,
        documentId,
        model,
        dimensions: qCopy.length,
        vectorFormat: 'int8_q1',
        qScale: scale,
        vector: qCopy.buffer,
        createdAt: now,
      };
    });
    const storedRecords = await Promise.all(rawRecords.map((r) => this.vault.encodeEmbedding(r)));

    await this.db.transaction(
      'rw',
      [this.db.embeddings, this.db.documents, this.db.schemaMeta],
      async () => {
        const latestDoc = await this.db.documents.get(documentId);
        if (!latestDoc) return; // Document was deleted while embedding ran

        await this.db.embeddings.where('documentId').equals(documentId).delete();
        if (storedRecords.length > 0) {
          await this.db.embeddings.bulkPut(storedRecords);
        }

        await this.db.documents.update(documentId, {
          embeddedChunkCount: storedRecords.length,
          indexingStatus:
            storedRecords.length >= latestDoc.chunkCount && latestDoc.chunkCount > 0
              ? 'fully_indexed'
              : 'keyword_indexed',
        });
        if (storedRecords.length > 0) {
          await this.db.schemaMeta.put({
            key: 'last_indexing_success_at',
            value: String(now),
            updatedAt: now,
          });
        }
      },
    );
  }

  /**
   * Incrementally upserts a batch of chunk embeddings for a document (used as durable
   * checkpointing on large 500–1000+ chunk jobs so crashes preserve prior batches).
   */
  async upsertChunkEmbeddingBatch(
    documentId: string,
    model: string,
    embeddings: Array<{ chunkId: string; vector: Float32Array }>,
  ): Promise<void> {
    if (embeddings.length === 0) return;
    await this.vault.ensureSynced();
    this.vault.assertReadable();
    const now = Date.now();
    const doc = await this.db.documents.get(documentId);
    if (!doc) return;

    const rawRecords: EmbeddingRecord[] = embeddings.map((e) => {
      const { qVec, scale } = quantizeFloat32ToInt8(e.vector);
      const qCopy = new Int8Array(qVec);
      return {
        chunkId: e.chunkId,
        documentId,
        model,
        dimensions: qCopy.length,
        vectorFormat: 'int8_q1',
        qScale: scale,
        vector: qCopy.buffer,
        createdAt: now,
      };
    });
    const storedRecords = await Promise.all(rawRecords.map((r) => this.vault.encodeEmbedding(r)));

    await this.db.transaction(
      'rw',
      [this.db.embeddings, this.db.documents, this.db.schemaMeta],
      async () => {
        const latestDoc = await this.db.documents.get(documentId);
        if (!latestDoc) return;

        await this.db.embeddings.bulkPut(storedRecords);
        const totalForDoc = await this.db.embeddings.where('documentId').equals(documentId).count();
        const cappedCount = Math.min(Math.max(1, latestDoc.chunkCount), totalForDoc);
        await this.db.documents.update(documentId, {
          embeddedChunkCount: cappedCount,
          indexingStatus:
            cappedCount >= latestDoc.chunkCount && latestDoc.chunkCount > 0
              ? 'fully_indexed'
              : 'keyword_indexed',
        });
        await this.db.schemaMeta.put({
          key: 'last_indexing_success_at',
          value: String(now),
          updatedAt: now,
        });
      },
    );
  }

  async migrateEmbeddingModel(targetModelId: string): Promise<{
    previousModelId: string;
    requeuedDocuments: number;
  }> {
    await this.vault.ensureSynced();
    this.vault.assertReadable();
    const now = Date.now();
    const current = await this.getSettings();
    const previousModelId = current.embeddingModel;

    const nextSettings: RewindSettings = {
      ...current,
      embeddingModel: targetModelId,
      updatedAt: now,
    };
    const storedSettings = this.vault.isUnlocked()
      ? await this.vault.encodeSettingsSensitive(nextSettings)
      : nextSettings;

    const rawEmbs = await this.db.embeddings.toArray();
    const decodedEmbs = await Promise.all(rawEmbs.map((e) => this.vault.decodeEmbedding(e)));
    const incompatibleChunkIds: string[] = [];
    const matchingByDoc = new Map<string, number>();
    for (const emb of decodedEmbs) {
      if (emb.model !== targetModelId) {
        incompatibleChunkIds.push(emb.chunkId);
      } else {
        matchingByDoc.set(emb.documentId, (matchingByDoc.get(emb.documentId) ?? 0) + 1);
      }
    }

    return this.db.transaction(
      'rw',
      [this.db.settings, this.db.documents, this.db.embeddings, this.db.indexingJobs],
      async () => {
        await this.db.settings.put(storedSettings);

        if (incompatibleChunkIds.length > 0) {
          await this.db.embeddings.bulkDelete(incompatibleChunkIds);
        }

        await this.db.indexingJobs
          .filter((j) => j.status === 'queued' || j.status === 'processing')
          .modify({ status: 'cancelled', updatedAt: now });

        const docs = await this.db.documents.toArray();
        let requeuedDocuments = 0;

        for (const doc of docs) {
          if (doc.chunkCount <= 0) continue;
          const matchingEmbCount = matchingByDoc.get(doc.id) ?? 0;

          if (matchingEmbCount >= doc.chunkCount) {
            await this.db.documents.update(doc.id, {
              embeddedChunkCount: matchingEmbCount,
              indexingStatus: 'fully_indexed',
            });
          } else {
            await this.db.documents.update(doc.id, {
              embeddedChunkCount: matchingEmbCount,
              indexingStatus: 'keyword_indexed',
            });
            await this.db.indexingJobs.put({
              id: `reembed_${doc.id}_${targetModelId.replace(/[^a-z0-9]/gi, '_').slice(0, 24)}`,
              documentId: doc.id,
              type: 'reembed_document',
              status: 'queued',
              attempts: 0,
              maxAttempts: 4,
              nextRunAt: now,
              createdAt: now,
              updatedAt: now,
            });
            requeuedDocuments++;
          }
        }

        return { previousModelId, requeuedDocuments };
      },
    );
  }

  async deleteDocumentCascade(documentId: string): Promise<boolean> {
    await this.vault.ensureSynced();
    this.vault.assertReadable();
    return this.withDocumentWriteLock(documentId, () =>
      this.deleteDocumentCascadeUnlocked(documentId),
    );
  }

  private async deleteDocumentCascadeUnlocked(documentId: string): Promise<boolean> {
    this.vault.assertReadable();

    const existing = await this.db.documents.get(documentId);
    if (!existing) return false;

    const allMessagesRaw = await this.db.messages.toArray();
    const decodedMessages = await Promise.all(allMessagesRaw.map((m) => this.vault.decodeChatMessage(m)));
    const modifiedMessages: ChatMessageRecord[] = [];
    for (const msg of decodedMessages) {
      if (!msg.citations.some((c) => c.documentId === documentId)) continue;
      const removed = msg.citations.filter((c) => c.documentId === documentId);
      const nextCitations = msg.citations.filter((c) => c.documentId !== documentId);
      let nextContent = msg.content;
      if (msg.role === 'assistant' && removed.length > 0) {
        if (nextCitations.length === 0) {
          nextContent = '[Response redacted: referenced browsing memory was deleted by the user.]';
        } else {
          const lines = msg.content.split('\n');
          const filteredLines = lines.filter(
            (line) =>
              !removed.some(
                (c) =>
                  (c.title && line.includes(c.title)) ||
                  (c.snippet && c.snippet.length >= 16 && line.includes(c.snippet.slice(0, 32))),
              ),
          );
          nextContent =
            filteredLines.join('\n').trim() ||
            '[Response partially redacted after memory deletion.]';
        }
      }
      modifiedMessages.push({
        ...msg,
        citations: nextCitations,
        content: nextContent,
      });
    }
    const storedRedactedMessages = await Promise.all(
      modifiedMessages.map((m) => this.vault.encodeChatMessage(m)),
    );

    const links = await this.db.collectionItems.where('documentId').equals(documentId).toArray();
    const affectedColIds = [...new Set(links.map((l) => l.collectionId))];
    const decodedColsById = new Map<string, CollectionRecord>();
    if (affectedColIds.length > 0) {
      const rawCols = await this.db.collections.bulkGet(affectedColIds);
      for (const rawCol of rawCols) {
        if (rawCol) {
          decodedColsById.set(rawCol.id, await this.vault.decodeCollection(rawCol));
        }
      }
    }

    const colUpdates: CollectionRecord[] = [];
    const colDeletes: string[] = [];
    if (affectedColIds.length > 0) {
      for (const cid of affectedColIds) {
        const col = decodedColsById.get(cid);
        if (!col) continue;
        const allForCol = await this.db.collectionItems.where('collectionId').equals(cid).toArray();
        const remainingCount = allForCol.filter((i) => i.documentId !== documentId).length;
        if (col.kind === 'auto' && remainingCount === 0) {
          colDeletes.push(cid);
        } else {
          colUpdates.push(
            await this.vault.encodeCollection({
              ...col,
              documentCount: remainingCount,
              updatedAt: Date.now(),
            }),
          );
        }
      }
    }

    return this.db.transaction(
      'rw',
      [
        this.db.documents,
        this.db.visits,
        this.db.chunks,
        this.db.embeddings,
        this.db.keywordIndex,
        this.db.indexingJobs,
        this.db.messages,
        this.db.collections,
        this.db.collectionItems,
        this.db.graphEdges,
        this.db.documentVersions,
      ],
      async () => {
        await this.db.documents.delete(documentId);
        await this.db.visits.where('documentId').equals(documentId).delete();
        await this.db.chunks.where('documentId').equals(documentId).delete();
        await this.db.embeddings.where('documentId').equals(documentId).delete();
        await this.db.keywordIndex.where('documentId').equals(documentId).delete();
        await this.db.indexingJobs.where('documentId').equals(documentId).delete();
        await this.db.graphEdges.where('sourceDocId').equals(documentId).delete();
        await this.db.graphEdges.where('targetDocId').equals(documentId).delete();
        await this.db.documentVersions.where('documentId').equals(documentId).delete();

        if (links.length > 0) {
          await this.db.collectionItems.where('documentId').equals(documentId).delete();
        }
        if (colDeletes.length > 0) {
          await this.db.collections.bulkDelete(colDeletes);
        }
        if (colUpdates.length > 0) {
          await this.db.collections.bulkPut(colUpdates);
        }
        if (storedRedactedMessages.length > 0) {
          await this.db.messages.bulkPut(storedRedactedMessages);
        }
        return true;
      },
    );
  }

  async countDomainDocuments(rawDomain: string): Promise<{ domain: string; documentCount: number }> {
    await this.vault.ensureSynced();
    this.vault.assertReadable();
    const target = normalizeDomainRule(rawDomain);
    if (!target) return { domain: '', documentCount: 0 };

    const rawDocs = await this.db.documents.toArray();
    const docs = await this.vault.decodeDocuments(rawDocs);
    const matches = docs.filter((d) => domainMatchesRule(d.domain, target));
    return { domain: target, documentCount: matches.length };
  }

  async deleteDomainCascade(rawDomain: string): Promise<{ domain: string; deletedDocuments: number }> {
    await this.vault.ensureSynced();
    this.vault.assertReadable();
    const target = normalizeDomainRule(rawDomain);
    if (!target) return { domain: '', deletedDocuments: 0 };

    const rawDocs = await this.db.documents.toArray();
    const docs = await this.vault.decodeDocuments(rawDocs);
    const matchingDocs = docs.filter((d) => domainMatchesRule(d.domain, target));

    let deletedDocuments = 0;
    for (const doc of matchingDocs) {
      const ok = await this.deleteDocumentCascade(doc.id);
      if (ok) deletedDocuments++;
    }
    return { domain: target, deletedDocuments };
  }

  async getIndexingDiagnostics(isQueueRunning = false): Promise<IndexingDiagnostics> {
    await this.vault.ensureSynced();
    const settings = await this.getSettings();
    const modelSpec = getEmbeddingModelSpec(settings.embeddingModel);
    const modelVersion = `${modelSpec.id}@q8 (${modelSpec.license})`;
    const vectorDimensions = modelSpec.dimensions;
    const [totalDocuments, totalChunks, rawJobs, lastSuccessMeta] = await Promise.all([
      this.db.documents.count(),
      this.db.chunks.count(),
      this.db.indexingJobs.toArray(),
      this.db.schemaMeta.get('last_indexing_success_at'),
    ]);

    const pendingJobs = rawJobs.filter((j) => j.status === 'queued').length;
    const processingJobs = rawJobs.filter((j) => j.status === 'processing').length;
    const failedJobsList = rawJobs.filter((j) => j.status === 'failed');
    const failedJobs = failedJobsList.length;

    const latestCompletedAt = rawJobs.reduce(
      (max, j) => (j.status === 'completed' && j.updatedAt > max ? j.updatedAt : max),
      0,
    );
    const parsedMetaTs = lastSuccessMeta ? Number(lastSuccessMeta.value) : 0;
    const lastSuccessAt =
      Math.max(Number.isFinite(parsedMetaTs) ? parsedMetaTs : 0, latestCompletedAt) || undefined;

    const newestFailed = [...failedJobsList].sort((a, b) => b.updatedAt - a.updatedAt)[0];
    const sanitizedLastError = sanitizeDiagnosticError(newestFailed?.lastError);

    if (this.vault.isLockedOrMigrating()) {
      const embeddedRawCount = await this.db.embeddings.count();
      const embeddedClamped = Math.min(totalChunks, embeddedRawCount);
      const missingClamped = Math.max(0, totalChunks - embeddedClamped);
      const processingChunks = processingJobs > 0 ? missingClamped : 0;
      const pendingChunks = processingJobs === 0 && pendingJobs > 0 ? missingClamped : 0;
      const failedChunks =
        processingJobs === 0 && pendingJobs === 0 && failedJobs > 0 ? missingClamped : 0;
      const fallbackPending =
        processingJobs === 0 && pendingJobs === 0 && failedJobs === 0 ? missingClamped : 0;
      const progressPct =
        totalChunks > 0 ? Math.min(100, Math.round((embeddedClamped / totalChunks) * 100)) : 100;
      return {
        modelId: settings.embeddingModel,
        modelVersion,
        vectorDimensions,
        totalDocuments,
        totalChunks,
        eligibleChunks: totalChunks,
        embeddedChunks: embeddedClamped,
        pendingChunks: pendingChunks + fallbackPending,
        processingChunks,
        failedChunks,
        skippedChunks: 0,
        skippedReasons: {},
        pendingJobs,
        processingJobs,
        failedJobs,
        progressPct,
        isRunning: false,
        vaultLocked: true,
        lastSuccessAt,
        sanitizedLastError:
          'Vault is locked — unlock to inspect per-chunk coverage or run semantic indexing.',
      };
    }

    const [rawDocs, rawChunks, rawEmbeddings] = await Promise.all([
      this.db.documents.toArray(),
      this.db.chunks.toArray(),
      this.db.embeddings.toArray(),
    ]);
    const [docs, chunks, embeddings] = await Promise.all([
      this.vault.decodeDocuments(rawDocs),
      Promise.all(rawChunks.map((c) => this.vault.decodeChunk(c))),
      Promise.all(rawEmbeddings.map((e) => this.vault.decodeEmbedding(e))),
    ]);

    const docById = new Map(docs.map((d) => [d.id, d]));
    const chunksByDoc = new Map<string, Set<string>>();
    let orphanChunks = 0;
    let emptyChunks = 0;

    for (const chunk of chunks) {
      if (!docById.has(chunk.documentId)) {
        orphanChunks++;
        continue;
      }
      if (chunk.text.trim().length === 0) {
        emptyChunks++;
        continue;
      }
      let set = chunksByDoc.get(chunk.documentId);
      if (!set) {
        set = new Set<string>();
        chunksByDoc.set(chunk.documentId, set);
      }
      set.add(chunk.id);
    }

    const embeddedByDoc = new Map<string, Set<string>>();
    for (const emb of embeddings) {
      if (emb.model !== settings.embeddingModel) continue;
      const docChunkIds = chunksByDoc.get(emb.documentId);
      if (!docChunkIds || !docChunkIds.has(emb.chunkId)) continue;
      let set = embeddedByDoc.get(emb.documentId);
      if (!set) {
        set = new Set<string>();
        embeddedByDoc.set(emb.documentId, set);
      }
      set.add(emb.chunkId);
    }

    const jobStateByDoc = new Map<
      string,
      { hasProcessing: boolean; hasQueued: boolean; latestFailedAt: number }
    >();
    for (const job of rawJobs) {
      let entry = jobStateByDoc.get(job.documentId);
      if (!entry) {
        entry = { hasProcessing: false, hasQueued: false, latestFailedAt: 0 };
        jobStateByDoc.set(job.documentId, entry);
      }
      if (job.status === 'processing') entry.hasProcessing = true;
      else if (job.status === 'queued') entry.hasQueued = true;
      else if (job.status === 'failed' && job.updatedAt > entry.latestFailedAt) {
        entry.latestFailedAt = job.updatedAt;
      }
    }

    let eligibleChunks = 0;
    let embeddedChunks = 0;
    let pendingChunks = 0;
    let processingChunks = 0;
    let failedChunks = 0;

    for (const [docId, chunkIds] of chunksByDoc.entries()) {
      const totalForDoc = chunkIds.size;
      const embeddedForDoc = embeddedByDoc.get(docId)?.size ?? 0;
      const clampedEmbedded = Math.min(totalForDoc, embeddedForDoc);
      eligibleChunks += totalForDoc;
      embeddedChunks += clampedEmbedded;
      const missing = Math.max(0, totalForDoc - clampedEmbedded);
      if (missing > 0) {
        const jobState = jobStateByDoc.get(docId);
        if (jobState?.hasProcessing) {
          processingChunks += missing;
        } else if (jobState?.hasQueued) {
          pendingChunks += missing;
        } else if ((jobState?.latestFailedAt ?? 0) > 0) {
          failedChunks += missing;
        } else {
          pendingChunks += missing;
        }
      }
    }

    const skippedReasons: Record<string, number> = {};
    const metadataOnlyDocs = docs.filter(
      (d) => d.indexingStatus === 'metadata_only' && (chunksByDoc.get(d.id)?.size ?? 0) === 0,
    ).length;
    const scannedEmptyPdfDocs = docs.filter(
      (d) =>
        (d.source === 'pdf_file' || d.source === 'pdf_url') &&
        d.indexingStatus !== 'metadata_only' &&
        (chunksByDoc.get(d.id)?.size ?? 0) === 0,
    ).length;
    const truncatedDocs = docs.filter((d) => d.isTruncated).length;
    if (metadataOnlyDocs > 0) skippedReasons.history_metadata_only_docs = metadataOnlyDocs;
    if (scannedEmptyPdfDocs > 0) skippedReasons.scanned_or_empty_pdf_docs = scannedEmptyPdfDocs;
    if (truncatedDocs > 0) skippedReasons.truncated_large_docs = truncatedDocs;
    if (orphanChunks > 0) skippedReasons.orphan_chunks = orphanChunks;
    if (emptyChunks > 0) skippedReasons.empty_chunks = emptyChunks;

    const skippedChunks = orphanChunks + emptyChunks;
    const progressPct =
      eligibleChunks > 0
        ? Math.min(100, Math.round((embeddedChunks / eligibleChunks) * 100))
        : 100;

    return {
      modelId: settings.embeddingModel,
      modelVersion,
      vectorDimensions,
      totalDocuments,
      totalChunks,
      eligibleChunks,
      embeddedChunks,
      pendingChunks,
      processingChunks,
      failedChunks,
      skippedChunks,
      skippedReasons,
      pendingJobs,
      processingJobs,
      failedJobs,
      progressPct,
      isRunning: isQueueRunning || processingJobs > 0,
      vaultLocked: false,
      lastSuccessAt,
      sanitizedLastError,
    };
  }

  async enqueueMissingEmbeddings(options: {
    retryFailed?: boolean;
    retryRecoverableOnly?: boolean;
    now?: number;
  } = {}): Promise<{ requeuedFailed: number; backfilledDocs: number }> {
    await this.vault.ensureSynced();
    this.vault.assertReadable();
    const now = options.now ?? Date.now();
    const settings = await this.getSettings();

    const [rawDocs, rawChunks, rawEmbeddings, rawJobs] = await Promise.all([
      this.db.documents.toArray(),
      this.db.chunks.toArray(),
      this.db.embeddings.toArray(),
      this.db.indexingJobs.toArray(),
    ]);
    const docs = await this.vault.decodeDocuments(rawDocs);
    const embeddings = await Promise.all(rawEmbeddings.map((e) => this.vault.decodeEmbedding(e)));

    const chunksByDoc = new Map<string, Set<string>>();
    for (const c of rawChunks) {
      let set = chunksByDoc.get(c.documentId);
      if (!set) {
        set = new Set<string>();
        chunksByDoc.set(c.documentId, set);
      }
      set.add(c.id);
    }

    const embeddedByDoc = new Map<string, Set<string>>();
    for (const emb of embeddings) {
      if (emb.model !== settings.embeddingModel) continue;
      if (!chunksByDoc.get(emb.documentId)?.has(emb.chunkId)) continue;
      let set = embeddedByDoc.get(emb.documentId);
      if (!set) {
        set = new Set<string>();
        embeddedByDoc.set(emb.documentId, set);
      }
      set.add(emb.chunkId);
    }

    const activeJobDocIds = new Set<string>();
    const recentFailedDocIds = new Set<string>();
    const failedToReset: IndexingJobRecord[] = [];
    const docIdsSet = new Set(docs.map((d) => d.id));

    for (const job of rawJobs) {
      if (!docIdsSet.has(job.documentId)) continue;
      if (job.status === 'queued' || job.status === 'processing') {
        activeJobDocIds.add(job.documentId);
      } else if (job.status === 'failed') {
        const isRecoverableMsg =
          !job.lastError ||
          /invalid offscreen|offscreen|failed to generate|model|embedding|timeout|ipc|paused/i.test(
            job.lastError,
          );
        const shouldReset =
          options.retryFailed && (!options.retryRecoverableOnly || isRecoverableMsg);
        if (shouldReset) {
          failedToReset.push(job);
          activeJobDocIds.add(job.documentId);
        } else {
          recentFailedDocIds.add(job.documentId);
        }
      }
    }

    const shortModel = settings.embeddingModel.replace(/[^a-z0-9]/gi, '_').slice(0, 24);
    const docsFullyIndexed: Array<{ id: string; embeddedChunkCount: number }> = [];
    const docsToUpdate: Array<{ id: string; embeddedChunkCount: number }> = [];
    const jobsToPut: IndexingJobRecord[] = [];

    for (const doc of docs) {
      const chunkCountForDoc = chunksByDoc.get(doc.id)?.size ?? 0;
      if (chunkCountForDoc === 0) continue;
      const validEmbedded = embeddedByDoc.get(doc.id)?.size ?? 0;
      if (validEmbedded >= chunkCountForDoc) {
        if (doc.indexingStatus !== 'fully_indexed' || doc.embeddedChunkCount !== validEmbedded) {
          docsFullyIndexed.push({ id: doc.id, embeddedChunkCount: validEmbedded });
        }
        continue;
      }

      if (doc.indexingStatus === 'fully_indexed' || doc.embeddedChunkCount !== validEmbedded) {
        docsToUpdate.push({ id: doc.id, embeddedChunkCount: validEmbedded });
      }

      if (!activeJobDocIds.has(doc.id) && !recentFailedDocIds.has(doc.id)) {
        jobsToPut.push({
          id: `backfill_${doc.id}_${shortModel}`,
          documentId: doc.id,
          type: 'reembed_document',
          status: 'queued',
          attempts: 0,
          maxAttempts: 4,
          nextRunAt: now,
          createdAt: now,
          updatedAt: now,
        });
      }
    }

    await this.db.transaction(
      'rw',
      [this.db.documents, this.db.indexingJobs],
      async () => {
        for (const job of failedToReset) {
          await this.db.indexingJobs.update(job.id, {
            status: 'queued',
            attempts: 0,
            maxAttempts: Math.max(4, job.maxAttempts ?? 4),
            lockedAt: undefined,
            lastError: undefined,
            nextRunAt: now,
            updatedAt: now,
          });
        }
        for (const f of docsFullyIndexed) {
          await this.db.documents.update(f.id, {
            embeddedChunkCount: f.embeddedChunkCount,
            indexingStatus: 'fully_indexed',
          });
        }
        for (const u of docsToUpdate) {
          await this.db.documents.update(u.id, {
            embeddedChunkCount: u.embeddedChunkCount,
            indexingStatus: 'keyword_indexed',
          });
        }
        if (jobsToPut.length > 0) {
          await this.db.indexingJobs.bulkPut(jobsToPut);
        }
      },
    );

    return {
      requeuedFailed: failedToReset.length,
      backfilledDocs: jobsToPut.length,
    };
  }

  async clearAllData(resetSettings = false): Promise<void> {
    await this.vault.ensureSynced();
    if (!resetSettings) {
      this.vault.assertReadable();
    }
    await this.db.transaction(
      'rw',
      [
        this.db.documents,
        this.db.visits,
        this.db.chunks,
        this.db.embeddings,
        this.db.keywordIndex,
        this.db.indexingJobs,
        this.db.conversations,
        this.db.messages,
        this.db.collections,
        this.db.collectionItems,
        this.db.graphEdges,
        this.db.documentVersions,
        this.db.blockedDomains,
        this.db.settings,
        this.db.schemaMeta,
      ],
      async () => {
        await Promise.all([
          this.db.documents.clear(),
          this.db.visits.clear(),
          this.db.chunks.clear(),
          this.db.embeddings.clear(),
          this.db.keywordIndex.clear(),
          this.db.indexingJobs.clear(),
          this.db.conversations.clear(),
          this.db.messages.clear(),
          this.db.collections.clear(),
          this.db.collectionItems.clear(),
          this.db.graphEdges.clear(),
          this.db.documentVersions.clear(),
        ]);
        if (resetSettings) {
          await this.db.blockedDomains.clear();
          await this.db.settings.put({ ...DEFAULT_SETTINGS, updatedAt: Date.now() });
          await this.db.schemaMeta.bulkDelete([
            'vault_state',
            'vault_header',
            'vault_migration_journal',
          ]);
        }
      },
    );
    if (resetSettings) {
      this.vault.lock('factory_reset');
      await this.vault.syncStateFromDb();
    }
  }

  async enforceRetentionAndBudget(now = Date.now()): Promise<{ deletedCount: number }> {
    await this.vault.ensureSynced();
    if (this.vault.isLockedOrMigrating()) {
      return { deletedCount: 0 };
    }
    const settings = await this.getSettings();
    let deletedCount = 0;

    // 1. Time-based retention cleanup
    if (settings.retentionDays > 0) {
      const cutoff = now - settings.retentionDays * 24 * 60 * 60 * 1000;
      const allDocs = await this.vault.decodeDocuments(await this.db.documents.toArray());
      const expiredDocs = allDocs.filter((d) => d.lastVisitedAt < cutoff);
      for (const doc of expiredDocs) {
        if (await this.deleteDocumentCascade(doc.id)) {
          deletedCount++;
        }
      }
    }

    // 2. Storage budget cleanup (evict oldest visited documents if above budget)
    const budgetBytes = Math.max(10, settings.storageBudgetMb) * 1024 * 1024;
    const stats = await this.getStorageStats();
    if (stats.estimatedBytes > budgetBytes) {
      const oldestFirst = await this.vault.decodeDocuments(await this.db.documents.toArray());
      oldestFirst.sort((a, b) => a.lastVisitedAt - b.lastVisitedAt);
      for (const doc of oldestFirst) {
        if (stats.estimatedBytes <= budgetBytes) break;
        const approxDocBytes =
          doc.charCount * 2 + doc.chunkCount * (384 + 650) + 1024;
        if (await this.deleteDocumentCascade(doc.id)) {
          deletedCount++;
          stats.estimatedBytes = Math.max(0, stats.estimatedBytes - approxDocBytes);
        }
      }
    }

    return { deletedCount };
  }

  async getStorageStats(): Promise<StorageStats> {
    await this.vault.ensureSynced();
    const [
      documentCount,
      visitCount,
      chunkCount,
      embeddingCount,
      pendingJobs,
      failedJobs,
      settings,
    ] = await Promise.all([
      this.db.documents.count(),
      this.db.visits.count(),
      this.db.chunks.count(),
      this.db.embeddings.count(),
      this.db.indexingJobs.where('status').anyOf(['queued', 'processing']).count(),
      this.db.indexingJobs.where('status').equals('failed').count(),
      this.getSettings(),
    ]);

    let estimatedBytes = 0;
    let quotaBytes = settings.storageBudgetMb * 1024 * 1024;

    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      try {
        const est = await navigator.storage.estimate();
        if (typeof est.usage === 'number') estimatedBytes = est.usage;
        if (typeof est.quota === 'number') quotaBytes = est.quota;
      } catch {
        // Fallback below
      }
    }

    if (estimatedBytes === 0) {
      const edgeCount = await this.db.graphEdges.count();
      if (this.vault.isLockedOrMigrating()) {
        estimatedBytes =
          documentCount * 2048 + chunkCount * 700 + embeddingCount * 420 + edgeCount * 192;
      } else {
        const [rawDocs, rawVersions] = await Promise.all([
          this.db.documents.toArray(),
          this.db.documentVersions.toArray(),
        ]);
        const docs = await this.vault.decodeDocuments(rawDocs);
        const versions = await Promise.all(
          rawVersions.map((v) => this.vault.decodeDocumentVersion(v)),
        );
        const textBytes = docs.reduce((sum, d) => sum + d.charCount * 2 + d.title.length * 2 + 512, 0);
        const versionBytes = versions.reduce((sum, v) => sum + v.charCount * 2 + 256, 0);
        const vectorBytes = embeddingCount * 420;
        const chunkBytes = chunkCount * 700;
        const graphBytes = edgeCount * 192;
        estimatedBytes = textBytes + versionBytes + vectorBytes + chunkBytes + graphBytes;
      }
    }

    return {
      documentCount,
      visitCount,
      chunkCount,
      embeddingCount,
      pendingJobs,
      failedJobs,
      estimatedBytes,
      quotaBytes,
      budgetBytes: settings.storageBudgetMb * 1024 * 1024,
    };
  }

  async getTimeline(options: {
    limit?: number;
    offset?: number;
    domain?: string;
    category?: PageCategory;
  } = {}): Promise<{ documents: DocumentRecord[]; visitsByDoc: Record<string, VisitRecord[]>; total: number }> {
    await this.vault.ensureSynced();
    this.vault.assertReadable();
    const limit = options.limit ?? 50;
    const offset = options.offset ?? 0;

    let allDocs = await this.vault.decodeDocuments(await this.db.documents.toArray());
    allDocs.sort((a, b) => b.lastVisitedAt - a.lastVisitedAt);
    if (options.domain) {
      const target = normalizeDomainRule(options.domain);
      allDocs = allDocs.filter((d) => d.domain === target || d.domain.endsWith(`.${target}`));
    }
    if (options.category) {
      allDocs = allDocs.filter((d) => d.category === options.category);
    }

    const total = allDocs.length;
    const sliced = allDocs.slice(offset, offset + limit);
    const visitsByDoc: Record<string, VisitRecord[]> = {};

    for (const doc of sliced) {
      const rawVisits = await this.db.visits.where('documentId').equals(doc.id).toArray();
      const decodedVisits = await Promise.all(rawVisits.map((v) => this.vault.decodeVisit(v)));
      decodedVisits.sort((a, b) => b.visitedAt - a.visitedAt);
      visitsByDoc[doc.id] = decodedVisits.slice(0, 10);
    }

    return { documents: sliced, visitsByDoc, total };
  }

  async listConversations(): Promise<ConversationRecord[]> {
    await this.vault.ensureSynced();
    this.vault.assertReadable();
    const raw = await this.db.conversations.toArray();
    const decoded = await Promise.all(raw.map((c) => this.vault.decodeConversation(c)));
    decoded.sort((a, b) => b.updatedAt - a.updatedAt);
    return decoded;
  }

  async getConversationMessages(conversationId: string): Promise<ChatMessageRecord[]> {
    await this.vault.ensureSynced();
    this.vault.assertReadable();
    const raw = await this.db.messages.where('conversationId').equals(conversationId).toArray();
    const decoded = await Promise.all(raw.map((m) => this.vault.decodeChatMessage(m)));
    decoded.sort((a, b) => a.createdAt - b.createdAt);
    return decoded;
  }

  async saveConversationTurn(
    conversationId: string,
    title: string,
    userMessage: ChatMessageRecord,
    assistantMessage: ChatMessageRecord,
  ): Promise<void> {
    await this.vault.ensureSynced();
    this.vault.assertReadable();
    const now = Date.now();
    const existingRaw = await this.db.conversations.get(conversationId);
    const existing = existingRaw ? await this.vault.decodeConversation(existingRaw) : undefined;
    const convPlain: ConversationRecord = {
      id: conversationId,
      title: existing?.title ?? title.slice(0, 80),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    const [convStored, userStored, assistantStored] = await Promise.all([
      this.vault.encodeConversation(convPlain),
      this.vault.encodeChatMessage(userMessage),
      this.vault.encodeChatMessage(assistantMessage),
    ]);
    await this.db.transaction('rw', [this.db.conversations, this.db.messages], async () => {
      await this.db.conversations.put(convStored);
      await this.db.messages.bulkPut([userStored, assistantStored]);
    });
  }

  async deleteConversation(conversationId: string): Promise<void> {
    await this.vault.ensureSynced();
    this.vault.assertReadable();
    await this.db.transaction('rw', [this.db.conversations, this.db.messages], async () => {
      await this.db.conversations.delete(conversationId);
      await this.db.messages.where('conversationId').equals(conversationId).delete();
    });
  }

  async renameConversation(conversationId: string, rawTitle: string): Promise<ConversationRecord | null> {
    await this.vault.ensureSynced();
    this.vault.assertReadable();
    const title = rawTitle.trim().slice(0, 100);
    if (!title) throw new Error('Conversation title cannot be empty.');
    const existingRaw = await this.db.conversations.get(conversationId);
    if (!existingRaw) return null;
    const existing = await this.vault.decodeConversation(existingRaw);
    const updated: ConversationRecord = {
      ...existing,
      title,
      updatedAt: Date.now(),
    };
    const stored = await this.vault.encodeConversation(updated);
    await this.db.conversations.put(stored);
    return updated;
  }

  async getDocumentVersions(documentId: string): Promise<{
    versions: Array<DocumentVersionRecord & { diffFromPreviousOrCurrent: TextVersionDiff }>;
  }> {
    await this.vault.ensureSynced();
    this.vault.assertReadable();
    const [currentRaw, storedRaw] = await Promise.all([
      this.db.documents.get(documentId),
      this.db.documentVersions.where('documentId').equals(documentId).toArray(),
    ]);
    if (!currentRaw || storedRaw.length === 0) {
      return { versions: [] };
    }
    const [current, stored] = await Promise.all([
      this.vault.decodeDocument(currentRaw),
      Promise.all(storedRaw.map((v) => this.vault.decodeDocumentVersion(v))),
    ]);
    stored.sort((a, b) => a.capturedAt - b.capturedAt);
    const orderedNewestFirst = [...stored].reverse();
    const enriched = orderedNewestFirst.map((ver, idx) => {
      const newerText = idx === 0 ? current.text : orderedNewestFirst[idx - 1]!.text;
      return {
        ...ver,
        diffFromPreviousOrCurrent: computeTextDiff(ver.text, newerText),
      };
    });
    return { versions: enriched };
  }

  /**
   * Exports user data safely as versioned JSON. Never includes API keys or internal job locks.
   */
  async exportDataSafe(
    options: { includeEmbeddings?: boolean; includeConversations?: boolean } = {},
  ): Promise<Record<string, unknown>> {
    await this.vault.ensureSynced();
    this.vault.assertReadable();
    const backup = await createPortableBackup(
      this.db,
      {
        includeEmbeddings: Boolean(options.includeEmbeddings),
        includeConversations: options.includeConversations ?? true,
      },
      this.vault,
    );
    return backup as unknown as Record<string, unknown>;
  }

  async listCollections(): Promise<CollectionRecord[]> {
    await this.vault.ensureSynced();
    this.vault.assertReadable();
    const raw = await this.db.collections.toArray();
    const all = await Promise.all(raw.map((c) => this.vault.decodeCollection(c)));
    all.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'manual' ? -1 : 1;
      return b.updatedAt - a.updatedAt;
    });
    return all.filter((c) => c.kind === 'manual' || c.documentCount >= 2);
  }

  async getCollectionDocuments(collectionId: string): Promise<DocumentRecord[]> {
    await this.vault.ensureSynced();
    this.vault.assertReadable();
    const links = await this.db.collectionItems.where('collectionId').equals(collectionId).toArray();
    if (links.length === 0) return [];
    const rawDocs = (await this.db.documents.bulkGet(links.map((l) => l.documentId))).filter(
      Boolean,
    ) as DocumentRecord[];
    const docs = await this.vault.decodeDocuments(rawDocs);
    docs.sort((a, b) => b.lastVisitedAt - a.lastVisitedAt);
    return docs;
  }

  async createCollection(rawName: string): Promise<CollectionRecord> {
    await this.vault.ensureSynced();
    this.vault.assertReadable();
    const name = rawName.trim().slice(0, 80);
    if (!name) throw new Error('Collection name is required.');
    const now = Date.now();
    const record: CollectionRecord = {
      id: `col_${crypto.randomUUID().slice(0, 12)}`,
      name,
      kind: 'manual',
      keywords: tokenizeText(name).slice(0, 5),
      documentCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    const stored = await this.vault.encodeCollection(record);
    await this.db.collections.put(stored);
    return record;
  }

  async renameCollection(collectionId: string, rawName: string): Promise<CollectionRecord | null> {
    await this.vault.ensureSynced();
    this.vault.assertReadable();
    const name = rawName.trim().slice(0, 80);
    if (!name) throw new Error('Collection name cannot be empty.');
    const existingRaw = await this.db.collections.get(collectionId);
    if (!existingRaw) return null;
    const existing = await this.vault.decodeCollection(existingRaw);
    const updated: CollectionRecord = {
      ...existing,
      name,
      kind: 'manual',
      updatedAt: Date.now(),
    };
    const stored = await this.vault.encodeCollection(updated);
    await this.db.collections.put(stored);
    return updated;
  }

  async deleteCollection(collectionId: string, deleteMemories = false): Promise<void> {
    await this.vault.ensureSynced();
    this.vault.assertReadable();
    const links = await this.db.collectionItems.where('collectionId').equals(collectionId).toArray();
    if (deleteMemories) {
      for (const l of links) {
        await this.deleteDocumentCascade(l.documentId);
      }
    }
    await this.db.transaction('rw', [this.db.collections, this.db.collectionItems], async () => {
      await this.db.collectionItems.where('collectionId').equals(collectionId).delete();
      await this.db.collections.delete(collectionId);
    });
  }

  async addDocumentToCollection(collectionId: string, documentId: string): Promise<void> {
    await this.vault.ensureSynced();
    this.vault.assertReadable();
    const now = Date.now();
    const [colRaw, docRaw, existingLinks] = await Promise.all([
      this.db.collections.get(collectionId),
      this.db.documents.get(documentId),
      this.db.collectionItems.where('collectionId').equals(collectionId).toArray(),
    ]);
    if (!colRaw || !docRaw) return;
    const col = await this.vault.decodeCollection(colRaw);
    const hasAlready = existingLinks.some((i) => i.documentId === documentId);
    const nextCount = hasAlready ? existingLinks.length : existingLinks.length + 1;
    const [itemStored, colStored] = await Promise.all([
      this.vault.encodeCollectionItem({
        collectionId,
        documentId,
        assignmentSource: 'manual',
        addedAt: now,
      }),
      this.vault.encodeCollection({
        ...col,
        documentCount: nextCount,
        updatedAt: now,
      }),
    ]);
    await this.db.transaction('rw', [this.db.collections, this.db.collectionItems], async () => {
      await this.db.collectionItems.put(itemStored);
      await this.db.collections.put(colStored);
    });
  }

  async removeDocumentFromCollection(collectionId: string, documentId: string): Promise<void> {
    await this.vault.ensureSynced();
    this.vault.assertReadable();
    const now = Date.now();
    const [colRaw, existingLinks] = await Promise.all([
      this.db.collections.get(collectionId),
      this.db.collectionItems.where('collectionId').equals(collectionId).toArray(),
    ]);
    if (!colRaw) {
      await this.db.collectionItems.delete([collectionId, documentId]);
      return;
    }
    const col = await this.vault.decodeCollection(colRaw);
    const remaining = existingLinks.filter((i) => i.documentId !== documentId).length;
    const colStored =
      col.kind === 'auto' && remaining === 0
        ? null
        : await this.vault.encodeCollection({ ...col, documentCount: remaining, updatedAt: now });

    await this.db.transaction('rw', [this.db.collections, this.db.collectionItems], async () => {
      await this.db.collectionItems.delete([collectionId, documentId]);
      if (!colStored) {
        await this.db.collections.delete(collectionId);
      } else {
        await this.db.collections.put(colStored);
      }
    });
  }

  async mergeCollections(sourceId: string, targetId: string): Promise<void> {
    await this.vault.ensureSynced();
    this.vault.assertReadable();
    if (sourceId === targetId) return;
    const now = Date.now();
    const [srcRaw, dstRaw, srcLinksRaw, dstLinksRaw] = await Promise.all([
      this.db.collections.get(sourceId),
      this.db.collections.get(targetId),
      this.db.collectionItems.where('collectionId').equals(sourceId).toArray(),
      this.db.collectionItems.where('collectionId').equals(targetId).toArray(),
    ]);
    if (!srcRaw || !dstRaw) return;
    const [dst, srcLinks] = await Promise.all([
      this.vault.decodeCollection(dstRaw),
      Promise.all(srcLinksRaw.map((item) => this.vault.decodeCollectionItem(item))),
    ]);
    const targetItemsPlain: CollectionItemRecord[] = srcLinks.map((item) => ({
      collectionId: targetId,
      documentId: item.documentId,
      assignmentSource: 'manual',
      score: item.score,
      addedAt: item.addedAt,
    }));
    const dstIds = new Set(dstLinksRaw.map((i) => i.documentId));
    for (const item of targetItemsPlain) dstIds.add(item.documentId);
    const [targetItemsStored, dstStored] = await Promise.all([
      Promise.all(targetItemsPlain.map((i) => this.vault.encodeCollectionItem(i))),
      this.vault.encodeCollection({
        ...dst,
        kind: 'manual',
        documentCount: dstIds.size,
        updatedAt: now,
      }),
    ]);

    await this.db.transaction('rw', [this.db.collections, this.db.collectionItems], async () => {
      if (targetItemsStored.length > 0) {
        await this.db.collectionItems.bulkPut(targetItemsStored);
      }
      await this.db.collectionItems.where('collectionId').equals(sourceId).delete();
      await this.db.collections.delete(sourceId);
      await this.db.collections.put(dstStored);
    });
  }
}
