import { prisma } from '@/lib/prisma';
import { formatTimeLog, RateLimiter } from '@/lib/rate-limiter';
import { DEFAULT_MAPS_KEYWORDS, getZoneByCode } from '@/config/duc-hoa-zones';
import {
  extractDomain,
  isDucHoaLocationMatch,
  isValidCorporateDomain,
  removeVietnameseDiacritics,
} from '@/lib/normalizer';
import { detectRoleOrDepartment } from '@/lib/gmail-policy';
import {
  crawlPublicPagesBatch,
  deepExtractGmailsFromHtml,
  fetchHtmlWithLimit,
  isCrawlablePublicUrl,
} from '@/lib/website-scanner';
import { upsertGmailContact, type GmailSourceEngine } from '@/services/gmail-store.service';
import {
  extractGmailsFromSnippetText,
  isQueryCached,
  runStage1Maps,
  runStage2Discover,
  runStage2WebsitesAndMissingDiscovery,
  saveQueryCacheEntry,
  serperSafeSearch,
  type SerperOrganicItem,
} from '@/services/serper.service';
import { assertLinkedinChannelEnabled } from '@/services/settings.service';

export type HarvesterEngine =
  | 'MAPS_DEEP_GRID'
  | 'YELLOW_PAGES_B2B'
  | 'JOB_PORTAL_HR'
  | 'FDI_CHINESE_GA'
  | 'DIRECT_GMAIL_OSINT'
  | 'LINKEDIN_SIGNALHIRE';

export interface AutopilotMicroBatchInput {
  zoneCode: string;
  engine: HarvesterEngine;
  pageBatch?: number;
  forceRefresh?: boolean;
  deepPagination?: boolean;
}

export interface AutopilotMicroBatchResult {
  zoneCode: string;
  zoneName: string;
  engine: HarvesterEngine;
  newCompanies: number;
  newGmails: number;
  updatedGmails: number;
  liveGmails: number;
  skippedCachedQueries: number;
  urlsCrawled: number;
  logs: string[];
}

interface SearchQuerySpec {
  patternKey: string;
  variants: string[];
  pages: number[];
  defaultEngineTag?: GmailSourceEngine;
  forcedDepartment?: string;
}

