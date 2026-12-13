const SENSITIVE_QUERY_PARAMS = new Set([
  'token',
  'access_token',
  'id_token',
  'refresh_token',
  'code',
  'state',
  'auth',
  'authuser',
  'session',
  'sessionid',
  'session_id',
  'sid',
  'jwt',
  'api_key',
  'apikey',
  'key',
  'secret',
  'client_secret',
  'password',
  'passwd',
  'pwd',
  'signature',
  'sig',
  'x-amz-signature',
  'x-amz-credential',
  'x-amz-security-token',
  'oauth_token',
  'oauth_verifier',
  'samlrequest',
  'samlresponse',
  'nonce',
  'otp',
]);

const TRACKING_QUERY_PARAMS = new Set([
  'fbclid',
  'gclid',
  'dclid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  'igshid',
  'yclid',
  '_hsenc',
  '_hsmi',
  'ref_src',
  'ref_url',
  'si',
]);

export interface SanitizedUrlResult {
  isSupported: boolean;
  reason?: string;
  normalizedUrl: string;
  domain: string;
  pathname: string;
  strippedSensitiveParams: string[];
  hadCredentials: boolean;
}

/**
 * Checks whether a URL uses an internal or unsupported browser scheme.
 */
export function isInternalOrUnsupportedUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim().toLowerCase();
  if (!trimmed) return true;
  if (
    trimmed.startsWith('chrome://') ||
    trimmed.startsWith('chrome-extension://') ||
    trimmed.startsWith('edge://') ||
    trimmed.startsWith('brave://') ||
    trimmed.startsWith('about:') ||
    trimmed.startsWith('moz-extension://') ||
    trimmed.startsWith('file://') ||
    trimmed.startsWith('data:') ||
    trimmed.startsWith('javascript:') ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith('view-source:')
  ) {
    return true;
  }
  return !(trimmed.startsWith('http://') || trimmed.startsWith('https://'));
}

/**
 * Normalizes and sanitizes a webpage URL:
 * - Rejects non-HTTP(S) and internal browser URLs
 * - Removes embedded credentials (user:pass@)
 * - Strips hash fragments (prevents OAuth implicit fragment leaks & normalizes anchors)
 * - Removes sensitive auth/session/token params and tracking params
 * - Normalizes host casing, default ports, trailing slashes, and query parameter order
 */
export function sanitizeAndNormalizeUrl(rawUrl: string): SanitizedUrlResult {
  if (isInternalOrUnsupportedUrl(rawUrl)) {
    return {
      isSupported: false,
      reason: 'unsupported_scheme',
      normalizedUrl: '',
      domain: '',
      pathname: '',
      strippedSensitiveParams: [],
      hadCredentials: false,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      isSupported: false,
      reason: 'invalid_url',
      normalizedUrl: '',
      domain: '',
      pathname: '',
      strippedSensitiveParams: [],
      hadCredentials: false,
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      isSupported: false,
      reason: 'unsupported_protocol',
      normalizedUrl: '',
      domain: '',
      pathname: '',
      strippedSensitiveParams: [],
      hadCredentials: false,
    };
  }

  const hadCredentials = Boolean(parsed.username || parsed.password);
  parsed.username = '';
  parsed.password = '';
  parsed.hash = '';

  const hostname = parsed.hostname.toLowerCase().replace(/^www\./, '');
  if (!hostname) {
    return {
      isSupported: false,
      reason: 'missing_hostname',
      normalizedUrl: '',
      domain: '',
      pathname: '',
      strippedSensitiveParams: [],
      hadCredentials,
    };
  }

  // Strip default ports
  if (
    (parsed.protocol === 'http:' && parsed.port === '80') ||
    (parsed.protocol === 'https:' && parsed.port === '443')
  ) {
    parsed.port = '';
  }

  const strippedSensitiveParams: string[] = [];
  const keptEntries: Array<[string, string]> = [];

  for (const [k, v] of parsed.searchParams.entries()) {
    const lower = k.toLowerCase();
    if (SENSITIVE_QUERY_PARAMS.has(lower) || lower.includes('token') || lower.includes('secret')) {
      strippedSensitiveParams.push(k);
      continue;
    }
    if (lower.startsWith('utm_') || TRACKING_QUERY_PARAMS.has(lower)) {
      continue;
    }
    keptEntries.push([k, v]);
  }

  keptEntries.sort(([a], [b]) => a.localeCompare(b));
  const cleanSearch = new URLSearchParams(keptEntries).toString();

  let pathname = parsed.pathname || '/';
  if (pathname.length > 1 && pathname.endsWith('/')) {
    pathname = pathname.slice(0, -1);
  }

  const portPart = parsed.port ? `:${parsed.port}` : '';
  const queryPart = cleanSearch ? `?${cleanSearch}` : '';
  const normalizedUrl = `${parsed.protocol}//${hostname}${portPart}${pathname}${queryPart}`;

  return {
    isSupported: true,
    normalizedUrl,
    domain: hostname,
    pathname,
    strippedSensitiveParams,
    hadCredentials,
  };
}
