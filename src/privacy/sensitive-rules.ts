import { sanitizeAndNormalizeUrl } from './url-sanitizer';

export const DEFAULT_SENSITIVE_DOMAINS: readonly string[] = [
  // Banking, payments, fintech & brokerages
  'paypal.com',
  'stripe.com',
  'razorpay.com',
  'paytm.com',
  'phonepe.com',
  'chase.com',
  'bankofamerica.com',
  'wellsfargo.com',
  'citibank.com',
  'citi.com',
  'capitalone.com',
  'hsbc.com',
  'barclays.co.uk',
  'hdfcbank.com',
  'icicibank.com',
  'sbi.co.in',
  'onlinesbi.sbi',
  'axisbank.com',
  'kotak.com',
  'americanexpress.com',
  'venmo.com',
  'wise.com',
  'revolut.com',
  'coinbase.com',
  'binance.com',
  'kraken.com',
  'zerodha.com',
  'kite.zerodha.com',
  'groww.in',
  'fidelity.com',
  'schwab.com',
  'vanguard.com',
  // Email & webmail
  'mail.google.com',
  'outlook.live.com',
  'outlook.office.com',
  'outlook.office365.com',
  'mail.yahoo.com',
  'proton.me',
  'mail.proton.me',
  'tuta.com',
  'fastmail.com',
  'mail.zoho.com',
  'icloud.com',
  // Private messaging & team chat
  'web.whatsapp.com',
  'whatsapp.com',
  'discord.com',
  'slack.com',
  'app.slack.com',
  'teams.microsoft.com',
  'web.telegram.org',
  'signal.org',
  'messenger.com',
  'messages.google.com',
  // Identity providers, SSO & password managers
  '1password.com',
  'bitwarden.com',
  'vault.bitwarden.com',
  'lastpass.com',
  'dashlane.com',
  'keepersecurity.com',
  'okta.com',
  'auth0.com',
  'accounts.google.com',
  'login.microsoftonline.com',
  'login.live.com',
  'appleid.apple.com',
  'signin.aws.amazon.com',
  'duo.com',
  // Healthcare & sensitive government / tax portals
  'irs.gov',
  'incometax.gov.in',
  'uidai.gov.in',
  'digilocker.gov.in',
  'ssa.gov',
  'medicare.gov',
  // Cloud & AI developer consoles (often contain secrets, billing, prompts, or IAM)
  'console.aws.amazon.com',
  'portal.azure.com',
  'console.cloud.google.com',
  'console.anthropic.com',
  'aistudio.google.com',
  'notebooklm.google.com',
  // Private AI chat & assistant workspaces (public docs on separate hosts/subpaths remain capturable)
  'chatgpt.com',
  'chat.openai.com',
  'claude.ai',
  'gemini.google.com',
  'bard.google.com',
  'copilot.microsoft.com',
  'perplexity.ai',
  'poe.com',
  'chat.deepseek.com',
  'chat.mistral.ai',
  'grok.com',
  'character.ai',
  'pi.ai',
  'meta.ai',
  'you.com',
  'phind.com',
];

const SENSITIVE_HOST_PATH_RULES: ReadonlyArray<{
  domain: string;
  pathPattern: RegExp;
  rule: string;
}> = [
  {
    domain: 'platform.openai.com',
    pathPattern: /^\/(playground|chat|threads|assistants|logs|storage)(\/|$)/i,
    rule: 'platform.openai.com/workspace',
  },
  {
    domain: 'github.com',
    pathPattern: /^\/copilot(\/|$)/i,
    rule: 'github.com/copilot',
  },
  {
    domain: 'bing.com',
    pathPattern: /^\/chat(\/|$)/i,
    rule: 'bing.com/chat',
  },
  {
    domain: 'x.com',
    pathPattern: /^\/i\/grok(\/|$)/i,
    rule: 'x.com/i/grok',
  },
  {
    domain: 'huggingface.co',
    pathPattern: /^\/chat(\/|$)/i,
    rule: 'huggingface.co/chat',
  },
];

// Explicit public documentation subdomains that should remain capturable even when
// their root AI assistant domain is excluded by default (user blocklists still override).
const PUBLIC_AI_DOCS_HOSTS = new Set([
  'docs.perplexity.ai',
  'docs.mistral.ai',
  'api-docs.deepseek.com',
  'support.claude.com',
  'docs.claude.com',
  'help.openai.com',
]);

const SENSITIVE_HOST_LABELS = [
  'bank',
  'banking',
  'netbanking',
  'ibanking',
  'webmail',
  'mychart',
  'pay',
  'checkout',
  'wallet',
  'vault',
  'sso',
  'oauth',
  'auth',
  'signin',
  'login',
];

const SENSITIVE_PATH_PATTERNS = [
  /\/(login|signin|sign-in|log-in|signup|sign-up|register)(\/|$)/i,
  /\/(oauth|oauth2|sso|saml|auth|authorize|authenticate)(\/|$)/i,
  /\/(2fa|mfa|otp|verify-identity|challenge)(\/|$)/i,
  /\/(checkout|payment|payments|billing|pay|card-details)(\/|$)/i,
  /\/(reset-password|forgot-password|change-password|account\/security)(\/|$)/i,
  /\/(settings\/tokens|settings\/keys|api-keys|secrets)(\/|$)/i,
  /\/(messages|direct|dm|inbox|chat)(\/|$)/i,
];

const SENSITIVE_TITLE_PATTERNS = [
  /\b(sign in|log in|login|two-factor|2fa|verification code|enter otp)\b/i,
  /\b(checkout|payment details|credit card|billing information)\b/i,
  /\b(password reset|forgot password|vault unlocked|private messages)\b/i,
];

