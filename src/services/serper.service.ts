import crypto from 'node:crypto';
import { prisma } from '@/lib/prisma';
import { fetchWithRetry, formatTimeLog, RateLimiter } from '@/lib/rate-limiter';
import {
  classifyLeadTitle,
  extractCoreBrand,
  extractDomain,
  isDucHoaLocationMatch,
  isValidCorporateDomain,
  isValidDucHoaEnterprise,
  normalizeAsciiLower,
  normalizeCompanyName,
  normalizeLinkedinProfileUrl,
  parseLinkedinSearchResult,
  removeVietnameseDiacritics,
  resolveSearchBrand,
  sanitizeSearchPhrase,
} from '@/lib/normalizer';
import {
  crawlCompanyWebsiteDeep,
  crawlPublicPageForGmails,
  isCrawlablePublicUrl,
} from '@/lib/website-scanner';
import {
  detectRoleOrDepartment,
  isDummyGmail,
  validateGoogleAccountPolicy,
} from '@/lib/gmail-policy';
import { getZoneByCode } from '@/config/duc-hoa-zones';
import { FEATURE_FLAGS } from '@/config/ui-config';
import { buildGoogleMapsSearchUrl } from '@/services/cleanup.service';
import { upsertGmailContact } from '@/services/gmail-store.service';
import { searchCandidatesByCompany } from '@/services/signalhire.service';
import {
  assertLinkedinChannelEnabled,
  isLinkedinChannelEnabled,
} from '@/services/settings.service';

export interface SerperPlaceItem {
  cid?: string;
  placeId?: string;
  title?: string;
  address?: string;
  phoneNumber?: string;
  website?: string;
  latitude?: number;
  longitude?: number;
}

export interface SerperOrganicItem {
  title?: string;
  link?: string;
  snippet?: string;
}

export interface SerperSafeSearchOptions {
  patternKey?: string;
  engine?: string;
  zoneCode?: string;
  forceRefresh?: boolean;
  allowLinkedin?: boolean;
  snippetsOnlyNoProfileAccess?: boolean;
  num?: number;
  page?: number;
  limiter?: RateLimiter;
  fetchFn?: typeof fetch;
  apiKey?: string;
}

export interface SerperSafeSearchResult {
  ok: boolean;
  status: number;
  cached?: boolean;
  queryUsed: string | null;
  variantIndex: number;
  items: SerperOrganicItem[];
  logs: string[];
  error?: string;
}

export interface Stage1MapsInput {
  zoneCodes: string[];
  keywords: string[];
  maxPagesPerQuery?: number;
  enableWebsiteScrape?: boolean;
  forceRefresh?: boolean;
}

export interface Stage1MapsResult {
  runId: string;
  companiesCreated: number;
  companiesUpdated: number;
  rejectedCount: number;
  websitesScanned: number;
  publicGmailsFound: number;
  skippedCachedQueries: number;
  logs: string[];
}

export interface Stage2WebsitesInput {
  zoneCodes: string[];
  maxCompanies?: number;
  forceRecrawl?: boolean;
}

export interface Stage2WebsitesResult {
  runId: string;
  websitesCrawled: number;
  missingSearched: number;
  websitesAutoDiscovered: number;
  gmailsCreated: number;
  gmailsUpdated: number;
  logs: string[];
}

export interface Stage2OsintKcnInput {
  zoneCodes: string[];
  maxPagesPerGroup?: number;
}

export interface Stage2OsintKcnResult {
  runId: string;
  queriesExecuted: number;
  pagesCrawled: number;
  gmailsCreated: number;
  gmailsUpdated: number;
  logs: string[];
}

export interface Stage2DiscoverInput {
  zoneCodes: string[];
  enableSignalHireSearch?: boolean;
  rescanEmptyDiscovered?: boolean;
}

export interface Stage2DiscoverResult {
  runId: string;
  companiesProcessed: number;
  leadsCreated: number;
  snippetGmailsFound: number;
  p1Count: number;
  p2Count: number;
  excludedCount: number;
  duplicateSkippedCount: number;
  circuitBreakerTripped: boolean;
  logs: string[];
}

const preferredVariantByPattern = new Map<string, number>();

export function resetSerperVariantMemory(): void {
  preferredVariantByPattern.clear();
}

