function toHex(bytes: ArrayBuffer): string {
  const arr = new Uint8Array(bytes);
  let out = '';
  for (let i = 0; i < arr.length; i++) {
    out += arr[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

/**
 * Computes a SHA-256 hex digest using Web Crypto API.
 */
export async function sha256Hex(input: string): Promise<string> {
  const encoded = new TextEncoder().encode(input);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', encoded);
  return toHex(digest);
}

/**
 * Computes a deterministic document ID from a normalized URL.
 */
export async function computeDocumentId(normalizedUrl: string): Promise<string> {
  const hex = await sha256Hex(normalizedUrl);
  return `doc_${hex.slice(0, 24)}`;
}

/**
 * Computes a content hash over title + normalized meaningful text for deduplication.
 */
export async function computeContentHash(title: string, text: string): Promise<string> {
  const normalized = `${title.trim()}\n${text.replace(/\s+/g, ' ').trim()}`;
  return sha256Hex(normalized);
}
