import { chunkDocumentText, chunkPdfPages } from '@/capture/chunker';
import { computeTextDiff, type TextVersionDiff } from '@/capture/version-diff';
import { computeContentHash, computeDocumentId } from '@/capture/hash';
import { classifyPageCategory } from '@/capture/categorizer';
import { normalizeDomainRule } from '@/privacy/sensitive-rules';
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
  IndexingJobRecord,
  KeywordIndexEntry,
  PageCategory,
  RewindSettings,
  StorageStats,
  VisitRecord,
} from '@/types/domain';
import { createPortableBackup } from './backup';
import { DEFAULT_SETTINGS, initializeDatabaseMetadata, type RewindDatabase } from './schema';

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
  constructor(private readonly db: RewindDatabase) {}

  async init(): Promise<void> {
    await initializeDatabaseMetadata(this.db);
  }

  async getSettings(): Promise<RewindSettings> {
    const existing = await this.db.settings.get('singleton');
    if (existing) return existing;
    const created: RewindSettings = { ...DEFAULT_SETTINGS, updatedAt: Date.now() };
    await this.db.settings.put(created);
    return created;
  }

  async updateSettings(patch: Partial<Omit<RewindSettings, 'id'>>): Promise<RewindSettings> {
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
    await this.db.settings.put(next);
    return next;
  }

  async getBlockedDomains(): Promise<BlockedDomainRecord[]> {
    return this.db.blockedDomains.orderBy('addedAt').reverse().toArray();
  }

  async addBlockedDomain(rawDomain: string, reason: 'user' | 'default_sensitive' = 'user'): Promise<BlockedDomainRecord | null> {
    const domain = normalizeDomainRule(rawDomain);
    if (!domain) return null;
    const record: BlockedDomainRecord = { domain, reason, addedAt: Date.now() };
    await this.db.blockedDomains.put(record);
    return record;
  }

  async removeBlockedDomain(rawDomain: string): Promise<void> {
    const domain = normalizeDomainRule(rawDomain);
    if (!domain) return;
    await this.db.blockedDomains.delete(domain);
  }

  async upsertCapturedPage(input: UpsertCapturedPageInput): Promise<UpsertCapturedPageResult> {
    const now = input.visitedAt ?? Date.now();
    const documentId = await computeDocumentId(input.normalizedUrl);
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
        this.db.settings,
      ],
      async () => {
        const existing = await this.db.documents.get(documentId);
        const settingsRow = await this.db.settings.get('singleton');
        const maxVersions = Math.max(0, Math.min(20, settingsRow?.maxVersionsPerDoc ?? 5));

        const visit: VisitRecord = {
          documentId,
          url: input.normalizedUrl,
          domain: input.domain,
          visitedAt: now,
          referrerDomain: input.referrerDomain,
          source: 'captured',
        };
        await this.db.visits.add(visit);

        if (
          existing &&
          existing.source === 'captured' &&
          existing.contentHash === contentHash &&
          existing.chunkCount > 0
        ) {
          await this.db.documents.update(documentId, {
            lastVisitedAt: Math.max(existing.lastVisitedAt, now),
            visitCount: existing.visitCount + 1,
            updatedAt: now,
          });
          return {
            documentId,
            deduplicatedContent: true,
            chunkCount: existing.chunkCount,
          };
        }

        // Preserve previous meaningful version snapshot ONLY when contentHash changed on revisit
        if (
          existing &&
          existing.source === 'captured' &&
          existing.contentHash !== contentHash &&
          existing.text.trim().length > 0 &&
          maxVersions > 0
        ) {
          const snapshot: DocumentVersionRecord = {
            id: `ver_${documentId}_${existing.lastVisitedAt}_${existing.contentHash.slice(0, 8)}`,
            documentId,
            title: existing.title,
            description: existing.description,
            text: existing.text,
            contentHash: existing.contentHash,
            charCount: existing.charCount,
            capturedAt: existing.lastVisitedAt,
          };
          await this.db.documentVersions.put(snapshot);

          const storedVersions = await this.db.documentVersions
            .where('documentId')
            .equals(documentId)
            .sortBy('capturedAt');
          if (storedVersions.length > maxVersions) {
            const excessIds = storedVersions
              .slice(0, storedVersions.length - maxVersions)
              .map((v) => v.id);
            await this.db.documentVersions.bulkDelete(excessIds);
          }
        }

        // Content is new, updated, or upgrading from history_import metadata_only
        await this.db.chunks.where('documentId').equals(documentId).delete();
        await this.db.embeddings.where('documentId').equals(documentId).delete();
        await this.db.keywordIndex.where('documentId').equals(documentId).delete();
        await this.db.indexingJobs
          .where('documentId')
          .equals(documentId)
          .and((job) => job.status === 'queued' || job.status === 'processing')
          .modify({ status: 'cancelled', updatedAt: now });

        const rawChunks = chunkDocumentText(input.title, input.text, {
          targetTokens: 256,
          overlapTokens: 32,
        });

        const chunkRecords: ChunkRecord[] = rawChunks.map((c) => ({
          id: `${documentId}#${c.chunkIndex}`,
          documentId,
          chunkIndex: c.chunkIndex,
          text: c.text,
          tokenCount: c.tokenCount,
          charStart: c.charStart,
          charEnd: c.charEnd,
          heading: c.heading,
        }));

        const keywordEntries = buildKeywordEntries(
          documentId,
          input.title,
          `${input.description}\n${input.text}`,
          input.domain,
        );

        const wordCount = input.text.trim() ? input.text.trim().split(/\s+/).length : 0;

        const docRecord: DocumentRecord = {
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
          indexingStatus: chunkRecords.length > 0 ? 'keyword_indexed' : 'fully_indexed',
          chunkCount: chunkRecords.length,
          embeddedChunkCount: 0,
          updatedAt: now,
        };

        await this.db.documents.put(docRecord);
        if (chunkRecords.length > 0) {
          await this.db.chunks.bulkPut(chunkRecords);
        }
        if (keywordEntries.length > 0) {
          await this.db.keywordIndex.bulkPut(keywordEntries);
        }

        let enqueuedJobId: string | undefined;
        if (chunkRecords.length > 0) {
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
          chunkCount: chunkRecords.length,
        };
      },
    );
  }

  /**
   * Stores an extracted local or public HTTP/HTTPS PDF document with page-numbered chunks,
   * keyword index entries, and an asynchronous embedding job.
   */
  async upsertPdfDocument(input: UpsertPdfDocumentInput): Promise<UpsertCapturedPageResult> {
    const now = input.visitedAt ?? Date.now();
    const fullText = input.pages.map((p) => `[Page ${p.pageNumber}]\n${p.text}`).join('\n\n');
    const contentHash = await computeContentHash(input.title, fullText);
    const effectiveUrl =
      input.sourceType === 'pdf_file'
        ? `local-pdf://${contentHash.slice(0, 16)}/${encodeURIComponent(input.fileName)}`
        : input.normalizedUrl;
    const documentId = await computeDocumentId(effectiveUrl);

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
        const existing = await this.db.documents.get(documentId);

        await this.db.visits.add({
          documentId,
          url: effectiveUrl,
          domain: input.domain,
          visitedAt: now,
          source: input.sourceType,
        });

        if (existing && existing.contentHash === contentHash && existing.chunkCount > 0) {
          await this.db.documents.update(documentId, {
            lastVisitedAt: Math.max(existing.lastVisitedAt, now),
            visitCount: existing.visitCount + 1,
            updatedAt: now,
          });
          return {
            documentId,
            deduplicatedContent: true,
            chunkCount: existing.chunkCount,
          };
        }

        await this.db.chunks.where('documentId').equals(documentId).delete();
        await this.db.embeddings.where('documentId').equals(documentId).delete();
        await this.db.keywordIndex.where('documentId').equals(documentId).delete();
        await this.db.indexingJobs
          .where('documentId')
          .equals(documentId)
          .and((job) => job.status === 'queued' || job.status === 'processing')
          .modify({ status: 'cancelled', updatedAt: now });

        const rawChunks = chunkPdfPages(input.title, input.pages, {
          targetTokens: 256,
          overlapTokens: 32,
          maxChunksPerDocument: 120,
        });

        const chunkRecords: ChunkRecord[] = rawChunks.map((c) => ({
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

        const keywordEntries = buildKeywordEntries(documentId, input.title, fullText, input.domain);
        const wordCount = fullText.trim() ? fullText.trim().split(/\s+/).length : 0;

        const docRecord: DocumentRecord = {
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
          indexingStatus: chunkRecords.length > 0 ? 'keyword_indexed' : 'metadata_only',
          chunkCount: chunkRecords.length,
          embeddedChunkCount: 0,
          pdfMeta: {
            pageCount: input.pageCount,
            indexedPages: input.indexedPages,
            fileSizeBytes: input.fileSizeBytes,
            isScannedLikely: input.isScannedLikely,
          },
          updatedAt: now,
        };

        await this.db.documents.put(docRecord);
        if (chunkRecords.length > 0) {
          await this.db.chunks.bulkPut(chunkRecords);
        }
        if (keywordEntries.length > 0) {
          await this.db.keywordIndex.bulkPut(keywordEntries);
        }

        let enqueuedJobId: string | undefined;
        if (chunkRecords.length > 0) {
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
          chunkCount: chunkRecords.length,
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
    let imported = 0;
    let skippedExisting = 0;

    for (const item of items) {
      const documentId = await computeDocumentId(item.normalizedUrl);
      const existing = await this.db.documents.get(documentId);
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
      const keywordEntries = buildKeywordEntries(documentId, title, '', item.domain);

      await this.db.transaction(
        'rw',
        [this.db.documents, this.db.visits, this.db.keywordIndex],
        async () => {
          const docRecord: DocumentRecord = {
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
          await this.db.documents.put(docRecord);
          await this.db.visits.add({
            documentId,
            url: item.normalizedUrl,
            domain: item.domain,
            visitedAt: item.visitedAt,
            source: 'history_import',
          });
          await this.db.keywordIndex.where('documentId').equals(documentId).delete();
          if (keywordEntries.length > 0) {
            await this.db.keywordIndex.bulkPut(keywordEntries);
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
    const now = Date.now();
    await this.db.transaction(
      'rw',
      [this.db.embeddings, this.db.documents],
      async () => {
        const doc = await this.db.documents.get(documentId);
        if (!doc) return; // Document was deleted while embedding ran

        const records: EmbeddingRecord[] = embeddings.map((e) => {
          const copy = new Float32Array(e.vector);
          return {
            chunkId: e.chunkId,
            documentId,
            model,
            dimensions: copy.length,
            vector: copy.buffer,
            createdAt: now,
          };
        });

        await this.db.embeddings.where('documentId').equals(documentId).delete();
        if (records.length > 0) {
          await this.db.embeddings.bulkPut(records);
        }

        await this.db.documents.update(documentId, {
          embeddedChunkCount: records.length,
          indexingStatus:
            records.length >= doc.chunkCount && doc.chunkCount > 0 ? 'fully_indexed' : 'keyword_indexed',
          updatedAt: now,
        });
      },
    );
  }

  async migrateEmbeddingModel(targetModelId: string): Promise<{
    previousModelId: string;
    requeuedDocuments: number;
  }> {
    const now = Date.now();
    const current = await this.getSettings();
    const previousModelId = current.embeddingModel;

    return this.db.transaction(
      'rw',
      [this.db.settings, this.db.documents, this.db.embeddings, this.db.indexingJobs],
      async () => {
        await this.db.settings.put({
          ...current,
          embeddingModel: targetModelId,
          updatedAt: now,
        });

        // Remove incompatible embeddings from prior models while preserving all documents, visits, chunks, and keyword index
        await this.db.embeddings.filter((e) => e.model !== targetModelId).delete();

        // Cancel pending/processing jobs from prior model runs
        await this.db.indexingJobs
          .filter((j) => j.status === 'queued' || j.status === 'processing')
          .modify({ status: 'cancelled', updatedAt: now });

        const docs = await this.db.documents.toArray();
        let requeuedDocuments = 0;

        for (const doc of docs) {
          if (doc.chunkCount <= 0) continue;
          const matchingEmbCount = await this.db.embeddings
            .where('documentId')
            .equals(doc.id)
            .and((e) => e.model === targetModelId)
            .count();

          if (matchingEmbCount >= doc.chunkCount) {
            await this.db.documents.update(doc.id, {
              embeddedChunkCount: matchingEmbCount,
              indexingStatus: 'fully_indexed',
              updatedAt: now,
            });
          } else {
            await this.db.documents.update(doc.id, {
              embeddedChunkCount: matchingEmbCount,
              indexingStatus: 'keyword_indexed',
              updatedAt: now,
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
        const existing = await this.db.documents.get(documentId);
        if (!existing) return false;

        await this.db.documents.delete(documentId);
        await this.db.visits.where('documentId').equals(documentId).delete();
        await this.db.chunks.where('documentId').equals(documentId).delete();
        await this.db.embeddings.where('documentId').equals(documentId).delete();
        await this.db.keywordIndex.where('documentId').equals(documentId).delete();
        await this.db.indexingJobs.where('documentId').equals(documentId).delete();
        await this.db.graphEdges.where('sourceDocId').equals(documentId).delete();
        await this.db.graphEdges.where('targetDocId').equals(documentId).delete();
        await this.db.documentVersions.where('documentId').equals(documentId).delete();

        const links = await this.db.collectionItems.where('documentId').equals(documentId).toArray();
        if (links.length > 0) {
          await this.db.collectionItems.where('documentId').equals(documentId).delete();
          for (const link of links) {
            const remainingCount = await this.db.collectionItems
              .where('collectionId')
              .equals(link.collectionId)
              .count();
            const col = await this.db.collections.get(link.collectionId);
            if (!col) continue;
            if (col.kind === 'auto' && remainingCount === 0) {
              await this.db.collections.delete(col.id);
            } else {
              await this.db.collections.update(col.id, {
                documentCount: remainingCount,
                updatedAt: Date.now(),
              });
            }
          }
        }

        // Scrub deleted memory citations AND stored answer excerpts from conversation messages
        await this.db.messages
          .filter((m) => m.citations.some((c) => c.documentId === documentId))
          .modify((msg) => {
            const removed = msg.citations.filter((c) => c.documentId === documentId);
            msg.citations = msg.citations.filter((c) => c.documentId !== documentId);
            if (msg.role === 'assistant' && removed.length > 0) {
              if (msg.citations.length === 0) {
                msg.content =
                  '[Response redacted: referenced browsing memory was deleted by the user.]';
              } else {
                // Remove lines citing the deleted title/domain/snippet so deleted info does not persist
                const lines = msg.content.split('\n');
                const filteredLines = lines.filter(
                  (line) =>
                    !removed.some(
                      (c) =>
                        (c.title && line.includes(c.title)) ||
                        (c.snippet && c.snippet.length >= 16 && line.includes(c.snippet.slice(0, 32))),
                    ),
                );
                msg.content =
                  filteredLines.join('\n').trim() ||
                  '[Response partially redacted after memory deletion.]';
              }
            }
          });
        return true;
      },
    );
  }

  async clearAllData(resetSettings = false): Promise<void> {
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
        }
      },
    );
  }

  async enforceRetentionAndBudget(now = Date.now()): Promise<{ deletedCount: number }> {
    const settings = await this.getSettings();
    let deletedCount = 0;

    // 1. Time-based retention cleanup
    if (settings.retentionDays > 0) {
      const cutoff = now - settings.retentionDays * 24 * 60 * 60 * 1000;
      const expiredDocs = await this.db.documents.where('lastVisitedAt').below(cutoff).toArray();
      for (const doc of expiredDocs) {
        if (await this.deleteDocumentCascade(doc.id)) {
          deletedCount++;
        }
      }
    }

    // 2. Storage budget cleanup (evict oldest visited documents if above budget)
    const budgetBytes = Math.max(10, settings.storageBudgetMb) * 1024 * 1024;
    let stats = await this.getStorageStats();
    if (stats.estimatedBytes > budgetBytes) {
      const oldestFirst = await this.db.documents.orderBy('lastVisitedAt').toArray();
      for (const doc of oldestFirst) {
        if (stats.estimatedBytes <= budgetBytes) break;
        const approxDocBytes =
          doc.charCount * 2 + doc.chunkCount * (384 * 4 + 600) + 1024;
        if (await this.deleteDocumentCascade(doc.id)) {
          deletedCount++;
          stats.estimatedBytes = Math.max(0, stats.estimatedBytes - approxDocBytes);
        }
      }
    }

    return { deletedCount };
  }

  async getStorageStats(): Promise<StorageStats> {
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
      const [docs, versions] = await Promise.all([
        this.db.documents.toArray(),
        this.db.documentVersions.toArray(),
      ]);
      const textBytes = docs.reduce((sum, d) => sum + d.charCount * 2 + d.title.length * 2 + 512, 0);
      const versionBytes = versions.reduce((sum, v) => sum + v.charCount * 2 + 256, 0);
      const vectorBytes = embeddingCount * 384 * 4;
      const chunkBytes = chunkCount * 700;
      estimatedBytes = textBytes + versionBytes + vectorBytes + chunkBytes;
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
    const limit = options.limit ?? 50;
    const offset = options.offset ?? 0;

    let allDocs = await this.db.documents.orderBy('lastVisitedAt').reverse().toArray();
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
      visitsByDoc[doc.id] = await this.db.visits
        .where('documentId')
        .equals(doc.id)
        .reverse()
        .limit(10)
        .toArray();
    }

    return { documents: sliced, visitsByDoc, total };
  }

  async listConversations(): Promise<ConversationRecord[]> {
    return this.db.conversations.orderBy('updatedAt').reverse().toArray();
  }

  async getConversationMessages(conversationId: string): Promise<ChatMessageRecord[]> {
    return this.db.messages.where('conversationId').equals(conversationId).sortBy('createdAt');
  }

  async saveConversationTurn(
    conversationId: string,
    title: string,
    userMessage: ChatMessageRecord,
    assistantMessage: ChatMessageRecord,
  ): Promise<void> {
    const now = Date.now();
    await this.db.transaction('rw', [this.db.conversations, this.db.messages], async () => {
      const existing = await this.db.conversations.get(conversationId);
      await this.db.conversations.put({
        id: conversationId,
        title: existing?.title ?? title.slice(0, 80),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      });
      await this.db.messages.bulkPut([userMessage, assistantMessage]);
    });
  }

  async deleteConversation(conversationId: string): Promise<void> {
    await this.db.transaction('rw', [this.db.conversations, this.db.messages], async () => {
      await this.db.conversations.delete(conversationId);
      await this.db.messages.where('conversationId').equals(conversationId).delete();
    });
  }

  async renameConversation(conversationId: string, rawTitle: string): Promise<ConversationRecord | null> {
    const title = rawTitle.trim().slice(0, 100);
    if (!title) throw new Error('Conversation title cannot be empty.');
    const existing = await this.db.conversations.get(conversationId);
    if (!existing) return null;
    const updated: ConversationRecord = {
      ...existing,
      title,
      updatedAt: Date.now(),
    };
    await this.db.conversations.put(updated);
    return updated;
  }

  async getDocumentVersions(documentId: string): Promise<{
    versions: Array<DocumentVersionRecord & { diffFromPreviousOrCurrent: TextVersionDiff }>;
  }> {
    const [current, stored] = await Promise.all([
      this.db.documents.get(documentId),
      this.db.documentVersions.where('documentId').equals(documentId).sortBy('capturedAt'),
    ]);
    if (!current || stored.length === 0) {
      return { versions: [] };
    }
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
    const backup = await createPortableBackup(this.db, {
      includeEmbeddings: Boolean(options.includeEmbeddings),
      includeConversations: options.includeConversations ?? true,
    });
    return backup as unknown as Record<string, unknown>;
  }

  async listCollections(): Promise<CollectionRecord[]> {
    const all = await this.db.collections.toArray();
    all.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'manual' ? -1 : 1;
      return b.updatedAt - a.updatedAt;
    });
    return all.filter((c) => c.kind === 'manual' || c.documentCount >= 2);
  }

  async getCollectionDocuments(collectionId: string): Promise<DocumentRecord[]> {
    const links = await this.db.collectionItems.where('collectionId').equals(collectionId).toArray();
    if (links.length === 0) return [];
    const docs = (await this.db.documents.bulkGet(links.map((l) => l.documentId))).filter(
      Boolean,
    ) as DocumentRecord[];
    docs.sort((a, b) => b.lastVisitedAt - a.lastVisitedAt);
    return docs;
  }

  async createCollection(rawName: string): Promise<CollectionRecord> {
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
    await this.db.collections.put(record);
    return record;
  }

  async renameCollection(collectionId: string, rawName: string): Promise<CollectionRecord | null> {
    const name = rawName.trim().slice(0, 80);
    if (!name) throw new Error('Collection name cannot be empty.');
    const existing = await this.db.collections.get(collectionId);
    if (!existing) return null;
    // Renaming converts an auto-suggested cluster into an explicit user-curated collection
    const updated: CollectionRecord = {
      ...existing,
      name,
      kind: 'manual',
      updatedAt: Date.now(),
    };
    await this.db.collections.put(updated);
    return updated;
  }

  async deleteCollection(collectionId: string, deleteMemories = false): Promise<void> {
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
    const now = Date.now();
    await this.db.transaction(
      'rw',
      [this.db.collections, this.db.collectionItems, this.db.documents],
      async () => {
        const [col, doc] = await Promise.all([
          this.db.collections.get(collectionId),
          this.db.documents.get(documentId),
        ]);
        if (!col || !doc) return;
        await this.db.collectionItems.put({
          collectionId,
          documentId,
          assignmentSource: 'manual',
          addedAt: now,
        });
        const count = await this.db.collectionItems.where('collectionId').equals(collectionId).count();
        await this.db.collections.update(collectionId, {
          documentCount: count,
          updatedAt: now,
        });
      },
    );
  }

  async removeDocumentFromCollection(collectionId: string, documentId: string): Promise<void> {
    const now = Date.now();
    await this.db.transaction('rw', [this.db.collections, this.db.collectionItems], async () => {
      await this.db.collectionItems.delete([collectionId, documentId]);
      const col = await this.db.collections.get(collectionId);
      if (!col) return;
      const count = await this.db.collectionItems.where('collectionId').equals(collectionId).count();
      if (col.kind === 'auto' && count === 0) {
        await this.db.collections.delete(collectionId);
      } else {
        await this.db.collections.update(collectionId, {
          documentCount: count,
          updatedAt: now,
        });
      }
    });
  }

  async mergeCollections(sourceId: string, targetId: string): Promise<void> {
    if (sourceId === targetId) return;
    const now = Date.now();
    await this.db.transaction('rw', [this.db.collections, this.db.collectionItems], async () => {
      const [src, dst] = await Promise.all([
        this.db.collections.get(sourceId),
        this.db.collections.get(targetId),
      ]);
      if (!src || !dst) return;
      const items = await this.db.collectionItems.where('collectionId').equals(sourceId).toArray();
      const targetItems: CollectionItemRecord[] = items.map((item) => ({
        collectionId: targetId,
        documentId: item.documentId,
        assignmentSource: 'manual',
        score: item.score,
        addedAt: item.addedAt,
      }));
      if (targetItems.length > 0) {
        await this.db.collectionItems.bulkPut(targetItems);
      }
      await this.db.collectionItems.where('collectionId').equals(sourceId).delete();
      await this.db.collections.delete(sourceId);
      const count = await this.db.collectionItems.where('collectionId').equals(targetId).count();
      await this.db.collections.update(targetId, {
        kind: 'manual',
        documentCount: count,
        updatedAt: now,
      });
    });
  }
}
