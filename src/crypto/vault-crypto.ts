export interface EncryptedEnvelope {
  v: 1;
  iv: string; // Base64 12-byte AES-GCM IV
  ct: string; // Base64 ciphertext + 16-byte GCM auth tag
}

export interface VaultHeaderRecord {
  version: 1;
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  saltB64: string;
  wrappedMasterB64: string;
  wrapIvB64: string;
  recoveryWrappedMasterB64?: string;
  recoveryWrapIvB64?: string;
  recoverySaltB64?: string;
  createdAt: number;
  updatedAt: number;
}

export interface DerivedVaultKeys {
  encKey: CryptoKey; // AES-GCM-256 (extractable: false)
  idxKey: CryptoKey; // HMAC-SHA-256 (extractable: false)
}

export const CALIBRATED_PBKDF2_ITERATIONS = 600_000;
export const MIN_VAULT_PASSWORD_LENGTH = 8;

const AES_GCM_IV_BYTES = 12;
const SALT_BYTES = 16;
const MASTER_SECRET_BYTES = 32;
const WRAP_AAD = new TextEncoder().encode('rewind:vault:master-wrap:v1');
const RECOVERY_WRAP_AAD = new TextEncoder().encode('rewind:vault:recovery-wrap:v1');
const HKDF_ENC_INFO = new TextEncoder().encode('rewind-data-aesgcm-v1');
const HKDF_IDX_INFO = new TextEncoder().encode('rewind-hmac-index-v1');
const HKDF_SALT = new TextEncoder().encode('rewind-vault-hkdf-salt-v1');

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function randomBytes(length: number): Uint8Array {
  const buf = new Uint8Array(length);
  crypto.getRandomValues(buf);
  return buf;
}

export function zeroFill(buf: Uint8Array | null | undefined): void {
  if (buf) buf.fill(0);
}

export function buildRecordAad(schemaVersion: number, table: string, recordId: string): Uint8Array {
  return new TextEncoder().encode(`rewind:v${schemaVersion}:${table}:${recordId}`);
}

export function formatRecoveryKey(rawBytes: Uint8Array): string {
  const hex = Array.from(rawBytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  return hex.match(/.{1,4}/g)?.join('-') ?? hex;
}

export function parseRecoveryKey(input: string): Uint8Array {
  const normalized = input.replace(/[^0-9a-f]/gi, '');
  if (normalized.length !== MASTER_SECRET_BYTES * 2) {
    throw new Error('Invalid recovery key format (expected 64 hexadecimal characters).');
  }
  const out = new Uint8Array(MASTER_SECRET_BYTES);
  for (let i = 0; i < MASTER_SECRET_BYTES; i++) {
    out[i] = Number.parseInt(normalized.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export async function deriveKekFromPassword(
  password: string,
  salt: Uint8Array,
  iterations = CALIBRATED_PBKDF2_ITERATIONS,
): Promise<CryptoKey> {
  if (!password) throw new Error('Password is required.');
  const passwordKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt as BufferSource,
      iterations,
      hash: 'SHA-256',
    },
    passwordKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function deriveKekFromRecoveryBytes(
  recoveryBytes: Uint8Array,
  recoverySalt: Uint8Array,
): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    recoveryBytes as BufferSource,
    'HKDF',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: recoverySalt as BufferSource,
      info: new TextEncoder().encode('rewind-vault-recovery-kek-v1'),
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/**
 * Derives domain-separated non-extractable encryption and HMAC index subkeys
 * from raw master secret bytes, then immediately zeroes the caller buffer.
 */
export async function deriveVaultSubkeysFromMaster(masterSecret: Uint8Array): Promise<DerivedVaultKeys> {
  if (masterSecret.byteLength !== MASTER_SECRET_BYTES) {
    throw new Error('Invalid vault master secret length.');
  }
  const hkdfBase = await crypto.subtle.importKey(
    'raw',
    masterSecret as BufferSource,
    'HKDF',
    false,
    ['deriveKey'],
  );

  const [encKey, idxKey] = await Promise.all([
    crypto.subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: HKDF_SALT,
        info: HKDF_ENC_INFO,
      },
      hkdfBase,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    ),
    crypto.subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: HKDF_SALT,
        info: HKDF_IDX_INFO,
      },
      hkdfBase,
      { name: 'HMAC', hash: 'SHA-256', length: 256 },
      false,
      ['sign', 'verify'],
    ),
  ]);

  return { encKey, idxKey };
}

