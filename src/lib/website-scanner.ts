import {
  detectRoleOrDepartment,
  isDummyGmail,
  validateGoogleAccountPolicy,
  type DepartmentLabel,
} from '@/lib/gmail-policy';
import { extractDomain, isValidCorporateDomain, normalizeAsciiLower } from '@/lib/normalizer';

export interface ExtractedGmailItem {
  email: string;
  canonicalGmail: string;
  department: DepartmentLabel;
  roleOrDepartment: string;
  evidenceSnippet: string;
  wideContext: string;
  inferredCompanyName: string | null;
  phoneSnippet: string | null;
  addressSnippet: string | null;
  sourceUrl: string;
  sourceDomain: string | null;
}

export interface HtmlContactExtraction {
  title: string | null;
  plainText: string;
  gmails: ExtractedGmailItem[];
  workEmails: string[];
  phones: string[];
  linkedinCompanyUrl: string | null;
}

export interface DeepWebsiteCrawlResult {
  status: 'LIVE' | 'DEAD' | 'DIRECTORY_SKIPPED';
  englishName: string | null;
  publicGmail: string | null;
  linkedinCompanyUrl: string | null;
  gmails: ExtractedGmailItem[];
  workEmailBackup: string | null;
  phone: string | null;
  pagesCrawled: number;
}

const GMAIL_EXTRACT_REGEX = /[a-z0-9][a-z0-9.+_-]{1,62}@(?:gmail|googlemail)\.com/gi;
const GENERIC_EMAIL_REGEX = /[a-z0-9][a-z0-9.+_-]{1,62}@[a-z0-9.-]+\.[a-z]{2,12}/gi;
const LINKEDIN_COMPANY_REGEX =
  /https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/company\/[a-z0-9\-_%]+/i;
const TITLE_REGEX = /<title[^>]*>([\s\S]*?)<\/title>/i;
const VN_PHONE_REGEX = /(?:\+84|0)(?:272[\s.-]?\d{6,7}|[35789]\d[\s.-]?\d{3}[\s.-]?\d{3,4})/g;

const NON_CRAWLABLE_PUBLIC_HOSTS = [
  'linkedin.com',
  'facebook.com',
  'fb.com',
  'instagram.com',
  'tiktok.com',
  'youtube.com',
  'zalo.me',
  'twitter.com',
  'x.com',
  'google.com',
  'maps.google.com',
];

const IGNORED_WORK_DOMAINS = [
  'gmail.com',
  'googlemail.com',
  'example.com',
  'sentry.io',
  'wixpress.com',
  'w3.org',
  'schema.org',
];

const IMAGE_ASSET_EXTENSIONS = /\.(?:png|jpe?g|gif|svg|webp|ico|woff2?|ttf|css|js)$/i;

export const STRICT_PLATFORM_BLACKLIST = [
  'thietkeweb',
  'dichvuweb',
  'webmaster',
  'quangcaoweb',
  'hotro.',
  'hotrotopcv',
  'hotrotimviec',
  'support.',
  'cskh.',
  'noreply',
  'donotreply',
  'no-reply',
  'example',
  'testing',
  'admin123',
  'websitedep',
  'seoweb',
  'vieclam24h',
  'careerlink',
  'careerviet',
  'timviec365',
  'jobsgo',
  '123job',
  'topcv',
  'joboko',
  'glints',
  'mywork',
  'vieclamtot',
  'vieclam88',
  'vieclam123',
  'hoteljob',
  'ybox',
  'trangvang',
  'yellowpages',
  'masothue',
  'hosocongty',
  'thongtindoanhnghiep',
  'doanhnghiepvathuongmai',
  'chamsockhachang',
  'idpvncom',
];

export const BOILERPLATE_GMAIL_SUBSTRINGS = STRICT_PLATFORM_BLACKLIST;