export function enforceFlatQuery(rawQuery: string): string {
  return rawQuery
    .replace(/[()[\]{}]/g, ' ')
    .replace(/\s+OR\s+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function computeQueryHash(engine: string, queryText: string, page: number): string {
  const normalized = queryText.toLowerCase().replace(/\s+/g, ' ').trim();
  return crypto
    .createHash('sha256')
    .update(`${engine}::${normalized}::page=${page}`)
    .digest('hex');
}

export async function isQueryCached(
  engine: string,
  queryText: string,
  page: number
): Promise<boolean> {
  const queryHash = computeQueryHash(engine, queryText, page);
  const hit = await prisma.searchQueryCache.findUnique({
    where: { queryHash },
    select: { id: true },
  });
  return Boolean(hit);
}

export async function saveQueryCacheEntry(input: {
  engine: string;
  zoneCode: string;
  queryText: string;
  page: number;
  urlsCrawled: number;
  gmailsExtracted: number;
}): Promise<void> {
  const queryHash = computeQueryHash(input.engine, input.queryText, input.page);
  await prisma.searchQueryCache
    .upsert({
      where: { queryHash },
      update: {
        urlsCrawled: input.urlsCrawled,
        gmailsExtracted: input.gmailsExtracted,
      },
      create: {
        queryHash,
        engine: input.engine,
        zoneCode: input.zoneCode,
        queryText: input.queryText,
        page: input.page,
        urlsCrawled: input.urlsCrawled,
        gmailsExtracted: input.gmailsExtracted,
      },
    })
    .catch(() => {});
}

const SERPER_GMAIL_REGEX = /[a-z0-9][a-z0-9.+_-]{1,62}@(?:gmail|googlemail)\.com/gi;

export function extractGmailsFromSnippetText(text: string): string[] {
  const matches = text.match(SERPER_GMAIL_REGEX) ?? [];
  const unique = new Map<string, string>();
  for (const m of matches) {
    if (isDummyGmail(m)) continue;
    const pol = validateGoogleAccountPolicy(m);
    if (!pol.isGmailDomain) continue;
    const canon = pol.valid ? pol.canonicalGmail : pol.displayEmail;
    if (!unique.has(canon)) {
      unique.set(canon, pol.displayEmail);
    }
  }
  return Array.from(unique.values());
}

/**
 * Serper Free-tier Safe Search:
 * - Blocks any `linkedin` query unless allowLinkedin === true AND DB setting linkedin_enabled === "true"
 * - Checks SearchQueryCache before hitting Serper unless forceRefresh === true
 * - Never sends parentheses `(` `)` or boolean ` OR `
 * - Automatically degrades to simpler flat query variants on HTTP 400
 */
export async function serperSafeSearch(
  candidateQueries: string[],
  options: SerperSafeSearchOptions = {}
): Promise<SerperSafeSearchResult> {
  const sanitizedCandidates = candidateQueries
    .map(enforceFlatQuery)
    .filter((q) => q.length > 0);

  if (sanitizedCandidates.length === 0) {
    return {
      ok: false,
      status: 0,
      queryUsed: null,
      variantIndex: -1,
      items: [],
      logs: [],
      error: 'Không có câu truy vấn hợp lệ.',
    };
  }

  // Defense-in-depth LinkedIn kill-switch check (allows snippet-only Serper index reads when flagged)
  const containsLinkedin = sanitizedCandidates.some((q) => /linkedin/i.test(q));
  if (containsLinkedin && !options.snippetsOnlyNoProfileAccess) {
    if (!options.allowLinkedin) {
      return {
        ok: false,
        status: 403,
        queryUsed: null,
        variantIndex: -1,
        items: [],
        logs: [],
        error: 'Kênh LinkedIn đang TẮT (bảo vệ tài khoản). Đã chặn truy vấn linkedin.',
      };
    }
    const enabled = await isLinkedinChannelEnabled();
    if (!enabled) {
      return {
        ok: false,
        status: 403,
        queryUsed: null,
        variantIndex: -1,
        items: [],
        logs: [],
        error: 'Kênh LinkedIn đang TẮT trong SystemSetting.',
      };
    }
  }

  const page = options.page ?? 1;
  if (options.engine && !options.forceRefresh) {
    for (let idx = 0; idx < sanitizedCandidates.length; idx += 1) {
      const cached = await isQueryCached(options.engine, sanitizedCandidates[idx], page);
      if (cached) {
        return {
          ok: true,
          status: 200,
          cached: true,
          queryUsed: sanitizedCandidates[idx],
          variantIndex: idx,
          items: [],
          logs: [],
        };
      }
    }
  }

  const apiKey = (options.apiKey ?? process.env.SERPER_API_KEY)?.trim() || '';
  if (!apiKey) {
    return {
      ok: false,
      status: 0,
      queryUsed: null,
      variantIndex: -1,
      items: [],
      logs: [],
      error: 'SERPER_API_KEY chưa được cấu hình.',
    };
  }

  const limiter =
    options.limiter ?? new RateLimiter({ concurrency: 2, minDelayMs: 400, maxDelayMs: 650 });
  const fetchFn = options.fetchFn ?? fetch;
  const num = options.num ?? 20;
  const patternKey = options.patternKey;

  const startIndex =
    patternKey && preferredVariantByPattern.has(patternKey)
      ? Math.min(preferredVariantByPattern.get(patternKey)!, sanitizedCandidates.length - 1)
      : 0;

  const logs: string[] = [];

  for (let idx = startIndex; idx < sanitizedCandidates.length; idx += 1) {
    const query = sanitizedCandidates[idx];
    const bodyPayload: Record<string, unknown> = {
      q: query,
      gl: 'vn',
      hl: 'vi',
      num,
    };
    if (page > 1) {
      bodyPayload.page = page;
    }

    try {
      const execCall = async () =>
        fetchFn('https://google.serper.dev/search', {
          method: 'POST',
          headers: {
            'X-API-KEY': apiKey,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(bodyPayload),
        });

      const res = options.fetchFn
        ? await limiter.schedule(execCall)
        : await fetchWithRetry(
            'https://google.serper.dev/search',
            {
              method: 'POST',
              headers: {
                'X-API-KEY': apiKey,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify(bodyPayload),
            },
            limiter
          );

      if (res.status === 400) {
        const errText = await res.text().catch(() => '');
        logs.push(
          formatTimeLog(
            `[Hạ bậc truy vấn] Serper HTTP 400 với mẫu #${idx + 1} (${errText.slice(0, 70)}) -> thử biến thể phẳng kế tiếp.`
          )
        );
        if (patternKey && idx + 1 < sanitizedCandidates.length) {
          preferredVariantByPattern.set(patternKey, idx + 1);
        }
        continue;
      }

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        return {
          ok: false,
          status: res.status,
          queryUsed: query,
          variantIndex: idx,
          items: [],
          logs,
          error: `HTTP ${res.status}${errText ? `: ${errText.slice(0, 120)}` : ''}`,
        };
      }

      if (patternKey) {
        preferredVariantByPattern.set(patternKey, idx);
      }

      const data = (await res.json()) as { organic?: SerperOrganicItem[] };
      return {
        ok: true,
        status: res.status,
        cached: false,
        queryUsed: query,
        variantIndex: idx,
        items: data.organic ?? [],
        logs,
      };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        queryUsed: query,
        variantIndex: idx,
        items: [],
        logs,
        error: err instanceof Error ? err.message : 'Serper network error',
      };
    }
  }

  return {
    ok: false,
    status: 400,
    queryUsed: sanitizedCandidates[sanitizedCandidates.length - 1],
    variantIndex: sanitizedCandidates.length - 1,
    items: [],
    logs,
    error: 'Tất cả biến thể truy vấn đều bị Serper từ chối (HTTP 400).',
  };
}

export async function runStage1Maps(input: Stage1MapsInput): Promise<Stage1MapsResult> {
  const maxPages = Math.min(Math.max(1, input.maxPagesPerQuery ?? 1), 3);
  const enableWebsiteScrape =
    input.enableWebsiteScrape ?? FEATURE_FLAGS.enableWebsiteScrapeDefault;

  const run = await prisma.pipelineRun.create({
    data: {
      stage: 'STAGE1_MAPS',
      zoneCodesJson: JSON.stringify(input.zoneCodes),
      status: 'RUNNING',
    },
  });

  const logs: string[] = [];
  let companiesCreated = 0;
  let companiesUpdated = 0;
  let rejectedCount = 0;
  let websitesScanned = 0;
  let publicGmailsFound = 0;
  let skippedCachedQueries = 0;

  try {
    const serperKey = process.env.SERPER_API_KEY?.trim();
    if (!serperKey) {
      throw new Error('SERPER_API_KEY chưa được cấu hình trong .env.');
    }

    const limiter = new RateLimiter({ concurrency: 2, minDelayMs: 400, maxDelayMs: 650 });

    for (const zoneCode of input.zoneCodes) {
      const zone = getZoneByCode(zoneCode);
      const shortZoneName = zone?.shortQueryName || zoneCode;
      const seenPlaceIdsInZone = new Set<string>();
      const collectedPlaces: SerperPlaceItem[] = [];

      for (const keyword of input.keywords) {
        for (let page = 1; page <= maxPages; page += 1) {
          const query = `${keyword} ${shortZoneName} Đức Hòa Long An`;
          if (!input.forceRefresh && (await isQueryCached('MAPS', query, page))) {
            skippedCachedQueries += 1;
            continue;
          }

          const res = await fetchWithRetry(
            'https://google.serper.dev/maps',
            {
              method: 'POST',
              headers: {
                'X-API-KEY': serperKey,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                q: query,
                gl: 'vn',
                hl: 'vi',
                page,
              }),
            },
            limiter
          );

          if (!res.ok) {
            logs.push(formatTimeLog(`[WARN] Serper Maps HTTP ${res.status} cho "${query}"`));
            continue;
          }
          const data = (await res.json()) as { places?: SerperPlaceItem[] };
          const places = data.places ?? [];
          collectedPlaces.push(...places);
          await saveQueryCacheEntry({
            engine: 'MAPS',
            zoneCode,
            queryText: query,
            page,
            urlsCrawled: places.length,
            gmailsExtracted: 0,
          });
          if (places.length < 10) break;
        }
      }

      logs.push(
        formatTimeLog(
          `[${shortZoneName}] Thu được ${collectedPlaces.length} địa điểm thô từ Maps (bỏ qua cache: ${skippedCachedQueries}).`
        )
      );

      for (const place of collectedPlaces) {
        const rawName = (place.title || '').trim();
        if (!rawName) continue;

        const placeId =
          (place.placeId && String(place.placeId)) ||
          (place.cid && `cid_${place.cid}`) ||
          `hash_${crypto
            .createHash('sha1')
            .update(`${zoneCode}:${rawName}:${place.address || ''}`)
            .digest('hex')
            .slice(0, 16)}`;

        if (seenPlaceIdsInZone.has(placeId)) continue;
        seenPlaceIdsInZone.add(placeId);

        const enterpriseCheck = isValidDucHoaEnterprise(rawName, place.address, {
          lat: place.latitude,
          lng: place.longitude,
        });
        if (!enterpriseCheck.valid) {
          rejectedCount += 1;
          await prisma.rejectedRecord.create({
            data: {
              runId: run.id,
              stage: 'MAPS',
              rawTitle: rawName,
              rawAddressOrUrl: place.address || 'Không có địa chỉ',
              rejectReason: enterpriseCheck.rejectReason || enterpriseCheck.status,
            },
          });
          continue;
        }

        const normalizedName = normalizeCompanyName(rawName);
        const coreBrand = extractCoreBrand(rawName);
        const websiteDomain = extractDomain(place.website);
        const googleMapsUrl = place.cid
          ? `https://www.google.com/maps?cid=${encodeURIComponent(place.cid)}`
          : buildGoogleMapsSearchUrl(rawName, place.address);

        let websiteStatus = 'MISSING';
        if (place.website) {
          websiteStatus = isValidCorporateDomain(websiteDomain) ? 'UNCHECKED' : 'DIRECTORY_SKIPPED';
        }

        let englishName: string | null = null;
        let publicGmail: string | null = null;
        let linkedinCompanyUrl: string | null = null;
        let lastCrawledAt: Date | null = null;
        let crawledGmails: Awaited<ReturnType<typeof crawlCompanyWebsiteDeep>>['gmails'] = [];
        let crawledPhone: string | null = null;
        let crawledWorkEmail: string | null = null;

        if (enableWebsiteScrape && place.website && websiteStatus === 'UNCHECKED') {
          websitesScanned += 1;
          const crawled = await crawlCompanyWebsiteDeep(place.website);
          websiteStatus = crawled.status;
          lastCrawledAt = new Date();
          englishName = crawled.englishName;
          publicGmail = crawled.publicGmail;
          linkedinCompanyUrl = crawled.linkedinCompanyUrl;
          crawledGmails = crawled.gmails;
          crawledPhone = crawled.phone;
          crawledWorkEmail = crawled.workEmailBackup;
          if (crawledGmails.length > 0) publicGmailsFound += crawledGmails.length;
        }

        const existing = await prisma.company.findUnique({ where: { placeId } });
        let savedCompanyId: string;

        if (existing) {
          const updated = await prisma.company.update({
            where: { placeId },
            data: {
              rawName,
              normalizedName,
              coreBrand,
              address: place.address ?? existing.address,
              googleMapsUrl: existing.googleMapsUrl ?? googleMapsUrl,
              phone: place.phoneNumber ?? crawledPhone ?? existing.phone,
              website: place.website ?? existing.website,
              websiteDomain: websiteDomain ?? existing.websiteDomain,
              websiteStatus:
                websiteStatus !== 'UNCHECKED' ? websiteStatus : existing.websiteStatus,
              englishName: englishName ?? existing.englishName,
              publicGmail: publicGmail ?? existing.publicGmail,
              linkedinCompanyUrl: linkedinCompanyUrl ?? existing.linkedinCompanyUrl,
              lastCrawledAt: lastCrawledAt ?? existing.lastCrawledAt,
            },
          });
          savedCompanyId = updated.id;
          companiesUpdated += 1;
        } else {
          const created = await prisma.company.create({
            data: {
              placeId,
              runId: run.id,
              zoneCode,
              rawName,
              normalizedName,
              coreBrand,
              englishName,
              address: place.address ?? null,
              googleMapsUrl,
              phone: place.phoneNumber ?? crawledPhone ?? null,
              website: place.website ?? null,
              websiteDomain,
              websiteStatus,
              publicGmail,
              linkedinCompanyUrl,
              lastCrawledAt,
              status: 'MAPS_SYNCED',
            },
          });
          savedCompanyId = created.id;
          companiesCreated += 1;
        }

        for (const item of crawledGmails) {
          await upsertGmailContact({
            email: item.email,
            zoneCode,
            companyId: savedCompanyId,
            companyName: rawName,
            department: item.department,
            phone: place.phoneNumber ?? crawledPhone ?? null,
            workEmailBackup: crawledWorkEmail,
            addressSnippet: place.address ?? item.addressSnippet ?? null,
            sourceType: 'MAPS_WEBSITE',
            sourceEngine: 'MAPS_COMPANY_WEB',
            sourceDomain: item.sourceDomain,
            sourceUrl: item.sourceUrl,
            evidenceSnippet: item.evidenceSnippet,
            runId: run.id,
          });
        }
      }
    }

    const summary = {
      companiesCreated,
      companiesUpdated,
      rejectedCount,
      websitesScanned,
      publicGmailsFound,
      skippedCachedQueries,
    };

    await prisma.pipelineRun.update({
      where: { id: run.id },
      data: {
        status: 'COMPLETED',
        summaryJson: JSON.stringify(summary),
      },
    });

    logs.push(
      formatTimeLog(
        `Hoàn tất Maps: Thêm ${companiesCreated} công ty mới, cập nhật ${companiesUpdated} công ty, chặn ${rejectedCount} bản ghi rác/ngoài Đức Hòa.`
      )
    );

    return {
      runId: run.id,
      ...summary,
      logs,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Lỗi Maps';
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

function brandMatchesText(cleanBrand: string, text: string): boolean {
  const brandNorm = normalizeAsciiLower(cleanBrand);
  const textNorm = normalizeAsciiLower(text);
  if (!brandNorm || !textNorm) return false;
  if (textNorm.includes(brandNorm)) return true;
  const tokens = brandNorm
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !['long', 'viet', 'nam', 'duc', 'hoa'].includes(t));
  if (tokens.length === 0) return false;
  const hitCount = tokens.filter((t) => textNorm.includes(t)).length;
  return hitCount >= Math.min(2, tokens.length);
}

export async function runStage2WebsitesAndMissingDiscovery(
  input: Stage2WebsitesInput
): Promise<Stage2WebsitesResult> {
  const maxCompanies = Math.min(Math.max(1, input.maxCompanies ?? 45), 100);
  const run = await prisma.pipelineRun.create({
    data: {
      stage: 'STAGE2_WEBSITES',
      zoneCodesJson: JSON.stringify(input.zoneCodes),
      status: 'RUNNING',
    },
  });

  const logs: string[] = [];
  let websitesCrawled = 0;
  let missingSearched = 0;
  let websitesAutoDiscovered = 0;
  let gmailsCreated = 0;
  let gmailsUpdated = 0;

  try {
    const serperKey = process.env.SERPER_API_KEY?.trim() || '';
    const limiter = new RateLimiter({ concurrency: 2, minDelayMs: 400, maxDelayMs: 650 });

    const companies = await prisma.company.findMany({
      where: {
        zoneCode: { in: input.zoneCodes },
        ...(input.forceRecrawl
          ? {}
          : {
              OR: [
                { lastCrawledAt: null },
                { websiteStatus: { in: ['UNCHECKED', 'MISSING'] } },
              ],
            }),
      },
      orderBy: [{ lastCrawledAt: 'asc' }, { createdAt: 'desc' }],
      take: maxCompanies,
    });

    const recordUpsert = async (payload: Parameters<typeof upsertGmailContact>[0]) => {
      const res = await upsertGmailContact(payload);
      if (!res) return;
      if (res.created) gmailsCreated += 1;
      else gmailsUpdated += 1;
    };

    for (const company of companies) {
      const domain = company.websiteDomain || extractDomain(company.website);
      const hasValidWeb = Boolean(company.website && isValidCorporateDomain(domain));

      if (hasValidWeb && company.website) {
        websitesCrawled += 1;
        const crawled = await crawlCompanyWebsiteDeep(company.website);
        await prisma.company.update({
          where: { id: company.id },
          data: {
            websiteStatus: crawled.status,
            lastCrawledAt: new Date(),
            englishName: crawled.englishName ?? company.englishName,
            publicGmail: crawled.publicGmail ?? company.publicGmail,
            linkedinCompanyUrl: crawled.linkedinCompanyUrl ?? company.linkedinCompanyUrl,
            phone: company.phone ?? crawled.phone,
          },
        });

        for (const item of crawled.gmails) {
          await recordUpsert({
            email: item.email,
            zoneCode: company.zoneCode,
            companyId: company.id,
            companyName: company.rawName,
            department: item.department,
            phone: company.phone ?? crawled.phone ?? item.phoneSnippet,
            workEmailBackup: crawled.workEmailBackup,
            addressSnippet: company.address ?? item.addressSnippet,
            sourceType: 'MAPS_WEBSITE',
            sourceEngine: 'MAPS_COMPANY_WEB',
            sourceDomain: item.sourceDomain,
            sourceUrl: item.sourceUrl,
            evidenceSnippet: item.evidenceSnippet,
            runId: run.id,
          });
        }
        continue;
      }

      if (!serperKey) {
        await prisma.company.update({
          where: { id: company.id },
          data: {
            websiteStatus: company.website ? 'DIRECTORY_SKIPPED' : 'MISSING',
            lastCrawledAt: new Date(),
          },
        });
        continue;
      }

      const resolved = resolveSearchBrand(company);
      const cleanBrand = sanitizeSearchPhrase(resolved.searchBrand);
      if (!resolved.usable || !cleanBrand) {
        await prisma.company.update({
          where: { id: company.id },
          data: {
            websiteStatus: company.website ? 'DIRECTORY_SKIPPED' : 'MISSING',
            lastCrawledAt: new Date(),
          },
        });
        continue;
      }

      missingSearched += 1;
      const candidateQueries = [
        `"${cleanBrand}" Đức Hòa liên hệ`,
        `${cleanBrand} Long An liên hệ tuyển dụng`,
        `${cleanBrand} Duc Hoa Long An`,
      ];

      const searchRes = await serperSafeSearch(candidateQueries, {
        patternKey: 'missing_website',
        engine: 'MAPS_COMPANY_WEB',
        zoneCode: company.zoneCode,
        num: 10,
        limiter,
        apiKey: serperKey,
      });

      if (searchRes.logs.length > 0) logs.push(...searchRes.logs);

      if (!searchRes.ok) {
        if (searchRes.status === 401 || searchRes.status === 403) break;
        await prisma.company.update({
          where: { id: company.id },
          data: { lastCrawledAt: new Date() },
        });
        continue;
      }

      let discoveredWebsite: string | null = null;
      let discoveredDomain: string | null = null;
      let discoveredPublicGmail: string | null = null;
      const publicPagesToCrawl: string[] = [];

      for (const item of searchRes.items) {
        const textContext = `${item.title || ''} ${item.snippet || ''}`;
        const contextMatches =
          brandMatchesText(cleanBrand, textContext) ||
          isDucHoaLocationMatch(textContext, company.zoneCode);

        if (contextMatches) {
          const snippetGmails = extractGmailsFromSnippetText(textContext);
          for (const gm of snippetGmails) {
            if (!discoveredPublicGmail) discoveredPublicGmail = gm;
            await recordUpsert({
              email: gm,
              zoneCode: company.zoneCode,
              companyId: company.id,
              companyName: company.rawName,
              department: detectRoleOrDepartment(textContext, gm),
              phone: company.phone,
              addressSnippet: company.address,
              sourceType: 'AUTO_DISCOVERED_WEB',
              sourceEngine: 'ENTERPRISE_REGISTRY',
              sourceUrl: item.link || null,
              evidenceSnippet: textContext.slice(0, 240),
              runId: run.id,
            });
          }
        }

        if (!item.link) continue;
        const itemDomain = extractDomain(item.link);

        if (
          !discoveredWebsite &&
          itemDomain &&
          isValidCorporateDomain(itemDomain) &&
          brandMatchesText(cleanBrand, `${item.title || ''} ${itemDomain}`)
        ) {
          try {
            const parsed = new URL(item.link);
            discoveredWebsite = `${parsed.origin}/`;
            discoveredDomain = itemDomain;
          } catch {
            discoveredWebsite = item.link;
            discoveredDomain = itemDomain;
          }
        } else if (
          publicPagesToCrawl.length < 3 &&
          contextMatches &&
          isCrawlablePublicUrl(item.link) &&
          !publicPagesToCrawl.includes(item.link)
        ) {
          publicPagesToCrawl.push(item.link);
        }
      }

      if (discoveredWebsite) {
        websitesAutoDiscovered += 1;
        websitesCrawled += 1;
        const crawled = await crawlCompanyWebsiteDeep(discoveredWebsite);
        discoveredPublicGmail = crawled.publicGmail ?? discoveredPublicGmail;

        await prisma.company.update({
          where: { id: company.id },
          data: {
            website: discoveredWebsite,
            websiteDomain: discoveredDomain,
            websiteStatus: crawled.status === 'LIVE' ? 'AUTO_DISCOVERED' : crawled.status,
            englishName: crawled.englishName ?? company.englishName,
            publicGmail: discoveredPublicGmail ?? company.publicGmail,
            linkedinCompanyUrl: crawled.linkedinCompanyUrl ?? company.linkedinCompanyUrl,
            phone: company.phone ?? crawled.phone,
            lastCrawledAt: new Date(),
          },
        });

        for (const gmItem of crawled.gmails) {
          await recordUpsert({
            email: gmItem.email,
            zoneCode: company.zoneCode,
            companyId: company.id,
            companyName: company.rawName,
            department: gmItem.department,
            phone: company.phone ?? crawled.phone ?? gmItem.phoneSnippet,
            workEmailBackup: crawled.workEmailBackup,
            addressSnippet: company.address ?? gmItem.addressSnippet,
            sourceType: 'AUTO_DISCOVERED_WEB',
            sourceEngine: 'MAPS_COMPANY_WEB',
            sourceDomain: gmItem.sourceDomain,
            sourceUrl: gmItem.sourceUrl,
            evidenceSnippet: gmItem.evidenceSnippet,
            runId: run.id,
          });
        }
      } else {
        await prisma.company.update({
          where: { id: company.id },
          data: {
            websiteStatus: company.website ? 'DIRECTORY_SKIPPED' : 'MISSING',
            publicGmail: discoveredPublicGmail ?? company.publicGmail,
            lastCrawledAt: new Date(),
          },
        });
      }

      for (const pubUrl of publicPagesToCrawl) {
        const ext = await crawlPublicPageForGmails(pubUrl, 5000);
        if (!ext || ext.gmails.length === 0) continue;
        const pageMatches =
          brandMatchesText(cleanBrand, ext.plainText) ||
          isDucHoaLocationMatch(ext.plainText, company.zoneCode);
        if (!pageMatches) continue;

        for (const gmItem of ext.gmails) {
          await recordUpsert({
            email: gmItem.email,
            zoneCode: company.zoneCode,
            companyId: company.id,
            companyName: company.rawName,
            department: gmItem.department,
            phone: company.phone ?? gmItem.phoneSnippet ?? ext.phones[0] ?? null,
            workEmailBackup: ext.workEmails[0] ?? null,
            addressSnippet: company.address ?? gmItem.addressSnippet,
            sourceType: 'AUTO_DISCOVERED_WEB',
            sourceEngine: 'ENTERPRISE_REGISTRY',
            sourceDomain: gmItem.sourceDomain,
            sourceUrl: gmItem.sourceUrl,
            evidenceSnippet: gmItem.evidenceSnippet,
            runId: run.id,
          });
        }
      }

      if (searchRes.queryUsed && !searchRes.cached) {
        await saveQueryCacheEntry({
          engine: 'MAPS_COMPANY_WEB',
          zoneCode: company.zoneCode,
          queryText: searchRes.queryUsed,
          page: 1,
          urlsCrawled: publicPagesToCrawl.length,
          gmailsExtracted: gmailsCreated,
        });
      }
    }

    const summary = {
      websitesCrawled,
      missingSearched,
      websitesAutoDiscovered,
      gmailsCreated,
      gmailsUpdated,
    };

    await prisma.pipelineRun.update({
      where: { id: run.id },
      data: {
        status: 'COMPLETED',
        summaryJson: JSON.stringify(summary),
      },
    });

    logs.push(
      formatTimeLog(
        `Hoàn tất cào Website: Cào ${websitesCrawled} website, dò ${missingSearched} công ty thiếu web (tìm được ${websitesAutoDiscovered} web mới), thêm ${gmailsCreated} Gmail mới.`
      )
    );

    return {
      runId: run.id,
      ...summary,
      logs,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Lỗi cào Website';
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

export async function runStage2OsintKcn(
  input: Stage2OsintKcnInput
): Promise<Stage2OsintKcnResult> {
  const maxPages = Math.min(Math.max(1, input.maxPagesPerGroup ?? 2), 3);

  const run = await prisma.pipelineRun.create({
    data: {
      stage: 'STAGE2_OSINT_KCN',
      zoneCodesJson: JSON.stringify(input.zoneCodes),
      status: 'RUNNING',
    },
  });

  const logs: string[] = [];
  let queriesExecuted = 0;
  let pagesCrawled = 0;
  let gmailsCreated = 0;
  let gmailsUpdated = 0;

  try {
    const serperKey = process.env.SERPER_API_KEY?.trim();
    if (!serperKey) {
      throw new Error('SERPER_API_KEY chưa được cấu hình trong .env.');
    }

    const limiter = new RateLimiter({ concurrency: 2, minDelayMs: 400, maxDelayMs: 650 });

    const recordUpsert = async (payload: Parameters<typeof upsertGmailContact>[0]) => {
      const res = await upsertGmailContact(payload);
      if (!res) return;
      if (res.created) gmailsCreated += 1;
      else gmailsUpdated += 1;
    };

    for (const zoneCode of input.zoneCodes) {
      const zone = getZoneByCode(zoneCode);
      const shortZoneName = zone?.shortQueryName || zoneCode;
      const zoneAscii = removeVietnameseDiacritics(shortZoneName);

      const queryGroups = [
        {
          patternKey: 'osint_hr_recruit',
          variants: [
            `"${shortZoneName}" Đức Hòa tuyển dụng nộp hồ sơ "gmail.com"`,
            `${shortZoneName} Đức Hòa tuyển dụng nộp hồ sơ gmail.com`,
            `${zoneAscii} Duc Hoa tuyen dung email lien he`,
          ],
        },
        {
          patternKey: 'osint_admin_hr',
          variants: [
            `"${shortZoneName}" hành chính nhân sự liên hệ "gmail.com"`,
            `${shortZoneName} hành chính nhân sự liên hệ gmail.com`,
            `${zoneAscii} hanh chinh nhan su lien he`,
          ],
        },
        {
          patternKey: 'osint_purchasing_mgmt',
          variants: [
            `"${shortZoneName}" Long An thu mua quản lý liên hệ "gmail.com"`,
            `${shortZoneName} Long An thu mua quản lý liên hệ gmail`,
            `${zoneAscii} Long An thu mua quan ly lien he`,
          ],
        },
      ];

      const urlsToCrawl = new Set<string>();

      for (const group of queryGroups) {
        for (let page = 1; page <= maxPages; page += 1) {
          queriesExecuted += 1;
          const res = await serperSafeSearch(group.variants, {
            patternKey: group.patternKey,
            engine: 'DIRECT_GMAIL_OSINT',
            zoneCode,
            num: 20,
            page,
            limiter,
            apiKey: serperKey,
          });
          if (res.logs.length > 0) logs.push(...res.logs);
          if (!res.ok) break;
          if (res.cached) continue;

          let pageGmails = 0;
          for (const item of res.items) {
            const combined = `${item.title || ''} ${item.snippet || ''}`;
            if (!isDucHoaLocationMatch(combined, zoneCode)) continue;

            const snippetGmails = extractGmailsFromSnippetText(combined);
            for (const gm of snippetGmails) {
              pageGmails += 1;
              await recordUpsert({
                email: gm,
                zoneCode,
                companyName:
                  item.title?.split(/\s+[-|–]\s+/)[0]?.slice(0, 90) ||
                  `Doanh nghiệp tại ${shortZoneName}`,
                department: detectRoleOrDepartment(combined, gm),
                sourceType: 'OSINT_KCN_JOB',
                sourceEngine: 'DIRECT_GMAIL_OSINT',
                sourceUrl: item.link || null,
                evidenceSnippet: combined.slice(0, 240),
                runId: run.id,
              });
            }

            if (item.link && urlsToCrawl.size < 18 && isCrawlablePublicUrl(item.link)) {
              urlsToCrawl.add(item.link);
            }
          }

          if (res.queryUsed) {
            await saveQueryCacheEntry({
              engine: 'DIRECT_GMAIL_OSINT',
              zoneCode,
              queryText: res.queryUsed,
              page,
              urlsCrawled: res.items.length,
              gmailsExtracted: pageGmails,
            });
          }

          if (res.items.length < 10) break;
        }
      }

      const urlList = Array.from(urlsToCrawl);
      for (let i = 0; i < urlList.length; i += 6) {
        const batch = urlList.slice(i, i + 6);
        const settled = await Promise.allSettled(
          batch.map((u) => crawlPublicPageForGmails(u, 5500))
        );
        for (const s of settled) {
          if (s.status !== 'fulfilled' || !s.value) continue;
          pagesCrawled += 1;
          const ext = s.value;
          if (ext.gmails.length === 0) continue;

          for (const gmItem of ext.gmails) {
            if (!isDucHoaLocationMatch(ext.plainText, zoneCode, gmItem.wideContext)) continue;
            await recordUpsert({
              email: gmItem.email,
              zoneCode,
              companyName:
                gmItem.inferredCompanyName ||
                ext.title?.split(/\s+[-|–]\s+/)[0]?.slice(0, 90) ||
                `Doanh nghiệp tại ${shortZoneName}`,
              department: gmItem.department,
              phone: gmItem.phoneSnippet ?? ext.phones[0] ?? null,
              workEmailBackup: ext.workEmails[0] ?? null,
              addressSnippet: gmItem.addressSnippet,
              sourceType: 'OSINT_KCN_JOB',
              sourceEngine: 'DIRECT_GMAIL_OSINT',
              sourceDomain: gmItem.sourceDomain,
              sourceUrl: gmItem.sourceUrl,
              evidenceSnippet: gmItem.evidenceSnippet,
              runId: run.id,
            });
          }
        }
      }
    }

    const summary = {
      queriesExecuted,
      pagesCrawled,
      gmailsCreated,
      gmailsUpdated,
    };

    await prisma.pipelineRun.update({
      where: { id: run.id },
      data: {
        status: 'COMPLETED',
        summaryJson: JSON.stringify(summary),
      },
    });

    logs.push(
      formatTimeLog(
        `Hoàn tất OSINT KCN: Chạy ${queriesExecuted} truy vấn, cào ${pagesCrawled} trang công khai, thêm ${gmailsCreated} Gmail mới.`
      )
    );

    return {
      runId: run.id,
      ...summary,
      logs,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Lỗi OSINT KCN';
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

export function buildCompanyLinkedinFlatQueries(company: {
  rawName: string;
  normalizedName: string;
  websiteDomain?: string | null;
}): {
  usable: boolean;
  skipReason?: string;
  searchBrand: string;
  mgrCandidates: string[];
  hrCandidates: string[];
} {
  const resolved = resolveSearchBrand(company);
  if (!resolved.usable) {
    return {
      usable: false,
      skipReason: resolved.reason,
      searchBrand: resolved.searchBrand,
      mgrCandidates: [],
      hrCandidates: [],
    };
  }

  const brand = sanitizeSearchPhrase(resolved.searchBrand);
  return {
    usable: true,
    searchBrand: brand,
    mgrCandidates: [`"${brand}" LinkedIn Manager Vietnam`, `${brand} LinkedIn Manager Vietnam`],
    hrCandidates: [`"${brand}" LinkedIn HR Vietnam`, `${brand} LinkedIn HR Vietnam`],
  };
}

/**
 * LinkedIn Discovery (HARD-LOCKED by assertLinkedinChannelEnabled() when linkedin_enabled === "false").
 */
export async function runStage2Discover(
  input: Stage2DiscoverInput
): Promise<Stage2DiscoverResult> {
  await assertLinkedinChannelEnabled();

  const enableSignalHireSearch =
    input.enableSignalHireSearch ?? FEATURE_FLAGS.enableSignalHireSearchDefault;
  const rescanEmptyDiscovered = input.rescanEmptyDiscovered !== false;

  const run = await prisma.pipelineRun.create({
    data: {
      stage: 'STAGE2_DISCOVER',
      zoneCodesJson: JSON.stringify(input.zoneCodes),
      status: 'RUNNING',
    },
  });

  const logs: string[] = [];
  let companiesProcessed = 0;
  let leadsCreated = 0;
  let snippetGmailsFound = 0;
  let p1Count = 0;
  let p2Count = 0;
  let excludedCount = 0;
  let duplicateSkippedCount = 0;
  let circuitBreakerTripped = false;

  try {
    const serperKey = process.env.SERPER_API_KEY?.trim();
    if (!serperKey) {
      throw new Error('SERPER_API_KEY chưa được cấu hình trong .env.');
    }

    const limiter = new RateLimiter({ concurrency: 2, minDelayMs: 450, maxDelayMs: 650 });

    const existingLeadUrls = new Set(
      (await prisma.lead.findMany({ select: { linkedinUrl: true } })).map((l) => l.linkedinUrl)
    );

    const companies = await prisma.company.findMany({
      where: {
        zoneCode: { in: input.zoneCodes },
        ...(rescanEmptyDiscovered
          ? {
              OR: [
                { status: 'MAPS_SYNCED' },
                { status: 'DISCOVERED', leads: { none: {} } },
              ],
            }
          : { status: 'MAPS_SYNCED' }),
      },
      orderBy: { createdAt: 'asc' },
      take: 60,
    });

    const insertCandidateLead = async (candidate: {
      linkedinUrl: string;
      companyId: string | null;
      zoneCode: string;
      companyNameRef: string;
      fullName: string;
      jobTitle: string;
      headline: string;
      snippetText: string;
      source: 'XRAY_COMPANY' | 'XRAY_ZONE' | 'SIGNALHIRE_SEARCH';
      signalhireUid?: string;
    }): Promise<{ created: boolean; segment?: 'P1_MANAGER' | 'P2_OFFICE' }> => {
      const normalizedUrl = normalizeLinkedinProfileUrl(candidate.linkedinUrl);
      if (!normalizedUrl) return { created: false };

      const snippetGmails = extractGmailsFromSnippetText(candidate.snippetText);
      const freeSnippetGmail = snippetGmails[0] ?? null;

      if (freeSnippetGmail) {
        snippetGmailsFound += 1;
        await upsertGmailContact({
          email: freeSnippetGmail,
          zoneCode: candidate.zoneCode,
          companyId: candidate.companyId,
          companyName: candidate.companyNameRef,
          contactPerson: candidate.fullName,
          department:
            candidate.jobTitle || detectRoleOrDepartment(candidate.headline, freeSnippetGmail),
          sourceType: 'LINKEDIN_SNIPPET',
          sourceEngine: 'LINKEDIN_SIGNALHIRE',
          sourceUrl: normalizedUrl,
          evidenceSnippet: candidate.snippetText.slice(0, 220),
          runId: run.id,
        });
      }

      if (existingLeadUrls.has(normalizedUrl)) {
        duplicateSkippedCount += 1;
        return { created: false };
      }

      const classified = classifyLeadTitle(
        candidate.fullName,
        candidate.jobTitle,
        candidate.headline
      );
      if (classified.excluded || !classified.segment) {
        excludedCount += 1;
        return { created: false };
      }

      existingLeadUrls.add(normalizedUrl);
      await prisma.lead.create({
        data: {
          linkedinUrl: normalizedUrl,
          companyId: candidate.companyId,
          runId: run.id,
          zoneCode: candidate.zoneCode,
          companyNameRef: candidate.companyNameRef,
          fullName: candidate.fullName,
          headline: candidate.headline,
          jobTitle: candidate.jobTitle,
          segment: classified.segment,
          signalhireUid: candidate.signalhireUid ?? null,
          personalGmail: freeSnippetGmail,
          source: freeSnippetGmail ? 'LINKEDIN_SNIPPET' : candidate.source,
          enrichStatus: freeSnippetGmail ? 'ENRICHED' : 'PENDING',
          emailVerifyStatus: 'UNVERIFIED',
          readyForOutreach: false,
        },
      });

      leadsCreated += 1;
      if (classified.segment === 'P1_MANAGER') p1Count += 1;
      else p2Count += 1;

      return { created: true, segment: classified.segment };
    };

    let consecutiveHardErrors = 0;

    for (const company of companies) {
      if (circuitBreakerTripped) break;

      const built = buildCompanyLinkedinFlatQueries(company);
      if (!built.usable) continue;

      const resMgr = await serperSafeSearch(built.mgrCandidates, {
        patternKey: 'linkedin_company_mgr',
        allowLinkedin: true,
        num: 10,
        limiter,
        apiKey: serperKey,
      });
      if (resMgr.logs.length > 0) logs.push(...resMgr.logs);

      if (!resMgr.ok) {
        if (resMgr.status === 401 || resMgr.status === 403 || resMgr.status === 400) {
          consecutiveHardErrors += 1;
          if (consecutiveHardErrors >= 3) {
            circuitBreakerTripped = true;
            logs.push(
              formatTimeLog('CẦU DAO NGẮT MẠCH: Serper trả 3 lỗi liên tiếp ở kênh LinkedIn.')
            );
            break;
          }
        }
        continue;
      }
      consecutiveHardErrors = 0;

      for (const item of resMgr.items) {
        if (!item.link) continue;
        const parsed = parseLinkedinSearchResult(item.title || '', item.snippet || '');
        await insertCandidateLead({
          linkedinUrl: item.link,
          companyId: company.id,
          zoneCode: company.zoneCode,
          companyNameRef: company.rawName,
          fullName: parsed.fullName,
          jobTitle: parsed.jobTitle,
          headline: parsed.headline,
          snippetText: `${item.title || ''} ${item.snippet || ''}`,
          source: 'XRAY_COMPANY',
        });
      }

      if (enableSignalHireSearch) {
        const shCandidates = await searchCandidatesByCompany(built.searchBrand, company.zoneCode);
        for (const sh of shCandidates) {
          await insertCandidateLead({
            linkedinUrl: sh.linkedinUrl,
            companyId: company.id,
            zoneCode: company.zoneCode,
            companyNameRef: company.rawName,
            fullName: sh.fullName,
            jobTitle: sh.jobTitle,
            headline: sh.headline,
            snippetText: `${sh.fullName} ${sh.headline}`,
            source: 'SIGNALHIRE_SEARCH',
            signalhireUid: sh.signalhireUid,
          });
        }
      }

      await prisma.company.update({
        where: { id: company.id },
        data: { status: 'DISCOVERED' },
      });
      companiesProcessed += 1;
    }

    if (!circuitBreakerTripped) {
      for (const zoneCode of input.zoneCodes) {
        const zone = getZoneByCode(zoneCode);
        const shortZoneName = zone?.shortQueryName || zoneCode;
        const zoneAscii = removeVietnameseDiacritics(shortZoneName);

        const zoneSearches = [
          {
            patternKey: 'linkedin_zone_la',
            variants: [`"${shortZoneName}" LinkedIn Long An`, `${shortZoneName} LinkedIn Long An`],
          },
          {
            patternKey: 'linkedin_zone_mgr',
            variants: [`"${zoneAscii}" LinkedIn Manager`, `${zoneAscii} LinkedIn Manager`],
          },
        ];

        for (const zs of zoneSearches) {
          const zRes = await serperSafeSearch(zs.variants, {
            patternKey: zs.patternKey,
            allowLinkedin: true,
            num: 20,
            limiter,
            apiKey: serperKey,
          });
          if (!zRes.ok) continue;

          for (const item of zRes.items) {
            if (!item.link) continue;
            const parsed = parseLinkedinSearchResult(item.title || '', item.snippet || '');
            await insertCandidateLead({
              linkedinUrl: item.link,
              companyId: null,
              zoneCode,
              companyNameRef: shortZoneName,
              fullName: parsed.fullName,
              jobTitle: parsed.jobTitle,
              headline: parsed.headline,
              snippetText: `${item.title || ''} ${item.snippet || ''}`,
              source: 'XRAY_ZONE',
            });
          }
        }
      }
    }

    const summary = {
      companiesProcessed,
      leadsCreated,
      snippetGmailsFound,
      p1Count,
      p2Count,
      excludedCount,
      duplicateSkippedCount,
      circuitBreakerTripped,
    };

    await prisma.pipelineRun.update({
      where: { id: run.id },
      data: {
        status: circuitBreakerTripped ? 'FAILED' : 'COMPLETED',
        summaryJson: JSON.stringify(summary),
      },
    });

    logs.push(
      formatTimeLog(
        `Hoàn tất LinkedIn: Quét ${companiesProcessed} công ty, lưu ${leadsCreated} hồ sơ, bóc ${snippetGmailsFound} Gmail từ đoạn trích.`
      )
    );

    return {
      runId: run.id,
      ...summary,
      logs,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Lỗi LinkedIn';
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
