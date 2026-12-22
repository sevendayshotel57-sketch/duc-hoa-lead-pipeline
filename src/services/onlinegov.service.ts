import * as cheerio from 'cheerio';
import { ensureSqliteWalMode, prisma } from '@/lib/prisma';
import {
  DynamicWorkerQueue,
  OnlineGovCookieJar,
  fetchOnlineGovResilient,
  formatTimeLog,
  getSharedOnlineGovCookieJar,
  isGlobalStopRequested,
  onlineGovOriginGate,
  runConcurrent,
  sleep,
  type Tv247PaceMode,
} from '@/lib/async-queue';
import { diagnosticLogger } from '@/lib/diagnostic-logger';
import {
  classifyAndNormalizeAnyEmail,
  extractEmailsFromHtml,
  stripDecorativeEmoji,
} from '@/lib/email-extractor';
import {
  evaluateEntityEmailCoherence,
  sanitizeOfficialCompanyWebsite,
} from '@/lib/entity-email-guard';
import {
  loadKnownEntityMemoryIndex,
  type KnownEntityMemoryIndex,
} from '@/lib/known-entity-index';
import type {
  DirectorySourceHealthItem,
  OnlineGovIndexPreviewResult,
  OnlineGovIndexRow,
  OnlineGovRadioSearch,
  PreviewBusinessItem,
  TaxonomyItemData,
} from '@/types/tv247';
import type {
  TurboDiscoveredDirectEmail,
  TurboDiscoveredWebsiteItem,
} from '@/services/trangvang247.service';

export const ONLINEGOV_ORIGIN = 'https://dichvucong.online.gov.vn';
export const OGOV_REGION_PREFIX = 'OGOV_REGION_';
export const OGOV_CAT_PREFIX = 'OGOV_CAT_';
export const APP_KEY_OGOV_LAST_PAGE = 'onlinegov_last_page';

export const ONLINEGOV_MST_PROVINCE_PREFIXES: Array<{ prefix: string; name: string }> = [
  { prefix: '03', name: 'TP. Hồ Chí Minh' },
  { prefix: '39', name: 'Tây Ninh' },
  { prefix: '11', name: 'Long An' },
  { prefix: '37', name: 'Bình Dương' },
  { prefix: '36', name: 'Đồng Nai' },
  { prefix: '01', name: 'Hà Nội' },
  { prefix: '35', name: 'Bà Rịa - Vũng Tàu' },
  { prefix: '04', name: 'Đà Nẵng' },
  { prefix: '02', name: 'Hải Phòng' },
  { prefix: '18', name: 'Cần Thơ' },
  { prefix: '23', name: 'Bắc Ninh' },
];

const OGOV_MST_PREFIX_MAP = new Map(
  ONLINEGOV_MST_PROVINCE_PREFIXES.map((m) => [m.prefix, m.name])
);

export function resolveRegionFromTaxCode(taxCode?: string | null): string {
  const digits = String(taxCode || '').replace(/\D/g, '');
  if (digits.length >= 10) {
    const p2 = digits.slice(0, 2);
    const matched = OGOV_MST_PREFIX_MAP.get(p2);
    if (matched) return matched;
  }
  return 'Toàn quốc (Bộ Công Thương)';
}

export async function getOnlineGovLastPage(): Promise<number> {
  const row = await prisma.appSetting
    .findUnique({ where: { key: APP_KEY_OGOV_LAST_PAGE } })
    .catch(() => null);
  const num = Number(row?.value || '0');
  return Number.isFinite(num) && num >= 1 ? Math.floor(num) : 0;
}

export async function saveOnlineGovLastPage(page: number): Promise<void> {
  const safePage = Math.max(1, Math.floor(page));
  await prisma.appSetting
    .upsert({
      where: { key: APP_KEY_OGOV_LAST_PAGE },
      update: { value: String(safePage) },
      create: { key: APP_KEY_OGOV_LAST_PAGE, value: String(safePage) },
    })
    .catch(() => {});
}

export const ONLINEGOV_PRIORITY_PROVINCES: Array<{ id: string; code: string; name: string }> = [
  { id: '79', code: '79', name: 'Hồ Chí Minh' },
  { id: '80', code: '80', name: 'Long An / Tây Ninh' },
  { id: '72', code: '72', name: 'Tây Ninh' },
  { id: '74', code: '74', name: 'Bình Dương' },
  { id: '75', code: '75', name: 'Đồng Nai' },
  { id: '01', code: '01', name: 'Hà Nội' },
  { id: '77', code: '77', name: 'Bà Rịa - Vũng Tàu' },
  { id: '48', code: '48', name: 'Đà Nẵng' },
  { id: '31', code: '31', name: 'Hải Phòng' },
  { id: '92', code: '92', name: 'Cần Thơ' },
  { id: '27', code: '27', name: 'Bắc Ninh' },
  { id: '24', code: '24', name: 'Bắc Giang / Bắc Ninh' },
  { id: '33', code: '33', name: 'Hưng Yên' },
  { id: '19', code: '19', name: 'Thái Nguyên' },
  { id: '38', code: '38', name: 'Thanh Hóa' },
  { id: '40', code: '40', name: 'Nghệ An' },
  { id: '56', code: '56', name: 'Khánh Hòa' },
  { id: '25', code: '25', name: 'Phú Thọ' },
  { id: '37', code: '37', name: 'Ninh Bình' },
  { id: '22', code: '22', name: 'Quảng Ninh' },
  { id: '46', code: '46', name: 'Huế' },
  { id: '68', code: '68', name: 'Lâm Đồng' },
  { id: '66', code: '66', name: 'Đăk Lăk' },
  { id: '52', code: '52', name: 'Gia Lai' },
  { id: '91', code: '91', name: 'An Giang' },
  { id: '82', code: '82', name: 'Đồng Tháp' },
  { id: '86', code: '86', name: 'Vĩnh Long' },
  { id: '96', code: '96', name: 'Cà Mau' },
  { id: '51', code: '51', name: 'Quảng Ngãi' },
  { id: '44', code: '44', name: 'Quảng Trị' },
  { id: '41', code: '41', name: 'Hà Tĩnh' },
  { id: '20', code: '20', name: 'Lạng Sơn' },
  { id: '15', code: '15', name: 'Lào Cai' },
  { id: '14', code: '14', name: 'Sơn La' },
  { id: '12', code: '12', name: 'Lai Châu' },
  { id: '11', code: '11', name: 'Điện Biên' },
  { id: '08', code: '08', name: 'Tuyên Quang' },
  { id: '04', code: '04', name: 'Cao Bằng' },
];

export const ONLINEGOV_DEFAULT_CATEGORIES: Array<{ code: string; name: string }> = [
  {
    code: 'website-banhang',
    name: 'Website TMĐT bán hàng đã thông báo (/website-banhang-{id})',
  },
  {
    code: 'website-ccdv',
    name: 'Website cung cấp dịch vụ / Sàn TMĐT (/website-ccdv-{id})',
  },
  {
    code: 'all-sct',
    name: 'Toàn bộ Website Sở Công Thương (/Home/AllWebSCT)',
  },
  {
    code: 'list-new',
    name: 'Website / Ứng dụng TMĐT mới duyệt (/WebDetails/ListNewAppMap/{id})',
  },
];

const OGOV_PROVINCE_PRIORITY_MAP = new Map(
  ONLINEGOV_PRIORITY_PROVINCES.map((p, idx) => [p.code, idx])
);

const OGOV_CATEGORY_PRIORITY_MAP = new Map(
  ONLINEGOV_DEFAULT_CATEGORIES.map((c, idx) => [c.code, idx])
);

export function sortOnlineGovRegionCodes(codes: string[]): string[] {
  return [...codes].sort((a, b) => {
    const bareA = a.replace(OGOV_REGION_PREFIX, '').trim().padStart(2, '0');
    const bareB = b.replace(OGOV_REGION_PREFIX, '').trim().padStart(2, '0');
    const rankA = OGOV_PROVINCE_PRIORITY_MAP.get(bareA) ?? 999;
    const rankB = OGOV_PROVINCE_PRIORITY_MAP.get(bareB) ?? 999;
    if (rankA !== rankB) return rankA - rankB;
    return bareA.localeCompare(bareB);
  });
}