export function isBoilerplateOrThirdPartyGmail(
  email: string,
  sourceDomain?: string | null,
  isCompanyOwnSite = false
): boolean {
  const lower = email.trim().toLowerCase();
  const local = lower.split('@')[0] || '';
  if (!local) return true;
  if (isDummyGmail(lower)) return true;

  for (const badSub of STRICT_PLATFORM_BLACKLIST) {
    if (local.includes(badSub)) {
      return true;
    }
  }
  if (local === 'hotro' || local === 'cskh' || local === 'support') {
    return true;
  }

  if (!isCompanyOwnSite && sourceDomain) {
    const cleanHost = sourceDomain.toLowerCase().replace(/^www\./, '');
    const hostMain = cleanHost.split('.')[0] || '';
    const hostCompact = cleanHost.replace(/[^a-z0-9]/g, '');
    const localCompact = local.replace(/[^a-z0-9]/g, '');
    if (
      hostMain.length >= 5 &&
      (localCompact === hostCompact ||
        localCompact === hostMain ||
        localCompact.includes(hostCompact))
    ) {
      return true;
    }
  }

  return false;
}

export function decodeCloudflareEmail(hex: string): string | null {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6,}$/.test(clean) || clean.length % 2 !== 0) {
    return null;
  }
  const key = parseInt(clean.slice(0, 2), 16);
  if (!Number.isFinite(key)) return null;

  let out = '';
  for (let i = 2; i < clean.length; i += 2) {
    const byteVal = parseInt(clean.slice(i, i + 2), 16);
    if (!Number.isFinite(byteVal)) return null;
    out += String.fromCharCode(byteVal ^ key);
  }
  return out.includes('@') ? out.trim() : null;
}

/**
 * Converts HTML to plain text:
 * - Replaces ALL tags & &nbsp; with single spaces ' ' (prevents phone-to-email gluing)
 * - Decodes &#64;, &#x40;, %40, &commat;
 * - Decodes obfuscated Vietnamese patterns like "abc [at] gmail.com" / "abc(at)gmail.com"
 */
export function htmlToSearchableText(html: string): string {
  const normalized = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/%40|&#64;|&#064;|&#x40;|&commat;/gi, '@')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return normalized.replace(
    /([a-z0-9][a-z0-9.]{3,30})\s*(?:\[at\]|\(at\)|\{at\}|\s+@\s+)\s*(?:gmail|googlemail)\s*(?:\.|\[dot\]|\(dot\))\s*com\b/gi,
    '$1@gmail.com'
  );
}

export function stripGluedVnPhonePrefix(email: string, mailtoSet: Set<string>): string {
  const lower = email.toLowerCase().trim();
  if (mailtoSet.has(lower)) return lower;

  const atIdx = lower.indexOf('@');
  if (atIdx <= 0) return lower;
  let local = lower.slice(0, atIdx);
  const domain = lower.slice(atIdx + 1);

  local = local.replace(/^(?:email|mail|lh|lienhe)[:._-]?([a-z0-9.]{6,})$/i, '$1');

  const mobileMatch = local.match(/^(?:84|0)(?:3|5|7|8|9)\d{8}([a-z][a-z0-9.]{5,})$/i);
  if (mobileMatch && mobileMatch[1].replace(/\./g, '').length >= 6) {
    return `${mobileMatch[1]}@${domain}`;
  }

  const landlineMatch = local.match(/^0272\d{6,7}([a-z][a-z0-9.]{5,})$/i);
  if (landlineMatch && landlineMatch[1].replace(/\./g, '').length >= 6) {
    return `${landlineMatch[1]}@${domain}`;
  }

  return `${local}@${domain}`;
}

function extractTitleFromHtml(html: string): string | null {
  const match = html.match(TITLE_REGEX);
  if (!match || !match[1]) return null;
  const cleaned = htmlToSearchableText(match[1]);
  if (!cleaned || cleaned.length > 140) return null;
  return cleaned;
}

function extractWindowAroundEmail(plainText: string, email: string, radius: number): string {
  const idx = plainText.toLowerCase().indexOf(email.toLowerCase());
  if (idx === -1) {
    return plainText.slice(0, radius * 2);
  }
  const start = Math.max(0, idx - radius);
  const end = Math.min(plainText.length, idx + email.length + radius);
  return plainText.slice(start, end).trim();
}

