import {
  CALIBRATED_PBKDF2_ITERATIONS,
  MIN_VAULT_PASSWORD_LENGTH,
  deriveKekFromPassword,
  fromBase64,
  randomBytes,
  toBase64,
} from '@/crypto/vault-crypto';
import {
  MAX_BACKUP_BYTES,
  createPortableBackup,
  parseAndPreviewBackup,
  restorePortableBackup,
  type BackupPreviewSummary,
  type ExportBackupOptions,
  type RestoreBackupResult,
} from './backup';
import type { RewindDatabase } from './schema';
import type { VaultManager } from './vault-manager';

export const ENCRYPTED_BACKUP_FORMAT = 'rewind-encrypted-backup';
export const ENCRYPTED_BACKUP_VERSION = 1;
export const MAX_ENCRYPTED_BACKUP_FILE_BYTES = Math.ceil(MAX_BACKUP_BYTES * 1.4);
const MIN_ACCEPTED_ITERATIONS = 10_000;
const MAX_ACCEPTED_ITERATIONS = 1_000_000;

export interface EncryptedBackupEnvelope {
  format: typeof ENCRYPTED_BACKUP_FORMAT;
  version: typeof ENCRYPTED_BACKUP_VERSION;
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  saltB64: string;
  cipher: 'AES-GCM-256';
  ivB64: string;
  ciphertextB64: string;
  exportedAt: string;
  includesEmbeddings: boolean;
  includesConversations: boolean;
}

function buildEncryptedBackupAad(meta: Omit<EncryptedBackupEnvelope, 'ciphertextB64'>): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({
      format: meta.format,
      version: meta.version,
      kdf: meta.kdf,
      iterations: meta.iterations,
      saltB64: meta.saltB64,
      cipher: meta.cipher,
      ivB64: meta.ivB64,
      exportedAt: meta.exportedAt,
      includesEmbeddings: meta.includesEmbeddings,
      includesConversations: meta.includesConversations,
    }),
  );
}

/**
 * Creates a portable, standalone AES-GCM-256 encrypted backup protected by an independent
 * user passphrase. Excludes Gemini API keys, vault master keys, and session tokens.
 */
export async function exportEncryptedBackup(
  db: RewindDatabase,
  passphrase: string,
  options: ExportBackupOptions & { iterations?: number } = {
    includeEmbeddings: false,
    includeConversations: true,
  },
  vault?: VaultManager,
): Promise<EncryptedBackupEnvelope> {
  if (passphrase.length < MIN_VAULT_PASSWORD_LENGTH) {
    throw new Error(
      `Backup passphrase must be at least ${MIN_VAULT_PASSWORD_LENGTH} characters.`,
    );
  }
  const iterations = Math.max(
    MIN_ACCEPTED_ITERATIONS,
    Math.min(MAX_ACCEPTED_ITERATIONS, options.iterations ?? CALIBRATED_PBKDF2_ITERATIONS),
  );

  const payload = await createPortableBackup(
    db,
    {
      includeEmbeddings: Boolean(options.includeEmbeddings),
      includeConversations: Boolean(options.includeConversations),
    },
    vault,
  );

  const plaintextBytes = new TextEncoder().encode(JSON.stringify(payload));
  if (plaintextBytes.byteLength > MAX_BACKUP_BYTES) {
    throw new Error('Backup plaintext exceeds maximum supported portable backup size.');
  }

  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = await deriveKekFromPassword(passphrase, salt, iterations);

  const meta: Omit<EncryptedBackupEnvelope, 'ciphertextB64'> = {
    format: ENCRYPTED_BACKUP_FORMAT,
    version: ENCRYPTED_BACKUP_VERSION,
    kdf: 'PBKDF2-SHA256',
    iterations,
    saltB64: toBase64(salt),
    cipher: 'AES-GCM-256',
    ivB64: toBase64(iv),
    exportedAt: payload.exportedAt,
    includesEmbeddings: payload.includesEmbeddings,
    includesConversations: payload.includesConversations,
  };

  const aad = buildEncryptedBackupAad(meta);
  const ctBuf = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: new Uint8Array(iv),
      additionalData: new Uint8Array(aad),
      tagLength: 128,
    },
    key,
    new Uint8Array(plaintextBytes),
  );

  return {
    ...meta,
    ciphertextB64: toBase64(new Uint8Array(ctBuf)),
  };
}

/**
 * Authenticates, decrypts, and validates an untrusted `.rwvault` encrypted backup file
 * before allowing any database writes. Rejects wrong passwords, modified AAD metadata,
 * tampered ciphertext/auth tags, oversized inputs, and unsafe records.
 */