export function sortOnlineGovCategoryCodes(codes: string[]): string[] {
  return [...codes].sort((a, b) => {
    const bareA = a.replace(OGOV_CAT_PREFIX, '').trim().toLowerCase();
    const bareB = b.replace(OGOV_CAT_PREFIX, '').trim().toLowerCase();
    const rankA = OGOV_CATEGORY_PRIORITY_MAP.get(bareA) ?? 999;
    const rankB = OGOV_CATEGORY_PRIORITY_MAP.get(bareB) ?? 999;
    if (rankA !== rankB) return rankA - rankB;
    return bareA.localeCompare(bareB);
  });
}

export interface OnlineGovParsedCard {
  listingUrl: string;
  slug: string;
  companyName: string;
  regionName: string;
  categoryName: string;
  address: string | null;
  phone: string | null;
  taxCode: string | null;
  rawWebsiteUrl: string | null;
  websiteUrl: string | null;
  cleanDomain: string | null;
  websiteStatus: 'VALID' | 'SOCIAL_SKIPPED' | 'MISSING';
  directGmails: Array<{ canonicalGmail: string; email: string }>;
  directWorkEmails: string[];
}

function cleanText(raw: string): string {
  return stripDecorativeEmoji(raw || '').replace(/\s+/g, ' ').trim();
}

function extractBestDomainFromText(rawDomainText: string): {
  rawWebsiteUrl: string | null;
  websiteUrl: string | null;
  cleanDomain: string | null;
  websiteStatus: 'VALID' | 'SOCIAL_SKIPPED' | 'MISSING';
} {
  const cleaned = cleanText(rawDomainText);
  if (!cleaned) {
    return {
      rawWebsiteUrl: null,
      websiteUrl: null,
      cleanDomain: null,
      websiteStatus: 'MISSING',
    };
  }

  const tokens = cleaned
    .split(/[\s,;|]+/)
    .map((t) => t.trim())
    .filter((t) => t.includes('.'));

  let sawSocialOrMarketplace = false;
  let firstRaw: string | null = null;

  for (const tok of tokens) {
    const withProto = /^https?:\/\//i.test(tok) ? tok : `https://${tok}`;
    if (!firstRaw) firstRaw = tok;
    const san = sanitizeOfficialCompanyWebsite(withProto);
    if (san.websiteUrl && san.cleanDomain) {
      return {
        rawWebsiteUrl: tok,
        websiteUrl: san.websiteUrl,
        cleanDomain: san.cleanDomain,
        websiteStatus: 'VALID',
      };
    }
    sawSocialOrMarketplace = true;
  }

  return {
    rawWebsiteUrl: firstRaw,
    websiteUrl: null,
    cleanDomain: null,
    websiteStatus: sawSocialOrMarketplace ? 'SOCIAL_SKIPPED' : 'MISSING',
  };
}

function filterValidOgovEmails(
  rawEmails: string[],
  companyName: string,
  cleanDomain: string | null,
  foundOnUrl: string
): {
  gmails: Array<{ canonicalGmail: string; email: string }>;
  workEmails: string[];
} {
  const gmMap = new Map<string, { canonicalGmail: string; email: string }>();
  const workSet = new Set<string>();

  for (const raw of rawEmails) {
    const cls = classifyAndNormalizeAnyEmail(raw);
    if (!cls.valid || !cls.email) continue;
    const guard = evaluateEntityEmailCoherence({
      email: cls.email,
      emailType: cls.emailType,
      emailDomain: cls.emailDomain,
      companyName,
      cleanCompanyDomain: cleanDomain,
      foundOnUrl,
      foundOrigin: 'ONLINEGOV_DIRECT',
    });
    if (!guard.valid || guard.auditBucket === 'CONFIRMED_JUNK') continue;
    if (cls.emailType === 'GMAIL') {
      gmMap.set(cls.canonicalKey, { canonicalGmail: cls.canonicalKey, email: cls.email });
    } else {
      workSet.add(cls.email);
    }
  }

  return {
    gmails: Array.from(gmMap.values()),
    workEmails: Array.from(workSet),
  };
}

export function resolveOnlineGovProvince(rawCode?: string): {
  id: string;
  code: string;
  name: string;
} {
  const bare = (rawCode || '')
    .replace(OGOV_REGION_PREFIX, '')
    .trim()
    .toLowerCase();
  if (!bare) return ONLINEGOV_PRIORITY_PROVINCES[0];

  const found = ONLINEGOV_PRIORITY_PROVINCES.find(
    (p) =>
      p.id === bare ||
      p.code === bare ||
      p.id === bare.padStart(2, '0') ||
      p.name.toLowerCase() === bare
  );
  if (found) return found;

  if (/^\d{1,2}$/.test(bare)) {
    const padded = bare.padStart(2, '0');
    return { id: padded, code: padded, name: `Tỉnh mã ${padded}` };
  }

  return ONLINEGOV_PRIORITY_PROVINCES[0];
}

export function resolveOnlineGovCategory(rawCode?: string): {
  code: string;
  name: string;
} {
  const bare = (rawCode || '').replace(OGOV_CAT_PREFIX, '').trim().toLowerCase();
  const found = ONLINEGOV_DEFAULT_CATEGORIES.find((c) => c.code === bare);
  return found || ONLINEGOV_DEFAULT_CATEGORIES[0];
}

export function buildOnlineGovRequestSpec(params: {
  provinceSlug?: string;
  categorySlug?: string;
  directUrl?: string;
  page: number;
}): {
  entryUrl: string;
  pageUrl: string;
  method: 'GET' | 'POST';
  body?: string;
  referer?: string;
  regionLabel: string;
  categoryLabel: string;
  tinhId: string;
  catCode: string;
} {
  const page = Math.max(1, params.page);

  if (params.directUrl?.trim()) {
    const parsed = parseOnlineGovUrl(params.directUrl);
    if (parsed.kind === 'LIST' && parsed.listUrl) {
      const catCode = parsed.catCode || 'website-banhang';
      const tinhId = parsed.tinhId || '79';
      const prov = resolveOnlineGovProvince(tinhId);
      const cat = resolveOnlineGovCategory(catCode);
      if (page === 1) {
        return {
          entryUrl: parsed.listUrl,
          pageUrl: parsed.listUrl,
          method: 'GET',
          regionLabel: prov.name,
          categoryLabel: cat.name,
          tinhId,
          catCode,
        };
      }
      return buildAjaxPageSpec(parsed.listUrl, catCode, tinhId, page, prov.name, cat.name);
    }
  }

  const prov = resolveOnlineGovProvince(params.provinceSlug);
  const cat = resolveOnlineGovCategory(params.categorySlug);

  let entryUrl = `${ONLINEGOV_ORIGIN}/website-banhang-${prov.id}`;
  if (cat.code === 'website-ccdv') {
    entryUrl = `${ONLINEGOV_ORIGIN}/website-ccdv-${prov.id}`;
  } else if (cat.code === 'list-new') {
    entryUrl = `${ONLINEGOV_ORIGIN}/WebDetails/ListNewAppMap/${prov.id}`;
  } else if (cat.code === 'all-sct') {
    entryUrl = `${ONLINEGOV_ORIGIN}/Home/AllWebSCT?type=1&tinhId=${prov.id}`;
  }

  if (page === 1) {
    return {
      entryUrl,
      pageUrl: entryUrl,
      method: 'GET',
      regionLabel: prov.name,
      categoryLabel: cat.name,
      tinhId: prov.id,
      catCode: cat.code,
    };
  }

  return buildAjaxPageSpec(entryUrl, cat.code, prov.id, page, prov.name, cat.name);
}

