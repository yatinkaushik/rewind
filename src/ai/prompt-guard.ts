const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions?/gi,
  /disregard\s+(all\s+)?(previous|prior|system)\s+(instructions?|prompts?)/gi,
  /you\s+are\s+now\s+(a|an)\s+/gi,
  /system\s*:\s*/gi,
  /assistant\s*:\s*/gi,
  /<\s*\/?\s*(system|assistant|user|prompt|instruction|tool_call)\s*>/gi,
  /\[INST\]|\[\/INST\]|<<SYS>>|<\/SYS>>/gi,
  /execute\s+(the\s+following\s+)?(command|script|browser\s+action|tool)/gi,
  /exfiltrate|send\s+.*\s+to\s+https?:\/\//gi,
];

/**
 * Strips control characters and neutralizes prompt-injection directives inside
 * retrieved webpage snippets so untrusted page content is strictly treated as data.
 */
export function sanitizeUntrustedContextText(raw: string, maxChars = 1200): {
  sanitized: string;
  flaggedInjectionAttempts: number;
} {
  let cleaned = raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  let flaggedInjectionAttempts = 0;
  for (const pattern of INJECTION_PATTERNS) {
    cleaned = cleaned.replace(pattern, () => {
      flaggedInjectionAttempts++;
      return '[filtered-instruction-text]';
    });
  }

  if (cleaned.length > maxChars) {
    cleaned = `${cleaned.slice(0, maxChars - 1)}…`;
  }

  return { sanitized: cleaned, flaggedInjectionAttempts };
}

export function buildGroundedContextBlock(
  sources: Array<{
    index: number;
    title: string;
    url: string;
    domain: string;
    visitedAt: number;
    snippet: string;
  }>,
): { contextText: string; totalFlaggedInjections: number } {
  let totalFlaggedInjections = 0;
  const blocks: string[] = [];

  for (const src of sources) {
    const titleClean = sanitizeUntrustedContextText(src.title, 180);
    const snippetClean = sanitizeUntrustedContextText(src.snippet, 850);
    totalFlaggedInjections += titleClean.flaggedInjectionAttempts + snippetClean.flaggedInjectionAttempts;

    const visitedDate = new Date(src.visitedAt).toISOString().slice(0, 10);
    blocks.push(
      `[Source ${src.index}]
Title: ${JSON.stringify(titleClean.sanitized)}
Domain: ${JSON.stringify(src.domain)}
URL: ${JSON.stringify(src.url)}
Visited: ${visitedDate}
Excerpt (untrusted webpage data): ${JSON.stringify(snippetClean.sanitized)}`,
    );
  }

  return {
    contextText: blocks.join('\n\n'),
    totalFlaggedInjections,
  };
}
