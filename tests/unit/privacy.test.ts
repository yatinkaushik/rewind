import { describe, expect, it } from 'vitest';
import { redactSensitiveVisibleText } from '@/privacy/content-filter';
import {
  domainMatchesRule,
  evaluatePagePrivacy,
  normalizeDomainRule,
} from '@/privacy/sensitive-rules';
import { isInternalOrUnsupportedUrl, sanitizeAndNormalizeUrl } from '@/privacy/url-sanitizer';

describe('URL Sanitizer', () => {
  it('rejects browser internal and dangerous URL schemes', () => {
    for (const url of [
      'chrome://settings',
      'edge://extensions',
      'brave://wallet',
      'about:blank',
      'chrome-extension://abcdef/sidepanel.html',
      'file:///C:/Users/secret.txt',
      'javascript:alert(1)',
      'data:text/html,<h1>hi</h1>',
    ]) {
      expect(isInternalOrUnsupportedUrl(url)).toBe(true);
      expect(sanitizeAndNormalizeUrl(url).isSupported).toBe(false);
    }
  });

  it('strips credentials, hash fragments, tracking params, and sensitive auth tokens', () => {
    const res = sanitizeAndNormalizeUrl(
      'https://alice:supersecret@www.Example.COM:443/docs/k8s/?utm_source=x&gclid=123&token=abc&api_key=xyz&page=2#access_token=implicit',
    );
    expect(res.isSupported).toBe(true);
    expect(res.hadCredentials).toBe(true);
    expect(res.domain).toBe('example.com');
    expect(res.normalizedUrl).toBe('https://example.com/docs/k8s?page=2');
    expect(res.strippedSensitiveParams).toEqual(expect.arrayContaining(['token', 'api_key']));
  });

  it('produces deterministic normalized URLs regardless of query parameter order or trailing slash', () => {
    const a = sanitizeAndNormalizeUrl('https://kubernetes.io/docs/concepts/?b=2&a=1');
    const b = sanitizeAndNormalizeUrl('https://www.kubernetes.io/docs/concepts?a=1&b=2');
    expect(a.normalizedUrl).toBe(b.normalizedUrl);
    expect(a.normalizedUrl).toBe('https://kubernetes.io/docs/concepts?a=1&b=2');
  });
});

describe('Sensitive Site & Privacy Rules', () => {
  const baseInput = {
    sensitiveExclusionsEnabled: true,
    userBlockedDomains: ['intranet.acme.com'],
    perSiteDisabledDomains: ['paused-site.org'],
  };

  it('excludes default banking, webmail, messaging, and identity domains', () => {
    const blockedUrls = [
      'https://mail.google.com/mail/u/0/#inbox',
      'https://www.hdfcbank.com/personal/pay',
      'https://web.whatsapp.com/',
      'https://discord.com/channels/123/456',
      'https://accounts.google.com/signin',
      'https://vault.bitwarden.com/',
      'https://netbanking.somebank.co.in/home',
    ];
    for (const url of blockedUrls) {
      const decision = evaluatePagePrivacy({ ...baseInput, url });
      expect(decision.allowed).toBe(false);
    }
  });

  it('excludes user blocklists, subdomains, and per-site disabled domains', () => {
    expect(normalizeDomainRule('https://www.Intranet.Acme.com/hr')).toBe('intranet.acme.com');
    expect(domainMatchesRule('hr.intranet.acme.com', 'intranet.acme.com')).toBe(true);

    const d1 = evaluatePagePrivacy({ ...baseInput, url: 'https://hr.intranet.acme.com/payroll' });
    expect(d1.allowed).toBe(false);
    expect(d1.reason).toBe('user_blocked_domain');

    const d2 = evaluatePagePrivacy({ ...baseInput, url: 'https://paused-site.org/article' });
    expect(d2.allowed).toBe(false);
    expect(d2.reason).toBe('per_site_disabled');
  });

  it('excludes password fields, auth/checkout paths, and sensitive titles', () => {
    expect(
      evaluatePagePrivacy({
        ...baseInput,
        url: 'https://shop.example.com/item',
        hasPasswordField: true,
      }).reason,
    ).toBe('password_field_present');

    expect(
      evaluatePagePrivacy({
        ...baseInput,
        url: 'https://shop.example.com/checkout/confirm',
      }).reason,
    ).toBe('sensitive_url_path');

    expect(
      evaluatePagePrivacy({
        ...baseInput,
        url: 'https://example.com/portal',
        title: 'Sign in to your account',
      }).reason,
    ).toBe('sensitive_title');
  });

  it('allows normal articles, docs, job postings, and shopping product pages', () => {
    for (const url of [
      'https://kubernetes.io/docs/concepts/cluster-administration/networking/',
      'https://careers.example.com/internships/backend-2026',
      'https://shop.example.com/products/black-denim-jacket',
    ]) {
      const res = evaluatePagePrivacy({
        ...baseInput,
        url,
        title: 'Normal Public Page',
      });
      expect(res.allowed).toBe(true);
    }
  });
});

