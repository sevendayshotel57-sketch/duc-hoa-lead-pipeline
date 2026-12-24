import * as cheerio from 'cheerio';
import { ensureSqliteWalMode, prisma } from '@/lib/prisma';
import {
  DynamicWorkerQueue,
  fastFetchHtml,
  fetchTv247JsonResilient,
  fetchTv247Resilient,
  formatTimeLog,
  isGlobalStopRequested,
  runConcurrent,
  sleep,
  tv247OriginGate,
  type Tv247PaceMode,
} from '@/lib/async-queue';
import {
  fetchHtmlViaTempChrome,
  highlightGmailsOnTempChrome,
} from '@/lib/chrome-temp-9222';
import {
  classifyAndNormalizeAnyEmail,
  extractEmailsFromHtml,
  normalizeBusinessWebsiteUrl,
  stripDecorativeEmoji,
  validateGoogleAccountPolicy,
} from '@/lib/email-extractor';
import { evaluateEntityEmailCoherence } from '@/lib/entity-email-guard';
import { formatCleanRegionDisplay } from '@/lib/ui-formatters';
import {
  loadKnownEntityMemoryIndex,
  type KnownEntityMemoryIndex,
} from '@/lib/known-entity-index';
import { APP_FEATURES, PRIORITY_REGION_CODES } from '@/config/ui-config';

export const TV247_HIGH_VOLUME_PROVINCE_ORDER: string[] = [
  'ho-chi-minh',
  'ha-noi',
  'binh-duong',
  'dong-nai',
  'tay-ninh',
  'long-an',
  'ba-ria-vung-tau',
  'da-nang',
  'hai-phong',
  'can-tho',
  'bac-ninh',
  'hung-yen',
  'hai-duong',
  'quang-ninh',
  'thanh-hoa',
  'nghe-an',
  'khanh-hoa',
];

export function sortTv247PriorityRegions(regionCodes: string[]): string[] {
  const rank = new Map<string, number>();
  TV247_HIGH_VOLUME_PROVINCE_ORDER.forEach((code, idx) => rank.set(code, idx));
  return [...regionCodes].sort((a, b) => {
    const ra = rank.get(a.toLowerCase()) ?? 999;
    const rb = rank.get(b.toLowerCase()) ?? 999;
    if (ra !== rb) return ra - rb;
    return 0;
  });
}

const TV247_ORIGIN = 'https://trangvang247.com';

const NON_PROVINCE_SLUGS = new Set([
  'tim-kiem',
  'danh-muc',
  'cong-cu',
  'dang-nhap',
  'dang-ky-doanh-nghiep',
  'gioi-thieu',
  'dieu-khoan',
  'chinh-sach-bao-mat',
  'lien-he',
  'sitemap.xml',
  'icon',
  'icon.svg',
  'apple-icon',
]);

export interface Tv247SearchApiItem {
  id: string;
  slug: string;
  name: string;
  shortDesc?: string | null;
  description?: string | null;
  address?: string | null;
  phone?: string | null;
  provinceSlug?: string | null;
  provinceName?: string | null;
  categoryNames?: string[];
  categorySlugs?: string[];
}

export interface Tv247SearchApiResponse {
  items: Tv247SearchApiItem[];
  total: number;
  page: number;
  perPage: number;
  totalPages: number;
}

export interface ParsedTv247Entry {
  kind: 'LIST' | 'DETAIL' | 'INVALID';
  provinceSlug?: string;
  categorySlug?: string;
  keyword?: string;
  page?: number;
  detailSlug?: string;
}

export interface ResolvedTv247Business {
  slug: string;
  tv247ListingUrl: string;
  companyName: string;
  regionName: string;
  categoryName: string;
  address: string | null;
  phone: string | null;
  rawWebsiteUrl: string | null;
  websiteUrl: string | null;
  cleanDomain: string | null;
  websiteStatus: 'VALID' | 'SOCIAL_SKIPPED' | 'MISSING';
  websiteSourceMethod: 'API_DESCRIPTION' | 'TV247_JSON_LD' | 'TV247_GO_REDIRECT' | 'NONE';
  directoryGmails: Array<{ canonicalGmail: string; email: string }>;
  directoryWorkEmails: string[];
}

export function cleanProvinceDisplayName(rawText: string): string {
  const noEmoji = stripDecorativeEmoji(rawText).replace(/→/g, '');
  return formatCleanRegionDisplay(noEmoji).cleanName;
}