function inferCompanyFromContext(wideContext: string, title: string | null): string | null {
  const compMatch = wideContext.match(
    /(?:Công\s*ty\s*(?:TNHH|Cổ\s*phần|CP|LD)[^.,;|/\n]{3,80}|Nhà\s*máy[^.,;|/\n]{3,70})/i
  );
  if (compMatch && compMatch[0]) {
    return compMatch[0].replace(/\s+/g, ' ').trim();
  }
  if (title) {
    const firstPart = title.split(/\s+[-|–]\s+/)[0]?.trim();
    if (firstPart && firstPart.length >= 4) {
      return firstPart.slice(0, 95);
    }
  }
  return null;
}

function inferAddressFromContext(wideContext: string): string | null {
  const addrMatch = wideContext.match(
    /(?:Lô\s+[A-Z0-9-]+|Đường\s+số\s+[0-9A-Z]+|Ấp\s+[^,;|]{3,30}|KCN\s+[^.,;|]{3,45}|CCN\s+[^.,;|]{3,45})[^.|;\n]{0,90}(?:Đức\s*Hòa|Long\s*An|Tây\s*Ninh|Mỹ\s*Hạnh|Hựu\s*Thạnh)/i
  );
  return addrMatch ? addrMatch[0].replace(/\s+/g, ' ').trim().slice(0, 140) : null;
}

/**
 * Deep Gmail extractor from HTML:
 * - Decodes Cloudflare XOR email protection, mailto:, HTML entities, anti-spam [at]
 * - Uses space-separated HTML tag stripping to prevent phone-to-Gmail gluing
 * - Applies BOILERPLATE_GMAIL_FILTER against web-agency / portal footer emails
 * - Captures +/-120 char evidenceSnippet and +/-350 char context for company/department/phone/address
 */
