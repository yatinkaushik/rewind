import { describe, expect, it } from 'vitest';
import {
  CALIBRATED_PBKDF2_ITERATIONS,
  buildRecordAad,
  createVaultHeader,
  decryptJsonPayload,
  encryptJsonPayload,
  fromBase64,
  hmacBlindToken,
  toBase64,
  unwrapVaultWithPassword,
} from '@/crypto/vault-crypto';
import {
  decryptAndPreviewEncryptedBackup,
  exportEncryptedBackup,
  restoreEncryptedBackup,
} from '@/db/encrypted-backup';
import { DurableIndexingQueue } from '@/db/queue';
import { RewindRepository } from '@/db/repository';
import { RewindDatabase } from '@/db/schema';
import { VaultLockedError, VaultManager } from '@/db/vault-manager';
import { executeHybridSearch } from '@/search/hybrid-search';
import { getRelatedMemories } from '@/search/knowledge-graph';
import { buildOmniboxSuggestions, resolveOmniboxTargetUrl } from '@/search/omnibox';
import { reconstructBrowsingSessions } from '@/search/sessions';
import { VectorIndexCache } from '@/search/vector';
import { isAuthorizedSenderForRequest, validateRuntimeRequest } from '@/types/messages';

const TEST_ITER = 15_000;
const CANARY_TITLE = 'CANARY_SECRET_QUANTUM_LEDGER_98421';
const CANARY_TEXT = 'Confidential quarterly notes about CANARY_TOKEN_ALPHA_77112 deployment.';
const CANARY_URL = 'https://internal-notes.example.org/canary-98421';
const CANARY_CHAT = 'CANARY_CONVERSATION_SECRET_55309';

async function makeIsolatedDb(label: string) {
  const db = new RewindDatabase(
    `rewind_vault_${label}_${Date.now()}_${Math.random().toString(36).slice(2)}`,
  );
  const repo = new RewindRepository(db);
  await repo.init();
  return { db, repo, vault: repo.vault };
}