export function cleanCategoryDisplayName(rawTitle: string): string {
  const noEmoji = stripDecorativeEmoji(rawTitle);
  return noEmoji
    .replace(/\s+\d[\d.,]*\s*Doanh nghiệp.*$/i, '')
    .replace(/→/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function extractWebsiteFromDescription(
  shortDesc?: string | null,
  description?: string | null
): string | null {
  const combined = `${description ?? ''}\n${shortDesc ?? ''}`;
  if (!combined.trim()) return null;

  const patterns = [
    /(?:Website(?:\s*TMĐT)?|Trang web)\s*:\s*([^\s,;\n\r]+)/i,
    /Tên miền phụ\s*:\s*([^\s,;\n\r]+)/i,
    /\bhttps?:\/\/[a-z0-9.-]+\.[a-z]{2,}(?:\/[^\s]*)?/i,
  ];

  for (const pat of patterns) {
    const m = combined.match(pat);
    if (m) {
      const candidate = (m[1] || m[0] || '').trim();
      if (candidate && !candidate.toLowerCase().includes('trangvang247.com')) {
        return candidate;
      }
    }
  }
  return null;
}

export function parseTrangVang247Url(rawUrl: string): ParsedTv247Entry {
  const trimmed = rawUrl.trim();
  if (!trimmed) return { kind: 'INVALID' };
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `${TV247_ORIGIN}/${trimmed.replace(/^\/+/, '')}`;

  let u: URL;
  try {
    u = new URL(withProto);
  } catch {
    return { kind: 'INVALID' };
  }

  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if (host !== 'trangvang247.com') {
    return { kind: 'INVALID' };
  }

  const segs = u.pathname.split('/').filter(Boolean);
  const pageParam = Number(u.searchParams.get('page') || '1') || 1;
  const qParam = u.searchParams.get('q')?.trim() || undefined;
  const provParam = u.searchParams.get('province')?.trim() || undefined;
  const catParam = u.searchParams.get('category')?.trim() || undefined;

  if (segs[0] === 'doanh-nghiep' && segs[1]) {
    return { kind: 'DETAIL', detailSlug: segs[1] };
  }

  if (segs[0] === 'tim-kiem' || segs.length === 0) {
    return {
      kind: 'LIST',
      provinceSlug: provParam,
      categorySlug: catParam,
      keyword: qParam,
      page: pageParam,
    };
  }

  if (segs[0] === 'danh-muc' && segs[1]) {
    return {
      kind: 'LIST',
      provinceSlug: provParam,
      categorySlug: segs[1],
      keyword: qParam,
      page: pageParam,
    };
  }

  if (segs.length === 1 && !NON_PROVINCE_SLUGS.has(segs[0])) {
    return {
      kind: 'LIST',
      provinceSlug: segs[0],
      categorySlug: catParam,
      keyword: qParam,
      page: pageParam,
    };
  }

  if (segs.length >= 2 && !NON_PROVINCE_SLUGS.has(segs[0])) {
    return {
      kind: 'LIST',
      provinceSlug: segs[0],
      categorySlug: segs[1],
      keyword: qParam,
      page: pageParam,
    };
  }

  return { kind: 'INVALID' };
}

export async function syncTaxonomyFromTrangVang247(): Promise<{
  regionsCount: number;
  categoriesCount: number;
  logs: string[];
}> {
  const logs: string[] = [];
  const homeRes = await fetchTv247Resilient(`${TV247_ORIGIN}/`, {
    headerTimeoutMs: 12000,
    maxBytes: 700 * 1024,
    maxRetries: 2,
    onRetryLog: (m) => logs.push(m),
  });
  const catRes = await fetchTv247Resilient(`${TV247_ORIGIN}/danh-muc`, {
    headerTimeoutMs: 12000,
    maxBytes: 700 * 1024,
    maxRetries: 2,
    onRetryLog: (m) => logs.push(m),
  });

  if (!homeRes.ok || !catRes.ok) {
    throw new Error(
      `Không tải được danh mục từ trangvang247.com (HTTP ${homeRes.status} / ${catRes.status})`
    );
  }

  const regionsMap = new Map<string, { code: string; name: string; url: string }>();
  const $home = cheerio.load(homeRes.body);
  $home('a[href]').each((_i, el) => {
    const href = ($home(el).attr('href') || '').trim();
    if (!/^\/[a-z0-9-]+$/i.test(href)) return;
    const code = href.slice(1).toLowerCase();
    if (NON_PROVINCE_SLUGS.has(code)) return;

    const rawText = $home(el).text();
    if (!/\bDN\b/i.test(rawText) && !$home(el).closest('section, div').text().includes('tỉnh thành')) {
      return;
    }
    const cleanName = cleanProvinceDisplayName(rawText);
    if (cleanName && cleanName.length >= 2 && !regionsMap.has(code)) {
      regionsMap.set(code, {
        code,
        name: cleanName,
        url: `${TV247_ORIGIN}/${code}`,
      });
    }
  });

  const categoriesMap = new Map<string, { code: string; name: string; url: string }>();
  const $cat = cheerio.load(catRes.body);
  $cat('a[href^="/danh-muc/"]').each((_i, el) => {
    const href = ($cat(el).attr('href') || '').split(/[?#]/)[0].trim();
    const parts = href.split('/').filter(Boolean);
    if (parts.length !== 2 || parts[0] !== 'danh-muc') return;
    const code = parts[1].toLowerCase();
    const headingText =
      $cat(el).find('h2, h3, h4, strong').first().text().trim() || $cat(el).text();
    const cleanName = cleanCategoryDisplayName(headingText);
    if (cleanName && cleanName.length >= 2 && !categoriesMap.has(code)) {
      categoriesMap.set(code, {
        code,
        name: cleanName,
        url: `${TV247_ORIGIN}/danh-muc/${code}`,
      });
    }
  });

  for (const reg of regionsMap.values()) {
    await prisma.taxonomyItem.upsert({
      where: { type_code: { type: 'REGION', code: reg.code } },
      update: { name: reg.name, url: reg.url },
      create: { type: 'REGION', code: reg.code, name: reg.name, url: reg.url },
    });
  }

  for (const cat of categoriesMap.values()) {
    await prisma.taxonomyItem.upsert({
      where: { type_code: { type: 'CATEGORY', code: cat.code } },
      update: { name: cat.name, url: cat.url },
      create: { type: 'CATEGORY', code: cat.code, name: cat.name, url: cat.url },
    });
  }

  logs.push(
    formatTimeLog(
      `Đã đồng bộ ${regionsMap.size} khu vực và ${categoriesMap.size} danh mục từ trangvang247.com.`
    )
  );

  return {
    regionsCount: regionsMap.size,
    categoriesCount: categoriesMap.size,
    logs,
  };
}

export async function getTaxonomyGrouped() {
  let items = await prisma.taxonomyItem.findMany({
    where: {
      NOT: [
        { code: { startsWith: 'TVVN_' } },
        { code: { startsWith: 'CDDN_' } },
        { code: { startsWith: 'OGOV_' } },
        { code: { startsWith: 'DCDN_' } },
      ],
    },
  });
  if (items.length === 0) {
    await syncTaxonomyFromTrangVang247().catch(() => {});
    items = await prisma.taxonomyItem.findMany({
      where: {
        NOT: [
          { code: { startsWith: 'TVVN_' } },
          { code: { startsWith: 'CDDN_' } },
          { code: { startsWith: 'OGOV_' } },
          { code: { startsWith: 'DCDN_' } },
        ],
      },
    });
  }

  const priorityRank = new Map<string, number>(
    PRIORITY_REGION_CODES.map((code, idx) => [code, idx])
  );

  const regions = items
    .filter((i) => i.type === 'REGION')
    .sort((a, b) => {
      const ra = priorityRank.get(a.code) ?? 999;
      const rb = priorityRank.get(b.code) ?? 999;
      if (ra !== rb) return ra - rb;
      return a.name.localeCompare(b.name, 'vi');
    });

  const categories = items
    .filter((i) => i.type === 'CATEGORY')
    .sort((a, b) => a.name.localeCompare(b.name, 'vi'));

  return { regions, categories };
}

export interface EnrichTv247DetailOptions {
  useChrome9222?: boolean;
  useChromeFallback?: boolean;
}

export async function enrichFromTv247Detail(
  slug: string,
  options: EnrichTv247DetailOptions = {}
): Promise<{
  rawWebsiteUrl: string | null;
  websiteSourceMethod: 'TV247_JSON_LD' | 'TV247_GO_REDIRECT' | 'NONE';
  nameFromDetail?: string;
  addressFromDetail?: string;
  phoneFromDetail?: string;
  regionFromDetail?: string;
  categoryFromDetail?: string;
  directoryGmails: Array<{ canonicalGmail: string; email: string }>;
  directoryWorkEmails: string[];
}> {
  const detailUrl = `${TV247_ORIGIN}/doanh-nghiep/${slug}`;
  let res: { ok: boolean; status: number; body: string } =
    options.useChrome9222 === true
      ? await fetchHtmlViaTempChrome(detailUrl, {
          timeoutMs: 10000,
          actionLabel: `Đọc hồ sơ TV247: ${slug}`,
        })
      : await fetchTv247Resilient(detailUrl, {
          headerTimeoutMs: 12000,
          bodyTimeoutMs: 10000,
          maxBytes: APP_FEATURES.maxHtmlBytes,
          maxRetries: 2,
        });

  if (!res.ok || !res.body) {
    return {
      rawWebsiteUrl: null,
      websiteSourceMethod: 'NONE',
      directoryGmails: [],
      directoryWorkEmails: [],
    };
  }

  const $ = cheerio.load(res.body);
  let rawWebsiteUrl: string | null = null;
  let websiteSourceMethod: 'TV247_JSON_LD' | 'TV247_GO_REDIRECT' | 'NONE' = 'NONE';
  let nameFromDetail: string | undefined;
  let addressFromDetail: string | undefined;
  let phoneFromDetail: string | undefined;
  let regionFromDetail: string | undefined;
  let categoryFromDetail: string | undefined;
  const jsonLdEmails: string[] = [];

  $('script[type="application/ld+json"]').each((_i, el) => {
    const raw = $(el).html();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (parsed['@type'] === 'LocalBusiness') {
        if (typeof parsed.name === 'string') nameFromDetail = stripDecorativeEmoji(parsed.name);
        if (typeof parsed.telephone === 'string') phoneFromDetail = parsed.telephone;
        if (typeof parsed.email === 'string') jsonLdEmails.push(parsed.email);

        if (Array.isArray(parsed.sameAs)) {
          for (const candidate of parsed.sameAs) {
            if (typeof candidate === 'string' && candidate.startsWith('http')) {
              const norm = normalizeBusinessWebsiteUrl(candidate);
              if (norm.status === 'VALID') {
                rawWebsiteUrl = candidate;
                websiteSourceMethod = 'TV247_JSON_LD';
                break;
              }
            }
          }
        }

        const addr = parsed.address as Record<string, unknown> | undefined;
        if (addr) {
          if (typeof addr.streetAddress === 'string') addressFromDetail = addr.streetAddress;
          if (typeof addr.addressRegion === 'string') regionFromDetail = addr.addressRegion;
        }
      } else if (parsed['@type'] === 'BreadcrumbList' && Array.isArray(parsed.itemListElement)) {
        const items = parsed.itemListElement as Array<{ position?: number; name?: string }>;
        const catItem = items.find((x) => x.position === 3);
        if (catItem?.name) categoryFromDetail = stripDecorativeEmoji(catItem.name);
      }
    } catch {
      // Ignore invalid JSON-LD snippet
    }
  });

  if (!rawWebsiteUrl) {
    const goHref = $('a[href^="/go/biz/"]').first().attr('href');
    if (goHref) {
      const redirectRes = await fetchTv247Resilient(`${TV247_ORIGIN}${goHref}`, {
        headerTimeoutMs: 10000,
        followRedirects: false,
        maxRetries: 2,
      });
      if (redirectRes.locationHeader) {
        rawWebsiteUrl = redirectRes.locationHeader;
        websiteSourceMethod = 'TV247_GO_REDIRECT';
      }
    }
  }

  const extracted = extractEmailsFromHtml(res.body, detailUrl);
  const gmMap = new Map(extracted.gmails.map((g) => [g.canonicalGmail, g]));
  const workSet = new Set(extracted.workEmails);

  for (const em of jsonLdEmails) {
    const lower = em.trim().toLowerCase();
    if (lower.endsWith('@gmail.com') || lower.endsWith('@googlemail.com')) {
      const pol = validateGoogleAccountPolicy(lower);
      if (pol.valid && !gmMap.has(pol.canonicalGmail)) {
        gmMap.set(pol.canonicalGmail, {
          canonicalGmail: pol.canonicalGmail,
          email: pol.displayEmail,
        });
      }
    } else if (lower.includes('@') && !lower.endsWith('trangvang247.com')) {
      workSet.add(lower);
    }
  }

  if (options.useChrome9222 && gmMap.size > 0) {
    await highlightGmailsOnTempChrome(Array.from(gmMap.values()).map((g) => g.email));
  }

  return {
    rawWebsiteUrl,
    websiteSourceMethod,
    nameFromDetail,
    addressFromDetail,
    phoneFromDetail,
    regionFromDetail,
    categoryFromDetail,
    directoryGmails: Array.from(gmMap.values()),
    directoryWorkEmails: Array.from(workSet),
  };
}

async function resolveApiItem(
  item: Tv247SearchApiItem,
  options: { useChrome9222?: boolean; forceDetailCheck?: boolean } = {}
): Promise<ResolvedTv247Business> {
  const listingUrl = `${TV247_ORIGIN}/doanh-nghiep/${item.slug}`;
  const inlineRawWeb = extractWebsiteFromDescription(item.shortDesc, item.description);

  let rawWebsiteUrl = inlineRawWeb;
  let websiteSourceMethod: ResolvedTv247Business['websiteSourceMethod'] = inlineRawWeb
    ? 'API_DESCRIPTION'
    : 'NONE';
  let directoryGmails: Array<{ canonicalGmail: string; email: string }> = [];
  let directoryWorkEmails: string[] = [];

  // Also capture any email directly written inside description text
  if (item.description) {
    const inlineEmails = extractEmailsFromHtml(item.description, listingUrl);
    directoryGmails = inlineEmails.gmails;
    directoryWorkEmails = inlineEmails.workEmails;
  }

  if (!rawWebsiteUrl || options.forceDetailCheck) {
    const detail = await enrichFromTv247Detail(item.slug, {
      useChrome9222: Boolean(options.useChrome9222),
    });
    if (detail.rawWebsiteUrl) {
      rawWebsiteUrl = detail.rawWebsiteUrl;
      websiteSourceMethod = detail.websiteSourceMethod;
    }
    if (detail.directoryGmails.length > 0) {
      const merged = new Map(directoryGmails.map((g) => [g.canonicalGmail, g]));
      for (const g of detail.directoryGmails) merged.set(g.canonicalGmail, g);
      directoryGmails = Array.from(merged.values());
    }
    if (detail.directoryWorkEmails.length > 0) {
      directoryWorkEmails = Array.from(
        new Set([...directoryWorkEmails, ...detail.directoryWorkEmails])
      );
    }
  }

  const normWeb = normalizeBusinessWebsiteUrl(rawWebsiteUrl);
  const websiteStatus: ResolvedTv247Business['websiteStatus'] =
    normWeb.status === 'VALID'
      ? 'VALID'
      : normWeb.status === 'SOCIAL_SKIPPED'
        ? 'SOCIAL_SKIPPED'
        : 'MISSING';

  return {
    slug: item.slug,
    tv247ListingUrl: listingUrl,
    companyName: stripDecorativeEmoji(item.name || item.slug),
    regionName: stripDecorativeEmoji(item.provinceName || 'Toàn quốc'),
    categoryName: stripDecorativeEmoji(item.categoryNames?.[0] || 'Tổng hợp'),
    address: item.address ? stripDecorativeEmoji(item.address) : null,
    phone: item.phone ? item.phone.trim() : null,
    rawWebsiteUrl,
    websiteUrl: normWeb.websiteUrl,
    cleanDomain: normWeb.cleanDomain,
    websiteStatus,
    websiteSourceMethod,
    directoryGmails,
    directoryWorkEmails,
  };
}

/**
 * Builds normalized TrangVang247 pagination URL via URLSearchParams so double
 * query marks (?a=1?page=2) or broken paths never cause upstream 502 errors.
 */
export function buildNormalizedTv247PageUrl(baseUrl: string, page: number): string {
  const u = new URL(baseUrl, TV247_ORIGIN);
  u.searchParams.set('page', String(Math.max(1, Math.floor(page))));
  return u.toString();
}

function buildSearchApiUrl(params: {
  provinceSlug?: string;
  categorySlug?: string;
  keyword?: string;
  page: number;
}): string {
  const u = new URL('/api/search', TV247_ORIGIN);
  if (params.provinceSlug) u.searchParams.set('province', params.provinceSlug);
  if (params.categorySlug) u.searchParams.set('category', params.categorySlug);
  if (params.keyword) u.searchParams.set('q', params.keyword);
  u.searchParams.set('page', String(Math.max(1, Math.floor(params.page))));
  return u.toString();
}

export async function checkTv247Health(): Promise<{
  status: 'ONLINE' | 'SLOW' | 'UPSTREAM_502';
  statusCode: number;
  latencyMs: number;
  pendingWebsitesCount: number;
  gateState: ReturnType<typeof tv247OriginGate.getState>;
  recommendation: string;
}> {
  const startedAt = Date.now();
  const [probe, pendingWebsitesCount] = await Promise.all([
    fastFetchHtml(`${TV247_ORIGIN}/`, {
      dnsTimeoutMs: 2500,
      headerTimeoutMs: 10000,
      bodyTimeoutMs: 5000,
      maxBytes: 120 * 1024,
      allowInsecureTls: true,
      skipNonHtmlContentType: false,
      headers: {
        'User-Agent': tv247OriginGate.nextUserAgent(),
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8',
        'Cache-Control': 'no-cache',
      },
    }),
    prisma.businessSite.count({
      where: { webCrawlStatus: 'PENDING', websiteUrl: { not: null } },
    }),
  ]);
  const latencyMs = probe.elapsedMs || Date.now() - startedAt;

  if (probe.ok && probe.status === 200) {
    if (latencyMs > 4000) {
      return {
        status: 'SLOW',
        statusCode: probe.status,
        latencyMs,
        pendingWebsitesCount,
        gateState: tv247OriginGate.getState(),
        recommendation:
          'Máy chủ trangvang247.com đang phản hồi chậm (> 4 giây). Nên chọn chế độ An toàn Đa máy (1 luồng giãn nhịp).',
      };
    }
    return {
      status: 'ONLINE',
      statusCode: probe.status,
      latencyMs,
      pendingWebsitesCount,
      gateState: tv247OriginGate.getState(),
      recommendation: 'Máy chủ trangvang247.com hoạt động ổn định.',
    };
  }

  return {
    status: 'UPSTREAM_502',
    statusCode: probe.status || 502,
    latencyMs,
    pendingWebsitesCount,
    gateState: tv247OriginGate.getState(),
    recommendation:
      pendingWebsitesCount > 0
        ? `Máy chủ trangvang247.com đang trả mã HTTP ${probe.status || 502}. Bạn có thể bấm "Chỉ Cào Tiếp Các Website Đang Chờ (PENDING)" để cào ngay ${pendingWebsitesCount} website sẵn có trong lúc chờ.`
        : `Máy chủ trangvang247.com đang quá tải (HTTP ${probe.status || 502}). Hãy thử lại sau ít phút.`,
  };
}

export async function previewTrangVang247(params: {
  provinceSlug?: string;
  categorySlug?: string;
  keyword?: string;
  directUrl?: string;
  useChrome9222?: boolean;
}): Promise<{
  items: ResolvedTv247Business[];
  total: number;
  totalPages: number;
  resolvedQueryUrl: string;
  logs: string[];
}> {
  const logs: string[] = [];
  let provinceSlug = params.provinceSlug;
  let categorySlug = params.categorySlug;
  let keyword = params.keyword;
  let page = 1;

  if (params.directUrl?.trim()) {
    const parsed = parseTrangVang247Url(params.directUrl);
    if (parsed.kind === 'INVALID') {
      throw new Error('URL không thuộc trangvang247.com hoặc sai cấu trúc.');
    }
    if (parsed.kind === 'DETAIL' && parsed.detailSlug) {
      const detail = await enrichFromTv247Detail(parsed.detailSlug, {
        useChrome9222: Boolean(params.useChrome9222),
      });
      const norm = normalizeBusinessWebsiteUrl(detail.rawWebsiteUrl);
      const single: ResolvedTv247Business = {
        slug: parsed.detailSlug,
        tv247ListingUrl: `${TV247_ORIGIN}/doanh-nghiep/${parsed.detailSlug}`,
        companyName: detail.nameFromDetail || parsed.detailSlug,
        regionName: detail.regionFromDetail || 'Việt Nam',
        categoryName: detail.categoryFromDetail || 'Tổng hợp',
        address: detail.addressFromDetail ?? null,
        phone: detail.phoneFromDetail ?? null,
        rawWebsiteUrl: detail.rawWebsiteUrl,
        websiteUrl: norm.websiteUrl,
        cleanDomain: norm.cleanDomain,
        websiteStatus:
          norm.status === 'VALID'
            ? 'VALID'
            : norm.status === 'SOCIAL_SKIPPED'
              ? 'SOCIAL_SKIPPED'
              : 'MISSING',
        websiteSourceMethod: detail.websiteSourceMethod,
        directoryGmails: detail.directoryGmails,
        directoryWorkEmails: detail.directoryWorkEmails,
      };
      return {
        items: [single],
        total: 1,
        totalPages: 1,
        resolvedQueryUrl: single.tv247ListingUrl,
        logs: [formatTimeLog(`Xem thử hồ sơ ${single.companyName}`)],
      };
    }
    provinceSlug = parsed.provinceSlug;
    categorySlug = parsed.categorySlug;
    keyword = parsed.keyword ?? keyword;
    page = parsed.page ?? 1;
  }

  const apiUrl = buildSearchApiUrl({ provinceSlug, categorySlug, keyword, page });
  if (params.useChrome9222 === true) {
    const browserListUrl = `${TV247_ORIGIN}/tim-kiem?${new URL(apiUrl).searchParams.toString()}`;
    await fetchHtmlViaTempChrome(browserListUrl, {
      timeoutMs: 9000,
      actionLabel: 'Xem thử danh sách trangvang247.com',
    }).catch(() => {});
  }

  const apiRes = await fetchTv247JsonResilient<Tv247SearchApiResponse>(apiUrl, {
    maxRetries: 2,
    onRetryLog: (m) => logs.push(m),
  });
  if (!apiRes.ok || !apiRes.data) {
    throw new Error(`Không tải được dữ liệu trangvang247.com: ${apiRes.error || apiRes.status}`);
  }

  const slice = (apiRes.data.items || []).slice(0, 12);
  const resolved = await runConcurrent(
    slice,
    (it) => resolveApiItem(it, { useChrome9222: Boolean(params.useChrome9222) }),
    { concurrency: 2, minDelayMs: 60, maxDelayMs: 140 }
  );

  const webCount = resolved.filter((r) => r.websiteStatus === 'VALID').length;
  logs.push(
    formatTimeLog(
      `Xem thử trang ${page}: tải ${resolved.length}/${apiRes.data.total} doanh nghiệp, bóc được ${webCount} website riêng.`
    )
  );

  return {
    items: resolved,
    total: apiRes.data.total || resolved.length,
    totalPages: apiRes.data.totalPages || 1,
    resolvedQueryUrl: apiUrl,
    logs,
  };
}

export async function harvestDirectoryPage(params: {
  batchId: string;
  provinceSlug?: string;
  categorySlug?: string;
  keyword?: string;
  directUrl?: string;
  page: number;
  useChrome9222?: boolean;
}): Promise<{
  companiesSaved: number;
  websitesReady: number;
  directGmailsSaved: number;
  totalPages: number;
  hasMore: boolean;
  logs: string[];
}> {
  const logs: string[] = [];
  let provinceSlug = params.provinceSlug;
  let categorySlug = params.categorySlug;
  let keyword = params.keyword;
  let targetPage = Math.max(1, params.page);

  if (params.directUrl?.trim()) {
    const parsed = parseTrangVang247Url(params.directUrl);
    if (parsed.kind === 'INVALID') {
      throw new Error('URL trangvang247.com không hợp lệ.');
    }
    if (parsed.kind === 'DETAIL' && parsed.detailSlug) {
      const detail = await enrichFromTv247Detail(parsed.detailSlug, {
        useChrome9222: Boolean(params.useChrome9222),
      });
      const norm = normalizeBusinessWebsiteUrl(detail.rawWebsiteUrl);
      const biz: ResolvedTv247Business = {
        slug: parsed.detailSlug,
        tv247ListingUrl: `${TV247_ORIGIN}/doanh-nghiep/${parsed.detailSlug}`,
        companyName: detail.nameFromDetail || parsed.detailSlug,
        regionName: detail.regionFromDetail || 'Việt Nam',
        categoryName: detail.categoryFromDetail || 'Tổng hợp',
        address: detail.addressFromDetail ?? null,
        phone: detail.phoneFromDetail ?? null,
        rawWebsiteUrl: detail.rawWebsiteUrl,
        websiteUrl: norm.websiteUrl,
        cleanDomain: norm.cleanDomain,
        websiteStatus:
          norm.status === 'VALID'
            ? 'VALID'
            : norm.status === 'SOCIAL_SKIPPED'
              ? 'SOCIAL_SKIPPED'
              : 'MISSING',
        websiteSourceMethod: detail.websiteSourceMethod,
        directoryGmails: detail.directoryGmails,
        directoryWorkEmails: detail.directoryWorkEmails,
      };
      const saved = await persistResolvedBusinesses(params.batchId, [biz]);
      logs.push(
        formatTimeLog(
          `Quét hồ sơ ${biz.companyName}: ${biz.websiteUrl || 'Không có website riêng'}`
        )
      );
      return {
        companiesSaved: saved.companiesSaved,
        websitesReady: saved.websitesReady,
        directGmailsSaved: saved.directGmailsSaved,
        totalPages: 1,
        hasMore: false,
        logs,
      };
    }
    provinceSlug = parsed.provinceSlug;
    categorySlug = parsed.categorySlug;
    keyword = parsed.keyword ?? keyword;
    if (params.page === 1 && parsed.page) {
      targetPage = parsed.page;
    }
  }

  const apiUrl = buildSearchApiUrl({
    provinceSlug,
    categorySlug,
    keyword,
    page: targetPage,
  });

  if (params.useChrome9222 === true) {
    const visualUrl = `${TV247_ORIGIN}/tim-kiem?${new URL(apiUrl).searchParams.toString()}`;
    await fetchHtmlViaTempChrome(visualUrl, {
      timeoutMs: 9000,
      actionLabel: `Quét TrangVang247 trang ${targetPage}`,
    }).catch(() => {});
  }

  const apiRes = await fetchTv247JsonResilient<Tv247SearchApiResponse>(apiUrl, {
    maxRetries: 4,
    onRetryLog: (m) => logs.push(m),
  });
  if (!apiRes.ok || !apiRes.data) {
    throw new Error(`Lỗi gọi trangvang247.com trang ${targetPage}: ${apiRes.error || apiRes.status}`);
  }

  const items = apiRes.data.items || [];
  if (items.length === 0) {
    logs.push(formatTimeLog(`Trang ${targetPage} (${provinceSlug || 'Tất cả'} x ${categorySlug || 'Tất cả'}): hết dữ liệu.`));
    return {
      companiesSaved: 0,
      websitesReady: 0,
      directGmailsSaved: 0,
      totalPages: apiRes.data.totalPages || targetPage,
      hasMore: false,
      logs,
    };
  }

  const resolved = await runConcurrent(
    items,
    (it) => resolveApiItem(it, { useChrome9222: false }),
    { concurrency: 2, minDelayMs: 60, maxDelayMs: 140 }
  );

  const saved = await persistResolvedBusinesses(params.batchId, resolved);
  const hasMore = targetPage < (apiRes.data.totalPages || 1) && !isGlobalStopRequested();

  logs.push(
    formatTimeLog(
      `TV247 [${provinceSlug || 'Toàn quốc'} | ${categorySlug || 'Tất cả'}] Trang ${targetPage}/${apiRes.data.totalPages}: lưu ${saved.companiesSaved} DN, ${saved.websitesReady} website chờ cào, ${saved.directGmailsSaved} Gmail trực tiếp.`
    )
  );

  return {
    companiesSaved: saved.companiesSaved,
    websitesReady: saved.websitesReady,
    directGmailsSaved: saved.directGmailsSaved,
    totalPages: apiRes.data.totalPages || 1,
    hasMore,
    logs,
  };
}

async function persistResolvedBusinesses(
  batchId: string,
  businesses: ResolvedTv247Business[]
): Promise<{
  companiesSaved: number;
  websitesReady: number;
  directGmailsSaved: number;
}> {
  let companiesSaved = 0;
  let websitesReady = 0;
  let directGmailsSaved = 0;

  for (const biz of businesses) {
    const dedupeKey = biz.cleanDomain || biz.tv247ListingUrl;
    const initialStatus =
      biz.websiteStatus === 'VALID'
        ? 'PENDING'
        : biz.websiteStatus === 'SOCIAL_SKIPPED'
          ? 'SOCIAL_SKIPPED'
          : 'NO_WEBSITE';

    const existing = await prisma.businessSite.findUnique({
      where: { dedupeKey },
      select: { id: true, webCrawlStatus: true },
    });

    const record = existing
      ? await prisma.businessSite.update({
          where: { id: existing.id },
          data: {
            companyName: biz.companyName,
            regionName: biz.regionName,
            categoryName: biz.categoryName,
            address: biz.address ?? undefined,
            phone: biz.phone ?? undefined,
            rawWebsiteUrl: biz.rawWebsiteUrl ?? undefined,
            websiteUrl: biz.websiteUrl ?? undefined,
            cleanDomain: biz.cleanDomain ?? undefined,
            directoryEmail:
              biz.directoryGmails[0]?.email ?? biz.directoryWorkEmails[0] ?? undefined,
          },
        })
      : await prisma.businessSite.create({
          data: {
            dedupeKey,
            batchId,
            companyName: biz.companyName,
            regionName: biz.regionName,
            categoryName: biz.categoryName,
            address: biz.address,
            phone: biz.phone,
            tv247ListingUrl: biz.tv247ListingUrl,
            rawWebsiteUrl: biz.rawWebsiteUrl,
            websiteUrl: biz.websiteUrl,
            cleanDomain: biz.cleanDomain,
            directoryEmail: biz.directoryGmails[0]?.email ?? biz.directoryWorkEmails[0] ?? null,
            webCrawlStatus: initialStatus,
            workEmailsNote:
              biz.directoryWorkEmails.length > 0 ? biz.directoryWorkEmails.join(', ') : null,
          },
        });

    if (!existing) {
      companiesSaved += 1;
    }
    if (record.webCrawlStatus === 'PENDING') {
      websitesReady += 1;
    }

    const allContactTokens: Array<{ raw: string; origin: 'TV247_DIRECT' }> = [
      ...biz.directoryGmails.map((g) => ({ raw: g.email, origin: 'TV247_DIRECT' as const })),
      ...biz.directoryWorkEmails.map((w) => ({ raw: w, origin: 'TV247_DIRECT' as const })),
    ];

    for (const item of allContactTokens) {
      const norm = classifyAndNormalizeAnyEmail(item.raw);
      if (!norm.valid) continue;

      const coherence = evaluateEntityEmailCoherence({
        email: norm.email,
        emailType: norm.emailType,
        emailDomain: norm.emailDomain,
        companyName: biz.companyName,
        cleanCompanyDomain: biz.cleanDomain,
        foundOnUrl: biz.tv247ListingUrl,
        foundOrigin: 'TV247_DIRECT',
      });
      if (coherence.severity === 'HARD_MISMATCH') continue;

      const existingGm = await prisma.businessGmail.findUnique({
        where: { canonicalGmail: norm.canonicalKey },
        select: { id: true },
      });
      if (!existingGm) {
        await prisma.businessGmail.create({
          data: {
            canonicalGmail: norm.canonicalKey,
            email: norm.email,
            emailType: norm.emailType,
            emailDomain: norm.emailDomain,
            isCatchAll: false,
            businessId: record.id,
            batchId,
            companyName: biz.companyName,
            regionName: biz.regionName,
            categoryName: biz.categoryName,
            phone: biz.phone,
            address: biz.address,
            websiteUrl: biz.websiteUrl,
            foundOnUrl: biz.tv247ListingUrl,
            foundOrigin: 'TV247_DIRECT',
            verifyStatus: 'UNVERIFIED',
          },
        });
        directGmailsSaved += 1;
      }
    }
  }

  const [totalCompanies, totalWebsites, totalGmails] = await Promise.all([
    prisma.businessSite.count({ where: { batchId } }),
    prisma.businessSite.count({ where: { batchId, websiteUrl: { not: null } } }),
    prisma.businessGmail.count({ where: { batchId } }),
  ]);

  await prisma.scrapeBatch.update({
    where: { id: batchId },
    data: {
      companiesFound: totalCompanies,
      websitesFound: totalWebsites,
      gmailsFound: totalGmails,
    },
  });

  return { companiesSaved, websitesReady, directGmailsSaved };
}

export interface TurboDiscoveredWebsiteItem {
  id: string;
  batchId: string;
  companyName: string;
  regionName: string;
  categoryName: string;
  phone: string | null;
  address: string | null;
  websiteUrl: string;
  cleanDomain: string | null;
  workEmailsNote: string | null;
}

export interface TurboDiscoveredDirectEmail {
  id: string;
  canonicalGmail: string;
  email: string;
  emailType: 'GMAIL' | 'CORPORATE' | 'OTHER_PROVIDER';
  emailDomain: string;
}

export interface StreamHarvestTurboParams {
  batchId: string;
  provinceSlug?: string;
  categorySlug?: string;
  keyword?: string;
  directUrl?: string;
  startPage?: number;
  maxPages?: number;
  pageConcurrency?: number;
  detailConcurrency?: number;
  tv247PaceMode?: Tv247PaceMode;
  useChrome9222?: boolean;
  incrementalFastSkip?: boolean;
  knownIndex?: KnownEntityMemoryIndex;
  cooldownMs?: number;
  maxCooldownCycles?: number;
  signal?: AbortSignal;
  isPaused?: () => boolean;
  onLog?: (line: string) => void;
  onPageDone?: (info: {
    page: number;
    totalPages: number;
    companiesSaved: number;
    pageCompaniesSaved?: number;
    pageSkippedOld?: number;
  }) => void;
  onSitesDiscovered?: (sites: TurboDiscoveredWebsiteItem[]) => void;
  onDirectEmailsSaved?: (emails: TurboDiscoveredDirectEmail[]) => void;
  onUpstreamCooldown?: (info: {
    cycle: number;
    maxCycles: number;
    page: number;
    status: number;
  }) => void;
}

/**
 * Lane 1 Producer: streams TrangVang247 pages strictly through tv247OriginGate
 * (1-2 asymmetric connections with jitter + 502 Exponential Backoff + 45s Cooldown
 * without ever losing pages or stopping Lane 2 website workers).
 */
export async function streamHarvestTrangVang247ForTurbo(
  params: StreamHarvestTurboParams
): Promise<{
  pagesScanned: number;
  totalPages: number;
  companiesSaved: number;
  websitesQueued: number;
  directGmailsSaved: number;
  skippedOldCount: number;
  endedEarlyDueToUpstream502: boolean;
}> {
  await ensureSqliteWalMode();
  tv247OriginGate.setMode(params.tv247PaceMode ?? 'SINGLE_MACHINE');
  const incrementalFastSkip = params.incrementalFastSkip !== false;

  let provinceSlug = params.provinceSlug;
  let categorySlug = params.categorySlug;
  let keyword = params.keyword;
  let startPage = Math.max(1, params.startPage ?? 1);
  const maxPages = Math.max(1, params.maxPages ?? 500);
  const cooldownMs = params.cooldownMs ?? 45000;
  const maxCooldownCycles = Math.max(1, params.maxCooldownCycles ?? 3);

  if (params.directUrl?.trim()) {
    const parsed = parseTrangVang247Url(params.directUrl);
    if (parsed.kind === 'INVALID') {
      throw new Error('URL không thuộc trangvang247.com hoặc sai cấu trúc.');
    }
    if (parsed.kind === 'DETAIL' && parsed.detailSlug) {
      const detail = await enrichFromTv247Detail(parsed.detailSlug, {
        useChrome9222: Boolean(params.useChrome9222),
        useChromeFallback: Boolean(params.useChrome9222),
      });
      const norm = normalizeBusinessWebsiteUrl(detail.rawWebsiteUrl);
      const biz: ResolvedTv247Business = {
        slug: parsed.detailSlug,
        tv247ListingUrl: `${TV247_ORIGIN}/doanh-nghiep/${parsed.detailSlug}`,
        companyName: detail.nameFromDetail || parsed.detailSlug,
        regionName: detail.regionFromDetail || 'Việt Nam',
        categoryName: detail.categoryFromDetail || 'Tổng hợp',
        address: detail.addressFromDetail ?? null,
        phone: detail.phoneFromDetail ?? null,
        rawWebsiteUrl: detail.rawWebsiteUrl,
        websiteUrl: norm.websiteUrl,
        cleanDomain: norm.cleanDomain,
        websiteStatus:
          norm.status === 'VALID'
            ? 'VALID'
            : norm.status === 'SOCIAL_SKIPPED'
              ? 'SOCIAL_SKIPPED'
              : 'MISSING',
        websiteSourceMethod: detail.websiteSourceMethod,
        directoryGmails: detail.directoryGmails,
        directoryWorkEmails: detail.directoryWorkEmails,
      };
      const saved = await persistResolvedBusinesses(params.batchId, [biz]);
      if (biz.websiteStatus === 'VALID' && biz.websiteUrl) {
        const row = await prisma.businessSite.findUnique({
          where: { dedupeKey: biz.cleanDomain || biz.tv247ListingUrl },
        });
        if (row?.websiteUrl && row.webCrawlStatus === 'PENDING') {
          params.onSitesDiscovered?.([
            {
              id: row.id,
              batchId: row.batchId,
              companyName: row.companyName,
              regionName: row.regionName,
              categoryName: row.categoryName,
              phone: row.phone,
              address: row.address,
              websiteUrl: row.websiteUrl,
              cleanDomain: row.cleanDomain,
              workEmailsNote: row.workEmailsNote,
            },
          ]);
        }
      }
      return {
        pagesScanned: 1,
        totalPages: 1,
        companiesSaved: saved.companiesSaved,
        websitesQueued: saved.websitesReady,
        directGmailsSaved: saved.directGmailsSaved,
        skippedOldCount: 0,
        endedEarlyDueToUpstream502: false,
      };
    }
    provinceSlug = parsed.provinceSlug;
    categorySlug = parsed.categorySlug;
    keyword = parsed.keyword ?? keyword;
    if (params.startPage === undefined && parsed.page) {
      startPage = parsed.page;
    }
  }

  // Reuse shared RAM dedupe index when running inside Turbo Engine (avoids full-table scans per combo)
  const activeKnownIndex = params.knownIndex ?? (await loadKnownEntityMemoryIndex());
  const knownDedupeKeys = activeKnownIndex.siteIdByDedupeKey;
  const knownCanonicalGmails = activeKnownIndex.knownCanonicalGmails;
  const ramWriteQueue = new DynamicWorkerQueue<() => Promise<void>>(
    async (task) => {
      await task();
    },
    { concurrency: 1, signal: params.signal }
  );

  const fetchSearchPageResilient = async (
    pageNum: number
  ): Promise<{
    data: Tv247SearchApiResponse | null;
    upstreamOverloaded: boolean;
    status: number;
  }> => {
    const apiUrl = buildSearchApiUrl({ provinceSlug, categorySlug, keyword, page: pageNum });
    if (params.signal?.aborted || isGlobalStopRequested()) {
      return { data: null, upstreamOverloaded: false, status: 0 };
    }
    while (params.isPaused?.() && !params.signal?.aborted) {
      await sleep(150);
    }
    const res = await fetchTv247JsonResilient<Tv247SearchApiResponse>(apiUrl, {
      maxRetries: 4,
      signal: params.signal,
      onRetryLog: params.onLog,
    });
    if (res.ok && res.data) {
      return { data: res.data, upstreamOverloaded: false, status: res.status };
    }
    return {
      data: null,
      upstreamOverloaded: res.upstreamOverloaded,
      status: res.status || 502,
    };
  };

  let pagesScanned = 0;
  let companiesSaved = 0;
  let websitesQueued = 0;
  let directGmailsSaved = 0;
  let skippedOldCount = 0;
  let consecutiveZeroNewPages = 0;
  let effectiveTotalPages = startPage;

  const processApiPageData = async (pageNum: number, data: Tv247SearchApiResponse) => {
    const items = data.items || [];
    if (items.length === 0) return;

    let pageSkippedOld = 0;
    const resolved: ResolvedTv247Business[] = [];
    const needDetailItems: Array<{
      item: Tv247SearchApiItem;
      listingUrl: string;
      inlineGmails: Array<{ canonicalGmail: string; email: string }>;
      inlineWorkEmails: string[];
    }> = [];

    for (const item of items) {
      const listingUrl = `${TV247_ORIGIN}/doanh-nghiep/${item.slug}`;
      const inlineRawWeb = extractWebsiteFromDescription(item.shortDesc, item.description);
      const inlineEmails = item.description
        ? extractEmailsFromHtml(item.description, listingUrl)
        : { gmails: [], workEmails: [], allEmails: [] };

      if (inlineRawWeb) {
        const normWeb = normalizeBusinessWebsiteUrl(inlineRawWeb);
        const dedupeKey = normWeb.cleanDomain || listingUrl;
        if (!knownDedupeKeys.has(dedupeKey)) {
          resolved.push({
            slug: item.slug,
            tv247ListingUrl: listingUrl,
            companyName: stripDecorativeEmoji(item.name || item.slug),
            regionName: stripDecorativeEmoji(item.provinceName || 'Toàn quốc'),
            categoryName: stripDecorativeEmoji(item.categoryNames?.[0] || 'Tổng hợp'),
            address: item.address ? stripDecorativeEmoji(item.address) : null,
            phone: item.phone ? item.phone.trim() : null,
            rawWebsiteUrl: inlineRawWeb,
            websiteUrl: normWeb.websiteUrl,
            cleanDomain: normWeb.cleanDomain,
            websiteStatus:
              normWeb.status === 'VALID'
                ? 'VALID'
                : normWeb.status === 'SOCIAL_SKIPPED'
                  ? 'SOCIAL_SKIPPED'
                  : 'MISSING',
            websiteSourceMethod: 'API_DESCRIPTION',
            directoryGmails: inlineEmails.gmails,
            directoryWorkEmails: inlineEmails.workEmails,
          });
        } else {
          pageSkippedOld += 1;
          skippedOldCount += 1;
        }
      } else if (!knownDedupeKeys.has(listingUrl)) {
        needDetailItems.push({
          item,
          listingUrl,
          inlineGmails: inlineEmails.gmails,
          inlineWorkEmails: inlineEmails.workEmails,
        });
      } else {
        pageSkippedOld += 1;
        skippedOldCount += 1;
      }
    }

    if (needDetailItems.length > 0 && !params.signal?.aborted) {
      await runConcurrent(
        needDetailItems,
        async ({ item, listingUrl, inlineGmails, inlineWorkEmails }) => {
          if (params.signal?.aborted || isGlobalStopRequested()) return;
          while (params.isPaused?.() && !params.signal?.aborted) {
            await sleep(150);
          }
          const detail = await enrichFromTv247Detail(item.slug, {
            useChrome9222: false,
            useChromeFallback: Boolean(params.useChrome9222),
          });
          const rawWebsiteUrl = detail.rawWebsiteUrl;
          const normWeb = normalizeBusinessWebsiteUrl(rawWebsiteUrl);
          const mergedGmailsMap = new Map(inlineGmails.map((g) => [g.canonicalGmail, g]));
          for (const g of detail.directoryGmails) mergedGmailsMap.set(g.canonicalGmail, g);
          const mergedWork = Array.from(
            new Set([...inlineWorkEmails, ...detail.directoryWorkEmails])
          );

          resolved.push({
            slug: item.slug,
            tv247ListingUrl: listingUrl,
            companyName: stripDecorativeEmoji(item.name || item.slug),
            regionName: stripDecorativeEmoji(item.provinceName || 'Toàn quốc'),
            categoryName: stripDecorativeEmoji(item.categoryNames?.[0] || 'Tổng hợp'),
            address: item.address ? stripDecorativeEmoji(item.address) : null,
            phone: item.phone ? item.phone.trim() : null,
            rawWebsiteUrl,
            websiteUrl: normWeb.websiteUrl,
            cleanDomain: normWeb.cleanDomain,
            websiteStatus:
              normWeb.status === 'VALID'
                ? 'VALID'
                : normWeb.status === 'SOCIAL_SKIPPED'
                  ? 'SOCIAL_SKIPPED'
                  : 'MISSING',
            websiteSourceMethod: detail.websiteSourceMethod,
            directoryGmails: Array.from(mergedGmailsMap.values()),
            directoryWorkEmails: mergedWork,
          });
        },
        { concurrency: 2, minDelayMs: 10, maxDelayMs: 30 }
      );
    }

    // Persist discovered companies & direct emails in serialized batch chunks
    let pageCompaniesSaved = 0;
    if (resolved.length > 0 && !params.signal?.aborted) {
      await new Promise<void>((resolveDone) => {
        const onAbort = () => resolveDone();
        params.signal?.addEventListener('abort', onAbort, { once: true });
        ramWriteQueue.push(async () => {
          try {
            const sitesToInsert: ResolvedTv247Business[] = [];
            for (const biz of resolved) {
              const dedupeKey = biz.cleanDomain || biz.tv247ListingUrl;
              if (knownDedupeKeys.has(dedupeKey)) {
                pageSkippedOld += 1;
                skippedOldCount += 1;
                continue;
              }
              sitesToInsert.push(biz);
            }

            const newWebsitesForLane2: TurboDiscoveredWebsiteItem[] = [];
            const newDirectEmailsForLane3: TurboDiscoveredDirectEmail[] = [];

            for (let i = 0; i < sitesToInsert.length; i += 30) {
              const chunk = sitesToInsert.slice(i, i + 30);
              await prisma.$transaction(async (tx) => {
                for (const biz of chunk) {
                  const dedupeKey = biz.cleanDomain || biz.tv247ListingUrl;
                  const initialStatus =
                    biz.websiteStatus === 'VALID'
                      ? 'PENDING'
                      : biz.websiteStatus === 'SOCIAL_SKIPPED'
                        ? 'SOCIAL_SKIPPED'
                        : 'NO_WEBSITE';

                  let savedSite;
                  try {
                    savedSite = await tx.businessSite.create({
                      data: {
                        dedupeKey,
                        batchId: params.batchId,
                        companyName: biz.companyName,
                        regionName: biz.regionName,
                        categoryName: biz.categoryName,
                        address: biz.address,
                        phone: biz.phone,
                        tv247ListingUrl: biz.tv247ListingUrl,
                        rawWebsiteUrl: biz.rawWebsiteUrl,
                        websiteUrl: biz.websiteUrl,
                        cleanDomain: biz.cleanDomain,
                        directoryEmail:
                          biz.directoryGmails[0]?.email ?? biz.directoryWorkEmails[0] ?? null,
                        webCrawlStatus: initialStatus,
                        workEmailsNote:
                          biz.directoryWorkEmails.length > 0
                            ? biz.directoryWorkEmails.join(', ')
                            : null,
                      },
                    });
                    activeKnownIndex.registerSite({
                      id: savedSite.id,
                      dedupeKey,
                      cleanDomain: savedSite.cleanDomain,
                      listingUrl: savedSite.tv247ListingUrl,
                    });
                    companiesSaved += 1;
                    pageCompaniesSaved += 1;
                  } catch {
                    continue;
                  }

                  if (savedSite.webCrawlStatus === 'PENDING' && savedSite.websiteUrl) {
                    websitesQueued += 1;
                    newWebsitesForLane2.push({
                      id: savedSite.id,
                      batchId: savedSite.batchId,
                      companyName: savedSite.companyName,
                      regionName: savedSite.regionName,
                      categoryName: savedSite.categoryName,
                      phone: savedSite.phone,
                      address: savedSite.address,
                      websiteUrl: savedSite.websiteUrl,
                      cleanDomain: savedSite.cleanDomain,
                      workEmailsNote: savedSite.workEmailsNote,
                    });
                  }

                  const allTokens = [
                    ...biz.directoryGmails.map((g) => g.email),
                    ...biz.directoryWorkEmails,
                  ];
                  for (const rawEmail of allTokens) {
                    const norm = classifyAndNormalizeAnyEmail(rawEmail);
                    if (!norm.valid || knownCanonicalGmails.has(norm.canonicalKey)) continue;

                    const coherence = evaluateEntityEmailCoherence({
                      email: norm.email,
                      emailType: norm.emailType,
                      emailDomain: norm.emailDomain,
                      companyName: savedSite.companyName,
                      cleanCompanyDomain: savedSite.cleanDomain,
                      foundOnUrl: savedSite.tv247ListingUrl,
                      foundOrigin: 'TV247_DIRECT',
                    });
                    if (coherence.severity === 'HARD_MISMATCH') continue;

                    activeKnownIndex.registerEmail(norm.canonicalKey);
                    try {
                      const createdEmail = await tx.businessGmail.create({
                        data: {
                          canonicalGmail: norm.canonicalKey,
                          email: norm.email,
                          emailType: norm.emailType,
                          emailDomain: norm.emailDomain,
                          isCatchAll: false,
                          businessId: savedSite.id,
                          batchId: params.batchId,
                          companyName: savedSite.companyName,
                          regionName: savedSite.regionName,
                          categoryName: savedSite.categoryName,
                          phone: savedSite.phone,
                          address: savedSite.address,
                          websiteUrl: savedSite.websiteUrl,
                          foundOnUrl: savedSite.tv247ListingUrl,
                          foundOrigin: 'TV247_DIRECT',
                          verifyStatus: 'UNVERIFIED',
                        },
                      });
                      directGmailsSaved += 1;
                      newDirectEmailsForLane3.push({
                        id: createdEmail.id,
                        canonicalGmail: createdEmail.canonicalGmail,
                        email: createdEmail.email,
                        emailType: norm.emailType,
                        emailDomain: norm.emailDomain,
                      });
                    } catch {
                      // Skip concurrent duplicate
                    }
                  }
                }
              });
            }

            if (newWebsitesForLane2.length > 0) {
              params.onSitesDiscovered?.(newWebsitesForLane2);
            }
            if (newDirectEmailsForLane3.length > 0) {
              params.onDirectEmailsSaved?.(newDirectEmailsForLane3);
            }
          } finally {
            params.signal?.removeEventListener('abort', onAbort);
            resolveDone();
          }
        });
      });
    }

    pagesScanned += 1;
    if (items.length >= 10 && pageCompaniesSaved === 0) {
      consecutiveZeroNewPages += 1;
    } else if (pageCompaniesSaved > 0) {
      consecutiveZeroNewPages = 0;
    }
    params.onPageDone?.({
      page: pageNum,
      totalPages: effectiveTotalPages,
      companiesSaved,
      pageCompaniesSaved,
      pageSkippedOld,
    });
  };

  let consecutiveCooldownCycles = 0;
  let endedEarlyDueToUpstream502 = false;
  let endPage = startPage + maxPages - 1;
  let totalPagesDiscovered = false;

  for (let p = startPage; p <= endPage; p += 1) {
    if (params.signal?.aborted || isGlobalStopRequested()) break;
    while (params.isPaused?.() && !params.signal?.aborted) {
      await sleep(150);
    }

    const pageRes = await fetchSearchPageResilient(p);
    if (pageRes.data) {
      consecutiveCooldownCycles = 0;
      if (!totalPagesDiscovered) {
        effectiveTotalPages = Math.max(startPage, pageRes.data.totalPages || startPage);
        endPage = Math.min(effectiveTotalPages, startPage + maxPages - 1);
        totalPagesDiscovered = true;
      }
      await processApiPageData(p, pageRes.data);
      if (incrementalFastSkip && consecutiveZeroNewPages >= 2) {
        params.onLog?.(
          formatTimeLog(
            `[FAST-SKIP] TV247 ${provinceSlug || 'Toàn quốc'} / ${categorySlug || 'Tất cả'}: 2 trang liên tiếp không có DN mới -> Đã có đủ dữ liệu ở đợt trước -> Chuyển ngay sang danh mục mới.`
          )
        );
        break;
      }
      continue;
    }

    if (pageRes.upstreamOverloaded) {
      consecutiveCooldownCycles += 1;
      params.onLog?.(
        formatTimeLog(
          `[Tạm hoãn TV247] Máy chủ trangvang247.com đang trả mã HTTP ${pageRes.status} -> Tạm nghỉ Làn 1 trong ${Math.round(
            cooldownMs / 1000
          )} giây để chờ máy chủ đích hồi phục (Làn 2 vẫn tiếp tục cào Website doanh nghiệp bình thường)...`
        )
      );
      params.onUpstreamCooldown?.({
        cycle: consecutiveCooldownCycles,
        maxCycles: maxCooldownCycles,
        page: p,
        status: pageRes.status,
      });

      if (consecutiveCooldownCycles > maxCooldownCycles) {
        endedEarlyDueToUpstream502 = true;
        params.onLog?.(
          formatTimeLog(
            `[Tạm hoãn TV247] Máy chủ trangvang247.com vẫn lỗi sau ${maxCooldownCycles} chu kỳ hồi phục -> Kết thúc êm ái Làn 1 và giữ Làn 2 cào tiếp Website PENDING.`
          )
        );
        break;
      }

      const waitEnd = Date.now() + cooldownMs;
      while (Date.now() < waitEnd) {
        if (params.signal?.aborted || isGlobalStopRequested()) break;
        await sleep(Math.min(250, waitEnd - Date.now()));
      }
      if (params.signal?.aborted || isGlobalStopRequested()) break;

      const probe = await fetchTv247Resilient(`${TV247_ORIGIN}/`, {
        maxRetries: 0,
        headerTimeoutMs: 10000,
        bodyTimeoutMs: 5000,
        maxBytes: 64 * 1024,
        signal: params.signal,
      });
      if (probe.ok) {
        params.onLog?.(
          formatTimeLog(`[TV247 HỒI PHỤC] Máy chủ đã trả HTTP 200. Tiếp tục quét lại trang ${p}...`)
        );
      } else {
        params.onLog?.(
          formatTimeLog(
            `[Tạm hoãn TV247] Ping kiểm tra vẫn gặp HTTP ${probe.status || 502}, thử lại trang ${p} ở chu kỳ ${consecutiveCooldownCycles}/${maxCooldownCycles}.`
          )
        );
      }
      // Re-attempt exact failed page p (no skipped pages)
      p -= 1;
      continue;
    }

    // Non-502 failure or empty stop
    break;
  }

  ramWriteQueue.markProducerDone();
  await ramWriteQueue.waitIdle();

  await prisma.scrapeBatch.update({
    where: { id: params.batchId },
    data: {
      companiesFound: { increment: companiesSaved },
      websitesFound: { increment: websitesQueued },
      gmailsFound: { increment: directGmailsSaved },
    },
  }).catch(() => {});

  return {
    pagesScanned,
    totalPages: effectiveTotalPages,
    companiesSaved,
    websitesQueued,
    directGmailsSaved,
    skippedOldCount,
    endedEarlyDueToUpstream502,
  };
}