export interface SensitivityCheckInput {
  url: string;
  title?: string;
  hasPasswordField?: boolean;
  isLikelyAuthOrCheckout?: boolean;
  sensitiveExclusionsEnabled: boolean;
  userBlockedDomains: string[];
  perSiteDisabledDomains: string[];
}

export interface SensitivityDecision {
  allowed: boolean;
  reason:
    | 'allowed'
    | 'unsupported_url'
    | 'user_blocked_domain'
    | 'per_site_disabled'
    | 'default_sensitive_domain'
    | 'sensitive_host_pattern'
    | 'sensitive_url_path'
    | 'password_field_present'
    | 'auth_or_checkout_page'
    | 'sensitive_title';
  matchedRule?: string;
  normalizedDomain: string;
  normalizedUrl: string;
}

export function normalizeDomainRule(input: string): string {
  const cleaned = input.trim().toLowerCase();
  try {
    if (cleaned.includes('://')) {
      return new URL(cleaned).hostname.toLowerCase().replace(/^www\./, '');
    }
  } catch {
    // Fall through to string cleanup
  }
  return cleaned
    .replace(/^www\./, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '');
}

export function domainMatchesRule(hostname: string, rule: string): boolean {
  const host = normalizeDomainRule(hostname);
  const target = normalizeDomainRule(rule);
  if (!host || !target) return false;
  return host === target || host.endsWith(`.${target}`);
}

/**
 * Evaluates whether a page is eligible for capture under Rewind's conservative
 * privacy rules. Always prefers skipping ambiguous sensitive pages.
 */
export function evaluatePagePrivacy(input: SensitivityCheckInput): SensitivityDecision {
  const urlInfo = sanitizeAndNormalizeUrl(input.url);
  if (!urlInfo.isSupported) {
    return {
      allowed: false,
      reason: 'unsupported_url',
      normalizedDomain: '',
      normalizedUrl: '',
    };
  }

  const domain = urlInfo.domain;

  // 1. User-defined domain blocklist (always enforced, even if default sensitive rules toggled)
  for (const rule of input.userBlockedDomains) {
    if (domainMatchesRule(domain, rule)) {
      return {
        allowed: false,
        reason: 'user_blocked_domain',
        matchedRule: rule,
        normalizedDomain: domain,
        normalizedUrl: urlInfo.normalizedUrl,
      };
    }
  }

  // 2. Per-site disabled toggle
  for (const rule of input.perSiteDisabledDomains) {
    if (domainMatchesRule(domain, rule)) {
      return {
        allowed: false,
        reason: 'per_site_disabled',
        matchedRule: rule,
        normalizedDomain: domain,
        normalizedUrl: urlInfo.normalizedUrl,
      };
    }
  }

  // 3. Password field or detected auth/checkout state (always blocked for safety)
  if (input.hasPasswordField) {
    return {
      allowed: false,
      reason: 'password_field_present',
      normalizedDomain: domain,
      normalizedUrl: urlInfo.normalizedUrl,
    };
  }

  if (input.isLikelyAuthOrCheckout) {
    return {
      allowed: false,
      reason: 'auth_or_checkout_page',
      normalizedDomain: domain,
      normalizedUrl: urlInfo.normalizedUrl,
    };
  }

  if (input.sensitiveExclusionsEnabled) {
    // 4. Default sensitive domain list
    if (!PUBLIC_AI_DOCS_HOSTS.has(domain)) {
      for (const sensitiveDomain of DEFAULT_SENSITIVE_DOMAINS) {
        if (domainMatchesRule(domain, sensitiveDomain)) {
          return {
            allowed: false,
            reason: 'default_sensitive_domain',
            matchedRule: sensitiveDomain,
            normalizedDomain: domain,
            normalizedUrl: urlInfo.normalizedUrl,
          };
        }
      }
    }

    // 5. Subdomain / host label heuristics (e.g., mail.company.com, netbanking.example.com)
    const hostLabels = domain.split('.');
    for (const label of hostLabels) {
      if (SENSITIVE_HOST_LABELS.includes(label)) {
        return {
          allowed: false,
          reason: 'sensitive_host_pattern',
          matchedRule: label,
          normalizedDomain: domain,
          normalizedUrl: urlInfo.normalizedUrl,
        };
      }
    }

    // 6. Sensitive host + path combinations (e.g. AI workspaces on shared doc/code hosts)
    for (const rule of SENSITIVE_HOST_PATH_RULES) {
      if (domainMatchesRule(domain, rule.domain) && rule.pathPattern.test(urlInfo.pathname)) {
        return {
          allowed: false,
          reason: 'sensitive_url_path',
          matchedRule: rule.rule,
          normalizedDomain: domain,
          normalizedUrl: urlInfo.normalizedUrl,
        };
      }
    }

    // 7. Sensitive URL path heuristics
    for (const pattern of SENSITIVE_PATH_PATTERNS) {
      if (pattern.test(urlInfo.pathname)) {
        return {
          allowed: false,
          reason: 'sensitive_url_path',
          matchedRule: pattern.source,
          normalizedDomain: domain,
          normalizedUrl: urlInfo.normalizedUrl,
        };
      }
    }

    // 8. Sensitive page title heuristics
    if (input.title) {
      for (const pattern of SENSITIVE_TITLE_PATTERNS) {
        if (pattern.test(input.title)) {
          return {
            allowed: false,
            reason: 'sensitive_title',
            matchedRule: pattern.source,
            normalizedDomain: domain,
            normalizedUrl: urlInfo.normalizedUrl,
          };
        }
      }
    }
  }

  return {
    allowed: true,
    reason: 'allowed',
    normalizedDomain: domain,
    normalizedUrl: urlInfo.normalizedUrl,
  };
}
