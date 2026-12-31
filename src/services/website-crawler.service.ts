import * as cheerio from 'cheerio';
import { ensureSqliteWalMode, prisma } from '@/lib/prisma';
import {
  applyHostProtocolPreference,
  clearDnsAliveCache,
  fastFetchHtml,
  formatTimeLog,
  isGlobalStopRequested,
  resolveReachableWebsiteUrl,
  runConcurrent,
  setHostProtocolPreference,
  sleep,
} from '@/lib/async-queue';
import {
  fetchHtmlViaTempChrome,
  highlightGmailsOnTempChrome,
} from '@/lib/chrome-temp-9222';
import {
  extractCleanDomain,
  extractEmailsFromHtml,
  isDomainMatchOrSubdomain,
  type EmailType,
} from '@/lib/email-extractor';
import {
  evaluateEntityEmailCoherence,
  isHijackedOrParkedWebsite,
} from '@/lib/entity-email-guard';
import { APP_FEATURES } from '@/config/ui-config';
import { diagnosticLogger } from '@/lib/diagnostic-logger';
import { extractMobilesFromHtmlLinks } from '@/services/mobile-filter.service';

export interface WebsiteBatchResult {
  processedCount: number;
  hasGmailCount: number;
  workEmailOnlyCount: number;
  noEmailCount: number;
  deadCount: number;
  newGmailsSaved: number;
  pendingRemaining: number;
  logs: string[];
}

function scoreSubpageCandidate(absUrl: string, anchorText: string, cleanDomain: string): number {
  const host = extractCleanDomain(absUrl);
  if (!host || (host !== cleanDomain && !host.endsWith(`.${cleanDomain}`))) {
    return 0;
  }

  if (/\.(?:png|jpe?g|gif|webp|svg|pdf|docx?|xlsx?|zip|rar|mp4|mp3|css|js)$/i.test(absUrl)) {
    return 0;
  }
  if (/\/(?:wp-content|wp-includes|cart|checkout|login|register|admin)\b/i.test(absUrl)) {
    return 0;
  }

  const pathPart = new URL(absUrl).pathname.toLowerCase();
  const txt = anchorText.toLowerCase();

  if (pathPart === '/' || pathPart === '') return 0;

  let score = 0;
  if (
    /lien-he|contact|thong-tin-lien-he|chi-nhanh|he-thong/.test(pathPart) ||
    /liên hệ|contact|chi nhánh|thông tin liên hệ/.test(txt)
  ) {
    score = Math.max(score, 100);
  }
  if (
    /chinh-sach-bao-mat|bao-mat-thong-tin|bao-mat|privacy|dieu-khoan|thong-tin-chu-so-huu|chinh-sach-chung|bao-hanh|doi-tra|quy-che/.test(
      pathPart
    ) ||
    /chính sách bảo mật|bảo mật thông tin|bảo mật|privacy|điều khoản|thông tin chủ sở hữu|chính sách chung|bảo hành|đổi trả/.test(
      txt
    )
  ) {
    score = Math.max(score, 95);
  }
  if (
    /gioi-thieu|ve-chung-toi|about|ho-so-nang-luc/.test(pathPart) ||
    /giới thiệu|về chúng tôi/.test(txt)
  ) {
    score = Math.max(score, 80);
  }
  if (/tuyen-dung|career|viec-lam/.test(pathPart) || /tuyển dụng|việc làm/.test(txt)) {
    score = Math.max(score, 70);
  }

  return score;
}

export function pickPrioritySubpages(
  homeHtml: string,
  baseUrl: string,
  cleanDomain: string,
  maxSubpages: number = APP_FEATURES.maxSubpages
): string[] {
  const scored = new Map<string, number>();
  const $ = cheerio.load(homeHtml);

  $('a[href]').each((_i, el) => {
    const rawHref = ($(el).attr('href') || '').trim();
    if (!rawHref || rawHref.startsWith('#') || /^(?:mailto:|tel:|javascript:)/i.test(rawHref)) {
      return;
    }
    try {
      const abs = new URL(rawHref, baseUrl);
      abs.hash = '';
      const cleanUrl = abs.toString();
      const score = scoreSubpageCandidate(cleanUrl, $(el).text().trim(), cleanDomain);
      if (score > 0) {
        const prev = scored.get(cleanUrl) ?? 0;
        if (score > prev) scored.set(cleanUrl, score);
      }
    } catch {
      // Ignore malformed hrefs
    }
  });

  return Array.from(scored.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxSubpages)
    .map(([u]) => u);
}