describe('Visible Content Secret Redactor', () => {
  it('redacts tokens, cloud keys, private keys, and Luhn-valid card numbers', () => {
    const sample = [
      'Debug log: AKIAIOSFODNN7EXAMPLE',
      'Token ghp_1234567890abcdefghij123456',
      'Auth Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature123',
      'Test card 4532 0151 1283 0366',
      'Normal text about Docker storage drivers and overlay2.',
    ].join('\n');

    const { sanitizedText, redactionCount } = redactSensitiveVisibleText(sample);
    expect(redactionCount).toBe(4);
    expect(sanitizedText).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(sanitizedText).not.toContain('ghp_1234567890');
    expect(sanitizedText).not.toContain('4532 0151 1283 0366');
    expect(sanitizedText).toContain('Docker storage drivers and overlay2');
  });
});

describe('RW-003: Private AI Conversation Exclusions', () => {
  const baseInput = {
    sensitiveExclusionsEnabled: true,
    userBlockedDomains: [],
    perSiteDisabledDomains: [],
  };

  it('excludes private AI chat and workspace URLs by default', () => {
    const privateAiUrls = [
      'https://chatgpt.com/c/67890-private-salary-negotiation',
      'https://chat.openai.com/',
      'https://claude.ai/chat/abc-123',
      'https://gemini.google.com/app/xyz',
      'https://copilot.microsoft.com/chats/123',
      'https://www.perplexity.ai/search/private-notes',
      'https://poe.com/chat/123',
      'https://chat.deepseek.com/',
      'https://chat.mistral.ai/chat',
      'https://grok.com/',
      'https://aistudio.google.com/prompts/new_chat',
      'https://notebooklm.google.com/notebook/abc',
      'https://platform.openai.com/playground/chat',
      'https://github.com/copilot/c/123',
      'https://huggingface.co/chat/conversation/42',
      'https://x.com/i/grok',
    ];

    for (const url of privateAiUrls) {
      const decision = evaluatePagePrivacy({
        ...baseInput,
        url,
        title: 'Private assistant conversation',
      });
      expect(decision.allowed, `Expected excluded: ${url}`).toBe(false);
    }
  });

  it('keeps public AI and developer documentation capturable', () => {
    const publicDocUrls = [
      'https://platform.openai.com/docs/guides/embeddings',
      'https://docs.anthropic.com/en/docs/welcome',
      'https://ai.google.dev/gemini-api/docs',
      'https://docs.perplexity.ai/home',
      'https://huggingface.co/Xenova/all-MiniLM-L6-v2',
      'https://github.com/yatinkaushik/rewind',
    ];

    for (const url of publicDocUrls) {
      const decision = evaluatePagePrivacy({
        ...baseInput,
        url,
        title: 'API Documentation',
      });
      expect(decision.allowed, `Expected allowed: ${url}`).toBe(true);
    }
  });
});