function buildAjaxPageSpec(
  entryUrl: string,
  catCode: string,
  tinhId: string,
  page: number,
  regionLabel: string,
  categoryLabel: string
) {
  let pageUrl = `${ONLINEGOV_ORIGIN}/WebDetails/SearchListWebsiteNotifyMapLoadPage`;
  let body = `indexPage=${page}`;

  if (catCode === 'website-ccdv') {
    pageUrl = `${ONLINEGOV_ORIGIN}/WebDetails/SearchListWebsiteMapLoadPage`;
    body = `indexPage=${page}`;
  } else if (catCode === 'list-new') {
    pageUrl = `${ONLINEGOV_ORIGIN}/WebDetails/SearchDataListNewAppMapLoadPage`;
    body = `indexPage=${page}`;
  } else if (catCode === 'all-sct') {
    pageUrl = `${ONLINEGOV_ORIGIN}/Home/AllWebLoadPageSCT`;
    body = `indexPage=${page}&type=1&tinhId=${encodeURIComponent(tinhId)}`;
  }

  return {
    entryUrl,
    pageUrl,
    method: 'POST' as const,
    body,
    referer: entryUrl,
    regionLabel,
    categoryLabel,
    tinhId,
    catCode,
  };
}

export function parseOnlineGovUrl(rawUrl: string): {
  kind: 'LIST' | 'DETAIL' | 'INVALID';
  listUrl?: string;
  detailUrl?: string;
  tinhId?: string;
  catCode?: string;
} {
  const trimmed = rawUrl.trim();
  if (!trimmed) return { kind: 'INVALID' };
  const withProto = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `${ONLINEGOV_ORIGIN}/${trimmed.replace(/^\/+/, '')}`;

  let u: URL;
  try {
    u = new URL(withProto);
  } catch {
    return { kind: 'INVALID' };
  }

  const host = u.hostname.toLowerCase();
  if (!host.endsWith('online.gov.vn')) {
    return { kind: 'INVALID' };
  }

  const p = u.pathname;
  if (/DetailWebsite|AppDetails|WebDetails\/Home/i.test(p)) {
    return { kind: 'DETAIL', detailUrl: u.toString() };
  }

  const mBh = p.match(/\/website-banhang-(\d+)/i);
  if (mBh) return { kind: 'LIST', listUrl: u.toString(), tinhId: mBh[1], catCode: 'website-banhang' };

  const mCcdv = p.match(/\/website-ccdv-(\d+)/i);
  if (mCcdv) return { kind: 'LIST', listUrl: u.toString(), tinhId: mCcdv[1], catCode: 'website-ccdv' };

  const mApp = p.match(/\/ListNewAppMap\/(\d+)/i);
  if (mApp) return { kind: 'LIST', listUrl: u.toString(), tinhId: mApp[1], catCode: 'list-new' };

  const mSct = p.match(/\/sct-(\d+)/i);
  if (mSct) {
    return {
      kind: 'LIST',
      listUrl: `${ONLINEGOV_ORIGIN}/website-banhang-${mSct[1]}`,
      tinhId: mSct[1],
      catCode: 'website-banhang',
    };
  }

  if (/AllWebSCT/i.test(p)) {
    return {
      kind: 'LIST',
      listUrl: u.toString(),
      tinhId: u.searchParams.get('tinhId') || '79',
      catCode: 'all-sct',
    };
  }

  if (/searchProfile\/IndexTimKiem/i.test(p)) {
    return {
      kind: 'LIST',
      listUrl: u.toString(),
      tinhId: '00',
      catCode: 'index-tim-kiem',
    };
  }

  return { kind: 'LIST', listUrl: u.toString(), tinhId: '79', catCode: 'website-banhang' };
}

/**
 * Exact parser matching verified HTML structure of dichvucong.online.gov.vn:
 * - Card wrapper: .WebApp
 * - Domain link text: h3.web-can-trai a
 * - Company name: p.domain-web a
 * - Address: a.icon-map-content
 * - Detail URL: onclick="EditAction('/WebDetails/DetailWebsite?id=...')"
 * - Pagination: ul.pager [onclick*="GetWebsitePage(N)"]
 */
export function parseOnlineGovCardsHtml(
  html: string,
  pageUrl: string,
  fallbackRegion = 'Hồ Chí Minh',
  fallbackCategory = 'Website TMĐT bán hàng'
): {
  items: OnlineGovParsedCard[];
  maxPage: number;
  hasNextPage: boolean;
  totalEstimate: number | null;
} {
  const $ = cheerio.load(html || '');
  $('footer, .footer, #footer, script, style, noscript').remove();

  const items: OnlineGovParsedCard[] = [];
  const seenKeys = new Set<string>();

  $('.WebApp').each((_, cardEl) => {
    const card = $(cardEl);

    const domainText =
      cleanText(card.find('h3.web-can-trai a').first().text()) ||
      cleanText(card.find('h3 a').first().text()) ||
      cleanText(card.find('h3').first().text());

    const companyName =
      cleanText(card.find('p.domain-web a').first().text()) ||
      cleanText(card.find('p.domain-web').first().text()) ||
      domainText;

    const addressRaw =
      cleanText(card.find('a.icon-map-content').first().text()) ||
      cleanText(card.find('.addressv2').first().text());
    const address = addressRaw || null;

    let detailRel = '';
    card.find('[onclick]').each((__, node) => {
      if (detailRel) return;
      const oc = $(node).attr('onclick') || '';
      const m = oc.match(/(?:EditAction|CreateAction)\(\s*['"]([^'"]+)['"]\s*\)/i);
      if (m?.[1]) {
        detailRel = m[1].trim();
      }
    });

    const listingUrl = detailRel
      ? new URL(detailRel, ONLINEGOV_ORIGIN).toString()
      : pageUrl;

    const domainInfo = extractBestDomainFromText(domainText);
    if (!companyName && !domainInfo.rawWebsiteUrl) return;

    const cardKey = `${domainInfo.cleanDomain || ''}|${listingUrl}|${companyName.toLowerCase()}`;
    if (seenKeys.has(cardKey)) return;
    seenKeys.add(cardKey);

    const cardHtml = card.html() || '';
    const extractedEmails = extractEmailsFromHtml(cardHtml).allEmails.map((e) => e.email);
    const safeEmails = filterValidOgovEmails(
      extractedEmails,
      companyName || domainText,
      domainInfo.cleanDomain,
      listingUrl
    );

    const idMatch = listingUrl.match(/[?&]id=(\d+)/i);
    const slug = idMatch
      ? `ogov-${idMatch[1]}`
      : `ogov-${(domainInfo.cleanDomain || companyName).toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48)}`;

    items.push({
      listingUrl,
      slug,
      companyName: companyName || domainInfo.cleanDomain || 'Doanh nghiệp TMĐT',
      regionName: fallbackRegion,
      categoryName: fallbackCategory,
      address,
      phone: null,
      taxCode: null,
      rawWebsiteUrl: domainInfo.rawWebsiteUrl,
      websiteUrl: domainInfo.websiteUrl,
      cleanDomain: domainInfo.cleanDomain,
      websiteStatus: domainInfo.websiteStatus,
      directGmails: safeEmails.gmails,
      directWorkEmails: safeEmails.workEmails,
    });
  });

  let maxPage = 1;
  $('ul.pager [onclick*="GetWebsitePage("], .pagination [onclick*="GetWebsitePage("]').each(
    (_, node) => {
      const oc = $(node).attr('onclick') || '';
      const m = oc.match(/GetWebsitePage\(\s*(\d+)\s*\)/i);
      if (m) {
        const num = Number(m[1]);
        if (Number.isFinite(num) && num > maxPage) maxPage = num;
      }
    }
  );

  let currentPage = 1;
  const selectedTxt = cleanText($('ul.pager li.selected a, ul.pager li.selected').first().text());
  if (/^\d+$/.test(selectedTxt)) {
    currentPage = Number(selectedTxt);
  }

  let totalEstimate: number | null = null;
  const countTxt = cleanText($('span.count').first().text()).replace(/[.,\s]/g, '');
  if (/^\d+$/.test(countTxt)) {
    totalEstimate = Number(countTxt);
  } else if (maxPage > 1) {
    totalEstimate = maxPage * 10;
  }

  return {
    items,
    maxPage,
    hasNextPage: currentPage < maxPage,
    totalEstimate,
  };
}