export function deepExtractGmailsFromHtml(
  html: string,
  sourceUrl: string,
  options: { isCompanyOwnSite?: boolean } = {}
): HtmlContactExtraction {
  const title = extractTitleFromHtml(html);
  const plainText = htmlToSearchableText(html);
  const sourceDomain = extractDomain(sourceUrl);
  const isCompanyOwnSite = options.isCompanyOwnSite ?? isValidCorporateDomain(sourceDomain);
  const linkedinCompanyUrl = html.match(LINKEDIN_COMPANY_REGEX)?.[0] ?? null;

  const cfDecoded: string[] = [];
  const cfAttrRegex = /data-cfemail=["']([0-9a-fA-F]+)["']/gi;
  let cfMatch: RegExpExecArray | null;
  while ((cfMatch = cfAttrRegex.exec(html)) !== null) {
    const decoded = decodeCloudflareEmail(cfMatch[1]);
    if (decoded) cfDecoded.push(decoded);
  }
  const cfLinkRegex = /\/cdn-cgi\/l\/email-protection#([0-9a-fA-F]+)/gi;
  while ((cfMatch = cfLinkRegex.exec(html)) !== null) {
    const decoded = decodeCloudflareEmail(cfMatch[1]);
    if (decoded) cfDecoded.push(decoded);
  }

  const mailtoSet = new Set<string>();
  const mailtoRaw: string[] = [];
  const mailtoRegex = /href\s*=\s*["']mailto:([^"']+)["']/gi;
  let mMatch: RegExpExecArray | null;
  while ((mMatch = mailtoRegex.exec(html)) !== null) {
    let rawTarget = mMatch[1];
    try {
      rawTarget = decodeURIComponent(rawTarget);
    } catch {
      // Keep raw target if malformed percent encoding
    }
    rawTarget = rawTarget.split(/[?#]/)[0];
    for (const part of rawTarget.split(/[,;]/)) {
      const cleaned = part.trim().toLowerCase();
      if (cleaned.includes('@')) {
        mailtoSet.add(cleaned);
        mailtoRaw.push(cleaned);
      }
    }
  }

  const combinedText = `${plainText} ${cfDecoded.join(' ')} ${mailtoRaw.join(' ')}`;
  const rawGmailMatches = combinedText.match(GMAIL_EXTRACT_REGEX) ?? [];

  const gmailMap = new Map<string, ExtractedGmailItem>();
  for (const rawCandidate of rawGmailMatches) {
    const unglued = stripGluedVnPhonePrefix(rawCandidate, mailtoSet);
    if (isBoilerplateOrThirdPartyGmail(unglued, sourceDomain, isCompanyOwnSite)) continue;

    const policy = validateGoogleAccountPolicy(unglued);
    if (!policy.isGmailDomain) continue;

    const canonical = policy.valid ? policy.canonicalGmail : policy.displayEmail;
    if (gmailMap.has(canonical)) continue;

    const evidenceSnippet = extractWindowAroundEmail(plainText, policy.displayEmail, 120);
    const wideContext = extractWindowAroundEmail(plainText, policy.displayEmail, 350);
    const department = detectRoleOrDepartment(
      `${title || ''} ${wideContext}`,
      policy.displayEmail
    );
    const phoneSnippet = wideContext.match(VN_PHONE_REGEX)?.[0]?.replace(/\s+/g, ' ').trim() ?? null;

    gmailMap.set(canonical, {
      email: policy.displayEmail,
      canonicalGmail: canonical,
      department,
      roleOrDepartment: department,
      evidenceSnippet: evidenceSnippet || title || sourceUrl,
      wideContext: wideContext || title || sourceUrl,
      inferredCompanyName: inferCompanyFromContext(wideContext, title),
      phoneSnippet,
      addressSnippet: inferAddressFromContext(wideContext),
      sourceUrl,
      sourceDomain,
    });
  }

  const allEmails = combinedText.match(GENERIC_EMAIL_REGEX) ?? [];
  const workSet = new Set<string>();
  for (const cand of allEmails) {
    const lower = cand.toLowerCase().trim();
    if (IMAGE_ASSET_EXTENSIONS.test(lower)) continue;
    const domain = lower.split('@')[1] || '';
    if (!domain || IGNORED_WORK_DOMAINS.some((ig) => domain === ig || domain.endsWith(`.${ig}`))) {
      continue;
    }
    workSet.add(lower);
  }

  const phoneMatches = plainText.match(VN_PHONE_REGEX) ?? [];
  const phones = Array.from(new Set(phoneMatches.map((p) => p.replace(/\s+/g, ' ').trim()))).slice(
    0,
    5
  );

  return {
    title,
    plainText,
    gmails: Array.from(gmailMap.values()),
    workEmails: Array.from(workSet).slice(0, 5),
    phones,
    linkedinCompanyUrl,
  };
}

export const extractContactsFromHtml = deepExtractGmailsFromHtml;

export async function fetchHtmlWithLimit(
  url: string,
  timeoutMs = 5500,
  maxBytes = 400_000
): Promise<{ html: string; finalUrl: string } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'vi-VN,vi;q=0.9,en;q=0.8',
      },
      redirect: 'follow',
    });
    if (!res.ok) return null;
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (
      contentType &&
      !contentType.includes('text/html') &&
      !contentType.includes('application/xhtml') &&
      !contentType.includes('text/plain')
    ) {
      return null;
    }

    if (!res.body) {
      const text = await res.text();
      return { html: text.slice(0, maxBytes), finalUrl: res.url || url };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: false });
    let totalBytes = 0;
    let html = '';

    while (totalBytes < maxBytes) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        const remaining = maxBytes - totalBytes;
        const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
        totalBytes += slice.byteLength;
        html += decoder.decode(slice, { stream: true });
        if (totalBytes >= maxBytes) {
          await reader.cancel().catch(() => {});
          break;
        }
      }
    }
    html += decoder.decode();
    return { html, finalUrl: res.url || url };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function scorePrioritySubpage(pathAndQuery: string): number {
  const norm = normalizeAsciiLower(pathAndQuery);
  if (/lien-he|contact/.test(norm)) return 10;
  if (/tuyen-dung|career|job|viec-lam/.test(norm)) return 9;
  if (/gioi-thieu|about/.test(norm)) return 7;
  if (/tin-tuc|news/.test(norm)) return 5;
  return 0;
}