export interface CrawledEmailEntry {
  canonicalKey: string;
  email: string;
  emailType: EmailType;
  emailDomain: string;
  foundOnUrl: string;
}

export interface CrawlSiteResult {
  ok: boolean;
  httpStatus: number;
  subpagesScanned: number;
  gmails: Array<{ canonicalGmail: string; email: string; foundOnUrl: string }>;
  workEmails: string[];
  allEmails: CrawledEmailEntry[];
  mobilePhones?: string[];
  errorNote?: string;
}

const GENERIC_EMAIL_LOCALS = new Set([
  'info',
  'infor',
  'contact',
  'admin',
  'support',
  'cskh',
  'lienhe',
  'hello',
  'office',
  'vanphong',
  'mail',
  'email',
]);

/**
 * Crawls a single company website using async c-ares DNS (+ www. rescue), parked/hijacked guard,
 * and Smart Contact-First Crawl: still inspects /lien-he if homepage lacks @gmail.com or only has
 * a single generic info@ address.
 */
export async function crawlSiteWithEarlyExit(
  websiteUrl: string,
  options: {
    earlyExitOnEmail?: boolean;
    contactFirstCrawl?: boolean;
    maxSubpages?: number;
    useChrome9222?: boolean;
    signal?: AbortSignal;
  } = {}
): Promise<CrawlSiteResult> {
  const earlyExitOnEmail = options.earlyExitOnEmail !== false;
  const contactFirstCrawl = options.contactFirstCrawl !== false;
  const cleanDomain = extractCleanDomain(websiteUrl) || '';

  let resolved = await resolveReachableWebsiteUrl(websiteUrl, 2800);
  if (!resolved.ok && resolved.errorCode === 'DNS_TIMEOUT' && !options.signal?.aborted) {
    await sleep(350);
    resolved = await resolveReachableWebsiteUrl(websiteUrl, 3200);
  }
  if (!resolved.ok) {
    const errNote = resolved.errorCode === 'DNS_TIMEOUT' ? 'DNS_TIMEOUT' : 'DNS_NOT_RESOLVED';
    diagnosticLogger.recordRequestMetric('WEBSITE_CRAWLER', {
      ok: false,
      errorKind: 'DNS',
      statusLabel: errNote,
    });
    return {
      ok: false,
      httpStatus: 0,
      subpagesScanned: 0,
      gmails: [],
      workEmails: [],
      allEmails: [],
      errorNote: errNote,
    };
  }

  if (resolved.switchedWww) {
    diagnosticLogger.log({
      level: 'INFO',
      lane: 'LANE2_WEB',
      source: 'WEBSITE_CRAWLER',
      code: 'DNS_WWW_RESCUED',
      message: `Cứu sống tên miền nhờ tự đổi biến thể www.: ${cleanDomain} -> ${resolved.resolvedUrl}`,
      url: resolved.resolvedUrl,
    });
  }

  const effectiveUrl = applyHostProtocolPreference(resolved.resolvedUrl);
  const effectiveCleanDomain = extractCleanDomain(effectiveUrl) || cleanDomain;
  const fetchStartMs = Date.now();
  const isInitialHttps = /^https:\/\//i.test(effectiveUrl);

  const fetchHomeOnce = async (targetUrl: string) =>
    options.useChrome9222
      ? fetchHtmlViaTempChrome(targetUrl, {
          timeoutMs: 8000,
          actionLabel: `Mở trang chủ: ${effectiveCleanDomain}`,
        })
      : fastFetchHtml(targetUrl, {
          dnsTimeoutMs: 2500,
          connectTimeoutMs: /^https:\/\//i.test(targetUrl) ? 5000 : undefined,
          headerTimeoutMs: 6000,
          bodyTimeoutMs: 5000,
          totalTimeoutMs: 11000,
          maxBytes: 220 * 1024,
          allowInsecureTls: true,
          signal: options.signal,
        });

  let homeRes = await fetchHomeOnce(effectiveUrl);

  const isTransientHomeFailure =
    !options.useChrome9222 &&
    !options.signal?.aborted &&
    (!homeRes.ok || !homeRes.body) &&
    (homeRes.status === 429 ||
      homeRes.status === 502 ||
      homeRes.status === 503 ||
      homeRes.status === 504 ||
      /timeout|hang up|HARD_WALL_TIMEOUT/i.test(homeRes.error || ''));

  if (isTransientHomeFailure) {
    await sleep(600);
    if (!options.signal?.aborted) {
      homeRes = await fetchHomeOnce(effectiveUrl);
    }
  }

  const canTryHttpFallback =
    !options.useChrome9222 &&
    !options.signal?.aborted &&
    (!homeRes.ok || !homeRes.body) &&
    homeRes.status === 0 &&
    isInitialHttps &&
    (!('skipReason' in homeRes) || homeRes.skipReason !== 'DNS_DEAD');

  if (canTryHttpFallback) {
    const httpFallbackUrl = effectiveUrl.replace(/^https:\/\//i, 'http://');
    homeRes = await fastFetchHtml(httpFallbackUrl, {
      dnsTimeoutMs: 2000,
      headerTimeoutMs: 5000,
      bodyTimeoutMs: 4500,
      totalTimeoutMs: 9500,
      maxBytes: 220 * 1024,
      allowInsecureTls: true,
      maxRedirects: 2,
      signal: options.signal,
    });
    if (homeRes.ok) {
      setHostProtocolPreference(effectiveCleanDomain || httpFallbackUrl, 'http:');
      diagnosticLogger.log({
        level: 'INFO',
        lane: 'LANE2_WEB',
        source: 'WEBSITE_CRAWLER',
        code: 'SSL_DOWNGRADE_HTTP',
        message: `Lỗi/quá hạn SSL cổng 443 -> Hạ xuống HTTP cổng 80 & nhớ giao thức host (${effectiveCleanDomain}).`,
        url: httpFallbackUrl,
        httpStatus: homeRes.status || 200,
      });
    }
  } else if (homeRes.ok && isInitialHttps) {
    setHostProtocolPreference(effectiveCleanDomain || effectiveUrl, 'https:');
  }

  if (!homeRes.ok || !homeRes.body) {
    diagnosticLogger.recordRequestMetric('WEBSITE_CRAWLER', {
      ok: false,
      httpStatus: homeRes.status || 0,
      latencyMs: Date.now() - fetchStartMs,
      errorKind: homeRes.status >= 500 ? '5XX' : 'OTHER',
    });
    return {
      ok: false,
      httpStatus: homeRes.status,
      subpagesScanned: 0,
      gmails: [],
      workEmails: [],
      allEmails: [],
      errorNote: homeRes.error || `HTTP ${homeRes.status}`,
    };
  }

  diagnosticLogger.recordRequestMetric('WEBSITE_CRAWLER', {
    ok: true,
    httpStatus: homeRes.status || 200,
    latencyMs: Date.now() - fetchStartMs,
  });

  const parkedCheck = isHijackedOrParkedWebsite(homeRes.body, effectiveCleanDomain);
  if (parkedCheck.isBad) {
    diagnosticLogger.log({
      level: 'WARN',
      lane: 'LANE2_WEB',
      source: 'WEBSITE_CRAWLER',
      code: 'PARKED_OR_HIJACKED_SKIPPED',
      message: `Bỏ qua tên miền hết hạn bị đỗ/chiếm dụng (${effectiveCleanDomain}).`,
      url: effectiveUrl,
    });
    return {
      ok: false,
      httpStatus: homeRes.status || 200,
      subpagesScanned: 0,
      gmails: [],
      workEmails: [],
      allEmails: [],
      errorNote: parkedCheck.reason || 'PARKED_OR_HIJACKED_DOMAIN',
    };
  }

  const gmailByCanonical = new Map<string, { canonicalGmail: string; email: string; foundOnUrl: string }>();
  const allEmailsByKey = new Map<string, CrawledEmailEntry>();
  const workSet = new Set<string>();
  const mobilePhoneSet = new Set<string>();

  const collectExtracted = (body: string, sourceUrl: string): number => {
    const ext = extractEmailsFromHtml(body, sourceUrl);
    for (const g of ext.gmails) {
      if (!gmailByCanonical.has(g.canonicalGmail)) {
        gmailByCanonical.set(g.canonicalGmail, { ...g, foundOnUrl: sourceUrl });
      }
    }
    for (const item of ext.allEmails) {
      if (!allEmailsByKey.has(item.canonicalKey)) {
        allEmailsByKey.set(item.canonicalKey, { ...item, foundOnUrl: sourceUrl });
      }
    }
    for (const w of ext.workEmails) workSet.add(w);
    for (const ph of extractMobilesFromHtmlLinks(body)) mobilePhoneSet.add(ph);
    return ext.allEmails.length;
  };

  const homeEmailCount = collectExtracted(homeRes.body, homeRes.finalUrl || effectiveUrl);

  const hasHomeGmail = gmailByCanonical.size > 0;
  const specificHomeCount = Array.from(allEmailsByKey.values()).filter(
    (e) => !GENERIC_EMAIL_LOCALS.has(e.email.split('@')[0]?.toLowerCase() || '')
  ).length;

  const shouldStopAtHome = earlyExitOnEmail
    ? contactFirstCrawl
      ? (hasHomeGmail && allEmailsByKey.size >= 2) ||
        (hasHomeGmail && specificHomeCount >= 1) ||
        specificHomeCount >= 2
      : homeEmailCount > 0
    : false;

  if (shouldStopAtHome) {
    if (options.useChrome9222 && gmailByCanonical.size > 0) {
      await highlightGmailsOnTempChrome(Array.from(gmailByCanonical.values()).map((x) => x.email));
    }
    return {
      ok: true,
      httpStatus: homeRes.status || 200,
      subpagesScanned: 0,
      gmails: Array.from(gmailByCanonical.values()),
      workEmails: Array.from(workSet),
      allEmails: Array.from(allEmailsByKey.values()),
      mobilePhones: Array.from(mobilePhoneSet),
    };
  }

  const targetSubpageLimit = earlyExitOnEmail
    ? Math.min(2, options.maxSubpages ?? 2)
    : options.maxSubpages ?? APP_FEATURES.maxSubpages;

  const subpages = pickPrioritySubpages(
    homeRes.body,
    homeRes.finalUrl || effectiveUrl,
    effectiveCleanDomain,
    targetSubpageLimit
  );
  let subpagesScanned = 0;

  if (subpages.length > 0 && !options.signal?.aborted) {
    const subController = new AbortController();
    const onParentAbort = () => subController.abort();
    options.signal?.addEventListener('abort', onParentAbort, { once: true });

    try {
      await Promise.all(
        subpages.map(async (rawSubUrl) => {
          if (subController.signal.aborted) return;
          const subUrl = applyHostProtocolPreference(rawSubUrl);
          const res = await fastFetchHtml(subUrl, {
            dnsTimeoutMs: 1500,
            connectTimeoutMs: /^https:\/\//i.test(subUrl) ? 3500 : undefined,
            headerTimeoutMs: 2800,
            bodyTimeoutMs: 3000,
            totalTimeoutMs: 7500,
            maxBytes: 220 * 1024,
            allowInsecureTls: true,
            signal: subController.signal,
          });
          if (!res.ok || !res.body) return;
          subpagesScanned += 1;
          const foundCount = collectExtracted(res.body, res.finalUrl || subUrl);
          if (earlyExitOnEmail) {
            if (!contactFirstCrawl && foundCount > 0) {
              subController.abort();
            } else if (contactFirstCrawl && gmailByCanonical.size > 0) {
              subController.abort();
            }
          }
        })
      );
    } finally {
      options.signal?.removeEventListener('abort', onParentAbort);
    }
  }

  if (options.useChrome9222 && gmailByCanonical.size > 0) {
    await highlightGmailsOnTempChrome(Array.from(gmailByCanonical.values()).map((x) => x.email));
  }

  return {
    ok: true,
    httpStatus: homeRes.status || 200,
    subpagesScanned,
    gmails: Array.from(gmailByCanonical.values()),
    workEmails: Array.from(workSet),
    allEmails: Array.from(allEmailsByKey.values()),
    mobilePhones: Array.from(mobilePhoneSet),
  };
}

export async function crawlSingleWebsiteUrlForTest(
  websiteUrl: string,
  options: {
    useChrome9222?: boolean;
    maxSubpages?: number;
    earlyExitOnEmail?: boolean;
    contactFirstCrawl?: boolean;
  } = {}
): Promise<CrawlSiteResult> {
  return crawlSiteWithEarlyExit(websiteUrl, options);
}

export interface SiteUpdatePayload {
  id: string;
  batchId: string;
  webCrawlStatus: string;
  httpStatus: number;
  subpagesScanned: number;
  workEmailsNote?: string | null;
  errorNote?: string | null;
  phone?: string | null;
  crawledAt: Date;
}

export interface BufferedEmailInsert {
  canonicalGmail: string;
  email: string;
  emailType: EmailType;
  emailDomain: string;
  businessId: string;
  batchId: string;
  companyName: string;
  regionName: string;
  categoryName: string;
  phone: string | null;
  address: string | null;
  websiteUrl: string | null;
  foundOnUrl: string;
}

export interface SavedEmailNotification {
  id: string;
  canonicalGmail: string;
  email: string;
  emailType: EmailType;
  emailDomain: string;
}

/**
 * Buffers SQLite writes for Lane 2 crawler and commits them in single transactions
 * every 25 sites or 1500ms, dramatically cutting SQLite disk fsync overhead.
 */
export class BufferedCrawlWriter {
  private siteUpdates: SiteUpdatePayload[] = [];
  private emailInserts: BufferedEmailInsert[] = [];
  private touchedBatchIds = new Set<string>();
  private knownCanonicalKeys = new Set<string>();
  private agencyDomainCache = new Map<string, Set<string>>();
  private initialized = false;
  private flushTimer: NodeJS.Timeout | null = null;
  private activeFlush: Promise<void> | null = null;
  private readonly flushThreshold: number;
  private readonly flushIntervalMs: number;
  private readonly onEmailsCommitted?: (emails: SavedEmailNotification[]) => void;

  public totalNewGmailsSaved = 0;
  public totalAgencyFiltered = 0;

  constructor(
    options: {
      flushThreshold?: number;
      flushIntervalMs?: number;
      onEmailsCommitted?: (emails: SavedEmailNotification[]) => void;
    } = {}
  ) {
    this.flushThreshold = options.flushThreshold ?? 25;
    this.flushIntervalMs = options.flushIntervalMs ?? 1500;
    this.onEmailsCommitted = options.onEmailsCommitted;
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    await ensureSqliteWalMode();
    const existingRows = await prisma.businessGmail.findMany({
      select: {
        canonicalGmail: true,
        business: { select: { cleanDomain: true } },
      },
    });
    for (const row of existingRows) {
      this.knownCanonicalKeys.add(row.canonicalGmail);
      if (row.business?.cleanDomain) {
        let domSet = this.agencyDomainCache.get(row.canonicalGmail);
        if (!domSet) {
          domSet = new Set<string>();
          this.agencyDomainCache.set(row.canonicalGmail, domSet);
        }
        domSet.add(row.business.cleanDomain);
      }
    }
    this.initialized = true;
    this.flushTimer = setInterval(() => {
      if (this.siteUpdates.length > 0 || this.emailInserts.length > 0) {
        void this.flush();
      }
    }, this.flushIntervalMs);
  }

  filterAgencyAndDedupeEmails(
    candidates: CrawledEmailEntry[],
    cleanDomain: string | null,
    companyName?: string | null
  ): CrawledEmailEntry[] {
    const accepted: CrawledEmailEntry[] = [];
    for (const em of candidates) {
      const coherence = evaluateEntityEmailCoherence({
        email: em.email,
        emailType: em.emailType,
        emailDomain: em.emailDomain,
        companyName,
        cleanCompanyDomain: cleanDomain,
        foundOnUrl: em.foundOnUrl,
        foundOrigin: 'COMPANY_WEBSITE',
      });
      if (coherence.severity === 'HARD_MISMATCH') {
        this.totalAgencyFiltered += 1;
        continue;
      }

      if (em.emailType === 'GMAIL' || !isDomainMatchOrSubdomain(em.emailDomain, cleanDomain)) {
        let domSet = this.agencyDomainCache.get(em.canonicalKey);
        if (!domSet) {
          domSet = new Set<string>();
          this.agencyDomainCache.set(em.canonicalKey, domSet);
        }
        if (cleanDomain) domSet.add(cleanDomain);
        const threshold = em.emailType === 'GMAIL' ? 3 : 4;
        if (domSet.size >= threshold) {
          this.totalAgencyFiltered += 1;
          continue;
        }
      }
      accepted.push(em);
    }
    return accepted;
  }

  enqueueResult(
    siteUpdate: SiteUpdatePayload,
    emails: BufferedEmailInsert[]
  ): void {
    this.touchedBatchIds.add(siteUpdate.batchId);
    this.siteUpdates.push(siteUpdate);

    for (const em of emails) {
      if (this.knownCanonicalKeys.has(em.canonicalGmail)) continue;
      this.knownCanonicalKeys.add(em.canonicalGmail);
      this.emailInserts.push(em);
    }

    if (this.siteUpdates.length >= this.flushThreshold) {
      void this.flush();
    }
  }

  async flush(): Promise<void> {
    if (this.activeFlush) {
      await this.activeFlush;
    }
    if (this.siteUpdates.length === 0 && this.emailInserts.length === 0) return;

    const sitesBatch = this.siteUpdates.splice(0, this.siteUpdates.length);
    const emailsBatch = this.emailInserts.splice(0, this.emailInserts.length);

    this.activeFlush = (async () => {
      const committedNotifications: SavedEmailNotification[] = [];

      await prisma.$transaction(async (tx) => {
        for (const s of sitesBatch) {
          await tx.businessSite.update({
            where: { id: s.id },
            data: {
              webCrawlStatus: s.webCrawlStatus,
              httpStatus: s.httpStatus,
              subpagesScanned: s.subpagesScanned,
              ...(s.workEmailsNote !== undefined ? { workEmailsNote: s.workEmailsNote } : {}),
              ...(s.errorNote !== undefined ? { errorNote: s.errorNote } : {}),
              ...(s.phone ? { phone: s.phone } : {}),
              crawledAt: s.crawledAt,
            },
          });
        }

        for (const em of emailsBatch) {
          try {
            const created = await tx.businessGmail.create({
              data: {
                canonicalGmail: em.canonicalGmail,
                email: em.email,
                emailType: em.emailType,
                emailDomain: em.emailDomain,
                isCatchAll: false,
                businessId: em.businessId,
                batchId: em.batchId,
                companyName: em.companyName,
                regionName: em.regionName,
                categoryName: em.categoryName,
                phone: em.phone,
                address: em.address,
                websiteUrl: em.websiteUrl,
                foundOnUrl: em.foundOnUrl,
                foundOrigin: 'COMPANY_WEBSITE',
                verifyStatus: 'UNVERIFIED',
              },
            });
            this.totalNewGmailsSaved += 1;
            committedNotifications.push({
              id: created.id,
              canonicalGmail: created.canonicalGmail,
              email: created.email,
              emailType: em.emailType,
              emailDomain: em.emailDomain,
            });
          } catch {
            // Skip duplicate if another process inserted the same canonical key
          }
        }
      });

      if (committedNotifications.length > 0) {
        this.onEmailsCommitted?.(committedNotifications);
      }
    })();

    try {
      await this.activeFlush;
    } finally {
      this.activeFlush = null;
    }
  }

  async flushAllAndUpdateBatches(): Promise<void> {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    await this.flush();

    for (const bId of this.touchedBatchIds) {
      const gmCount = await prisma.businessGmail.count({ where: { batchId: bId } });
      await prisma.scrapeBatch
        .update({
          where: { id: bId },
          data: { gmailsFound: gmCount },
        })
        .catch(() => {});
    }
  }

  dispose(): void {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
  }
}

export async function crawlPendingWebsitesBatch(params: {
  batchId?: string;
  limit?: number;
  useChrome9222?: boolean;
  earlyExitOnEmail?: boolean;
  concurrency?: number;
}): Promise<WebsiteBatchResult> {
  await ensureSqliteWalMode();
  const limit = params.limit ?? APP_FEATURES.websiteBatchSize;
  const pendingSites = await prisma.businessSite.findMany({
    where: {
      webCrawlStatus: 'PENDING',
      websiteUrl: { not: null },
      ...(params.batchId ? { batchId: params.batchId } : {}),
    },
    orderBy: { createdAt: 'asc' },
    take: limit,
  });

  if (pendingSites.length === 0) {
    return {
      processedCount: 0,
      hasGmailCount: 0,
      workEmailOnlyCount: 0,
      noEmailCount: 0,
      deadCount: 0,
      newGmailsSaved: 0,
      pendingRemaining: 0,
      logs: [formatTimeLog('Không còn website nào đang ở trạng thái chờ cào.')],
    };
  }

  await prisma.businessSite.updateMany({
    where: { id: { in: pendingSites.map((s) => s.id) } },
    data: { webCrawlStatus: 'CRAWLING' },
  });

  const logs: string[] = [];
  let hasGmailCount = 0;
  let workEmailOnlyCount = 0;
  let noEmailCount = 0;
  let deadCount = 0;
  let abortedCount = 0;

  const writer = new BufferedCrawlWriter({ flushThreshold: 25, flushIntervalMs: 1500 });
  await writer.init();

  try {
    await runConcurrent(
      pendingSites,
      async (site) => {
        if (isGlobalStopRequested() || !site.websiteUrl) {
          abortedCount += 1;
          await prisma.businessSite.update({
            where: { id: site.id },
            data: { webCrawlStatus: 'PENDING' },
          });
          return;
        }

        const result = await crawlSiteWithEarlyExit(site.websiteUrl, {
          useChrome9222: Boolean(params.useChrome9222),
          earlyExitOnEmail: params.earlyExitOnEmail !== false,
        });

        if (!result.ok) {
          deadCount += 1;
          writer.enqueueResult(
            {
              id: site.id,
              batchId: site.batchId,
              webCrawlStatus: 'WEB_DEAD',
              httpStatus: result.httpStatus || 0,
              subpagesScanned: 0,
              errorNote: result.errorNote || 'Không kết nối được website',
              crawledAt: new Date(),
            },
            []
          );
          logs.push(
            formatTimeLog(
              `[WEB LỖI] ${site.companyName} (${site.cleanDomain}): ${result.errorNote || `HTTP ${result.httpStatus}`}`
            )
          );
          return;
        }

        const validAllEmails = writer.filterAgencyAndDedupeEmails(
          result.allEmails,
          site.cleanDomain,
          site.companyName
        );

        const validGmails = validAllEmails.filter((e) => e.emailType === 'GMAIL');
        const validCorpOrOther = validAllEmails.filter((e) => e.emailType !== 'GMAIL');
        const workNote =
          result.workEmails.length > 0 ? result.workEmails.slice(0, 8).join(', ') : null;

        let finalStatus: string;
        if (validGmails.length > 0) {
          finalStatus = 'DONE_HAS_GMAIL';
          hasGmailCount += 1;
          logs.push(
            formatTimeLog(
              `[+EMAIL] ${site.companyName} (${site.cleanDomain}, ${result.subpagesScanned} trang con): bắt ${validAllEmails.map((g) => g.email).join(', ')}`
            )
          );
        } else if (validCorpOrOther.length > 0 || result.workEmails.length > 0) {
          finalStatus = 'DONE_WORK_EMAIL_ONLY';
          workEmailOnlyCount += 1;
          logs.push(
            formatTimeLog(
              `[+EMAIL CÔNG TY] ${site.companyName} (${site.cleanDomain}): ${workNote || validCorpOrOther.map((e) => e.email).join(', ')}`
            )
          );
        } else {
          finalStatus = 'DONE_NO_EMAIL';
          noEmailCount += 1;
        }

        const enrichedPhone =
          !site.phone && result.mobilePhones && result.mobilePhones.length > 0
            ? result.mobilePhones.slice(0, 3).join(', ')
            : undefined;

        writer.enqueueResult(
          {
            id: site.id,
            batchId: site.batchId,
            webCrawlStatus: finalStatus,
            httpStatus: result.httpStatus,
            subpagesScanned: result.subpagesScanned,
            workEmailsNote: workNote ?? site.workEmailsNote,
            ...(enrichedPhone ? { phone: enrichedPhone } : {}),
            crawledAt: new Date(),
          },
          validAllEmails.map((em) => ({
            canonicalGmail: em.canonicalKey,
            email: em.email,
            emailType: em.emailType,
            emailDomain: em.emailDomain,
            businessId: site.id,
            batchId: site.batchId,
            companyName: site.companyName,
            regionName: site.regionName,
            categoryName: site.categoryName,
            phone: site.phone || enrichedPhone || null,
            address: site.address,
            websiteUrl: site.websiteUrl,
            foundOnUrl: em.foundOnUrl,
          }))
        );
      },
      {
        concurrency: params.useChrome9222
          ? 1
          : Math.max(APP_FEATURES.websiteConcurrency, params.concurrency ?? 24),
        minDelayMs: 0,
        maxDelayMs: 20,
      }
    );

    await writer.flushAllAndUpdateBatches();
  } finally {
    writer.dispose();
  }

  const pendingRemaining = await prisma.businessSite.count({
    where: {
      webCrawlStatus: 'PENDING',
      websiteUrl: { not: null },
      ...(params.batchId ? { batchId: params.batchId } : {}),
    },
  });

  return {
    processedCount: pendingSites.length - abortedCount,
    hasGmailCount,
    workEmailOnlyCount,
    noEmailCount,
    deadCount,
    newGmailsSaved: writer.totalNewGmailsSaved,
    pendingRemaining,
    logs,
  };
}

/**
 * Resets WEB_DEAD websites (excluding parked/hijacked domains) back to PENDING
 * and clears the in-memory DNS cache so users can recover false-dead websites.
 */
export async function retryDeadDnsWebsites(): Promise<{
  resetCount: number;
  pendingTotal: number;
}> {
  await ensureSqliteWalMode();
  clearDnsAliveCache();

  const updated = await prisma.businessSite.updateMany({
    where: {
      webCrawlStatus: 'WEB_DEAD',
      websiteUrl: { not: null },
      OR: [{ errorNote: null }, { errorNote: { not: 'PARKED_OR_HIJACKED_DOMAIN' } }],
    },
    data: {
      webCrawlStatus: 'PENDING',
      errorNote: null,
    },
  });

  const pendingTotal = await prisma.businessSite.count({
    where: {
      webCrawlStatus: 'PENDING',
      websiteUrl: { not: null },
    },
  });

  return {
    resetCount: updated.count,
    pendingTotal,
  };
}

/**
 * Recovers websites previously flagged with false-positive PARKED_OR_HIJACKED_DOMAIN
 * by returning them to PENDING so Lane 2 can re-crawl them safely.
 */
export async function recoverFalseParkedWebsites(): Promise<{
  resetCount: number;
  pendingTotal: number;
}> {
  await ensureSqliteWalMode();

  const updated = await prisma.businessSite.updateMany({
    where: {
      errorNote: 'PARKED_OR_HIJACKED_DOMAIN',
      websiteUrl: { not: null },
    },
    data: {
      webCrawlStatus: 'PENDING',
      errorNote: null,
    },
  });

  const pendingTotal = await prisma.businessSite.count({
    where: {
      webCrawlStatus: 'PENDING',
      websiteUrl: { not: null },
    },
  });

  return {
    resetCount: updated.count,
    pendingTotal,
  };
}