async function harvestSerperBatchAndCrawl(params: {
  zoneCode: string;
  zoneShortName: string;
  cacheEngine: string;
  defaultSourceEngine: GmailSourceEngine;
  querySpecs: SearchQuerySpec[];
  forceRefresh: boolean;
  maxCrawlUrls?: number;
  runId: string;
}): Promise<{
  newGmails: number;
  updatedGmails: number;
  skippedCachedQueries: number;
  urlsCrawled: number;
  logs: string[];
}> {
  const serperKey = process.env.SERPER_API_KEY?.trim();
  if (!serperKey) {
    throw new Error('SERPER_API_KEY chưa được cấu hình trong .env.');
  }

  const limiter = new RateLimiter({ concurrency: 2, minDelayMs: 400, maxDelayMs: 650 });
  const logs: string[] = [];
  let newGmails = 0;
  let updatedGmails = 0;
  let skippedCachedQueries = 0;

  const urlMetaMap = new Map<
    string,
    { engineTag: GmailSourceEngine; forcedDepartment?: string; titleHint?: string }
  >();

  const recordUpsert = async (payload: Parameters<typeof upsertGmailContact>[0]) => {
    const res = await upsertGmailContact(payload);
    if (!res) return false;
    if (res.created) newGmails += 1;
    else updatedGmails += 1;
    return res.created;
  };

  for (const spec of params.querySpecs) {
    for (const page of spec.pages) {
      const res = await serperSafeSearch(spec.variants, {
        patternKey: spec.patternKey,
        engine: params.cacheEngine,
        zoneCode: params.zoneCode,
        page,
        num: 20,
        forceRefresh: params.forceRefresh,
        limiter,
        apiKey: serperKey,
      });

      if (res.logs.length > 0) logs.push(...res.logs);
      if (res.cached) {
        skippedCachedQueries += 1;
        continue;
      }
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          logs.push(formatTimeLog(`[DỪNG] ${res.error}`));
          return { newGmails, updatedGmails, skippedCachedQueries, urlsCrawled: 0, logs };
        }
        break;
      }

      let pageSnippetGmails = 0;
      const effectiveEngine = spec.defaultEngineTag ?? params.defaultSourceEngine;

      for (const item of res.items) {
        const combined = `${item.title || ''} ${item.snippet || ''}`;
        if (!isDucHoaLocationMatch(combined, params.zoneCode)) continue;

        const snippetGmails = extractGmailsFromSnippetText(combined);
        for (const gm of snippetGmails) {
          const created = await recordUpsert({
            email: gm,
            zoneCode: params.zoneCode,
            companyName:
              item.title?.split(/\s+[-|–]\s+/)[0]?.slice(0, 95) ||
              `Doanh nghiệp tại ${params.zoneShortName}`,
            department: spec.forcedDepartment || detectRoleOrDepartment(combined, gm),
            sourceType: effectiveEngine,
            sourceEngine: effectiveEngine,
            sourceUrl: item.link || null,
            evidenceSnippet: combined.slice(0, 240),
            runId: params.runId,
          });
          if (created) pageSnippetGmails += 1;
        }

        if (
          item.link &&
          urlMetaMap.size < (params.maxCrawlUrls ?? 24) &&
          isCrawlablePublicUrl(item.link) &&
          !urlMetaMap.has(item.link)
        ) {
          urlMetaMap.set(item.link, {
            engineTag: effectiveEngine,
            forcedDepartment: spec.forcedDepartment,
            titleHint: item.title,
          });
        }
      }

      if (res.queryUsed) {
        await saveQueryCacheEntry({
          engine: params.cacheEngine,
          zoneCode: params.zoneCode,
          queryText: res.queryUsed,
          page,
          urlsCrawled: res.items.length,
          gmailsExtracted: pageSnippetGmails,
        });
      }

      if (res.items.length < 10) break;
    }
  }

  const urls = Array.from(urlMetaMap.keys());
  const crawledPages = await crawlPublicPagesBatch(urls, 6, 5500);

  for (const page of crawledPages) {
    const meta = urlMetaMap.get(page.url);
    const ext = page.extraction;
    if (ext.gmails.length === 0) continue;

    for (const gmItem of ext.gmails) {
      const hasGeoMatch = isDucHoaLocationMatch(
        ext.plainText,
        params.zoneCode,
        gmItem.wideContext
      );
      if (!hasGeoMatch) continue;

      const domain = gmItem.sourceDomain || extractDomain(page.url) || '';
      const resolvedEngine: GmailSourceEngine =
        domain.includes('hosocongty') ||
        domain.includes('thongtindoanhnghiep') ||
        domain.includes('khucongnghiep') ||
        domain.includes('dulieukhucongnghiep')
          ? 'ENTERPRISE_REGISTRY'
          : meta?.engineTag || params.defaultSourceEngine;

      await recordUpsert({
        email: gmItem.email,
        zoneCode: params.zoneCode,
        companyName:
          gmItem.inferredCompanyName ||
          meta?.titleHint?.split(/\s+[-|–]\s+/)[0]?.slice(0, 95) ||
          `Doanh nghiệp tại ${params.zoneShortName}`,
        department: meta?.forcedDepartment || gmItem.department,
        phone: gmItem.phoneSnippet ?? ext.phones[0] ?? null,
        workEmailBackup: ext.workEmails[0] ?? null,
        addressSnippet: gmItem.addressSnippet,
        sourceType: resolvedEngine,
        sourceEngine: resolvedEngine,
        sourceDomain: gmItem.sourceDomain,
        sourceUrl: gmItem.sourceUrl,
        evidenceSnippet: gmItem.evidenceSnippet,
        runId: params.runId,
      });
    }
  }

  return {
    newGmails,
    updatedGmails,
    skippedCachedQueries,
    urlsCrawled: crawledPages.length,
    logs,
  };
}

