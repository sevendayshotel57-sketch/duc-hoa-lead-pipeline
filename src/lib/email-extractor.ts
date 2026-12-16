import * as cheerio from 'cheerio';

export const NON_COMPANY_WEBSITE_DOMAINS = [
  'trangvang247.com',
  'trangvang.asia',
  'nganlink.com',
  'facebook.com',
  'fb.com',
  'zalo.me',
  'shopee.vn',
  'lazada.vn',
  'tiki.vn',
  'sendo.vn',
  'tiktok.com',
  'youtube.com',
  'youtu.be',
  'google.com',
  'goo.gl',
  'maps.app.goo.gl',
  'inet.vn',
  'zozo.vn',
  'online.gov.vn',
  't.me',
  'telegram.me',
  'instagram.com',
  'linkedin.com',
  'licdn.com',
  'twitter.com',
  'x.com',
  'wikipedia.org',
];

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
  if (!siteDomain) return false;
  const eDom = emailDomain.toLowerCase().replace(/^www\./, '');
  const sDom = siteDomain.toLowerCase().replace(/^www\./, '');
  return eDom === sDom || eDom.endsWith(`.${sDom}`) || sDom.endsWith(`.${eDom}`);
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

  if (!candidate || candidate.startsWith('/go/') || candidate.startsWith('/cdn-cgi/')) {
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
    if (!host || !host.includes('.') || host.length < 4) {
      return { status: 'INVALID', websiteUrl: null, cleanDomain: null };
    }

    if (/\.(?:png|jpe?g|gif|webp|svg|pdf|docx?|xlsx?|zip|rar)$/i.test(u.pathname)) {
      return { status: 'INVALID', websiteUrl: null, cleanDomain: null };
    }

    const isNonCompany = NON_COMPANY_WEBSITE_DOMAINS.some(
      (d) => host === d || host.endsWith(`.${d}`)
    );
    if (isNonCompany) {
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

  const cleaned = cleanGluedPrefixFromEmail(step1);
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

    // 2. Decode explicit mailto: links
    $('a[href^="mailto:"], a[href^="MAILTO:"]').each((_i, el) => {
      const rawHref = ($(el).attr('href') || '')
        .replace(/^mailto:/i, '')
        .split('?')[0]
        .replace(/%40/gi, '@')
        .trim();
      if (rawHref.includes('@')) {
        candidates.add(rawHref);
      }
    });
  } catch {
    // Fallback cleanly to regex pass if HTML is severely malformed
  }

  // 3. Direct cfemail regex fallback for scripts/inline fragments
  for (const m of html.matchAll(/data-cfemail=["']([0-9a-fA-F]+)["']/g)) {
    const decoded = decodeCloudflareEmail(m[1]);
    if (decoded) candidates.add(decoded);
  }
  for (const m of html.matchAll(/\/cdn-cgi\/l\/email-protection#([0-9a-fA-F]+)/g)) {
    const decoded = decodeCloudflareEmail(m[1]);
    if (decoded) candidates.add(decoded);
  }

  // 4. Plain-text pass: MUST replace tags & &nbsp; with space ' ' so adjacent table cells never glue phones onto emails
  const plainText = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&#64;|&#x40;|&commat;|%40/gi, '@')
    .replace(/([a-z0-9._+-])\s*(?:\[at\]|\(at\))\s*([a-z0-9.-]+\.[a-z]{2,})/gi, '$1@$2')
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