function selectPriorityInternalLinks(homeHtml: string, baseOrigin: string, baseHost: string): string[] {
  const scored = new Map<string, number>();
  const hrefRegex = /href\s*=\s*["']([^"'#]+)["']/gi;
  let match: RegExpExecArray | null;

  while ((match = hrefRegex.exec(homeHtml)) !== null) {
    const rawHref = match[1].trim();
    if (
      !rawHref ||
      rawHref.startsWith('mailto:') ||
      rawHref.startsWith('tel:') ||
      rawHref.startsWith('javascript:')
    ) {
      continue;
    }
    try {
      const resolved = new URL(rawHref, baseOrigin);
      const resolvedHost = resolved.hostname.toLowerCase().replace(/^www\./, '');
      if (resolvedHost !== baseHost) continue;
      if (IMAGE_ASSET_EXTENSIONS.test(resolved.pathname) || /\.pdf$/i.test(resolved.pathname)) {
        continue;
      }
      if (resolved.pathname === '/' || resolved.pathname === '') continue;

      const score = scorePrioritySubpage(`${resolved.pathname}${resolved.search}`);
      if (score > 0) {
        const cleanUrl = `${resolved.origin}${resolved.pathname}${resolved.search}`;
        const prev = scored.get(cleanUrl) ?? 0;
        if (score > prev) scored.set(cleanUrl, score);
      }
    } catch {
      // Ignore malformed hrefs
    }
  }

  const ordered = Array.from(scored.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([u]) => u)
    .slice(0, 8);

  if (ordered.length < 3) {
    for (const fallbackPath of ['/lien-he', '/contact', '/tuyen-dung', '/gioi-thieu']) {
      if (ordered.length >= 8) break;
      const candidate = `${baseOrigin}${fallbackPath}`;
      if (!ordered.includes(candidate)) {
        ordered.push(candidate);
      }
    }
  }

  return ordered.slice(0, 8);
}

/**
 * Crawls corporate homepage + up to 8 prioritized internal subpages.
 */
