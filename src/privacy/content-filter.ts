function passesLuhn(digits: string): boolean {
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = Number(digits[i]);
    if (Number.isNaN(digit)) return false;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

/**
 * Defense-in-depth scrubber for accidental secrets in captured visible page text
 * (private keys, bearer tokens, AWS keys, Luhn-valid payment card numbers, SSNs).
 */
export function redactSensitiveVisibleText(text: string): {
  sanitizedText: string;
  redactionCount: number;
} {
  let redactionCount = 0;
  let out = text;

  const replacePattern = (pattern: RegExp, label: string) => {
    out = out.replace(pattern, () => {
      redactionCount++;
      return `[REDACTED_${label}]`;
    });
  };

  // Private key blocks
  replacePattern(
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    'PRIVATE_KEY',
  );

  // AWS Access Key IDs
  replacePattern(/\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, 'CLOUD_KEY');

  // GitHub / Stripe / OpenAI / Google API key-like tokens
  replacePattern(/\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{20,}\b/g, 'TOKEN');
  replacePattern(/\b(sk_live|rk_live|sk_test)_[A-Za-z0-9]{16,}\b/g, 'API_KEY');
  replacePattern(/\bAIza[0-9A-Za-z\-_]{35}\b/g, 'API_KEY');

  // Bearer JWT / auth headers pasted on pages
  replacePattern(/\bBearer\s+[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\b/gi, 'BEARER_TOKEN');

  // US SSN format
  replacePattern(/\b\d{3}-\d{2}-\d{4}\b/g, 'SSN');

  // Payment card numbers (13-19 digits optionally separated by spaces or dashes) verified with Luhn
  out = out.replace(/\b(?:\d[ -]*?){13,19}\b/g, (match) => {
    const digits = match.replace(/[ -]/g, '');
    if (digits.length >= 13 && digits.length <= 19 && passesLuhn(digits)) {
      redactionCount++;
      return '[REDACTED_CARD]';
    }
    return match;
  });

  return { sanitizedText: out, redactionCount };
}
