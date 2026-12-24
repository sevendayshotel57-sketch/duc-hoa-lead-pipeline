import * as cheerio from 'cheerio';
import {
  NON_COMPANY_WEBSITE_DOMAINS,
  isDomainEqualOrSubdomain,
  isNonCompanyWebsiteDomain,
  sanitizeOfficialCompanyWebsite,
} from '@/lib/entity-email-guard';

export { NON_COMPANY_WEBSITE_DOMAINS, sanitizeOfficialCompanyWebsite };

const AGENCY_OR_JUNK_PREFIXES = [
  'thietkeweb',
  'dichvuweb',
  'lamweb',
  'webmaster',
  'noreply',
  'no-reply',
  'donotreply',
  'postmaster',
  'mailer-daemon',
  'example',
  'trangvang247',
  'haravan',
  'sapo',
  'kiotviet',
  'bizweb',
  'ladipage',
  'matbao',
  'pavietnam',
  'wix',
];

const IGNORED_WORK_EMAIL_DOMAINS = [
  'trangvang247.com',
  'diachidoanhnghiep.com',
  'example.com',
  'domain.com',
  'yourdomain.com',
  'email.com',
  'test.com',
  'sentry.io',
  'w3.org',
  'schema.org',
  'cloudflare.com',
  'googletagmanager.com',
  'wixpress.com',
  'wordpress.org',
];

export type EmailType = 'GMAIL' | 'CORPORATE' | 'OTHER_PROVIDER';

const OTHER_PROVIDER_EXACT = new Set([
  'icloud.com',
  'me.com',
  'mac.com',
  'live.com',
  'msn.com',
  'ymail.com',
  'rocketmail.com',
  'protonmail.com',
  'proton.me',
  'zoho.com',
  'aol.com',
  'gmx.com',
]);

export function detectEmailProviderType(domain: string): EmailType {
  const d = domain.toLowerCase().trim();
  if (d === 'gmail.com' || d === 'googlemail.com') {
    return 'GMAIL';
  }
  if (
    OTHER_PROVIDER_EXACT.has(d) ||
    /^(?:yahoo|outlook|hotmail)\.[a-z]{2,}(?:\.[a-z]{2,})?$/.test(d)
  ) {
    return 'OTHER_PROVIDER';
  }
  return 'CORPORATE';
}

export interface NormalizedEmailRecord {
  valid: boolean;
  email: string;
  canonicalKey: string;
  emailType: EmailType;
  emailDomain: string;
  reason?: string;
}

export function isDomainMatchOrSubdomain(emailDomain: string, siteDomain?: string | null): boolean {
  return isDomainEqualOrSubdomain(emailDomain, siteDomain);
}