export async function decryptAndPreviewEncryptedBackup(
  rawJsonText: string,
  passphrase: string,
): Promise<BackupPreviewSummary> {
  const emptyPreview = (err: string): BackupPreviewSummary => ({
    valid: false,
    errors: [err],
    warnings: [],
    counts: {
      documents: 0,
      visits: 0,
      collections: 0,
      conversations: 0,
      embeddings: 0,
      blockedDomains: 0,
    },
    includesEmbeddings: false,
    includesConversations: false,
    modelId: '',
    exportedAt: '',
  });

  if (!rawJsonText || rawJsonText.length > MAX_ENCRYPTED_BACKUP_FILE_BYTES) {
    return emptyPreview('Encrypted backup file exceeds maximum size limit.');
  }
  if (!passphrase) {
    return emptyPreview('Passphrase is required to decrypt backup.');
  }

  let raw: unknown;
  try {
    raw = JSON.parse(rawJsonText);
  } catch {
    return emptyPreview('Encrypted backup is not valid JSON.');
  }

  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    Object.hasOwn(raw, '__proto__') ||
    Object.hasOwn(raw, 'constructor') ||
    Object.hasOwn(raw, 'prototype')
  ) {
    return emptyPreview('Invalid encrypted backup envelope structure.');
  }

  const obj = raw as Record<string, unknown>;
  if (obj.format !== ENCRYPTED_BACKUP_FORMAT) {
    return emptyPreview('Unsupported encrypted backup format (will not downgrade silently).');
  }
  if (obj.version !== ENCRYPTED_BACKUP_VERSION) {
    return emptyPreview(`Unsupported encrypted backup version: ${String(obj.version)}.`);
  }
  if (obj.kdf !== 'PBKDF2-SHA256' || obj.cipher !== 'AES-GCM-256') {
    return emptyPreview('Unsupported cryptographic algorithm in backup envelope.');
  }
  if (
    typeof obj.iterations !== 'number' ||
    !Number.isInteger(obj.iterations) ||
    obj.iterations < MIN_ACCEPTED_ITERATIONS ||
    obj.iterations > MAX_ACCEPTED_ITERATIONS
  ) {
    return emptyPreview('Encrypted backup KDF iteration parameter is out of allowed bounds.');
  }
  if (
    typeof obj.saltB64 !== 'string' ||
    typeof obj.ivB64 !== 'string' ||
    typeof obj.ciphertextB64 !== 'string' ||
    typeof obj.exportedAt !== 'string' ||
    typeof obj.includesEmbeddings !== 'boolean' ||
    typeof obj.includesConversations !== 'boolean'
  ) {
    return emptyPreview('Missing required authenticated metadata fields in encrypted backup.');
  }

  let salt: Uint8Array;
  let iv: Uint8Array;
  let ciphertext: Uint8Array;
  try {
    salt = fromBase64(obj.saltB64);
    iv = fromBase64(obj.ivB64);
    ciphertext = fromBase64(obj.ciphertextB64);
  } catch {
    return emptyPreview('Malformed Base64 encoding inside encrypted backup.');
  }

  if (salt.byteLength < 16 || iv.byteLength !== 12 || ciphertext.byteLength < 16) {
    return emptyPreview('Invalid salt, nonce, or ciphertext length in encrypted backup.');
  }

  const meta: Omit<EncryptedBackupEnvelope, 'ciphertextB64'> = {
    format: ENCRYPTED_BACKUP_FORMAT,
    version: ENCRYPTED_BACKUP_VERSION,
    kdf: 'PBKDF2-SHA256',
    iterations: obj.iterations,
    saltB64: obj.saltB64,
    cipher: 'AES-GCM-256',
    ivB64: obj.ivB64,
    exportedAt: obj.exportedAt,
    includesEmbeddings: obj.includesEmbeddings,
    includesConversations: obj.includesConversations,
  };

  let plaintextJson: string;
  try {
    const key = await deriveKekFromPassword(passphrase, salt, obj.iterations);
    const aad = buildEncryptedBackupAad(meta);
    const ptBuf = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: new Uint8Array(iv),
        additionalData: new Uint8Array(aad),
        tagLength: 128,
      },
      key,
      new Uint8Array(ciphertext),
    );
    if (ptBuf.byteLength > MAX_BACKUP_BYTES) {
      return emptyPreview('Decrypted backup exceeds maximum allowed payload size.');
    }
    plaintextJson = new TextDecoder().decode(ptBuf);
  } catch {
    return emptyPreview('Incorrect backup passphrase or tampered encrypted backup file.');
  }

  const preview = parseAndPreviewBackup(plaintextJson);
  if (preview.valid) {
    preview.warnings.unshift('Encrypted backup authenticated and decrypted cleanly.');
  }
  return preview;
}

/**
 * Authenticates, validates, and merges an encrypted backup into IndexedDB (and re-encrypts
 * restored records cleanly if Vault mode is enabled).
 */
export async function restoreEncryptedBackup(
  db: RewindDatabase,
  rawJsonText: string,
  passphrase: string,
  options: {
    mode?: 'merge' | 'skip_existing';
    includeConversations?: boolean;
    signal?: AbortSignal;
    onProgress?: (pct: number, message: string) => void;
    vault?: VaultManager;
  } = {},
): Promise<{ preview: BackupPreviewSummary; result?: RestoreBackupResult }> {
  const preview = await decryptAndPreviewEncryptedBackup(rawJsonText, passphrase);
  if (!preview.valid || !preview.payload) {
    return { preview };
  }
  const result = await restorePortableBackup(db, preview.payload, options);
  return { preview, result };
}
