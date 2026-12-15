import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPortableBackup, parseAndPreviewBackup, restorePortableBackup } from '@/db/backup';
import {
  decryptAndPreviewEncryptedBackup,
  exportEncryptedBackup,
  restoreEncryptedBackup,
} from '@/db/encrypted-backup';
import { DurableIndexingQueue } from '@/db/queue';
import { RewindRepository } from '@/db/repository';
import { RewindDatabase } from '@/db/schema';
import { VaultLockedError } from '@/db/vault-manager';
import { executeHybridSearch } from '@/search/hybrid-search';
import { KeywordPostingCache } from '@/search/bm25';
import { VectorIndexCache } from '@/search/vector';
import { useRewindStore } from '@/state/useRewindStore';
import type { ChatMessageRecord } from '@/types/domain';
import type { SearchResponsePayload } from '@/types/messages';

const TEST_ITER = 12_000;

async function makeIsolatedRepo(label: string) {
  const db = new RewindDatabase(
    `rewind_adv_${label}_${Date.now()}_${Math.random().toString(36).slice(2)}`,
  );
  const repo = new RewindRepository(db);
  await repo.init();
  return { db, repo, vault: repo.vault };
}

function fakeNormalizedVec(seed: number, dims = 384): Float32Array {
  const out = new Float32Array(dims);
  let norm = 0;
  for (let i = 0; i < dims; i++) {
    const v = Math.sin(seed * 13.37 + i * 0.17);
    out[i] = v;
    norm += v * v;
  }
  const inv = 1 / Math.sqrt(norm || 1);
  for (let i = 0; i < dims; i++) out[i] = (out[i] ?? 0) * inv;
  return out;
}