describe('Encrypted Memory Vault & Encrypted Backup Security Suite', () => {
  it('verifies default calibrated PBKDF2 work factor and AES-GCM unique IVs + tamper/AAD/swap rejection', async () => {
    expect(CALIBRATED_PBKDF2_ITERATIONS).toBe(600_000);

    const { header, keys } = await createVaultHeader('CorrectHorse!99', {
      iterations: TEST_ITER,
      includeRecoveryKey: true,
    });

    // 1. Correct password unlock succeeds; 2. Wrong password rejected
    const unlocked = await unwrapVaultWithPassword(header, 'CorrectHorse!99');
    expect(unlocked.keys.encKey.extractable).toBe(false);
    expect(unlocked.keys.idxKey.extractable).toBe(false);
    await expect(unwrapVaultWithPassword(header, 'WrongPassword!11')).rejects.toThrow();

    // 3. Unique nonce generation for identical payload under identical key + AAD
    const aadA = buildRecordAad(6, 'documents', 'doc_a');
    const aadB = buildRecordAad(6, 'documents', 'doc_b');
    const e1 = await encryptJsonPayload(keys.encKey, { msg: 'same-plaintext' }, aadA);
    const e2 = await encryptJsonPayload(keys.encKey, { msg: 'same-plaintext' }, aadA);
    expect(e1.iv).not.toBe(e2.iv);
    expect(e1.ct).not.toBe(e2.ct);

    // 4 & 5. Ciphertext & authentication tag tampering rejected
    const rawBytes = fromBase64(e1.ct);
    const flippedCt = new Uint8Array(rawBytes);
    flippedCt[0] = (flippedCt[0] ?? 0) ^ 0x01;
    await expect(
      decryptJsonPayload(keys.encKey, { ...e1, ct: toBase64(flippedCt) }, aadA),
    ).rejects.toThrow();

    const flippedTag = new Uint8Array(rawBytes);
    const tagEndIdx = flippedTag.length - 1;
    flippedTag[tagEndIdx] = (flippedTag[tagEndIdx] ?? 0) ^ 0x01;
    await expect(
      decryptJsonPayload(keys.encKey, { ...e1, ct: toBase64(flippedTag) }, aadA),
    ).rejects.toThrow();

    // 6, 7 & 8. AAD tampering & cross-record swapping rejected
    await expect(decryptJsonPayload(keys.encKey, e1, aadB)).rejects.toThrow();
    await expect(
      decryptJsonPayload(keys.encKey, e1, buildRecordAad(6, 'chunks', 'doc_a')),
    ).rejects.toThrow();
  });

  it('migrates v5 data atomically, wipes all canary plaintext across Dexie tables, and supports unlocked hybrid search + cascade deletion', async () => {
    const { db, repo, vault } = await makeIsolatedDb('migrate_canary');

    // Seed synthetic memories + PDFs + collections + graph + version + blocked domain + chat + API key
    await repo.updateSettings({
      onboardingCompleted: true,
      recordingConsentGranted: true,
      recordingEnabled: true,
      geminiApiKey: 'AIzaSyTEST_CANARY_GEMINI_SECRET',
      persistGeminiKeyLocally: true,
      perSiteDisabledDomains: ['private-canary-site.example'],
    });
    await repo.addBlockedDomain('blocked-canary-domain.example');

    const first = await repo.upsertCapturedPage({
      normalizedUrl: CANARY_URL,
      domain: 'internal-notes.example.org',
      title: CANARY_TITLE,
      description: 'Internal architecture note',
      text: CANARY_TEXT,
      originalCharCount: CANARY_TEXT.length,
      isTruncated: false,
      visitedAt: 1_750_000_000_000,
    });
    // Create a page version on revisit
    await repo.upsertCapturedPage({
      normalizedUrl: CANARY_URL,
      domain: 'internal-notes.example.org',
      title: CANARY_TITLE,
      description: 'Updated internal architecture note',
      text: `${CANARY_TEXT} Updated revision canary notes.`,
      originalCharCount: CANARY_TEXT.length + 32,
      isTruncated: false,
      visitedAt: 1_750_000_060_000,
    });
    const second = await repo.upsertCapturedPage({
      normalizedUrl: 'https://engineering.example.org/k8s-network',
      domain: 'engineering.example.org',
      title: 'Kubernetes Pod Routing',
      description: 'CNI networking overview',
      text: 'CNI routing tables and CoreDNS pod service discovery inside Kubernetes clusters.',
      originalCharCount: 80,
      isTruncated: false,
      visitedAt: 1_750_000_120_000,
    });

    await repo.saveChunkEmbeddings(first.documentId, 'Xenova/all-MiniLM-L6-v2', [
      { chunkId: `${first.documentId}#0`, vector: new Float32Array([1, 0, 0, 0]) },
    ]);
    await repo.saveChunkEmbeddings(second.documentId, 'Xenova/all-MiniLM-L6-v2', [
      { chunkId: `${second.documentId}#0`, vector: new Float32Array([0, 1, 0, 0]) },
    ]);

    const col = await repo.createCollection('CANARY_COLLECTION_NAME');
    await repo.addDocumentToCollection(col.id, first.documentId);

    await repo.saveConversationTurn(
      'conv_canary',
      CANARY_CHAT,
      {
        id: 'm1',
        conversationId: 'conv_canary',
        role: 'user',
        content: `Find ${CANARY_CHAT}`,
        mode: 'local_extractive',
        citations: [],
        createdAt: 1_750_000_200_000,
      },
      {
        id: 'm2',
        conversationId: 'conv_canary',
        role: 'assistant',
        content: `Found ${CANARY_TITLE}: ${CANARY_TEXT}`,
        mode: 'local_extractive',
        citations: [
          {
            documentId: first.documentId,
            title: CANARY_TITLE,
            url: CANARY_URL,
            domain: 'internal-notes.example.org',
            snippet: CANARY_TEXT,
            visitedAt: 1_750_000_060_000,
          },
        ],
        createdAt: 1_750_000_201_000,
      },
    );

    // Enable encrypted vault + migrate all existing records
    const enableRes = await vault.enableVaultWithMigration('StrongVaultPass!42', {
      iterations: TEST_ITER,
      includeRecoveryKey: true,
    });
    expect(enableRes.status.state).toBe('unlocked');
    expect(enableRes.recoveryKey).toBeTruthy();

    // 22 & 23. Raw IndexedDB leakage inspection: NONE of the canary strings or API keys may appear anywhere in raw DB rows!
    const rawDump = JSON.stringify({
      documents: await db.documents.toArray(),
      visits: await db.visits.toArray(),
      chunks: await db.chunks.toArray(),
      embeddings: await db.embeddings.toArray(),
      keywordIndex: await db.keywordIndex.toArray(),
      collections: await db.collections.toArray(),
      collectionItems: await db.collectionItems.toArray(),
      graphEdges: await db.graphEdges.toArray(),
      documentVersions: await db.documentVersions.toArray(),
      blockedDomains: await db.blockedDomains.toArray(),
      conversations: await db.conversations.toArray(),
      messages: await db.messages.toArray(),
      settings: await db.settings.toArray(),
    });
    for (const secret of [
      CANARY_TITLE,
      CANARY_TEXT,
      CANARY_URL,
      CANARY_CHAT,
      'CANARY_COLLECTION_NAME',
      'AIzaSyTEST_CANARY_GEMINI_SECRET',
      'private-canary-site.example',
      'blocked-canary-domain.example',
      'StrongVaultPass!42',
    ]) {
      expect(rawDump).not.toContain(secret);
    }

    // 19. Hybrid search + blinded BM25 + semantic vectors work seamlessly while unlocked
    const vectorCache = new VectorIndexCache();
    const searchRes = await executeHybridSearch(db, 'CANARY_TOKEN_ALPHA_77112', {
      vault,
      vectorCache,
      modelId: 'Xenova/all-MiniLM-L6-v2',
      embedQuery: async () => new Float32Array([1, 0, 0, 0]),
    });
    expect(searchRes.results[0]?.document.id).toBe(first.documentId);
    expect(searchRes.results[0]?.document.title).toBe(CANARY_TITLE);

    // 24. Manual lock invalidates listeners + vector cache + blocks reads/capture/omnibox/queue
    let cacheInvalidated = false;
    vault.onLock(() => {
      vectorCache.invalidate();
      cacheInvalidated = true;
    });
    vault.lock('manual');
    expect(cacheInvalidated).toBe(true);
    expect(vault.getStatus().state).toBe('locked');

    // 14, 15, 16, 17. Locked state rejects search, timeline, collections, omnibox, export, graph, queue, and capture
    await expect(executeHybridSearch(db, 'CANARY', { vault })).rejects.toThrow(VaultLockedError);
    await expect(repo.getTimeline()).rejects.toThrow(VaultLockedError);
    await expect(repo.listCollections()).rejects.toThrow(VaultLockedError);
    await expect(repo.listConversations()).rejects.toThrow(VaultLockedError);
    await expect(reconstructBrowsingSessions(db, { vault })).rejects.toThrow(VaultLockedError);
    await expect(getRelatedMemories(db, first.documentId, 4, vault)).rejects.toThrow(
      VaultLockedError,
    );
    await expect(repo.exportDataSafe()).rejects.toThrow(VaultLockedError);
    await expect(
      repo.upsertCapturedPage({
        normalizedUrl: 'https://blocked-while-locked.example/page',
        domain: 'blocked-while-locked.example',
        title: 'Should fail while locked',
        description: '',
        text: 'Should not write',
        originalCharCount: 15,
        isTruncated: false,
      }),
    ).rejects.toThrow(VaultLockedError);

    expect(await buildOmniboxSuggestions(db, 'CANARY', 5, vault)).toEqual([]);
    expect(
      await resolveOmniboxTargetUrl(db, 'CANARY', 'chrome-extension://id/sidepanel.html', vault),
    ).toBe('chrome-extension://id/sidepanel.html');

    const queue = new DurableIndexingQueue(db, repo, async () => {
      throw new Error('Should never embed while locked');
    });
    expect(await queue.processAvailableJobs(5)).toEqual({ processed: 0, succeeded: 0, failed: 0 });

    // 12 & 13. Simulated MV3 Service Worker termination / browser restart (brand-new VaultManager & Repo instance on same DB)
    const restartVault = new VaultManager(db);
    await restartVault.syncStateFromDb();
    expect(restartVault.getStatus().state).toBe('locked');
    await expect(executeHybridSearch(db, 'Kubernetes', { vault: restartVault })).rejects.toThrow(
      VaultLockedError,
    );

    // Unlocking new instance restores full access + decrypts existing memory cleanly
    await restartVault.unlock('StrongVaultPass!42');
    const afterRestart = await executeHybridSearch(db, 'Kubernetes', { vault: restartVault });
    expect(afterRestart.results[0]?.document.id).toBe(second.documentId);

    // 9. Change password preserves access while rejecting old password
    await restartVault.changePassword('StrongVaultPass!42', 'RotatedPass!2026');
    restartVault.lock('test');
    await expect(restartVault.unlock('StrongVaultPass!42')).rejects.toThrow();
    await restartVault.unlock('RotatedPass!2026');

    // Recovery key unlock resets forgotten password cleanly
    await restartVault.recoverWithKeyAndResetPassword(
      enableRes.recoveryKey!,
      'RecoveredPass!2026',
    );
    expect(restartVault.isUnlocked()).toBe(true);

    // 25. Memory deletion consistency in encrypted mode scrubs citations + redacted encrypted messages
    const restartRepo = new RewindRepository(db, restartVault);
    await restartRepo.deleteDocumentCascade(first.documentId);
    const msgsAfterDelete = await restartRepo.getConversationMessages('conv_canary');
    const assistantAfter = msgsAfterDelete.find((m) => m.role === 'assistant');
    expect(assistantAfter?.citations).toEqual([]);
    expect(assistantAfter?.content).toContain('redacted');
    expect(assistantAfter?.content).not.toContain(CANARY_TITLE);

    // 10. Auto-lock on configurable inactivity timeout
    await restartRepo.updateSettings({ vaultAutoLockMinutes: 5 });
    const futureMs = Date.now() + 6 * 60 * 1000;
    expect(restartVault.checkInactivityLock(futureMs)).toBe(true);
    expect(restartVault.getStatus().state).toBe('locked');

    await db.delete();
  });

  it('recovers cleanly from interrupted migration crash & wrong password during recovery, and supports disabling vault', async () => {
    const { db, repo, vault } = await makeIsolatedDb('crash_recovery');

    for (let i = 0; i < 4; i++) {
      await repo.upsertCapturedPage({
        normalizedUrl: `https://crash-test.example/doc-${i}`,
        domain: 'crash-test.example',
        title: `Crash Recovery Doc ${i}`,
        description: `Desc ${i}`,
        text: `Body content for crash resilience verification doc ${i}.`,
        originalCharCount: 55,
        isTruncated: false,
        visitedAt: 1_750_100_000_000 + i * 1000,
      });
    }

    // 18. Abort encryption after 1 batch to simulate SW/browser crash mid-migration
    await vault.enableVaultWithMigration('CrashPass!88', {
      iterations: TEST_ITER,
      maxBatchesBeforeAbortForTest: 1,
    });
    expect(vault.getStatus().state).toBe('migrating_encrypt');

    // Wrong password during crash recovery fails safely without losing records
    await expect(vault.resumeEncryptMigration('WrongCrashPass')).rejects.toThrow();
    expect(vault.getStatus().state).toBe('migrating_encrypt');

    // Correct password finishes interrupted migration cleanly
    const resumedStatus = await vault.resumeEncryptMigration('CrashPass!88');
    expect(resumedStatus.state).toBe('unlocked');
    expect(await vault.inspectUnencryptedRecordsCount()).toBe(0);

    // Disable vault decrypts all records cleanly and returns to unconfigured state
    const disabledStatus = await vault.disableVaultAndDecrypt('CrashPass!88');
    expect(disabledStatus.state).toBe('unconfigured');
    const plainDocs = await db.documents.toArray();
    expect(plainDocs).toHaveLength(4);
    expect(plainDocs.every((d) => !d.enc && d.title.startsWith('Crash Recovery Doc'))).toBe(true);

    await db.delete();
  });

  it('verifies portable .rwvault encrypted backup round-trip, tamper/AAD/wrong-password rejection, and sender isolation', async () => {
    const { db: srcDb, repo: srcRepo, vault: srcVault } = await makeIsolatedDb('enc_backup_src');
    await srcRepo.updateSettings({ geminiApiKey: 'AIzaSyDO_NOT_EXPORT_ME' });
    await srcRepo.upsertCapturedPage({
      normalizedUrl: 'https://portable.example/guide',
      domain: 'portable.example',
      title: 'Portable Encrypted Backup Doc',
      description: 'Round-trip verification',
      text: 'This text must survive exportEncryptedBackup -> restoreEncryptedBackup intact.',
      originalCharCount: 75,
      isTruncated: false,
      visitedAt: 1_750_200_000_000,
    });
    await srcVault.enableVaultWithMigration('VaultPass!111', { iterations: TEST_ITER });

    // 20. Export with independent backup passphrase + no API keys
    const envelope = await exportEncryptedBackup(
      srcDb,
      'BackupPass!999',
      { includeEmbeddings: false, includeConversations: true, iterations: TEST_ITER },
      srcVault,
    );
    const envelopeText = JSON.stringify(envelope);
    expect(envelopeText).not.toContain('Portable Encrypted Backup Doc');
    expect(envelopeText).not.toContain('AIzaSyDO_NOT_EXPORT_ME');
    expect(envelopeText).not.toContain('VaultPass!111');

    // 21. Reject wrong passphrase, tampered AAD header metadata, tampered ciphertext, and non-downgrade
    const badPw = await decryptAndPreviewEncryptedBackup(envelopeText, 'WrongBackupPass');
    expect(badPw.valid).toBe(false);

    const modifiedMeta = { ...envelope, includesEmbeddings: true }; // AAD mismatch!
    const badAad = await decryptAndPreviewEncryptedBackup(
      JSON.stringify(modifiedMeta),
      'BackupPass!999',
    );
    expect(badAad.valid).toBe(false);

    const tamperedCt = {
      ...envelope,
      ciphertextB64: `A${envelope.ciphertextB64.slice(1)}`,
    };
    const badCt = await decryptAndPreviewEncryptedBackup(
      JSON.stringify(tamperedCt),
      'BackupPass!999',
    );
    expect(badCt.valid).toBe(false);

    const badFormat = await decryptAndPreviewEncryptedBackup(
      JSON.stringify({ ...envelope, format: 'rewind-backup' }),
      'BackupPass!999',
    );
    expect(badFormat.valid).toBe(false);

    // Valid decrypt + restore into a SEPARATE vaulted database using a DIFFERENT vault password
    const { db: dstDb, vault: dstVault } = await makeIsolatedDb('enc_backup_dst');
    await dstVault.enableVaultWithMigration('DestinationVault!222', { iterations: TEST_ITER });

    const restoreOut = await restoreEncryptedBackup(dstDb, envelopeText, 'BackupPass!999', {
      vault: dstVault,
    });
    expect(restoreOut.preview.valid).toBe(true);
    expect(restoreOut.result?.restoredDocuments).toBe(1);

    const searchDst = await executeHybridSearch(dstDb, 'survive exportEncryptedBackup', {
      vault: dstVault,
    });
    expect(searchDst.results[0]?.document.title).toBe('Portable Encrypted Backup Doc');

    // Verify privileged vault IPC messages are blocked from webpage content scripts
    const runtimeId = 'ext_test_id_123';
    for (const privType of [
      'ENABLE_VAULT',
      'UNLOCK_VAULT',
      'LOCK_VAULT',
      'DISABLE_VAULT',
      'CHANGE_VAULT_PASSWORD',
      'RECOVER_VAULT_WITH_KEY',
      'EXPORT_ENCRYPTED_BACKUP',
      'RESTORE_ENCRYPTED_BACKUP',
    ] as const) {
      expect(
        isAuthorizedSenderForRequest(
          privType,
          { id: runtimeId, tab: { id: 1 }, url: 'https://evil.example/exploit.html' },
          runtimeId,
        ),
      ).toBe(false);
      expect(
        isAuthorizedSenderForRequest(
          privType,
          { id: runtimeId, url: `chrome-extension://${runtimeId}/sidepanel.html` },
          runtimeId,
        ),
      ).toBe(true);
    }

    // Verify oversized passwords or prototype-polluted requests rejected by validator
    expect(
      validateRuntimeRequest({ type: 'UNLOCK_VAULT', password: 'x'.repeat(1000) }),
    ).toBeNull();
    // Validate key generation returns clean hex HMAC blinded tokens
    const headerKeys = (await createVaultHeader('AbcdEfgh!1', { iterations: TEST_ITER })).keys;
    expect(await hmacBlindToken(headerKeys.idxKey, 'hello')).toMatch(/^[0-9a-f]{64}$/);

    await srcDb.delete();
    await dstDb.delete();
  });
});