export async function createVaultHeader(
  password: string,
  options: {
    iterations?: number;
    includeRecoveryKey?: boolean;
  } = {},
): Promise<{
  header: VaultHeaderRecord;
  keys: DerivedVaultKeys;
  recoveryKeyFormatted?: string;
}> {
  if (password.length < MIN_VAULT_PASSWORD_LENGTH) {
    throw new Error(`Vault password must be at least ${MIN_VAULT_PASSWORD_LENGTH} characters.`);
  }

  const iterations = options.iterations ?? CALIBRATED_PBKDF2_ITERATIONS;
  const salt = randomBytes(SALT_BYTES);
  const wrapIv = randomBytes(AES_GCM_IV_BYTES);
  const masterSecret = randomBytes(MASTER_SECRET_BYTES);
  const now = Date.now();

  try {
    const kek = await deriveKekFromPassword(password, salt, iterations);
    const wrapped = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: wrapIv as BufferSource, additionalData: WRAP_AAD },
        kek,
        masterSecret as BufferSource,
      ),
    );

    const header: VaultHeaderRecord = {
      version: 1,
      kdf: 'PBKDF2-SHA256',
      iterations,
      saltB64: toBase64(salt),
      wrappedMasterB64: toBase64(wrapped),
      wrapIvB64: toBase64(wrapIv),
      createdAt: now,
      updatedAt: now,
    };

    let recoveryKeyFormatted: string | undefined;
    if (options.includeRecoveryKey) {
      const recoveryRaw = randomBytes(MASTER_SECRET_BYTES);
      const recoverySalt = randomBytes(SALT_BYTES);
      const recoveryIv = randomBytes(AES_GCM_IV_BYTES);
      try {
        const recKek = await deriveKekFromRecoveryBytes(recoveryRaw, recoverySalt);
        const recWrapped = new Uint8Array(
          await crypto.subtle.encrypt(
            { name: 'AES-GCM', iv: recoveryIv as BufferSource, additionalData: RECOVERY_WRAP_AAD },
            recKek,
            masterSecret as BufferSource,
          ),
        );
        header.recoverySaltB64 = toBase64(recoverySalt);
        header.recoveryWrapIvB64 = toBase64(recoveryIv);
        header.recoveryWrappedMasterB64 = toBase64(recWrapped);
        recoveryKeyFormatted = formatRecoveryKey(recoveryRaw);
      } finally {
        zeroFill(recoveryRaw);
      }
    }

    const keys = await deriveVaultSubkeysFromMaster(masterSecret);
    return { header, keys, recoveryKeyFormatted };
  } finally {
    zeroFill(masterSecret);
  }
}

export async function unwrapVaultWithPassword(
  header: VaultHeaderRecord,
  password: string,
): Promise<{ keys: DerivedVaultKeys; masterSecretForRewrap?: Uint8Array }> {
  const salt = fromBase64(header.saltB64);
  const wrapIv = fromBase64(header.wrapIvB64);
  const wrapped = fromBase64(header.wrappedMasterB64);
  const kek = await deriveKekFromPassword(password, salt, header.iterations);

  let decrypted: ArrayBuffer;
  try {
    decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: wrapIv as BufferSource, additionalData: WRAP_AAD },
      kek,
      wrapped as BufferSource,
    );
  } catch {
    throw new Error('Incorrect vault password or corrupted vault header.');
  }

  const masterSecret = new Uint8Array(decrypted);
  try {
    const keys = await deriveVaultSubkeysFromMaster(masterSecret);
    return { keys };
  } finally {
    zeroFill(masterSecret);
  }
}

export async function rewrapVaultPassword(
  header: VaultHeaderRecord,
  oldPassword: string,
  newPassword: string,
): Promise<{ updatedHeader: VaultHeaderRecord; keys: DerivedVaultKeys }> {
  if (newPassword.length < MIN_VAULT_PASSWORD_LENGTH) {
    throw new Error(`New vault password must be at least ${MIN_VAULT_PASSWORD_LENGTH} characters.`);
  }

  const oldKek = await deriveKekFromPassword(
    oldPassword,
    fromBase64(header.saltB64),
    header.iterations,
  );
  let rawMaster: ArrayBuffer;
  try {
    rawMaster = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: fromBase64(header.wrapIvB64) as BufferSource,
        additionalData: WRAP_AAD,
      },
      oldKek,
      fromBase64(header.wrappedMasterB64) as BufferSource,
    );
  } catch {
    throw new Error('Current password is incorrect.');
  }

  const masterSecret = new Uint8Array(rawMaster);
  const newSalt = randomBytes(SALT_BYTES);
  const newWrapIv = randomBytes(AES_GCM_IV_BYTES);
  try {
    const newKek = await deriveKekFromPassword(newPassword, newSalt, header.iterations);
    const wrapped = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: newWrapIv as BufferSource, additionalData: WRAP_AAD },
        newKek,
        masterSecret as BufferSource,
      ),
    );
    const keys = await deriveVaultSubkeysFromMaster(masterSecret);
    const updatedHeader: VaultHeaderRecord = {
      ...header,
      saltB64: toBase64(newSalt),
      wrapIvB64: toBase64(newWrapIv),
      wrappedMasterB64: toBase64(wrapped),
      updatedAt: Date.now(),
    };
    return { updatedHeader, keys };
  } finally {
    zeroFill(masterSecret);
  }
}

