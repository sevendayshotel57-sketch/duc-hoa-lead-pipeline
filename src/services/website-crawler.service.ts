import * as cheerio from 'cheerio';
import { prisma } from '@/lib/prisma';
import {
  fetchHtmlSmart,
  formatTimeLog,
  isGlobalStopRequested,
  runConcurrent,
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
import { APP_FEATURES } from '@/config/ui-config';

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
  if (/lien-he|contact|chi-nhanh|he-thong/.test(pathPart) || /liên hệ|contact|chi nhánh/.test(txt)) {
    score = Math.max(score, 100);
  }
  if (
    /chinh-sach-bao-mat|bao-mat|privacy|dieu-khoan|bao-hanh|doi-tra|quy-che/.test(pathPart) ||
    /chính sách bảo mật|bảo mật|privacy|điều khoản|bảo hành|đổi trả/.test(txt)
  ) {
    score = Math.max(score, 90);
  }
  if (/gioi-thieu|about|ho-so-nang-luc/.test(pathPart) || /giới thiệu|về chúng tôi/.test(txt)) {
    score = Math.max(score, 75);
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

async function isRepeatedCrossDomainAgencyEmail(
  canonicalKey: string,
  emailType: EmailType,
  emailDomain: string,
  currentCleanDomain: string | null
): Promise<boolean> {
  if (emailType !== 'GMAIL' && isDomainMatchOrSubdomain(emailDomain, currentCleanDomain)) {
    return false;
  }
  const existingMatches = await prisma.businessGmail.findMany({
    where: { canonicalGmail: canonicalKey },
    include: { business: { select: { cleanDomain: true } } },
  });
  const domains = new Set<string>();
  for (const row of existingMatches) {
    if (row.business.cleanDomain) domains.add(row.business.cleanDomain);
  }
  if (currentCleanDomain) domains.add(currentCleanDomain);
  const threshold = emailType === 'GMAIL' ? 3 : 4;
  return domains.size >= threshold;
}

export interface CrawledEmailEntry {
  canonicalKey: string;
  email: string;
  emailType: EmailType;
  emailDomain: string;
  foundOnUrl: string;
}

export async function crawlSingleWebsiteUrlForTest(
  websiteUrl: string,
  options: { useChrome9222?: boolean; maxSubpages?: number } = {}
): Promise<{
  ok: boolean;
  httpStatus: number;
  subpagesScanned: number;
  gmails: Array<{ canonicalGmail: string; email: string; foundOnUrl: string }>;
  workEmails: string[];
  allEmails: CrawledEmailEntry[];
  errorNote?: string;
}> {
  const cleanDomain = extractCleanDomain(websiteUrl) || '';
  let homeRes = options.useChrome9222
    ? await fetchHtmlViaTempChrome(websiteUrl, {
        timeoutMs: 10000,
        actionLabel: `Mở trang chủ: ${cleanDomain}`,
      })
    : await fetchHtmlSmart(websiteUrl, {
        timeoutMs: 8000,
        maxBytes: APP_FEATURES.maxHtmlBytes,
        allowInsecureTls: true,
      });

  if ((!homeRes.ok || !homeRes.body) && homeRes.status === 0 && !options.useChrome9222 && /^https:\/\//i.test(websiteUrl)) {
    const httpFallbackUrl = websiteUrl.replace(/^https:\/\//i, 'http://');
    homeRes = await fetchHtmlSmart(httpFallbackUrl, {
      timeoutMs: 7000,
      maxBytes: APP_FEATURES.maxHtmlBytes,
      allowInsecureTls: true,
      maxRetries: 0,
    });
  }

  if (!homeRes.ok || !homeRes.body) {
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

  const gmailByCanonical = new Map<string, { canonicalGmail: string; email: string; foundOnUrl: string }>();
  const allEmailsByKey = new Map<string, CrawledEmailEntry>();
  const workSet = new Set<string>();

  const homeExtracted = extractEmailsFromHtml(homeRes.body, homeRes.finalUrl);
  for (const g of homeExtracted.gmails) {
    gmailByCanonical.set(g.canonicalGmail, { ...g, foundOnUrl: homeRes.finalUrl });
  }
  for (const item of homeExtracted.allEmails) {
    allEmailsByKey.set(item.canonicalKey, { ...item, foundOnUrl: homeRes.finalUrl });
  }
  for (const w of homeExtracted.workEmails) workSet.add(w);

  const subpages = pickPrioritySubpages(
    homeRes.body,
    homeRes.finalUrl,
    cleanDomain,
    options.maxSubpages ?? APP_FEATURES.maxSubpages
  );

  let subpagesScanned = 0;
  if (subpages.length > 0) {
    const subResults = await runConcurrent(
      subpages,
      async (subUrl) => {
        const res = await fetchHtmlSmart(subUrl, {
          timeoutMs: 6000,
          maxBytes: APP_FEATURES.maxHtmlBytes,
          allowInsecureTls: true,
        });
        return { subUrl, res };
      },
      { concurrency: 3, minDelayMs: 40, maxDelayMs: 100 }
    );

    for (const { subUrl, res } of subResults) {
      if (!res.ok || !res.body) continue;
      subpagesScanned += 1;
      const ext = extractEmailsFromHtml(res.body, res.finalUrl || subUrl);
      const exactUrl = res.finalUrl || subUrl;
      for (const g of ext.gmails) {
        if (!gmailByCanonical.has(g.canonicalGmail)) {
          gmailByCanonical.set(g.canonicalGmail, { ...g, foundOnUrl: exactUrl });
        }
      }
      for (const item of ext.allEmails) {
        if (!allEmailsByKey.has(item.canonicalKey)) {
          allEmailsByKey.set(item.canonicalKey, { ...item, foundOnUrl: exactUrl });
        }
      }
      for (const w of ext.workEmails) workSet.add(w);
    }
  }

  if (options.useChrome9222 && gmailByCanonical.size > 0) {
    await highlightGmailsOnTempChrome(
      Array.from(gmailByCanonical.values()).map((x) => x.email)
    );
  }

  return {
    ok: true,
    httpStatus: homeRes.status || 200,
    subpagesScanned,
    gmails: Array.from(gmailByCanonical.values()),
    workEmails: Array.from(workSet),
    allEmails: Array.from(allEmailsByKey.values()),
  };
}

export async function crawlPendingWebsitesBatch(params: {
  batchId?: string;
  limit?: number;
  useChrome9222?: boolean;
}): Promise<WebsiteBatchResult> {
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
  let newGmailsSaved = 0;
  const touchedBatchIds = new Set<string>();

  await runConcurrent(
    pendingSites,
    async (site) => {
      if (isGlobalStopRequested() || !site.websiteUrl) {
        await prisma.businessSite.update({
          where: { id: site.id },
          data: { webCrawlStatus: 'PENDING' },
        });
        return;
      }

      touchedBatchIds.add(site.batchId);
      const result = await crawlSingleWebsiteUrlForTest(site.websiteUrl, {
        useChrome9222: Boolean(params.useChrome9222),
      });

      if (!result.ok) {
        deadCount += 1;
        await prisma.businessSite.update({
          where: { id: site.id },
          data: {
            webCrawlStatus: 'WEB_DEAD',
            httpStatus: result.httpStatus || 0,
            errorNote: result.errorNote || 'Không kết nối được website',
            crawledAt: new Date(),
          },
        });
        logs.push(
          formatTimeLog(
            `[WEB LỖI] ${site.companyName} (${site.cleanDomain}): ${result.errorNote || `HTTP ${result.httpStatus}`}`
          )
        );
        return;
      }

      const validAllEmails: CrawledEmailEntry[] = [];
      for (const em of result.allEmails) {
        const isAgency = await isRepeatedCrossDomainAgencyEmail(
          em.canonicalKey,
          em.emailType,
          em.emailDomain,
          site.cleanDomain
        );
        if (isAgency) {
          logs.push(
            formatTimeLog(
              `[LỌC AGENCY] Bỏ qua ${em.email} (xuất hiện trùng trên nhiều website khác nhau)`
            )
          );
          continue;
        }
        validAllEmails.push(em);
      }

      for (const em of validAllEmails) {
        const exists = await prisma.businessGmail.findUnique({
          where: { canonicalGmail: em.canonicalKey },
          select: { id: true },
        });
        if (!exists) {
          await prisma.businessGmail.create({
            data: {
              canonicalGmail: em.canonicalKey,
              email: em.email,
              emailType: em.emailType,
              emailDomain: em.emailDomain,
              isCatchAll: false,
              businessId: site.id,
              batchId: site.batchId,
              companyName: site.companyName,
              regionName: site.regionName,
              categoryName: site.categoryName,
              phone: site.phone,
              address: site.address,
              websiteUrl: site.websiteUrl,
              foundOnUrl: em.foundOnUrl,
              foundOrigin: 'COMPANY_WEBSITE',
              verifyStatus: 'UNVERIFIED',
            },
          });
          newGmailsSaved += 1;
        }
      }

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

      await prisma.businessSite.update({
        where: { id: site.id },
        data: {
          webCrawlStatus: finalStatus,
          httpStatus: result.httpStatus,
          subpagesScanned: result.subpagesScanned,
          workEmailsNote: workNote ?? site.workEmailsNote,
          crawledAt: new Date(),
        },
      });
    },
    {
      concurrency: params.useChrome9222 ? 1 : APP_FEATURES.websiteConcurrency,
      minDelayMs: 60,
      maxDelayMs: 140,
    }
  );

  for (const bId of touchedBatchIds) {
    const gmCount = await prisma.businessGmail.count({ where: { batchId: bId } });
    await prisma.scrapeBatch.update({
      where: { id: bId },
      data: { gmailsFound: gmCount },
    });
  }

  const pendingRemaining = await prisma.businessSite.count({
    where: {
      webCrawlStatus: 'PENDING',
      websiteUrl: { not: null },
      ...(params.batchId ? { batchId: params.batchId } : {}),
    },
  });

  return {
    processedCount: pendingSites.length,
    hasGmailCount,
    workEmailOnlyCount,
    noEmailCount,
    deadCount,
    newGmailsSaved,
    pendingRemaining,
    logs,
  };
}