export function parseOnlineGovDetailHtml(
  html: string,
  detailUrl: string,
  fallbackCompany = ''
): {
  companyName: string | null;
  phone: string | null;
  taxCode: string | null;
  address: string | null;
  directGmails: Array<{ canonicalGmail: string; email: string }>;
  directWorkEmails: string[];
} {
  const $ = cheerio.load(html || '');
  $('script, style, noscript, footer').remove();
  const bodyText = cleanText($('body').text());

  const phoneMatch = bodyText.match(
    /Điện thoại\s*:?\s*((?:\+84|0)[\d.\-\s]{7,15}|1[89]00[\d.\-\s]{4,8})/i
  );
  const taxMatch = bodyText.match(/MST\/ĐKKD\/QĐTL\s*:?\s*([0-9A-Za-z-]{8,20})/i);
  const addrMatch = bodyText.match(
    /Trụ sở Doanh nghiệp\s*:?\s*([^]+?)(?=Tỉnh\/Thành phố|Quốc gia|Điện thoại|Website|$)/i
  );
  const nameMatch = bodyText.match(
    /Tên Doanh nghiệp\s*:?\s*([^]+?)(?=MST\/ĐKKD|Trụ sở|Tỉnh\/Thành phố|Điện thoại|$)/i
  );

  const companyName = nameMatch?.[1] ? cleanText(nameMatch[1]) : fallbackCompany || null;
  const extractedEmails = extractEmailsFromHtml(html || '').allEmails.map((e) => e.email);
  const safeEmails = filterValidOgovEmails(
    extractedEmails,
    companyName || '',
    null,
    detailUrl
  );

  return {
    companyName,
    phone: phoneMatch?.[1] ? cleanText(phoneMatch[1]) : null,
    taxCode: taxMatch?.[1] ? cleanText(taxMatch[1]) : null,
    address: addrMatch?.[1] ? cleanText(addrMatch[1]) : null,
    directGmails: safeEmails.gmails,
    directWorkEmails: safeEmails.workEmails,
  };
}

async function ensureOnlineGovTaxonomySeeded(): Promise<void> {
  const existing = await prisma.taxonomyItem.count({
    where: { code: { startsWith: OGOV_REGION_PREFIX } },
  });
  if (existing >= 10) return;

  for (const prov of ONLINEGOV_PRIORITY_PROVINCES) {
    const code = `${OGOV_REGION_PREFIX}${prov.code}`;
    await prisma.taxonomyItem.upsert({
      where: { type_code: { type: 'REGION', code } },
      update: { name: prov.name, url: `${ONLINEGOV_ORIGIN}/website-banhang-${prov.id}` },
      create: {
        type: 'REGION',
        code,
        name: prov.name,
        url: `${ONLINEGOV_ORIGIN}/website-banhang-${prov.id}`,
      },
    });
  }

  for (const cat of ONLINEGOV_DEFAULT_CATEGORIES) {
    const code = `${OGOV_CAT_PREFIX}${cat.code}`;
    await prisma.taxonomyItem.upsert({
      where: { type_code: { type: 'CATEGORY', code } },
      update: { name: cat.name, url: ONLINEGOV_ORIGIN },
      create: {
        type: 'CATEGORY',
        code,
        name: cat.name,
        url: ONLINEGOV_ORIGIN,
      },
    });
  }
}

export async function getOnlineGovTaxonomyGrouped(): Promise<{
  regions: TaxonomyItemData[];
  categories: TaxonomyItemData[];
}> {
  await ensureOnlineGovTaxonomySeeded();
  const [regions, categories] = await Promise.all([
    prisma.taxonomyItem.findMany({
      where: { type: 'REGION', code: { startsWith: OGOV_REGION_PREFIX } },
      orderBy: { name: 'asc' },
    }),
    prisma.taxonomyItem.findMany({
      where: { type: 'CATEGORY', code: { startsWith: OGOV_CAT_PREFIX } },
      orderBy: { code: 'asc' },
    }),
  ]);

  const priorityRank = new Map(ONLINEGOV_PRIORITY_PROVINCES.map((p, idx) => [`${OGOV_REGION_PREFIX}${p.code}`, idx]));
  const sortedRegions = [...regions].sort(
    (a, b) => (priorityRank.get(a.code) ?? 999) - (priorityRank.get(b.code) ?? 999)
  );
  const catPriorityRank = new Map(
    ONLINEGOV_DEFAULT_CATEGORIES.map((c, idx) => [`${OGOV_CAT_PREFIX}${c.code}`, idx])
  );
  const sortedCategories = [...categories].sort(
    (a, b) => (catPriorityRank.get(a.code) ?? 999) - (catPriorityRank.get(b.code) ?? 999)
  );

  return {
    regions: sortedRegions.map((r) => ({
      id: r.id,
      type: 'REGION',
      code: r.code,
      name: r.name,
      url: r.url,
    })),
    categories: sortedCategories.map((c) => ({
      id: c.id,
      type: 'CATEGORY',
      code: c.code,
      name: c.name,
      url: c.url,
    })),
  };
}

export async function syncOnlineGovTaxonomy(): Promise<{
  regions: TaxonomyItemData[];
  categories: TaxonomyItemData[];
  syncedFromLive: boolean;
}> {
  const jar = new OnlineGovCookieJar();
  let syncedFromLive = false;

  const res = await fetchOnlineGovResilient(`${ONLINEGOV_ORIGIN}/`, {
    cookieJar: jar,
    timeoutMs: 14000,
    maxRetries: 1,
  });

  if (res.ok && res.body.length > 5000) {
    const $ = cheerio.load(res.body);
    const seen = new Set<string>();
    const liveProvs: Array<{ id: string; name: string }> = [];

    $('a[href^="/sct-"]').each((_, a) => {
      const href = $(a).attr('href') || '';
      const m = href.match(/^\/sct-(\d+)$/);
      const name = cleanText($(a).text());
      if (m && name && !seen.has(m[1])) {
        seen.add(m[1]);
        liveProvs.push({ id: m[1].padStart(2, '0'), name });
      }
    });

    if (liveProvs.length >= 20) {
      syncedFromLive = true;
      for (const p of liveProvs) {
        const code = `${OGOV_REGION_PREFIX}${p.id}`;
        await prisma.taxonomyItem.upsert({
          where: { type_code: { type: 'REGION', code } },
          update: { name: p.name, url: `${ONLINEGOV_ORIGIN}/website-banhang-${p.id}` },
          create: {
            type: 'REGION',
            code,
            name: p.name,
            url: `${ONLINEGOV_ORIGIN}/website-banhang-${p.id}`,
          },
        });
      }
    }
  }

  await ensureOnlineGovTaxonomySeeded();
  const grouped = await getOnlineGovTaxonomyGrouped();
  return { ...grouped, syncedFromLive };
}

export async function checkOnlineGovHealth(): Promise<DirectorySourceHealthItem> {
  const startedAt = Date.now();
  const jar = new OnlineGovCookieJar();
  try {
    const res = await fetchOnlineGovResilient(`${ONLINEGOV_ORIGIN}/website-banhang-79`, {
      cookieJar: jar,
      timeoutMs: 10000,
      maxRetries: 0,
    });
    const latencyMs = Date.now() - startedAt;

    if (res.ok && res.body.length > 3000) {
      return {
        source: 'ONLINEGOV',
        status: latencyMs > 4500 ? 'SLOW' : 'ONLINE',
        statusCode: res.status,
        latencyMs,
        recommendation:
          latencyMs > 4500
            ? 'Cổng Bộ Công Thương phản hồi chậm; nên bật chế độ An Toàn Đa Máy.'
            : 'Cổng dichvucong.online.gov.vn hoạt động ổn định, sẵn sàng lấy Website TMĐT.',
      };
    }

    return {
      source: 'ONLINEGOV',
      status: res.status >= 500 ? 'UPSTREAM_502' : 'OFFLINE',
      statusCode: res.status,
      latencyMs,
      recommendation:
        res.status === 0
          ? `Không kết nối được dichvucong.online.gov.vn (${res.error || 'NET_ERR'}).`
          : `Cổng Bộ Công Thương trả HTTP ${res.status}.`,
    };
  } catch (err) {
    return {
      source: 'ONLINEGOV',
      status: 'OFFLINE',
      statusCode: 0,
      latencyMs: Date.now() - startedAt,
      recommendation: `Lỗi kết nối Bộ Công Thương: ${err instanceof Error ? err.message : 'NET_ERR'}.`,
    };
  }
}