export async function crawlCompanyWebsiteDeep(
  websiteUrl?: string | null
): Promise<DeepWebsiteCrawlResult> {
  if (!websiteUrl) {
    return {
      status: 'DEAD',
      englishName: null,
      publicGmail: null,
      linkedinCompanyUrl: null,
      gmails: [],
      workEmailBackup: null,
      phone: null,
      pagesCrawled: 0,
    };
  }

  const domain = extractDomain(websiteUrl);
  if (!isValidCorporateDomain(domain)) {
    return {
      status: 'DIRECTORY_SKIPPED',
      englishName: null,
      publicGmail: null,
      linkedinCompanyUrl: null,
      gmails: [],
      workEmailBackup: null,
      phone: null,
      pagesCrawled: 0,
    };
  }

  let normalizedUrl = websiteUrl.trim();
  if (!/^https?:\/\//i.test(normalizedUrl)) {
    normalizedUrl = `https://${normalizedUrl}`;
  }

  let homeRes = await fetchHtmlWithLimit(normalizedUrl, 5500, 400_000);
  if (!homeRes) {
    const altUrl = normalizedUrl.startsWith('https://')
      ? normalizedUrl.replace(/^https:\/\//i, 'http://')
      : normalizedUrl.replace(/^http:\/\//i, 'https://');
    homeRes = await fetchHtmlWithLimit(altUrl, 5000, 400_000);
  }

  if (!homeRes) {
    return {
      status: 'DEAD',
      englishName: null,
      publicGmail: null,
      linkedinCompanyUrl: null,
      gmails: [],
      workEmailBackup: null,
      phone: null,
      pagesCrawled: 0,
    };
  }

  let pagesCrawled = 1;
  const homeExtracted = deepExtractGmailsFromHtml(homeRes.html, homeRes.finalUrl, {
    isCompanyOwnSite: true,
  });
  const gmailMap = new Map<string, ExtractedGmailItem>();
  for (const g of homeExtracted.gmails) {
    gmailMap.set(g.canonicalGmail, g);
  }
  const workEmails = new Set<string>(homeExtracted.workEmails);
  const phones = new Set<string>(homeExtracted.phones);
  let linkedinCompanyUrl = homeExtracted.linkedinCompanyUrl;

  try {
    const parsedFinal = new URL(homeRes.finalUrl);
    const baseHost = parsedFinal.hostname.toLowerCase().replace(/^www\./, '');
    const subLinks = selectPriorityInternalLinks(homeRes.html, parsedFinal.origin, baseHost);

    if (subLinks.length > 0) {
      const subResults = await Promise.allSettled(
        subLinks.map((subUrl) => fetchHtmlWithLimit(subUrl, 4500, 400_000))
      );
      for (const settled of subResults) {
        if (settled.status !== 'fulfilled' || !settled.value) continue;
        pagesCrawled += 1;
        const subExt = deepExtractGmailsFromHtml(settled.value.html, settled.value.finalUrl, {
          isCompanyOwnSite: true,
        });
        for (const g of subExt.gmails) {
          if (!gmailMap.has(g.canonicalGmail)) {
            gmailMap.set(g.canonicalGmail, g);
          }
        }
        for (const w of subExt.workEmails) workEmails.add(w);
        for (const p of subExt.phones) phones.add(p);
        if (!linkedinCompanyUrl && subExt.linkedinCompanyUrl) {
          linkedinCompanyUrl = subExt.linkedinCompanyUrl;
        }
      }
    }
  } catch {
    // Ignore malformed final URL
  }

  const allGmails = Array.from(gmailMap.values());
  return {
    status: 'LIVE',
    englishName: homeExtracted.title,
    publicGmail: allGmails[0]?.email ?? null,
    linkedinCompanyUrl,
    gmails: allGmails,
    workEmailBackup: Array.from(workEmails)[0] ?? null,
    phone: Array.from(phones)[0] ?? null,
    pagesCrawled,
  };
}

export function isCrawlablePublicUrl(url: string): boolean {
  const domain = extractDomain(url);
  if (!domain) return false;
  if (IMAGE_ASSET_EXTENSIONS.test(url) || /\.pdf(?:$|\?)/i.test(url)) return false;
  return !NON_CRAWLABLE_PUBLIC_HOSTS.some(
    (blocked) => domain === blocked || domain.endsWith(`.${blocked}`)
  );
}

export async function crawlPublicPageForGmails(
  url: string,
  timeoutMs = 5500
): Promise<HtmlContactExtraction | null> {
  if (!isCrawlablePublicUrl(url)) return null;
  const fetched = await fetchHtmlWithLimit(url, timeoutMs, 400_000);
  if (!fetched) return null;
  return deepExtractGmailsFromHtml(fetched.html, fetched.finalUrl);
}

/**
 * Parallel HTML crawl pool (concurrency = 6, 5.5s timeout each) for public Serper result URLs.
 */
export async function crawlPublicPagesBatch(
  urls: string[],
  concurrency = 6,
  timeoutMs = 5500
): Promise<Array<{ url: string; extraction: HtmlContactExtraction }>> {
  const uniqueUrls = Array.from(new Set(urls.filter((u) => isCrawlablePublicUrl(u))));
  const results: Array<{ url: string; extraction: HtmlContactExtraction }> = [];

  for (let i = 0; i < uniqueUrls.length; i += concurrency) {
    const chunk = uniqueUrls.slice(i, i + concurrency);
    const settled = await Promise.allSettled(
      chunk.map(async (u) => {
        const ext = await crawlPublicPageForGmails(u, timeoutMs);
        return ext ? { url: u, extraction: ext } : null;
      })
    );
    for (const s of settled) {
      if (s.status === 'fulfilled' && s.value) {
        results.push(s.value);
      }
    }
  }

  return results;
}