/**
 * Direct HTTP crawl of YellowPages VN / TrangVangVietNam public search pages (0 Serper credit).
 */
async function crawlYellowPagesDirect(params: {
  zoneCode: string;
  zoneShortName: string;
  forceRefresh: boolean;
  runId: string;
}): Promise<{
  newGmails: number;
  updatedGmails: number;
  skippedCachedQueries: number;
  urlsCrawled: number;
}> {
  let newGmails = 0;
  let updatedGmails = 0;
  let skippedCachedQueries = 0;
  let urlsCrawled = 0;

  const listingUrl = `https://www.yellowpages.vn/srch/viet_nam/${encodeURIComponent(
    params.zoneShortName
  )}.html`;

  if (!params.forceRefresh && (await isQueryCached('YP_DIRECT', listingUrl, 1))) {
    return { newGmails: 0, updatedGmails: 0, skippedCachedQueries: 1, urlsCrawled: 0 };
  }

  const listingRes = await fetchHtmlWithLimit(listingUrl, 5500, 400_000);
  if (!listingRes) {
    return { newGmails: 0, updatedGmails: 0, skippedCachedQueries: 0, urlsCrawled: 0 };
  }
  urlsCrawled += 1;

  const listingExt = deepExtractGmailsFromHtml(listingRes.html, listingRes.finalUrl, {
    isCompanyOwnSite: false,
  });
  for (const gm of listingExt.gmails) {
    if (!isDucHoaLocationMatch(listingExt.plainText, params.zoneCode, gm.wideContext)) continue;
    const saved = await upsertGmailContact({
      email: gm.email,
      zoneCode: params.zoneCode,
      companyName: gm.inferredCompanyName || `Doanh nghiệp tại ${params.zoneShortName}`,
      department: gm.department,
      phone: gm.phoneSnippet,
      addressSnippet: gm.addressSnippet,
      sourceType: 'YELLOW_PAGES_B2B',
      sourceEngine: 'YELLOW_PAGES_B2B',
      sourceDomain: gm.sourceDomain,
      sourceUrl: gm.sourceUrl,
      evidenceSnippet: gm.evidenceSnippet,
      runId: params.runId,
    });
    if (saved?.created) newGmails += 1;
    else if (saved) updatedGmails += 1;
  }

  const detailUrls = new Set<string>();
  const hrefRegex = /href\s*=\s*["'](https?:\/\/(?:www\.)?yellowpages\.vn\/lgs\/[^"']+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = hrefRegex.exec(listingRes.html)) !== null) {
    if (detailUrls.size >= 14) break;
    detailUrls.add(m[1]);
  }

  const detailCrawls = await crawlPublicPagesBatch(Array.from(detailUrls), 6, 5500);
  urlsCrawled += detailCrawls.length;
  for (const page of detailCrawls) {
    for (const gm of page.extraction.gmails) {
      if (!isDucHoaLocationMatch(page.extraction.plainText, params.zoneCode, gm.wideContext)) {
        continue;
      }
      const saved = await upsertGmailContact({
        email: gm.email,
        zoneCode: params.zoneCode,
        companyName:
          gm.inferredCompanyName ||
          page.extraction.title?.split(/\s+[-|–]\s+/)[0] ||
          `Doanh nghiệp tại ${params.zoneShortName}`,
        department: gm.department,
        phone: gm.phoneSnippet ?? page.extraction.phones[0] ?? null,
        workEmailBackup: page.extraction.workEmails[0] ?? null,
        addressSnippet: gm.addressSnippet,
        sourceType: 'YELLOW_PAGES_B2B',
        sourceEngine: 'YELLOW_PAGES_B2B',
        sourceDomain: gm.sourceDomain,
        sourceUrl: gm.sourceUrl,
        evidenceSnippet: gm.evidenceSnippet,
        runId: params.runId,
      });
      if (saved?.created) newGmails += 1;
      else if (saved) updatedGmails += 1;
    }
  }

  await saveQueryCacheEntry({
    engine: 'YP_DIRECT',
    zoneCode: params.zoneCode,
    queryText: listingUrl,
    page: 1,
    urlsCrawled,
    gmailsExtracted: newGmails,
  });

  return { newGmails, updatedGmails, skippedCachedQueries, urlsCrawled };
}