describe('Adversarial Vault Security Review Regression Suite (Session 6 P0.1)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('Scenario 1 & 2: aborts in-flight search/epoch operations cleanly when vault locks mid-flight', async () => {
    const { db, repo, vault } = await makeIsolatedRepo('lock_mid_search');
    await vault.enableVaultWithMigration('correct-horse-battery-staple', {
      iterations: TEST_ITER,
    });

    await repo.upsertCapturedPage({
      normalizedUrl: 'https://private.example.com/roadmap',
      domain: 'private.example.com',
      title: 'Confidential Merger Roadmap',
      description: 'Acquisition target evaluation',
      text: 'This document covers internal acquisition valuation details and timeline.',
      originalCharCount: 72,
      isTruncated: false,
      visitedAt: Date.now(),
    });

    const startEpoch = vault.getLockEpoch();
    const res = await executeHybridSearch(db, 'acquisition', {
      vault,
      vectorCache: new VectorIndexCache(),
      keywordCache: new KeywordPostingCache(),
      embedQuery: async () => {
        // Simulate manual lock or auto-lock firing while embedding runs
        vault.lock('inactivity_timeout');
        return fakeNormalizedVec(3);
      },
    }).catch((err) => err);

    expect(res).toBeInstanceOf(VaultLockedError);
    expect(() => vault.assertUnlockedEpoch(startEpoch)).toThrow(VaultLockedError);
    await db.delete();
  });

  it('Scenario 3 & 11: indexing job aborts before writing embeddings/graph if vault locks or doc is deleted mid-embedding', async () => {
    const { db, repo, vault } = await makeIsolatedRepo('lock_mid_index');
    await vault.enableVaultWithMigration('vault-pass-1234', { iterations: TEST_ITER });

    const up1 = await repo.upsertCapturedPage({
      normalizedUrl: 'https://docs.example.org/k8s-sec',
      domain: 'docs.example.org',
      title: 'Kubernetes Secret Security',
      description: 'RBAC and etcd encryption notes',
      text: 'Always enable encryption at rest for Kubernetes etcd secrets and restrict RBAC permissions carefully.',
      originalCharCount: 98,
      isTruncated: false,
      visitedAt: Date.now(),
    });

    const queue = new DurableIndexingQueue(
      db,
      repo,
      async () => {
        // Lock midway through async model inference
        vault.lock('manual');
        return { model: 'Xenova/all-MiniLM-L6-v2', vectors: [fakeNormalizedVec(11)] };
      },
      { concurrency: 1 },
    );

    const out = await queue.processAvailableJobs(5);
    expect(out.succeeded).toBe(0);
    expect(await db.embeddings.count()).toBe(0);
    expect(await db.graphEdges.count()).toBe(0);

    const job = await db.indexingJobs.where('documentId').equals(up1.documentId).first();
    expect(job?.status).toBe('queued');
    expect(job?.attempts).toBe(0);

    // Unlock and test concurrent document deletion while embedding runs
    await vault.unlock('vault-pass-1234');
    const queueDel = new DurableIndexingQueue(
      db,
      repo,
      async () => {
        await repo.deleteDocumentCascade(up1.documentId);
        return { model: 'Xenova/all-MiniLM-L6-v2', vectors: [fakeNormalizedVec(12)] };
      },
      { concurrency: 1 },
    );
    await queueDel.processAvailableJobs(5);
    expect(await db.documents.count()).toBe(0);
    expect(await db.embeddings.count()).toBe(0);
    expect(await db.keywordIndex.count()).toBe(0);
    expect(await db.graphEdges.count()).toBe(0);
    await db.delete();
  });

  it('Scenario 4: Zustand store rejects stale async responses returning after VAULT_STATUS_BROADCAST locks UI', async () => {
    const searchPayload: SearchResponsePayload = {
      cleanedQuery: 'secret',
      interpretedFilters: {},
      durationMs: 12,
      usedSemantic: false,
      results: [
        {
          document: {
            id: 'doc_1',
            url: 'https://secret.example.com/item',
            domain: 'secret.example.com',
            title: 'LEAKED TITLE AFTER LOCK',
            description: '',
            text: 'LEAKED BODY',
            category: 'general',
            contentHash: 'h',
            firstVisitedAt: 1,
            lastVisitedAt: 1,
            visitCount: 1,
            wordCount: 2,
            charCount: 11,
            originalCharCount: 11,
            isTruncated: false,
            source: 'captured',
            indexingStatus: 'fully_indexed',
            chunkCount: 1,
            embeddedChunkCount: 1,
            updatedAt: 1,
          },
          score: 0.9,
          keywordScore: 0.9,
          semanticScore: 0,
          snippet: 'LEAKED SNIPPET',
          matchedTerms: ['secret'],
          matchSource: 'keyword',
        },
      ],
    };

    let resolveLateResponse!: (val: { ok: true; data: SearchResponsePayload }) => void;
    const deferredMessage = new Promise<{ ok: true; data: SearchResponsePayload }>((resolve) => {
      resolveLateResponse = resolve;
    });

    (globalThis as unknown as { chrome: unknown }).chrome = {
      runtime: {
        sendMessage: vi.fn((msg: { type: string }) => {
          if (msg.type === 'SEARCH_MEMORIES') return deferredMessage;
          return Promise.resolve({ ok: true, data: {} });
        }),
        onMessage: { addListener: vi.fn() },
      },
    };

    useRewindStore.setState({
      vaultStatus: { state: 'unlocked', autoLockMinutes: 15, hasRecoveryKey: true },
      vaultEpoch: 1,
      searchResults: [],
      searchQuery: 'secret',
      isSearching: false,
    });

    const pendingSearch = useRewindStore.getState().runSearch('secret');

    // Simulate vault locking while SEARCH_MEMORIES is still awaiting IPC response
    useRewindStore.setState((s) => ({
      vaultStatus: { state: 'locked', autoLockMinutes: 15, hasRecoveryKey: true, lastLockedReason: 'manual' },
      vaultEpoch: s.vaultEpoch + 1,
      searchResults: [],
      isSearching: false,
    }));

    // Now the stale IPC response arrives with decrypted content
    resolveLateResponse({ ok: true, data: searchPayload });
    await pendingSearch;

    // UI store MUST remain wiped and never repopulated
    expect(useRewindStore.getState().searchResults).toHaveLength(0);
    expect(useRewindStore.getState().isSearching).toBe(false);
  });

  it('Scenario 5 & 8: serializes concurrent vault lifecycle operations cleanly via lifecycle mutex', async () => {
    const { db, repo, vault } = await makeIsolatedRepo('concurrent_lifecycle');
    await repo.upsertCapturedPage({
      normalizedUrl: 'https://example.org/one',
      domain: 'example.org',
      title: 'First Page',
      description: 'Desc',
      text: 'Some initial text for encryption migration serialization test.',
      originalCharCount: 60,
      isTruncated: false,
      visitedAt: Date.now(),
    });

    // Launch two competing enableVaultWithMigration calls concurrently (e.g., two views)
    const [r1, r2] = await Promise.allSettled([
      vault.enableVaultWithMigration('pass-one-1234', { iterations: TEST_ITER }),
      vault.enableVaultWithMigration('pass-two-5678', { iterations: TEST_ITER }),
    ]);

    expect(r1.status).toBe('fulfilled');
    expect(r2.status).toBe('rejected'); // Second serialized call sees state != unconfigured
    expect(await vault.inspectUnencryptedRecordsCount()).toBe(0);

    // Concurrent unlock + password change also serialize safely
    vault.lock('manual');
    const u1 = await vault.unlock('pass-one-1234');
    expect(u1.state).toBe('unlocked');
    await Promise.all([
      vault.changePassword('pass-one-1234', 'pass-three-9012'),
      vault.changePassword('pass-three-9012', 'pass-four-3456'),
    ]);

    vault.lock('manual');
    const u2 = await vault.unlock('pass-four-3456');
    expect(u2.state).toBe('unlocked');
    await db.delete();
  });

  it('Scenario 6: interrupted migration clears keys from RAM and O(N) disablement decrypts cleanly', async () => {
    const { db, repo, vault } = await makeIsolatedRepo('interrupted_decrypt');
    for (let i = 0; i < 6; i++) {
      await repo.upsertCapturedPage({
        normalizedUrl: `https://example.org/p/${i}`,
        domain: 'example.org',
        title: `Doc ${i}`,
        description: `Desc ${i}`,
        text: `Content payload number ${i} verifying interrupted migration safety.`,
        originalCharCount: 64,
        isTruncated: false,
        visitedAt: Date.now() + i,
      });
    }

    const partial = await vault.enableVaultWithMigration('vault-pass-9876', {
      iterations: TEST_ITER,
      maxBatchesBeforeAbortForTest: 1,
    });
    expect(partial.status.state).toBe('migrating_encrypt');
    // Keys must NOT linger unlocked in memory when migration aborted before completion
    expect(vault.isUnlocked()).toBe(false);

    const resumed = await vault.resumeEncryptMigration('vault-pass-9876');
    expect(resumed.state).toBe('unlocked');
    expect(await vault.inspectUnencryptedRecordsCount()).toBe(0);

    const disabled = await vault.disableVaultAndDecrypt('vault-pass-9876');
    expect(disabled.state).toBe('unconfigured');
    expect(await db.documents.filter((d) => Boolean(d.enc)).count()).toBe(0);
    expect(await db.documents.count()).toBe(6);
    await db.delete();
  });

  it('Scenario 7: backup restore aborts if vault locks mid-restore', async () => {
    const { db, repo, vault } = await makeIsolatedRepo('restore_lock_race');
    await vault.enableVaultWithMigration('backup-vault-pass', { iterations: TEST_ITER });

    const payload = await createPortableBackup(db, { includeEmbeddings: false, includeConversations: true }, vault);
    payload.documents.push(
      {
        id: 'doc_restored_1',
        url: 'https://restored.example.org/1',
        domain: 'restored.example.org',
        title: 'Restored One',
        description: '',
        text: 'Restored body text one',
        category: 'general',
        contentHash: 'hr1',
        firstVisitedAt: 100,
        lastVisitedAt: 100,
        visitCount: 1,
        wordCount: 4,
        charCount: 22,
        originalCharCount: 22,
        isTruncated: false,
        source: 'captured',
        indexingStatus: 'keyword_indexed',
        chunkCount: 0,
        embeddedChunkCount: 0,
        updatedAt: 100,
      },
      {
        id: 'doc_restored_2',
        url: 'https://restored.example.org/2',
        domain: 'restored.example.org',
        title: 'Restored Two',
        description: '',
        text: 'Restored body text two',
        category: 'general',
        contentHash: 'hr2',
        firstVisitedAt: 101,
        lastVisitedAt: 101,
        visitCount: 1,
        wordCount: 4,
        charCount: 22,
        originalCharCount: 22,
        isTruncated: false,
        source: 'captured',
        indexingStatus: 'keyword_indexed',
        chunkCount: 0,
        embeddedChunkCount: 0,
        updatedAt: 101,
      },
    );

    const restoreErr = await restorePortableBackup(db, payload, {
      vault,
      onProgress: (pct) => {
        if (pct > 0) vault.lock('manual');
      },
    }).catch((err) => err);

    expect(restoreErr).toBeInstanceOf(VaultLockedError);
    await db.delete();
  });

  it('Scenario 8 & 9: rejects locked non-theme settings changes, excessive backup KDF iterations, and deep prototype pollution', async () => {
    const { db, repo, vault } = await makeIsolatedRepo('kdf_and_settings');
    await vault.enableVaultWithMigration('settings-vault-pass', { iterations: TEST_ITER });
    vault.lock('manual');

    // Locked settings: theme allowed, auto-lock/retention/model mutation rejected
    const themeUpdated = await repo.updateSettings({ theme: 'dark' });
    expect(themeUpdated.theme).toBe('dark');
    await expect(repo.updateSettings({ vaultAutoLockMinutes: 0 })).rejects.toThrow(VaultLockedError);
    await expect(repo.updateSettings({ retentionDays: 1 })).rejects.toThrow(VaultLockedError);

    // Crafted backup requesting > MAX_ACCEPTED_ITERATIONS (1,000,001) must fail fast without PBKDF2
    const craftedEnv = JSON.stringify({
      format: 'rewind-encrypted-backup',
      version: 1,
      kdf: 'PBKDF2-SHA256',
      iterations: 1_500_000,
      saltB64: 'AAAAAAAAAAAAAAAAAAAAAA==',
      cipher: 'AES-GCM-256',
      ivB64: 'AAAAAAAAAAAAAAAA',
      ciphertextB64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      exportedAt: new Date().toISOString(),
      includesEmbeddings: false,
      includesConversations: false,
    });
    const kdfPreview = await decryptAndPreviewEncryptedBackup(craftedEnv, 'any-pass');
    expect(kdfPreview.valid).toBe(false);
    expect(kdfPreview.errors[0]).toMatch(/out of allowed bounds/i);

    // Prototype pollution past array index 50 MUST be detected & rejected
    const poisonedArray = Array.from({ length: 65 }, (_, idx) =>
      idx === 60 ? JSON.parse('{"__proto__":{"polluted":true}}') : { title: `x${idx}` },
    );
    const protoPreview = parseAndPreviewBackup(
      JSON.stringify({
        format: 'rewind-backup',
        documents: poisonedArray,
      }),
    );
    expect(protoPreview.valid).toBe(false);
    expect(protoPreview.errors[0]).toMatch(/prototype/i);
    await db.delete();
  });

  it('Scenario 10 & 12: canary sweep across ALL Dexie tables + settings + redacted citations after vault encryption & reset', async () => {
    const { db, repo, vault } = await makeIsolatedRepo('canary_sweep');
    const CANARIES = [
      'CANARY_SECRET_DOC_TOKEN_101',
      'https://canary-bank.invalid/statement/999',
      'CANARY_PDF_SECRET_202',
      'CANARY_COLLECTION_NAME_303',
      'CANARY_AI_CONVERSATION_404',
      'AIzaSyCanarySecretGeminiKey505',
      'canary-disabled.example.net',
      'canary-blocked.example.net',
    ];

    await repo.updateSettings({
      geminiApiKey: 'AIzaSyCanarySecretGeminiKey505',
      perSiteDisabledDomains: ['canary-disabled.example.net'],
    });
    await repo.addBlockedDomain('canary-blocked.example.net', 'user');

    const up = await repo.upsertCapturedPage({
      normalizedUrl: 'https://canary-bank.invalid/statement/999',
      domain: 'canary-bank.invalid',
      title: 'CANARY_SECRET_DOC_TOKEN_101',
      description: 'CANARY_SECRET_DOC_TOKEN_101 desc',
      text: 'First version containing CANARY_SECRET_DOC_TOKEN_101 and technical terms like kubernetes.',
      originalCharCount: 89,
      isTruncated: false,
      visitedAt: 1000,
    });
    // Create second page version so documentVersions table is populated too
    await repo.upsertCapturedPage({
      normalizedUrl: 'https://canary-bank.invalid/statement/999',
      domain: 'canary-bank.invalid',
      title: 'CANARY_SECRET_DOC_TOKEN_101',
      description: 'CANARY_SECRET_DOC_TOKEN_101 desc',
      text: 'Updated version adding CANARY_PDF_SECRET_202 alongside CANARY_SECRET_DOC_TOKEN_101.',
      originalCharCount: 85,
      isTruncated: false,
      visitedAt: 2000,
    });

    const col = await repo.createCollection('CANARY_COLLECTION_NAME_303');
    await repo.addDocumentToCollection(col.id, up.documentId);

    const userMsg: ChatMessageRecord = {
      id: 'm1',
      conversationId: 'conv_canary',
      role: 'user',
      content: 'Find CANARY_AI_CONVERSATION_404',
      mode: 'local_extractive',
      citations: [],
      createdAt: 3000,
    };
    const asstMsg: ChatMessageRecord = {
      id: 'm2',
      conversationId: 'conv_canary',
      role: 'assistant',
      content: 'Matched [1] CANARY_SECRET_DOC_TOKEN_101.',
      mode: 'local_extractive',
      citations: [
        {
          documentId: up.documentId,
          title: 'CANARY_SECRET_DOC_TOKEN_101',
          url: 'https://canary-bank.invalid/statement/999',
          domain: 'canary-bank.invalid',
          snippet: 'CANARY_SECRET_DOC_TOKEN_101',
          visitedAt: 2000,
        },
      ],
      createdAt: 3001,
    };
    await repo.saveConversationTurn('conv_canary', 'CANARY_AI_CONVERSATION_404', userMsg, asstMsg);

    const { status, recoveryKey } = await vault.enableVaultWithMigration('canary-master-pass', {
      iterations: TEST_ITER,
      includeRecoveryKey: true,
    });
    expect(status.state).toBe('unlocked');
    expect(recoveryKey).toBeTruthy();

    // Verify recoveryKey NEVER leaks in status or plaintext/encrypted export metadata
    expect(JSON.stringify(vault.getStatus())).not.toContain(recoveryKey!);
    const encBackup = await exportEncryptedBackup(
      db,
      'backup-pass-canary',
      { includeEmbeddings: false, includeConversations: true, iterations: TEST_ITER },
      vault,
    );
    expect(JSON.stringify(encBackup)).not.toContain('AIzaSyCanary');
    expect(JSON.stringify(encBackup)).not.toContain(recoveryKey!);

    // Lock vault and sweep EVERY raw row in EVERY IndexedDB table for canary strings
    vault.lock('manual');
    const allTables = [
      db.documents,
      db.visits,
      db.chunks,
      db.embeddings,
      db.keywordIndex,
      db.collections,
      db.collectionItems,
      db.graphEdges,
      db.documentVersions,
      db.blockedDomains,
      db.conversations,
      db.messages,
      db.settings,
      db.schemaMeta,
    ];
    for (const table of allTables) {
      const rows = await table.toArray();
      const dumped = JSON.stringify(rows);
      for (const canary of CANARIES) {
        expect(dumped).not.toContain(canary);
      }
    }
    expect(await vault.inspectUnencryptedRecordsCount()).toBe(0);

    // Recovery key reset flow + factory reset
    const recStatus = await vault.recoverWithKeyAndResetPassword(
      recoveryKey!,
      'new-master-pass-999',
    );
    expect(recStatus.state).toBe('unlocked');
    await repo.clearAllData(true);
    expect(vault.getStatus().state).toBe('unconfigured');
    expect(await db.schemaMeta.get('vault_header')).toBeUndefined();
    await db.delete();
  });
});