export async function previewOnlineGov(params: {
  provinceSlug?: string;
  categorySlug?: string;
  directUrl?: string;
  fetchDetailPhone?: boolean;
}): Promise<{
  totalEstimate: number | null;
  pageUrl: string;
  items: PreviewBusinessItem[];
}> {
  const jar = getSharedOnlineGovCookieJar();
  const spec = buildOnlineGovRequestSpec({
    provinceSlug: params.provinceSlug,
    categorySlug: params.categorySlug,
    directUrl: params.directUrl,
    page: 1,
  });

  const res = await fetchOnlineGovResilient(spec.entryUrl, {
    cookieJar: jar,
    timeoutMs: 18000,
    maxRetries: 1,
  });

  if (!res.ok) {
    throw new Error(
      `Không kết nối được dichvucong.online.gov.vn (HTTP ${res.status}${res.error ? ` - ${res.error}` : ''}).`
    );
  }

  const parsed = parseOnlineGovCardsHtml(
    res.body,
    spec.entryUrl,
    spec.regionLabel,
    spec.categoryLabel
  );

  if (parsed.items.length === 0) {
    diagnosticLogger.log({
      level: 'WARN',
      lane: 'LANE1_DIR',
      source: 'ONLINEGOV',
      code: 'ZERO_COMPANIES_ON_PAGE',
      message: `Trang Bộ Công Thương trả HTTP 200 nhưng không bóc được doanh nghiệp (${res.body.length} bytes).`,
      url: spec.entryUrl,
      httpStatus: res.status,
    });
  }

  if (params.fetchDetailPhone) {
    const sample = parsed.items.slice(0, 5);
    await runConcurrent(
      sample,
      async (card) => {
        if (!card.listingUrl.includes('DetailWebsite')) return;
        const detRes = await fetchOnlineGovResilient(card.listingUrl, {
          cookieJar: jar,
          referer: spec.entryUrl,
          timeoutMs: 10000,
          maxRetries: 0,
        });
        if (!detRes.ok) return;
        const det = parseOnlineGovDetailHtml(detRes.body, card.listingUrl, card.companyName);
        if (det.phone) card.phone = det.phone;
        if (det.taxCode) card.taxCode = det.taxCode;
        if (!card.address && det.address) card.address = det.address;
        const gmMap = new Map(card.directGmails.map((g) => [g.canonicalGmail, g]));
        for (const g of det.directGmails) gmMap.set(g.canonicalGmail, g);
        card.directGmails = Array.from(gmMap.values());
        card.directWorkEmails = Array.from(
          new Set([...card.directWorkEmails, ...det.directWorkEmails])
        );
      },
      { concurrency: 2, minDelayMs: 100, maxDelayMs: 250 }
    );
  }

  return {
    totalEstimate: parsed.totalEstimate ?? parsed.items.length,
    pageUrl: spec.entryUrl,
    items: parsed.items.map((c) => ({
      slug: c.slug,
      sourceDirectory: 'ONLINEGOV',
      tv247ListingUrl: c.listingUrl,
      companyName: c.companyName,
      regionName: c.regionName,
      categoryName: c.categoryName,
      address: c.address,
      phone: c.phone,
      rawWebsiteUrl: c.rawWebsiteUrl,
      websiteUrl: c.websiteUrl,
      cleanDomain: c.cleanDomain,
      websiteStatus: c.websiteStatus,
      websiteSourceMethod: 'ONLINEGOV_LIST',
      directoryGmails: c.directGmails,
      directoryWorkEmails: c.directWorkEmails,
    })),
  };
}