function getPagesRange(pageBatch: number, deepPagination: boolean, maxDepth = 3): number[] {
  if (deepPagination) {
    const start = Math.max(1, (pageBatch - 1) * 2 + 1);
    const pages: number[] = [];
    for (let p = start; p <= Math.min(maxDepth + 1, start + 1); p += 1) {
      pages.push(p);
    }
    return pages.length > 0 ? pages : [1];
  }
  return maxDepth >= 2 ? [1, 2] : [1];
}

/**
 * Executes a single micro-batch (1 zone x 1 engine) cleanly within 5-12 seconds so the frontend
 * Autopilot can orchestrate all 22 zones across 5+ engines with Pause/Resume and zero HTTP timeouts.
 */
export async function runAutopilotMicroBatch(
  input: AutopilotMicroBatchInput
): Promise<AutopilotMicroBatchResult> {
  const zone = getZoneByCode(input.zoneCode);
  const zoneName = zone?.name || input.zoneCode;
  const shortZoneName = zone?.shortQueryName || zoneName;
  const zoneAscii = removeVietnameseDiacritics(shortZoneName);
  const forceRefresh = Boolean(input.forceRefresh);
  const deepPagination = Boolean(input.deepPagination);
  const pageBatch = Math.max(1, input.pageBatch ?? 1);

  if (input.engine === 'LINKEDIN_SIGNALHIRE') {
    await assertLinkedinChannelEnabled();
  }

  const run = await prisma.pipelineRun.create({
    data: {
      stage: `AUTOPILOT_${input.engine}`,
      zoneCodesJson: JSON.stringify([input.zoneCode]),
      status: 'RUNNING',
    },
  });

  const logs: string[] = [];
  let newCompanies = 0;
  let newGmails = 0;
  let updatedGmails = 0;
  let skippedCachedQueries = 0;
  let urlsCrawled = 0;

  try {
    if (input.engine === 'MAPS_DEEP_GRID') {
      const mapsKeywords = DEFAULT_MAPS_KEYWORDS.slice(0, deepPagination ? 14 : 6);
      const mapsRes = await runStage1Maps({
        zoneCodes: [input.zoneCode],
        keywords: mapsKeywords,
        maxPagesPerQuery: deepPagination ? 3 : 2,
        enableWebsiteScrape: false,
        forceRefresh,
      });
      newCompanies += mapsRes.companiesCreated;
      skippedCachedQueries += mapsRes.skippedCachedQueries;
      logs.push(...mapsRes.logs);

      const webRes = await runStage2WebsitesAndMissingDiscovery({
        zoneCodes: [input.zoneCode],
        maxCompanies: 30,
        forceRecrawl: forceRefresh,
      });
      newGmails += webRes.gmailsCreated;
      updatedGmails += webRes.gmailsUpdated;
      urlsCrawled += webRes.websitesCrawled;
      logs.push(...webRes.logs);
    } else if (input.engine === 'YELLOW_PAGES_B2B') {
      const directRes = await crawlYellowPagesDirect({
        zoneCode: input.zoneCode,
        zoneShortName: shortZoneName,
        forceRefresh,
        runId: run.id,
      });
      newGmails += directRes.newGmails;
      updatedGmails += directRes.updatedGmails;
      skippedCachedQueries += directRes.skippedCachedQueries;
      urlsCrawled += directRes.urlsCrawled;

      const pages = getPagesRange(pageBatch, deepPagination, 2);
      const ypSerper = await harvestSerperBatchAndCrawl({
        zoneCode: input.zoneCode,
        zoneShortName: shortZoneName,
        cacheEngine: 'YELLOW_PAGES_B2B',
        defaultSourceEngine: 'YELLOW_PAGES_B2B',
        forceRefresh,
        runId: run.id,
        querySpecs: [
          {
            patternKey: 'yp_trangvang',
            pages,
            defaultEngineTag: 'YELLOW_PAGES_B2B',
            variants: [
              `trangvangvietnam "${shortZoneName}" Đức Hòa "gmail.com"`,
              `yellowpages "${shortZoneName}" Đức Hòa gmail`,
              `trangvangvietnam ${zoneAscii} Duc Hoa Long An`,
            ],
          },
          {
            patternKey: 'yp_registry',
            pages,
            defaultEngineTag: 'ENTERPRISE_REGISTRY',
            variants: [
              `hosocongty "${shortZoneName}" Đức Hòa "gmail.com"`,
              `khucongnghiep "${shortZoneName}" Long An liên hệ gmail`,
              `thongtindoanhnghiep ${zoneAscii} Duc Hoa`,
            ],
          },
        ],
      });
      newGmails += ypSerper.newGmails;
      updatedGmails += ypSerper.updatedGmails;
      skippedCachedQueries += ypSerper.skippedCachedQueries;
      urlsCrawled += ypSerper.urlsCrawled;
      logs.push(...ypSerper.logs);
    } else if (input.engine === 'JOB_PORTAL_HR') {
      const pages = getPagesRange(pageBatch, deepPagination, 3);
      const jobRes = await harvestSerperBatchAndCrawl({
        zoneCode: input.zoneCode,
        zoneShortName: shortZoneName,
        cacheEngine: 'JOB_PORTAL_HR',
        defaultSourceEngine: 'JOB_PORTAL_HR',
        forceRefresh,
        runId: run.id,
        querySpecs: [
          {
            patternKey: 'job_portal_tuyendung',
            pages,
            forcedDepartment: 'Nhân sự - Hành chính',
            variants: [
              `"${shortZoneName}" Đức Hòa tuyển dụng liên hệ "gmail.com"`,
              `${shortZoneName} Đức Hòa tuyển dụng liên hệ gmail.com`,
              `${zoneAscii} vieclamlongan tuyen dung email`,
            ],
          },
          {
            patternKey: 'job_portal_hcns',
            pages,
            forcedDepartment: 'Nhân sự - Hành chính',
            variants: [
              `"${shortZoneName}" hành chính nhân sự gửi CV "gmail.com"`,
              `${shortZoneName} hành chính nhân sự nộp hồ sơ gmail`,
              `${zoneAscii} nhan su hanh chinh vieclam24h careerlink`,
            ],
          },
        ],
      });
      newGmails += jobRes.newGmails;
      updatedGmails += jobRes.updatedGmails;
      skippedCachedQueries += jobRes.skippedCachedQueries;
      urlsCrawled += jobRes.urlsCrawled;
      logs.push(...jobRes.logs);
    } else if (input.engine === 'FDI_CHINESE_GA') {
      const pages = getPagesRange(pageBatch, deepPagination, 3);
      const fdiRes = await harvestSerperBatchAndCrawl({
        zoneCode: input.zoneCode,
        zoneShortName: shortZoneName,
        cacheEngine: 'FDI_CHINESE_GA',
        defaultSourceEngine: 'FDI_CHINESE_GA',
        forceRefresh,
        runId: run.id,
        querySpecs: [
          {
            patternKey: 'fdi_chinese_recruit',
            pages,
            forcedDepartment: 'Tổng vụ / Tiếng Trung (FDI)',
            variants: [
              `"${shortZoneName}" tiếng Trung tuyển dụng liên hệ "gmail.com"`,
              `${shortZoneName} tiếng Trung tuyển dụng liên hệ gmail`,
              `${zoneAscii} tieng Trung tong vu tuyen dung`,
            ],
          },
          {
            patternKey: 'fdi_chinese_ga',
            pages,
            forcedDepartment: 'Tổng vụ / Tiếng Trung (FDI)',
            variants: [
              `"${shortZoneName}" tổng vụ tiếng Hoa phiên dịch "gmail.com"`,
              `${shortZoneName} Đức Hòa công ty Đài Loan Trung Quốc gmail`,
              `${zoneAscii} Duc Hoa tong vu tieng Hoa phien dich thu mua`,
            ],
          },
        ],
      });
      newGmails += fdiRes.newGmails;
      updatedGmails += fdiRes.updatedGmails;
      skippedCachedQueries += fdiRes.skippedCachedQueries;
      urlsCrawled += fdiRes.urlsCrawled;
      logs.push(...fdiRes.logs);
    } else if (input.engine === 'DIRECT_GMAIL_OSINT') {
      const pages = getPagesRange(pageBatch, deepPagination, 4);
      const osintRes = await harvestSerperBatchAndCrawl({
        zoneCode: input.zoneCode,
        zoneShortName: shortZoneName,
        cacheEngine: 'DIRECT_GMAIL_OSINT',
        defaultSourceEngine: 'DIRECT_GMAIL_OSINT',
        forceRefresh,
        runId: run.id,
        querySpecs: [
          {
            patternKey: 'direct_gmail_company',
            pages,
            variants: [
              `"gmail.com" "${shortZoneName}" Công ty`,
              `gmail.com ${shortZoneName} Công ty TNHH Đức Hòa`,
              `gmail ${zoneAscii} cong ty TNHH lien he`,
            ],
          },
          {
            patternKey: 'direct_gmail_dept',
            pages,
            variants: [
              `"gmail.com" "${shortZoneName}" thu mua xuất nhập khẩu kế toán`,
              `gmail.com ${shortZoneName} Đức Hòa thu mua kế toán`,
              `gmail ${zoneAscii} thu mua ke toan xuat nhap khau`,
            ],
          },
        ],
      });
      newGmails += osintRes.newGmails;
      updatedGmails += osintRes.updatedGmails;
      skippedCachedQueries += osintRes.skippedCachedQueries;
      urlsCrawled += osintRes.urlsCrawled;
      logs.push(...osintRes.logs);
    } else if (input.engine === 'LINKEDIN_SIGNALHIRE') {
      const lkRes = await runStage2Discover({
        zoneCodes: [input.zoneCode],
        enableSignalHireSearch: false,
        rescanEmptyDiscovered: true,
      });
      newGmails += lkRes.snippetGmailsFound;
      logs.push(...lkRes.logs);
    }

    const liveGmails = await prisma.gmailContact.count({
      where: { isLive: true },
    });

    const summary = {
      zoneCode: input.zoneCode,
      engine: input.engine,
      newCompanies,
      newGmails,
      updatedGmails,
      liveGmails,
      skippedCachedQueries,
      urlsCrawled,
    };

    await prisma.pipelineRun.update({
      where: { id: run.id },
      data: {
        status: 'COMPLETED',
        summaryJson: JSON.stringify(summary),
      },
    });

    logs.unshift(
      formatTimeLog(
        `[${shortZoneName} | ${input.engine}] +${newGmails} Gmail mới, +${newCompanies} công ty, cào ${urlsCrawled} trang, cache bỏ qua ${skippedCachedQueries} truy vấn.`
      )
    );

    return {
      zoneCode: input.zoneCode,
      zoneName,
      engine: input.engine,
      newCompanies,
      newGmails,
      updatedGmails,
      liveGmails,
      skippedCachedQueries,
      urlsCrawled,
      logs,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Lỗi Micro-Batch Autopilot';
    await prisma.pipelineRun.update({
      where: { id: run.id },
      data: {
        status: 'FAILED',
        summaryJson: JSON.stringify({ error: msg }),
      },
    });
    throw err;
  }
}