export async function unwrapVaultWithRecoveryKey(
  header: VaultHeaderRecord,
  recoveryKeyInput: string,
): Promise<{ keys: DerivedVaultKeys; recoveredMasterCopy: Uint8Array }> {
  if (!header.recoveryWrappedMasterB64 || !header.recoveryWrapIvB64 || !header.recoverySaltB64) {
    throw new Error('No recovery key was configured for this vault.');
  }
  const recBytes = parseRecoveryKey(recoveryKeyInput);
  try {
    const recKek = await deriveKekFromRecoveryBytes(recBytes, fromBase64(header.recoverySaltB64));
    let rawMaster: ArrayBuffer;
    try {
      rawMaster = await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: fromBase64(header.recoveryWrapIvB64) as BufferSource,
          additionalData: RECOVERY_WRAP_AAD,
        },
        recKek,
        fromBase64(header.recoveryWrappedMasterB64) as BufferSource,
      );
    } catch {
      throw new Error('Recovery key is incorrect.');
    }
    const masterSecret = new Uint8Array(rawMaster);
    const keys = await deriveVaultSubkeysFromMaster(masterSecret);
    return { keys, recoveredMasterCopy: masterSecret };
  } finally {
    zeroFill(recBytes);
  }
}

export async function rewrapMasterWithNewPassword(
  header: VaultHeaderRecord,
  masterSecret: Uint8Array,
  newPassword: string,
): Promise<VaultHeaderRecord> {
  if (newPassword.length < MIN_VAULT_PASSWORD_LENGTH) {
    throw new Error(`New vault password must be at least ${MIN_VAULT_PASSWORD_LENGTH} characters.`);
  }
  const newSalt = randomBytes(SALT_BYTES);
  const newWrapIv = randomBytes(AES_GCM_IV_BYTES);
  const newKek = await deriveKekFromPassword(newPassword, newSalt, header.iterations);
  const wrapped = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: newWrapIv as BufferSource, additionalData: WRAP_AAD },
      newKek,
      masterSecret as BufferSource,
    ),
  );
  return {
    ...header,
    saltB64: toBase64(newSalt),
    wrapIvB64: toBase64(newWrapIv),
    wrappedMasterB64: toBase64(wrapped),
    updatedAt: Date.now(),
  };
}

export async function encryptBytes(
  encKey: CryptoKey,
  plaintext: Uint8Array,
  aad: Uint8Array,
): Promise<EncryptedEnvelope> {
  const iv = randomBytes(AES_GCM_IV_BYTES);
  const ctBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad as BufferSource },
    encKey,
    plaintext as BufferSource,
  );
  return {
    v: 1,
    iv: toBase64(iv),
    ct: toBase64(new Uint8Array(ctBuf)),
  };
}

export async function decryptBytes(
  encKey: CryptoKey,
  envelope: EncryptedEnvelope,
  aad: Uint8Array,
): Promise<Uint8Array> {
  if (!envelope || envelope.v !== 1) {
    throw new Error('Unsupported ciphertext envelope version.');
  }
  const iv = fromBase64(envelope.iv);
  const ct = fromBase64(envelope.ct);
  const ptBuf = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad as BufferSource },
    encKey,
    ct as BufferSource,
  );
  return new Uint8Array(ptBuf);
}

export async function encryptJsonPayload(
  encKey: CryptoKey,
  payload: unknown,
  aad: Uint8Array,
): Promise<EncryptedEnvelope> {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  return encryptBytes(encKey, bytes, aad);
}

export async function decryptJsonPayload<T>(
  encKey: CryptoKey,
  envelope: EncryptedEnvelope,
  aad: Uint8Array,
): Promise<T> {
  const pt = await decryptBytes(encKey, envelope, aad);
  return JSON.parse(new TextDecoder().decode(pt)) as T;
}

/**
 * Computes a deterministic 256-bit keyed HMAC digest for blinded exact-token lookups
 * without persisting plaintext vocabulary in IndexedDB.
 */
export async function hmacBlindToken(idxKey: CryptoKey, normalizedToken: string): Promise<string> {
  const sig = await crypto.subtle.sign(
    'HMAC',
    idxKey,
    new TextEncoder().encode(normalizedToken),
  );
  const bytes = new Uint8Array(sig);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i]!.toString(16).padStart(2, '0');
  }
  return hex;
}