export function stripDecorativeEmoji(input: string): string {
  return input
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export interface GoogleAccountPolicyResult {
  valid: boolean;
  displayEmail: string;
  canonicalGmail: string;
  reason?: string;
}

export function validateGoogleAccountPolicy(rawEmail: string): GoogleAccountPolicyResult {
  const cleaned = rawEmail
    .trim()
    .toLowerCase()
    .replace(/^mailto:/i, '')
    .split(/[?#]/)[0]
    .trim();

  const atIdx = cleaned.indexOf('@');
  if (atIdx <= 0) {
    return {
      valid: false,
      displayEmail: cleaned,
      canonicalGmail: cleaned,
      reason: 'Thiếu ký tự @ hoặc local-part',
    };
  }

  const localPart = cleaned.slice(0, atIdx);
  const domainPart = cleaned.slice(atIdx + 1);

  if (domainPart !== 'gmail.com' && domainPart !== 'googlemail.com') {
    return {
      valid: false,
      displayEmail: cleaned,
      canonicalGmail: cleaned,
      reason: 'Không phải hộp thư @gmail.com',
    };
  }

  if (localPart.startsWith('.') || localPart.endsWith('.') || localPart.includes('..')) {
    return {
      valid: false,
      displayEmail: cleaned,
      canonicalGmail: `${localPart.replace(/\./g, '')}@gmail.com`,
      reason: 'Dấu chấm sai chuẩn Google (đầu/cuối hoặc liền nhau)',
    };
  }

  if (!/^[a-z0-9.]+$/.test(localPart)) {
    return {
      valid: false,
      displayEmail: cleaned,
      canonicalGmail: `${localPart.replace(/\./g, '')}@gmail.com`,
      reason: 'Google chỉ cho phép chữ a-z, số 0-9 và dấu chấm',
    };
  }

  const dotless = localPart.replace(/\./g, '');
  if (dotless.length < 6 || dotless.length > 30) {
    return {
      valid: false,
      displayEmail: `${localPart}@gmail.com`,
      canonicalGmail: `${dotless}@gmail.com`,
      reason: `Độ dài tài khoản Google phải từ 6-30 ký tự (hiện tại ${dotless.length})`,
    };
  }

  return {
    valid: true,
    displayEmail: `${localPart}@gmail.com`,
    canonicalGmail: `${dotless}@gmail.com`,
  };
}

export function decodeCloudflareEmail(hex: string): string | null {
  const cleanHex = hex.trim().replace(/^#/, '');
  if (cleanHex.length < 6 || cleanHex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(cleanHex)) {
    return null;
  }
  const key = parseInt(cleanHex.slice(0, 2), 16);
  if (Number.isNaN(key)) return null;

  let out = '';
  for (let i = 2; i < cleanHex.length; i += 2) {
    const byte = parseInt(cleanHex.slice(i, i + 2), 16);
    out += String.fromCharCode(byte ^ key);
  }
  return out.includes('@') ? out.trim() : null;
}

export function extractCleanDomain(rawUrl: string): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const u = new URL(withProto);
    return u.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

export interface NormalizedWebsiteResult {
  status: 'VALID' | 'SOCIAL_SKIPPED' | 'INVALID';
  websiteUrl: string | null;
  cleanDomain: string | null;
}

export function normalizeBusinessWebsiteUrl(rawUrl: string | null | undefined): NormalizedWebsiteResult {
  if (!rawUrl) {
    return { status: 'INVALID', websiteUrl: null, cleanDomain: null };
  }

  let candidate = rawUrl
    .trim()
    .replace(/[<>"'()]/g, '')
    .replace(/[.,;]+$/, '');

  if (
    !candidate ||
    candidate.includes('..') ||
    candidate.startsWith('/go/') ||
    candidate.startsWith('/cdn-cgi/')
  ) {
    return { status: 'INVALID', websiteUrl: null, cleanDomain: null };
  }

  if (/^(javascript:|mailto:|tel:)/i.test(candidate)) {
    return { status: 'INVALID', websiteUrl: null, cleanDomain: null };
  }

  if (!/^https?:\/\//i.test(candidate)) {
    candidate = `https://${candidate}`;
  }

  try {
    const u = new URL(candidate);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    if (
      !host ||
      !host.includes('.') ||
      host.includes('..') ||
      host.startsWith('.') ||
      host.endsWith('.') ||
      host.length < 4 ||
      !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host)
    ) {
      return { status: 'INVALID', websiteUrl: null, cleanDomain: null };
    }

    if (/\.(?:png|jpe?g|gif|webp|svg|pdf|docx?|xlsx?|zip|rar)$/i.test(u.pathname)) {
      return { status: 'INVALID', websiteUrl: null, cleanDomain: null };
    }

    if (isNonCompanyWebsiteDomain(host)) {
      return { status: 'SOCIAL_SKIPPED', websiteUrl: null, cleanDomain: host };
    }

    const normalizedUrl = `${u.protocol}//${u.hostname}${u.pathname === '/' ? '/' : u.pathname}`;
    return {
      status: 'VALID',
      websiteUrl: normalizedUrl,
      cleanDomain: host,
    };
  } catch {
    return { status: 'INVALID', websiteUrl: null, cleanDomain: null };
  }
}

const ORDERED_EMAIL_TLDS = [
  'yahoo.com.vn',
  'googlemail.com',
  'gmail.com',
  'outlook.com',
  'hotmail.com',
  'yahoo.com',
  'health.vn',
  'info.vn',
  'com.vn',
  'net.vn',
  'org.vn',
  'edu.vn',
  'gov.vn',
  'biz.vn',
  'pro.vn',
  'ac.vn',
  'asia',
  'info',
  'com',
  'net',
  'org',
  'biz',
  'vn',
  'co',
] as const;

const GLUED_TRAILING_LABEL_KEYWORDS = [
  'dienthoai',
  'allrights',
  'copyright',
  'masothue',
  'facebook',
  'hotline',
  'website',
  'address',
  'contact',
  'fanpage',
  'diachi',
  'lienhe',
  'mobile',
  'phone',
  'email',
  'dien',
  'lien',
  'mail',
  'zalo',
  'ngay',
  'web',
  'dia',
  'add',
  'sdt',
  'tel',
  'fax',
  'mst',
  'gio',
  'dt',
  'fb',
] as const;

/**
 * Strips Vietnamese UI label words accidentally glued right after an email's TLD
 * (e.g. `kinhdoanh@baobiankhang.com.vnhotline` -> `kinhdoanh@baobiankhang.com.vn`).
 */
export function cleanGluedTrailingText(candidateEmail: string): string {
  const lower = candidateEmail.toLowerCase().trim();
  const atIdx = lower.indexOf('@');
  if (atIdx <= 0) return lower;
  const local = lower.slice(0, atIdx);
  const domain = lower.slice(atIdx + 1);

  for (const tld of ORDERED_EMAIL_TLDS) {
    const suffix = `.${tld}`;
    let searchFrom = 0;
    while (searchFrom < domain.length) {
      const idx = domain.indexOf(suffix, searchFrom);
      if (idx <= 0) break;
      const afterIdx = idx + suffix.length;
      const rest = domain.slice(afterIdx);
      if (!rest) break;
      if (!rest.includes('.')) {
        const matchedKw = GLUED_TRAILING_LABEL_KEYWORDS.find((kw) => rest.startsWith(kw));
        if (matchedKw) {
          const tail = rest.slice(matchedKw.length);
          const tailIsDigitsOrExtraLabel =
            tail.length === 0 ||
            /^\d+$/.test(tail) ||
            GLUED_TRAILING_LABEL_KEYWORDS.some((kw2) => tail.startsWith(kw2));
          if (tailIsDigitsOrExtraLabel) {
            return `${local}@${domain.slice(0, afterIdx)}`;
          }
        }
      }
      searchFrom = idx + 1;
    }
  }

  return `${local}@${domain}`;
}

function cleanGluedPrefixFromEmail(candidateEmail: string): string {
  const lower = candidateEmail.toLowerCase().trim();
  const atIdx = lower.indexOf('@');
  if (atIdx <= 0) return lower;
  let local = lower.slice(0, atIdx);
  const domain = lower.slice(atIdx + 1);

  // Strip Vietnamese phone digits accidentally glued right before local-part (e.g., 0909123456lethuy@gmail.com)
  const phoneGlue = local.match(/^(0(?:2\d|3|5|7|8|9)\d{7,9})([a-z][a-z0-9._-]{4,})$/i);
  if (phoneGlue?.[2] && phoneGlue[2].replace(/\./g, '').length >= 6) {
    local = phoneGlue[2];
  } else {
    const labelGlue = local.match(/^(?:email|mail|lienhe|contact|hotline)[:._-]+([a-z0-9][a-z0-9._-]{4,})$/i);
    if (labelGlue?.[1] && labelGlue[1].replace(/\./g, '').length >= 6) {
      local = labelGlue[1];
    }
  }

  return `${local}@${domain}`;
}

export function isAgencyOrJunkEmail(email: string): boolean {
  const lower = email.toLowerCase().trim();
  const [local, domain] = lower.split('@');
  if (!local || !domain) return true;
  if (/\.(?:png|jpe?g|gif|webp|svg|css|js|ico|woff2?|ttf|eot)$/i.test(lower)) return true;
  if (/^\d+x\./i.test(domain) || /@\d+x\./i.test(lower)) return true;
  if (
    IGNORED_WORK_EMAIL_DOMAINS.some((ig) => domain === ig || domain.endsWith(`.${ig}`))
  ) {
    return true;
  }
  if (AGENCY_OR_JUNK_PREFIXES.some((p) => local === p || local.includes(p))) return true;
  return false;
}

export function classifyAndNormalizeAnyEmail(rawEmail: string): NormalizedEmailRecord {
  const step1 = rawEmail
    .trim()
    .toLowerCase()
    .replace(/^mailto:/i, '')
    .split(/[?#]/)[0]
    .replace(/[.,;:)>]+$/, '')
    .trim();

  const cleaned = cleanGluedTrailingText(cleanGluedPrefixFromEmail(step1));
  const atIdx = cleaned.indexOf('@');
  if (atIdx <= 0) {
    return {
      valid: false,
      email: cleaned,
      canonicalKey: cleaned,
      emailType: 'CORPORATE',
      emailDomain: '',
      reason: 'Thiếu @ hoặc local-part',
    };
  }

  const localPart = cleaned.slice(0, atIdx);
  const rawDomain = cleaned.slice(atIdx + 1);
  if (!rawDomain || isAgencyOrJunkEmail(cleaned)) {
    return {
      valid: false,
      email: cleaned,
      canonicalKey: cleaned,
      emailType: 'CORPORATE',
      emailDomain: rawDomain || '',
      reason: 'Email rác/hệ thống hoặc sai tên miền',
    };
  }

  const providerType = detectEmailProviderType(rawDomain);
  if (providerType === 'GMAIL') {
    const pol = validateGoogleAccountPolicy(cleaned);
    return {
      valid: pol.valid,
      email: pol.displayEmail,
      canonicalKey: pol.canonicalGmail,
      emailType: 'GMAIL',
      emailDomain: 'gmail.com',
      reason: pol.reason,
    };
  }

  // RFC-5322 validation for CORPORATE and OTHER_PROVIDER
  if (
    localPart.length < 1 ||
    localPart.length > 64 ||
    localPart.startsWith('.') ||
    localPart.endsWith('.') ||
    localPart.includes('..') ||
    !/^[a-z0-9._+-]+$/.test(localPart)
  ) {
    return {
      valid: false,
      email: cleaned,
      canonicalKey: cleaned,
      emailType: providerType,
      emailDomain: rawDomain,
      reason: 'Phần trước @ không hợp lệ theo chuẩn RFC-5322',
    };
  }

  if (
    rawDomain.length > 253 ||
    !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,24}$/.test(rawDomain)
  ) {
    return {
      valid: false,
      email: cleaned,
      canonicalKey: cleaned,
      emailType: providerType,
      emailDomain: rawDomain,
      reason: 'Tên miền email không hợp lệ',
    };
  }

  const canonical = `${localPart}@${rawDomain}`;
  return {
    valid: true,
    email: canonical,
    canonicalKey: canonical,
    emailType: providerType,
    emailDomain: rawDomain,
  };
}

export interface ExtractedPageEmails {
  gmails: Array<{ canonicalGmail: string; email: string }>;
  workEmails: string[];
  allEmails: Array<{
    canonicalKey: string;
    email: string;
    emailType: EmailType;
    emailDomain: string;
  }>;
  allRawCount: number;
}

export function extractEmailsFromHtml(html: string, _pageUrl?: string): ExtractedPageEmails {
  const candidates = new Set<string>();

  if (!html) {
    return { gmails: [], workEmails: [], allEmails: [], allRawCount: 0 };
  }

  try {
    const $ = cheerio.load(html);

    // 1. Decode Cloudflare email protection tokens
    $('[data-cfemail]').each((_i, el) => {
      const hex = $(el).attr('data-cfemail');
      if (hex) {
        const decoded = decodeCloudflareEmail(hex);
        if (decoded) candidates.add(decoded);
      }
    });

    $('a[href*="/cdn-cgi/l/email-protection"]').each((_i, el) => {
      const href = $(el).attr('href') || '';
      const hashIdx = href.indexOf('#');
      if (hashIdx >= 0) {
        const decoded = decodeCloudflareEmail(href.slice(hashIdx + 1));
        if (decoded) candidates.add(decoded);
      }
    });

    // 2. Decode explicit mailto: links (supports %40, HTML entities, and multi-email delimiters)
    $('a[href^="mailto:"], a[href^="MAILTO:"]').each((_i, el) => {
      const rawHref = ($(el).attr('href') || '')
        .replace(/^mailto:/i, '')
        .split('?')[0]
        .replace(/%40/gi, '@')
        .replace(/&#64;|&#x40;|&commat;/gi, '@')
        .replace(/&#46;/gi, '.')
        .trim();
      for (const token of rawHref.split(/[;,|/\s]+/)) {
        const t = token.trim();
        if (t.includes('@')) {
          candidates.add(t);
        }
      }
    });

    // 2b. Extract emails from structured JSON-LD blocks before stripping <script>
    $('script[type="application/ld+json"]').each((_i, el) => {
      const rawJson = ($(el).html() || $(el).text() || '').trim();
      if (!rawJson) return;
      const decodedJson = rawJson
        .replace(/\\u0040/gi, '@')
        .replace(/\\x40/gi, '@')
        .replace(/\\u002e/gi, '.');
      try {
        const parsedObj = JSON.parse(decodedJson) as unknown;
        const stack: unknown[] = [parsedObj];
        while (stack.length > 0) {
          const cur = stack.pop();
          if (typeof cur === 'string') {
            if (cur.includes('@')) {
              for (const part of cur.split(/[;,|/\s]+/)) {
                if (part.includes('@')) candidates.add(part);
              }
            }
          } else if (Array.isArray(cur)) {
            for (const item of cur) stack.push(item);
          } else if (cur && typeof cur === 'object') {
            for (const val of Object.values(cur as Record<string, unknown>)) {
              stack.push(val);
            }
          }
        }
      } catch {
        for (const m of decodedJson.matchAll(
          /[a-zA-Z0-9][a-zA-Z0-9._+-]{1,62}@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+/g
        )) {
          candidates.add(m[0]);
        }
      }
    });
  } catch {
    // Fallback cleanly to regex pass if HTML is severely malformed
  }

  // 3. Direct cfemail regex fallback for scripts/inline fragments & escaped JSON strings
  for (const m of html.matchAll(/data-cfemail=["']([0-9a-fA-F]+)["']/g)) {
    const decoded = decodeCloudflareEmail(m[1]);
    if (decoded) candidates.add(decoded);
  }
  for (const m of html.matchAll(/\/cdn-cgi\/l\/email-protection#([0-9a-fA-F]+)/g)) {
    const decoded = decodeCloudflareEmail(m[1]);
    if (decoded) candidates.add(decoded);
  }
  for (const m of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    const body = m[1] || '';
    if (!body.includes('@') && !/\\u0040|\\x40/i.test(body)) continue;
    const decodedScript = body
      .replace(/\\u0040/gi, '@')
      .replace(/\\x40/gi, '@')
      .replace(/\\u002e/gi, '.');
    for (const em of decodedScript.matchAll(
      /["']email["']\s*:\s*["']([^"'\r\n]+@[^"'\r\n]+)["']/gi
    )) {
      for (const tok of em[1].split(/[;,|/\s]+/)) {
        if (tok.includes('@')) candidates.add(tok);
      }
    }
    for (const em of decodedScript.matchAll(
      /[a-zA-Z0-9][a-zA-Z0-9._+-]{1,62}(?:\\u0040|\\x40)[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+/gi
    )) {
      candidates.add(em[0].replace(/\\u0040|\\x40/gi, '@'));
    }
  }

  // 4. Plain-text pass: decode escapes, split joined emails, and isolate adjacent cells
  const plainText = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/\\u0040|\\x40|&#64;|&#x40;|&commat;|%40/gi, '@')
    .replace(/\\u002e|&#46;/gi, '.')
    .replace(
      /([a-z0-9._+-])\s*(?:\[at\]|\(at\)|\[a\s*c[oò]ng\]|\(a\s*c[oò]ng\))\s*([a-z0-9.-]+\.[a-z]{2,})/gi,
      '$1@$2'
    )
    .replace(/[|;,]+/g, ' ')
    .replace(/([a-zA-Z0-9])\/([a-zA-Z0-9._+-]+@)/g, '$1 $2')
    .replace(/\s+/g, ' ');

  const emailRegex = /[a-zA-Z0-9][a-zA-Z0-9._+-]{1,62}@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+/g;
  for (const m of plainText.matchAll(emailRegex)) {
    candidates.add(m[0]);
  }

  const gmailMap = new Map<string, string>();
  const workEmailSet = new Set<string>();
  const allEmailsMap = new Map<
    string,
    { canonicalKey: string; email: string; emailType: EmailType; emailDomain: string }
  >();

  for (const rawCand of candidates) {
    const norm = classifyAndNormalizeAnyEmail(rawCand);
    if (!norm.valid) continue;

    if (!allEmailsMap.has(norm.canonicalKey)) {
      allEmailsMap.set(norm.canonicalKey, {
        canonicalKey: norm.canonicalKey,
        email: norm.email,
        emailType: norm.emailType,
        emailDomain: norm.emailDomain,
      });
    }

    if (norm.emailType === 'GMAIL') {
      if (!gmailMap.has(norm.canonicalKey)) {
        gmailMap.set(norm.canonicalKey, norm.email);
      }
    } else {
      workEmailSet.add(norm.email);
    }
  }

  return {
    gmails: Array.from(gmailMap.entries()).map(([canonicalGmail, email]) => ({
      canonicalGmail,
      email,
    })),
    workEmails: Array.from(workEmailSet),
    allEmails: Array.from(allEmailsMap.values()),
    allRawCount: candidates.size,
  };
}