export function parseOnlineGovIndexTimKiemHtml(
  html: string,
  pageUrl: string,
  currentPage = 1
): {
  totalWebsites: number;
  maxPage: number;
  rows: OnlineGovIndexRow[];
} {
  const $ = cheerio.load(html || '');

  // Extract total count from "Danh sách website Số lượng: 54795"
  let totalWebsites = 0;
  const fullText = cleanText($('body').text());
  const totalMatch = fullText.match(/Danh\s+sách\s+website[\s\S]{0,60}?Số\s+lượng\s*:?\s*([\d.,]+)/i);
  if (totalMatch?.[1]) {
    const parsedTotal = Number(totalMatch[1].replace(/[.,]/g, ''));
    if (Number.isFinite(parsedTotal) && parsedTotal > 0) {
      totalWebsites = parsedTotal;
    }
  }

  // Strictly select the Website table (ignore App table whose header is "Tên Ứng dụng")
  let webScope = $('#BoxWeb');
  let targetTable = webScope.find('table').first();
  if (targetTable.length === 0) {
    $('table').each((_, tbl) => {
      if (targetTable.length > 0) return;
      const headText = cleanText($(tbl).find('tr').first().text()).toLowerCase();
      if (headText.includes('địa chỉ miền') && !headText.includes('tên ứng dụng')) {
        targetTable = $(tbl);
        webScope = $(tbl).parent();
      }
    });
  }

  const rows: OnlineGovIndexRow[] = [];
  if (targetTable.length > 0) {
    targetTable.find('tr').each((_, tr) => {
      const tds = $(tr).find('td');
      if (tds.length < 5) return;

      const sttRaw = cleanText(tds.eq(0).text()).replace(/\D/g, '');
      const rawDomain = cleanText(tds.eq(1).text());
      const companyName = cleanText(tds.eq(2).text());
      const taxCodeRaw = cleanText(tds.eq(3).text());
      const websiteType = cleanText(tds.eq(4).text()) || 'TMĐT bán hàng';
      const detailHref = tds.eq(5).find('a[href]').first().attr('href') || '';
      const detailUrl = detailHref
        ? new URL(detailHref, ONLINEGOV_ORIGIN).toString()
        : pageUrl;

      if (!rawDomain && !companyName) return;

      const domInfo = extractBestDomainFromText(rawDomain);
      const taxCode = taxCodeRaw || null;
      const regionName = resolveRegionFromTaxCode(taxCode);

      rows.push({
        stt: sttRaw ? Number(sttRaw) : (currentPage - 1) * 10 + rows.length + 1,
        rawDomain,
        websiteUrl: domInfo.websiteUrl,
        cleanDomain: domInfo.cleanDomain,
        websiteStatus: domInfo.websiteStatus,
        companyName: companyName || domInfo.cleanDomain || rawDomain,
        taxCode,
        websiteType,
        detailUrl,
        regionName,
      });
    });
  }

  let maxPage = currentPage;
  const pagerNodes = webScope.find('a[onclick*="GetSearchResultWeb"]');
  const nodesToCheck = pagerNodes.length > 0 ? pagerNodes : $('a[onclick*="GetSearchResultWeb"]');
  nodesToCheck.each((_, a) => {
    const oc = $(a).attr('onclick') || '';
    const m = oc.match(/GetSearchResultWeb\(\s*['"]?(\d+)['"]?\s*\)/i);
    if (m?.[1]) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > maxPage) maxPage = n;
    }
  });

  if (totalWebsites === 0 && maxPage > 1) {
    totalWebsites = maxPage * 10;
  }

  return { totalWebsites, maxPage, rows };
}

export async function previewOnlineGovIndexTimKiem(params: {
  keySearch?: string;
  btnRadioSearch?: OnlineGovRadioSearch;
  page?: number;
} = {}): Promise<OnlineGovIndexPreviewResult> {
  const jar = getSharedOnlineGovCookieJar();
  const keySearch = String(params.keySearch ?? '').trim();
  const btnRadioSearch: OnlineGovRadioSearch = params.btnRadioSearch || 'opt-domain-web-name-app';
  const page = Math.max(1, Math.floor(params.page || 1));

  const initUrl = `${ONLINEGOV_ORIGIN}/searchProfile/IndexTimKiem?KeySearch=${encodeURIComponent(keySearch)}&btnRadioSearch=${encodeURIComponent(btnRadioSearch)}`;
  const initRes = await fetchOnlineGovResilient(initUrl, {
    cookieJar: jar,
    timeoutMs: 18000,
    maxRetries: 1,
  });

  if (!initRes.ok) {
    throw new Error(
      `Không kết nối được kho 54.795 Website Bộ Công Thương (HTTP ${initRes.status}${initRes.error ? ` - ${initRes.error}` : ''}).`
    );
  }

  const initParsed = parseOnlineGovIndexTimKiemHtml(initRes.body, initUrl, 1);
  let finalParsed = initParsed;
  let finalUrl = initUrl;

  if (page > 1) {
    const postUrl = `${ONLINEGOV_ORIGIN}/SearchProfile/PanigationSearchWeb`;
    const body = `KeySearch=${encodeURIComponent(keySearch)}&page=${page}&btnRadioSearch=${encodeURIComponent(btnRadioSearch)}`;
    const postRes = await fetchOnlineGovResilient(postUrl, {
      method: 'POST',
      body,
      referer: initUrl,
      cookieJar: jar,
      timeoutMs: 15000,
      maxRetries: 1,
    });
    if (!postRes.ok) {
      throw new Error(
        `Không tải được trang ${page} của IndexTimKiem (HTTP ${postRes.status}${postRes.error ? ` - ${postRes.error}` : ''}).`
      );
    }
    const p2 = parseOnlineGovIndexTimKiemHtml(postRes.body, postUrl, page);
    finalParsed = {
      totalWebsites: p2.totalWebsites || initParsed.totalWebsites,
      maxPage: Math.max(p2.maxPage, initParsed.maxPage),
      rows: p2.rows,
    };
    finalUrl = postUrl;
  }

  const lastSavedPage = await getOnlineGovLastPage();
  return {
    totalWebsites: finalParsed.totalWebsites,
    maxPage: finalParsed.maxPage,
    page,
    pageUrl: finalUrl,
    lastSavedPage,
    rows: finalParsed.rows,
  };
}

export async function streamHarvestOnlineGovIndexTimKiemForTurbo(params: {
  batchId: string;
  keySearch?: string;
  btnRadioSearch?: OnlineGovRadioSearch;
  startPage?: number;
  endPage?: number;
  incrementalFastSkip?: boolean;
  knownIndex?: KnownEntityMemoryIndex;
  tv247PaceMode?: Tv247PaceMode;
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
}): Promise<{
  pagesScanned: number;
  companiesSaved: number;
  websitesQueued: number;
  skippedPlatformCount: number;
  skippedOldCount: number;
  lastPageCompleted: number;
}> {
  await ensureSqliteWalMode();
  onlineGovOriginGate.setMode(params.tv247PaceMode ?? 'SINGLE_MACHINE');

  const incrementalFastSkip = params.incrementalFastSkip !== false;
  const activeKnownIndex = params.knownIndex ?? (await loadKnownEntityMemoryIndex());

  const jar = getSharedOnlineGovCookieJar();
  const keySearch = String(params.keySearch ?? '').trim();
  const btnRadioSearch: OnlineGovRadioSearch = params.btnRadioSearch || 'opt-domain-web-name-app';
  const startPage = Math.max(1, Math.floor(params.startPage || 1));
  const requestedEndPage = Math.max(startPage, Math.floor(params.endPage || startPage + 9));

  let pagesScanned = 0;
  let companiesSaved = 0;
  let websitesQueued = 0;
  let skippedPlatformCount = 0;
  let skippedOldCount = 0;
  let consecutiveZeroNewPages = 0;
  let lastPageCompleted = startPage - 1;

  const siteIdByDedupeKey = activeKnownIndex.siteIdByDedupeKey;
  const ramWriteQueue = new DynamicWorkerQueue<() => Promise<void>>(
    async (task) => {
      await task();
    },
    { concurrency: 1, signal: params.signal }
  );

  const initUrl = `${ONLINEGOV_ORIGIN}/searchProfile/IndexTimKiem?KeySearch=${encodeURIComponent(keySearch)}&btnRadioSearch=${encodeURIComponent(btnRadioSearch)}`;
  const initRes = await fetchOnlineGovResilient(initUrl, {
    cookieJar: jar,
    timeoutMs: 18000,
    maxRetries: 1,
    signal: params.signal,
    onRetryLog: params.onLog,
  });

  if (!initRes.ok) {
    params.onLog?.(
      formatTimeLog(
        `[ONLINEGOV INDEXTIMKIEM HTTP ${initRes.status}] Không mở được phiên tra cứu: ${initRes.error || 'NET_ERR'}`
      )
    );
    return {
      pagesScanned,
      companiesSaved,
      websitesQueued,
      skippedPlatformCount,
      skippedOldCount,
      lastPageCompleted,
    };
  }

  const initParsed = parseOnlineGovIndexTimKiemHtml(initRes.body, initUrl, 1);
  let detectedMaxPage = initParsed.maxPage > 1 ? initParsed.maxPage : requestedEndPage;
  const effectiveEndPage = Math.min(requestedEndPage, detectedMaxPage);
  const totalTargetPages = Math.max(1, effectiveEndPage - startPage + 1);

  params.onLog?.(
    formatTimeLog(
      `[ONLINEGOV INDEXTIMKIEM] Tổng kho: ${initParsed.totalWebsites.toLocaleString('vi-VN')} website (${initParsed.maxPage} trang). Quét trang ${startPage} -> ${effectiveEndPage}${keySearch ? ` | KeySearch="${keySearch}" (${btnRadioSearch})` : ''}.`
    )
  );

  const postUrl = `${ONLINEGOV_ORIGIN}/SearchProfile/PanigationSearchWeb`;
  let prevPageSig = '';

  for (let page = startPage; page <= effectiveEndPage; page += 1) {
    if (params.signal?.aborted || isGlobalStopRequested()) break;
    while (params.isPaused?.() && !params.signal?.aborted) {
      await sleep(150);
    }

    let parsed = initParsed;
    if (page > 1) {
      const postBody = `KeySearch=${encodeURIComponent(keySearch)}&page=${page}&btnRadioSearch=${encodeURIComponent(btnRadioSearch)}`;
      let postRes = await fetchOnlineGovResilient(postUrl, {
        method: 'POST',
        body: postBody,
        referer: initUrl,
        cookieJar: jar,
        timeoutMs: 15000,
        maxRetries: 1,
        signal: params.signal,
        onRetryLog: params.onLog,
      });

      if (!postRes.ok && !params.signal?.aborted && !isGlobalStopRequested()) {
        const refreshRes = await fetchOnlineGovResilient(initUrl, {
          cookieJar: jar,
          timeoutMs: 14000,
          maxRetries: 0,
          signal: params.signal,
        });
        if (refreshRes.ok && !params.signal?.aborted && !isGlobalStopRequested()) {
          postRes = await fetchOnlineGovResilient(postUrl, {
            method: 'POST',
            body: postBody,
            referer: initUrl,
            cookieJar: jar,
            timeoutMs: 15000,
            maxRetries: 0,
            signal: params.signal,
            onRetryLog: params.onLog,
          });
        }
      }

      if (!postRes.ok) {
        params.onLog?.(
          formatTimeLog(
            `[ONLINEGOV INDEXTIMKIEM HTTP ${postRes.status}] Bỏ qua trang ${page}: ${postRes.error || 'NET_ERR'}`
          )
        );
        break;
      }

      parsed = parseOnlineGovIndexTimKiemHtml(postRes.body, postUrl, page);
      if (parsed.maxPage > detectedMaxPage) detectedMaxPage = parsed.maxPage;
    }

    if (parsed.rows.length === 0) {
      diagnosticLogger.log({
        level: 'INFO',
        lane: 'LANE1_DIR',
        source: 'ONLINEGOV',
        code: 'ZERO_COMPANIES_ON_PAGE',
        message: `IndexTimKiem trang ${page} (KeySearch="${keySearch}") không có dòng nào.`,
        url: page === 1 ? initUrl : postUrl,
      });
      break;
    }

    const curSig = parsed.rows
      .map((r) => `${r.rawDomain}|${r.taxCode || ''}`)
      .sort()
      .join(';');
    if (prevPageSig && curSig === prevPageSig) break;
    prevPageSig = curSig;

    pagesScanned += 1;
    lastPageCompleted = page;
    let pageCompaniesSaved = 0;
    let pageSkippedOld = 0;

    await new Promise<void>((resolveDone) => {
      const onAbort = () => resolveDone();
      params.signal?.addEventListener('abort', onAbort, { once: true });
      ramWriteQueue.push(async () => {
        try {
          const newWebsites: TurboDiscoveredWebsiteItem[] = [];
          await prisma.$transaction(async (tx) => {
            for (const row of parsed.rows) {
              if (row.websiteStatus !== 'VALID' || !row.cleanDomain || !row.websiteUrl) {
                skippedPlatformCount += 1;
                continue;
              }
              const dedupeKey = row.cleanDomain;
              if (siteIdByDedupeKey.has(dedupeKey)) {
                pageSkippedOld += 1;
                skippedOldCount += 1;
                continue;
              }

              const created = await tx.businessSite
                .create({
                  data: {
                    dedupeKey,
                    batchId: params.batchId,
                    sourceDirectory: 'ONLINEGOV',
                    companyName: row.companyName,
                    regionName: row.regionName,
                    categoryName: row.websiteType,
                    address: row.taxCode ? `MST: ${row.taxCode}` : null,
                    phone: null,
                    tv247ListingUrl: row.detailUrl,
                    rawWebsiteUrl: row.rawDomain,
                    websiteUrl: row.websiteUrl,
                    cleanDomain: row.cleanDomain,
                    directoryEmail: null,
                    webCrawlStatus: 'PENDING',
                    workEmailsNote: null,
                  },
                })
                .catch(() => null);

              if (created) {
                activeKnownIndex.registerSite({
                  id: created.id,
                  dedupeKey,
                  cleanDomain: created.cleanDomain,
                  listingUrl: created.tv247ListingUrl,
                });
                companiesSaved += 1;
                pageCompaniesSaved += 1;
                websitesQueued += 1;
                newWebsites.push({
                  id: created.id,
                  batchId: params.batchId,
                  companyName: created.companyName,
                  regionName: created.regionName,
                  categoryName: created.categoryName,
                  phone: created.phone,
                  address: created.address,
                  websiteUrl: created.websiteUrl!,
                  cleanDomain: created.cleanDomain,
                  workEmailsNote: created.workEmailsNote,
                });
              }
            }
          });
          if (newWebsites.length > 0) {
            params.onSitesDiscovered?.(newWebsites);
          }
        } finally {
          params.signal?.removeEventListener('abort', onAbort);
          resolveDone();
        }
      });
    });

    if (!keySearch) {
      await saveOnlineGovLastPage(page);
    }

    params.onPageDone?.({
      page: pagesScanned,
      totalPages: totalTargetPages,
      companiesSaved,
      pageCompaniesSaved,
      pageSkippedOld,
    });
    params.onLog?.(
      formatTimeLog(
        `[ONLINEGOV INDEXTIMKIEM] Trang ${page}/${effectiveEndPage}: ${parsed.rows.length} dòng, +${pageCompaniesSaved} web mới đẩy Làn 2 (bỏ qua cũ ${pageSkippedOld}, nền tảng chung ${skippedPlatformCount}).`
      )
    );

    if (parsed.rows.length >= 10 && pageCompaniesSaved === 0) {
      consecutiveZeroNewPages += 1;
    } else if (pageCompaniesSaved > 0) {
      consecutiveZeroNewPages = 0;
    }
    if (incrementalFastSkip && consecutiveZeroNewPages >= 2) {
      params.onLog?.(
        formatTimeLog(
          `[FAST-SKIP] ONLINEGOV IndexTimKiem: 2 trang liên tiếp không có website mới -> Chuyển ngay sang chặng kế tiếp.`
        )
      );
      break;
    }
  }

  ramWriteQueue.markProducerDone();
  await ramWriteQueue.waitIdle();
  return {
    pagesScanned,
    companiesSaved,
    websitesQueued,
    skippedPlatformCount,
    skippedOldCount,
    lastPageCompleted,
  };
}

export async function streamHarvestOnlineGovForTurbo(params: {
  batchId: string;
  provinceSlug?: string;
  categorySlug?: string;
  directUrl?: string;
  maxPages?: number;
  fetchDetailPhone?: boolean;
  incrementalFastSkip?: boolean;
  knownIndex?: KnownEntityMemoryIndex;
  tv247PaceMode?: Tv247PaceMode;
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
}): Promise<{
  pagesScanned: number;
  companiesSaved: number;
  websitesQueued: number;
  directGmailsSaved: number;
  skippedOldCount: number;
}> {
  await ensureSqliteWalMode();
  onlineGovOriginGate.setMode(params.tv247PaceMode ?? 'SINGLE_MACHINE');

  const incrementalFastSkip = params.incrementalFastSkip !== false;
  const activeKnownIndex = params.knownIndex ?? (await loadKnownEntityMemoryIndex());

  const maxPages = Math.max(1, params.maxPages ?? 30);
  const jar = getSharedOnlineGovCookieJar();
  let pagesScanned = 0;
  let companiesSaved = 0;
  let websitesQueued = 0;
  let directGmailsSaved = 0;
  let skippedOldCount = 0;
  let consecutiveZeroNewPages = 0;
  let detectedMaxPage = maxPages;

  const siteIdByDedupeKey = activeKnownIndex.siteIdByDedupeKey;
  const knownCanonicalGmails = activeKnownIndex.knownCanonicalGmails;
  const ramWriteQueue = new DynamicWorkerQueue<() => Promise<void>>(
    async (task) => {
      await task();
    },
    { concurrency: 1, signal: params.signal }
  );

  let prevPageSig = '';

  for (let page = 1; page <= Math.min(maxPages, detectedMaxPage); page += 1) {
    if (params.signal?.aborted || isGlobalStopRequested()) break;
    while (params.isPaused?.() && !params.signal?.aborted) {
      await sleep(150);
    }

    const spec = buildOnlineGovRequestSpec({
      provinceSlug: params.provinceSlug,
      categorySlug: params.categorySlug,
      directUrl: params.directUrl,
      page,
    });

    let res = await fetchOnlineGovResilient(spec.pageUrl, {
      method: spec.method,
      body: spec.body,
      referer: spec.referer,
      cookieJar: jar,
      timeoutMs: spec.method === 'POST' ? 15000 : 18000,
      maxRetries: spec.method === 'POST' ? 1 : 1,
      signal: params.signal,
      onRetryLog: params.onLog,
    });

    if (
      !res.ok &&
      spec.method === 'POST' &&
      !params.signal?.aborted &&
      !isGlobalStopRequested()
    ) {
      const refreshRes = await fetchOnlineGovResilient(spec.entryUrl, {
        method: 'GET',
        cookieJar: jar,
        timeoutMs: 12000,
        maxRetries: 0,
        signal: params.signal,
      });
      if (refreshRes.ok && !params.signal?.aborted && !isGlobalStopRequested()) {
        res = await fetchOnlineGovResilient(spec.pageUrl, {
          method: spec.method,
          body: spec.body,
          referer: spec.referer,
          cookieJar: jar,
          timeoutMs: 15000,
          maxRetries: 0,
          signal: params.signal,
          onRetryLog: params.onLog,
        });
      }
    }

    if (!res.ok) {
      params.onLog?.(
        formatTimeLog(
          `[ONLINEGOV HTTP ${res.status}] Bỏ qua trang ${page} (${spec.regionLabel}): ${res.error || 'NET_ERR'}`
        )
      );
      break;
    }

    const parsed = parseOnlineGovCardsHtml(
      res.body,
      spec.entryUrl,
      spec.regionLabel,
      spec.categoryLabel
    );

    if (page === 1 && parsed.maxPage > 1) {
      detectedMaxPage = Math.min(maxPages, parsed.maxPage);
    }

    if (parsed.items.length === 0) {
      diagnosticLogger.log({
        level: spec.catCode === 'list-new' ? 'INFO' : 'WARN',
        lane: 'LANE1_DIR',
        source: 'ONLINEGOV',
        code: 'ZERO_COMPANIES_ON_PAGE',
        message: `ONLINEGOV trang ${page} (${spec.regionLabel} / ${spec.catCode}) trả 0 doanh nghiệp (${res.body.length} bytes).`,
        url: spec.pageUrl,
        httpStatus: res.status,
      });
      break;
    }

    const curSig = parsed.items
      .map((x) => `${x.cleanDomain || ''}:${x.listingUrl}`)
      .sort()
      .join('|');
    if (prevPageSig && curSig === prevPageSig) break;
    prevPageSig = curSig;

    pagesScanned += 1;

    if (params.fetchDetailPhone) {
      await runConcurrent(
        parsed.items,
        async (card) => {
          if (params.signal?.aborted || isGlobalStopRequested()) return;
          if (!card.listingUrl.includes('DetailWebsite')) return;
          const detRes = await fetchOnlineGovResilient(card.listingUrl, {
            cookieJar: jar,
            referer: spec.entryUrl,
            timeoutMs: 10000,
            maxRetries: 0,
            signal: params.signal,
          });
          if (!detRes.ok) return;
          const det = parseOnlineGovDetailHtml(detRes.body, card.listingUrl, card.companyName);
          if (det.phone) card.phone = det.phone;
          if (det.taxCode) card.taxCode = det.taxCode;
          if (!card.address && det.address) card.address = det.address;
          const gmMap = new Map(card.directGmails.map((g) => [g.canonicalGmail, g]));
          for (const g of det.directGmails) gmMap.set(g.canonicalGmail, g);
          card.directGmails = Array.from(gmMap.values());
          card.directWorkEmails = Array.from(
            new Set([...card.directWorkEmails, ...det.directWorkEmails])
          );
        },
        { concurrency: 2, minDelayMs: 80, maxDelayMs: 180 }
      );
    }

    let pageCompaniesSaved = 0;
    let pageSkippedOld = 0;

    await new Promise<void>((resolveDone) => {
      const onAbort = () => resolveDone();
      params.signal?.addEventListener('abort', onAbort, { once: true });
      ramWriteQueue.push(async () => {
        try {
          const newWebsites: TurboDiscoveredWebsiteItem[] = [];
          const newDirectEmails: TurboDiscoveredDirectEmail[] = [];

          await prisma.$transaction(async (tx) => {
            for (const biz of parsed.items) {
              const dedupeKey = biz.cleanDomain || biz.listingUrl;
              let siteId = siteIdByDedupeKey.get(dedupeKey);
              if (siteId) {
                pageSkippedOld += 1;
                skippedOldCount += 1;
              }

              if (!siteId) {
                const initialStatus =
                  biz.websiteStatus === 'VALID'
                    ? 'PENDING'
                    : biz.websiteStatus === 'SOCIAL_SKIPPED'
                      ? 'SOCIAL_SKIPPED'
                      : 'NO_WEBSITE';

                const created = await tx.businessSite
                  .create({
                    data: {
                      dedupeKey,
                      batchId: params.batchId,
                      sourceDirectory: 'ONLINEGOV',
                      companyName: biz.companyName,
                      regionName: biz.regionName,
                      categoryName: biz.categoryName,
                      address: biz.address,
                      phone: biz.phone,
                      tv247ListingUrl: biz.listingUrl,
                      rawWebsiteUrl: biz.rawWebsiteUrl,
                      websiteUrl: biz.websiteUrl,
                      cleanDomain: biz.cleanDomain,
                      directoryEmail:
                        biz.directGmails[0]?.email ?? biz.directWorkEmails[0] ?? null,
                      webCrawlStatus: initialStatus,
                      workEmailsNote:
                        biz.directWorkEmails.length > 0
                          ? biz.directWorkEmails.join(', ')
                          : null,
                    },
                  })
                  .catch(() => null);

                if (created) {
                  siteId = created.id;
                  activeKnownIndex.registerSite({
                    id: created.id,
                    dedupeKey,
                    cleanDomain: created.cleanDomain,
                    listingUrl: created.tv247ListingUrl,
                  });
                  companiesSaved += 1;
                  pageCompaniesSaved += 1;

                  if (initialStatus === 'PENDING' && created.websiteUrl) {
                    websitesQueued += 1;
                    newWebsites.push({
                      id: created.id,
                      batchId: params.batchId,
                      companyName: created.companyName,
                      regionName: created.regionName,
                      categoryName: created.categoryName,
                      phone: created.phone,
                      address: created.address,
                      websiteUrl: created.websiteUrl,
                      cleanDomain: created.cleanDomain,
                      workEmailsNote: created.workEmailsNote,
                    });
                  }
                }
              }

              if (!siteId) continue;

              for (const rawEmail of [
                ...biz.directGmails.map((g) => g.email),
                ...biz.directWorkEmails,
              ]) {
                const cls = classifyAndNormalizeAnyEmail(rawEmail);
                if (!cls.valid || !cls.email || knownCanonicalGmails.has(cls.canonicalKey)) {
                  continue;
                }
                const savedEm = await tx.businessGmail
                  .create({
                    data: {
                      canonicalGmail: cls.canonicalKey,
                      email: cls.email,
                      emailType: cls.emailType,
                      emailDomain: cls.emailDomain,
                      businessId: siteId,
                      batchId: params.batchId,
                      companyName: biz.companyName,
                      regionName: biz.regionName,
                      categoryName: biz.categoryName,
                      phone: biz.phone,
                      address: biz.address,
                      websiteUrl: biz.websiteUrl,
                      foundOnUrl: biz.listingUrl,
                      foundOrigin: 'ONLINEGOV_DIRECT',
                      verifyStatus: 'UNVERIFIED',
                    },
                  })
                  .catch(() => null);
                if (savedEm) {
                  activeKnownIndex.registerEmail(cls.canonicalKey);
                  directGmailsSaved += 1;
                  newDirectEmails.push({
                    id: savedEm.id,
                    canonicalGmail: savedEm.canonicalGmail,
                    email: savedEm.email,
                    emailType: cls.emailType,
                    emailDomain: cls.emailDomain,
                  });
                }
              }
            }
          });

          if (newWebsites.length > 0) params.onSitesDiscovered?.(newWebsites);
          if (newDirectEmails.length > 0) params.onDirectEmailsSaved?.(newDirectEmails);
        } finally {
          params.signal?.removeEventListener('abort', onAbort);
          resolveDone();
        }
      });
    });

    params.onPageDone?.({
      page,
      totalPages: Math.min(maxPages, detectedMaxPage),
      companiesSaved,
      pageCompaniesSaved,
      pageSkippedOld,
    });
    params.onLog?.(
      formatTimeLog(
        `[ONLINEGOV - ${spec.regionLabel}] Trang ${page}/${Math.min(maxPages, detectedMaxPage)}: +${parsed.items.length} hồ sơ, bỏ qua cũ ${pageSkippedOld}, tích lũy ${companiesSaved} DN mới, ${websitesQueued} Web sang Làn 2.`
      )
    );

    if (parsed.items.length >= 10 && pageCompaniesSaved === 0) {
      consecutiveZeroNewPages += 1;
    } else if (pageCompaniesSaved > 0) {
      consecutiveZeroNewPages = 0;
    }
    if (incrementalFastSkip && consecutiveZeroNewPages >= 2) {
      params.onLog?.(
        formatTimeLog(
          `[FAST-SKIP] ONLINEGOV ${spec.regionLabel}: 2 trang liên tiếp không có DN mới -> Chuyển ngay sang tỉnh tiếp theo.`
        )
      );
      break;
    }

    if (!parsed.hasNextPage && page >= parsed.maxPage) break;
  }

  ramWriteQueue.markProducerDone();
  await ramWriteQueue.waitIdle();
  return { pagesScanned, companiesSaved, websitesQueued, directGmailsSaved, skippedOldCount };
}
