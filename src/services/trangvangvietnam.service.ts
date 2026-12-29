import * as cheerio from 'cheerio';
import { ensureSqliteWalMode, prisma } from '@/lib/prisma';
import {
  DynamicWorkerQueue,
  fetchTvvnResilient,
  formatTimeLog,
  isGlobalStopRequested,
  runConcurrent,
  sleep,
  tvvnOriginGate,
  withHardTimeout,
  type Tv247PaceMode,
} from '@/lib/async-queue';
import {
  fetchTvvnDetailsBatchViaChromeBridge,
  fetchTvvnViaChromeBridge,
  isCloudflareChallengeHtml,
  isTvvnChromeBridgeReady,
} from '@/lib/chrome-temp-9222';
import {
  loadKnownEntityMemoryIndex,
  shouldSkipTvvnDetailFetch,
  type KnownEntityMemoryIndex,
} from '@/lib/known-entity-index';
import { diagnosticLogger } from '@/lib/diagnostic-logger';
import {
  classifyAndNormalizeAnyEmail,
  extractEmailsFromHtml,
  normalizeBusinessWebsiteUrl,
  stripDecorativeEmoji,
} from '@/lib/email-extractor';
import {
  evaluateEntityEmailCoherence,
  sanitizeOfficialCompanyWebsite,
} from '@/lib/entity-email-guard';
import type {
  DirectorySourceHealthItem,
  PreviewBusinessItem,
  TaxonomyItemData,
  TvvnFindexItem,
} from '@/types/tv247';
import type {
  TurboDiscoveredDirectEmail,
  TurboDiscoveredWebsiteItem,
} from '@/services/trangvang247.service';

export const TVVN_ORIGIN = 'https://www.trangvangvietnam.com';
export const TVVN_MIRROR_ORIGIN = 'https://www.yellowpages.vn';
export const TVVN_REGION_PREFIX = 'TVVN_REGION_';
export const TVVN_CAT_PREFIX = 'TVVN_CAT_';
export const TVVN_FINDEX_PREFIX = 'TVVN_FINDEX_';
export const TVVN_FINDEX_LETTERS = [
  'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'K', 'L', 'M',
  'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z',
] as const;

const MAX_TVVN_VISITED_BATCHES = 20;
const globalForTvvnVisited = globalThis as unknown as {
  __tvvnVisitedFirstPageUrls?: Map<string, Set<string>>;
};

function getTvvnVisitedBatchMap(): Map<string, Set<string>> {
  if (!globalForTvvnVisited.__tvvnVisitedFirstPageUrls) {
    globalForTvvnVisited.__tvvnVisitedFirstPageUrls = new Map<string, Set<string>>();
  }
  return globalForTvvnVisited.__tvvnVisitedFirstPageUrls;
}

export function normalizeTvvnFirstPageDedupeKey(rawUrl: string): string {
  try {
    const u = new URL(rawUrl, TVVN_ORIGIN);
    const combined = `${u.pathname}${u.search}`;
    try {
      return decodeURIComponent(combined).toLowerCase();
    } catch {
      return combined.toLowerCase();
    }
  } catch {
    try {
      return decodeURIComponent(rawUrl).toLowerCase();
    } catch {
      return rawUrl.toLowerCase();
    }
  }
}

export function tryClaimTvvnFirstPageUrl(
  batchId: string,
  rawUrl: string
): { claimed: boolean; normalizedKey: string } {
  const normalizedKey = normalizeTvvnFirstPageDedupeKey(rawUrl);
  const safeBatchId = (batchId || '').trim() || 'DEFAULT_BATCH';
  const batchMap = getTvvnVisitedBatchMap();
  let set = batchMap.get(safeBatchId);
  if (!set) {
    if (batchMap.size >= MAX_TVVN_VISITED_BATCHES) {
      const oldestKey = batchMap.keys().next().value;
      if (oldestKey !== undefined) {
        batchMap.delete(oldestKey);
      }
    }
    set = new Set<string>();
    batchMap.set(safeBatchId, set);
  }
  if (set.has(normalizedKey)) {
    return { claimed: false, normalizedKey };
  }
  set.add(normalizedKey);
  return { claimed: true, normalizedKey };
}

export function clearTvvnBatchVisitedCache(batchId?: string): void {
  const batchMap = getTvvnVisitedBatchMap();
  if (batchId) {
    batchMap.delete(batchId);
  } else {
    batchMap.clear();
  }
}

function isTvvnDedupeableListPath(rawUrl: string): boolean {
  return /\/(?:srch|cateprovinces|class|categories|cls)\//i.test(rawUrl);
}

export function encodeFindexMeta(meta: {
  letter: string;
  companyCount: number;
  isParentBold: boolean;
}): string {
  const safeLetter = (meta.letter || 'A').toUpperCase().slice(0, 1);
  const safeCount = Math.max(0, Math.floor(Number(meta.companyCount) || 0));
  return `FINDEX|L=${safeLetter}|C=${safeCount}|P=${meta.isParentBold ? 1 : 0}`;
}

export function parseFindexMeta(parentCode?: string | null): {
  letter: string | null;
  companyCount: number | null;
  isParentBold: boolean;
} {
  if (!parentCode || !parentCode.startsWith('FINDEX|')) {
    return { letter: null, companyCount: null, isParentBold: false };
  }
  const lm = parentCode.match(/\|L=([A-Z])/i);
  const cm = parentCode.match(/\|C=(\d+)/i);
  const pm = parentCode.match(/\|P=([01])/i);
  return {
    letter: lm?.[1]?.toUpperCase() || null,
    companyCount: cm?.[1] ? Number(cm[1]) : 0,
    isParentBold: pm?.[1] === '1',
  };
}

export function toTvvnMirrorUrl(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl, TVVN_ORIGIN);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'yellowpages.vn') return u.toString();
    if (host !== 'trangvangvietnam.com') return null;

    const p = u.pathname;
    if (/^\/findex\/?$/i.test(p)) {
      return `${TVVN_MIRROR_ORIGIN}/cate${u.search}`;
    }
    const findexLetterMatch = p.match(/^\/findex\/([A-Za-z])\/?$/i);
    if (findexLetterMatch?.[1]) {
      return `${TVVN_MIRROR_ORIGIN}/cate/${findexLetterMatch[1].toUpperCase()}/${u.search}`;
    }
    const catMatch = p.match(/^\/categories\/(\d+)\/([^/?#]+)/i);
    if (catMatch) {
      return `${TVVN_MIRROR_ORIGIN}/cls/${catMatch[1]}/${catMatch[2]}${u.search}`;
    }
    const cpMatch = p.match(/^\/cateprovinces\/(\d+)\/([^/?#]+)/i);
    if (cpMatch) {
      return `${TVVN_MIRROR_ORIGIN}/class/${cpMatch[1]}/${cpMatch[2]}${u.search}`;
    }
    const listMatch = p.match(/^\/listings\/(\d+)\/([^/?#]+)/i);
    if (listMatch) {
      return `${TVVN_MIRROR_ORIGIN}/lgs/${listMatch[1]}/${listMatch[2]}${u.search}`;
    }
    return null;
  } catch {
    return null;
  }
}

export function toTvvnCanonicalUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl, TVVN_ORIGIN);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'trangvangvietnam.com') return u.toString();
    if (host !== 'yellowpages.vn') return u.toString();

    const p = u.pathname;
    if (/^\/cate\/?$/i.test(p)) {
      return `${TVVN_ORIGIN}/findex${u.search}`;
    }
    const cateLetterMatch = p.match(/^\/cate\/([A-Za-z])\/?$/i);
    if (cateLetterMatch?.[1]) {
      return `${TVVN_ORIGIN}/findex/${cateLetterMatch[1].toUpperCase()}${u.search}`;
    }
    const clsMatch = p.match(/^\/cls\/(\d+)\/([^/?#]+)/i);
    if (clsMatch) {
      return `${TVVN_ORIGIN}/categories/${clsMatch[1]}/${clsMatch[2]}${u.search}`;
    }
    const classMatch = p.match(/^\/class\/(\d+)\/([^/?#]+)/i);
    if (classMatch) {
      return `${TVVN_ORIGIN}/cateprovinces/${classMatch[1]}/${classMatch[2]}${u.search}`;
    }
    const lgsMatch = p.match(/^\/lgs\/(\d+)\/([^/?#]+)/i);
    if (lgsMatch) {
      return `${TVVN_ORIGIN}/listings/${lgsMatch[1]}/${lgsMatch[2]}${u.search}`;
    }
    return u.toString();
  } catch {
    return rawUrl;
  }
}

async function fetchTvvnOrMirrorHtml(
  url: string,
  options: {
    useChrome9222?: boolean;
    allowBridge?: boolean;
    maxRetries?: number;
    headerTimeoutMs?: number;
    totalTimeoutMs?: number;
    signal?: AbortSignal;
    onRetryLog?: (msg: string) => void;
    actionLabel?: string;
    mode?: 'LIST_NAV' | 'DETAIL_FETCH';
  } = {}
): Promise<{
  ok: boolean;
  status: number;
  body: string;
  finalUrl: string;
  usedMirror: boolean;
  usedBridge: boolean;
  error?: string;
}> {
  if (options.useChrome9222 === true) {
    const bRes = await fetchTvvnViaChromeBridge(url, {
      mode: options.mode || 'LIST_NAV',
      actionLabel: options.actionLabel,
    });
    if (bRes.ok && !isTvvnCloudflareBlocked(bRes.status, bRes.body)) {
      return {
        ok: true,
        status: bRes.status,
        body: bRes.body,
        finalUrl: bRes.finalUrl,
        usedMirror: bRes.finalUrl.includes('yellowpages.vn'),
        usedBridge: true,
      };
    }
    // If Chrome bridge blocked or failed, try mirror HTTP
    const mirrorUrl = toTvvnMirrorUrl(url);
    if (mirrorUrl && !mirrorUrl.includes('trangvangvietnam.com')) {
      const mRes = await fetchTvvnResilient(mirrorUrl, {
        maxRetries: 0,
        headerTimeoutMs: options.headerTimeoutMs ?? 12000,
        totalTimeoutMs: options.totalTimeoutMs ?? 16000,
        signal: options.signal,
      });
      if (mRes.ok && mRes.body.length > 1000 && !isTvvnCloudflareBlocked(mRes.status, mRes.body)) {
        return {
          ok: true,
          status: mRes.status,
          body: mRes.body,
          finalUrl: mirrorUrl,
          usedMirror: true,
          usedBridge: false,
        };
      }
    }
    return {
      ok: bRes.ok,
      status: bRes.status,
      body: bRes.body,
      finalUrl: bRes.finalUrl,
      usedMirror: false,
      usedBridge: true,
      error: bRes.error,
    };
  }

  const mirrorUrl = toTvvnMirrorUrl(url);
  // If yellowpages.vn mirror exists, try it directly when primary returns 403/CF
  const primaryRes = await fetchTvvnResilient(url, {
    maxRetries: options.maxRetries ?? 1,
    headerTimeoutMs: options.headerTimeoutMs ?? 9000,
    totalTimeoutMs: options.totalTimeoutMs ?? 14000,
    signal: options.signal,
    onRetryLog: options.onRetryLog,
  });

  if (
    primaryRes.ok &&
    primaryRes.body.length > 1000 &&
    !isTvvnCloudflareBlocked(primaryRes.status, primaryRes.body)
  ) {
    return {
      ok: true,
      status: primaryRes.status,
      body: primaryRes.body,
      finalUrl: url,
      usedMirror: url.includes('yellowpages.vn'),
      usedBridge: false,
    };
  }

  if (mirrorUrl && mirrorUrl !== url) {
    const mirrorRes = await fetchTvvnResilient(mirrorUrl, {
      maxRetries: 1,
      headerTimeoutMs: options.headerTimeoutMs ?? 12000,
      totalTimeoutMs: options.totalTimeoutMs ?? 18000,
      signal: options.signal,
      onRetryLog: options.onRetryLog,
    });
    if (
      mirrorRes.ok &&
      mirrorRes.body.length > 1000 &&
      !isTvvnCloudflareBlocked(mirrorRes.status, mirrorRes.body)
    ) {
      return {
        ok: true,
        status: mirrorRes.status,
        body: mirrorRes.body,
        finalUrl: mirrorUrl,
        usedMirror: true,
        usedBridge: false,
      };
    }
  }

  if (options.allowBridge !== false && isTvvnCloudflareBlocked(primaryRes.status, primaryRes.body)) {
    const bRes = await fetchTvvnViaChromeBridge(url, {
      mode: options.mode || 'LIST_NAV',
      actionLabel: options.actionLabel,
    });
    return {
      ok: bRes.ok,
      status: bRes.status,
      body: bRes.body,
      finalUrl: bRes.finalUrl,
      usedMirror: false,
      usedBridge: true,
      error: bRes.error,
    };
  }

  return {
    ok: false,
    status: primaryRes.status,
    body: primaryRes.body,
    finalUrl: url,
    usedMirror: false,
    usedBridge: false,
    error: primaryRes.error,
  };
}

export const TVVN_PRIORITY_REGIONS: Array<{ code: string; name: string; slug: string }> = [
  { code: 'tp-ho-chi-minh', name: 'TP. Hồ Chí Minh (TPHCM)', slug: 'tp._hồ_chí_minh_(tphcm)' },
  { code: 'tay-ninh', name: 'Tây Ninh', slug: 'tây_ninh' },
  { code: 'long-an', name: 'Long An', slug: 'long_an' },
  { code: 'binh-duong', name: 'Bình Dương', slug: 'bình_dương' },
  { code: 'dong-nai', name: 'Đồng Nai', slug: 'đồng_nai' },
  { code: 'ba-ria-vung-tau', name: 'Bà Rịa - Vũng Tàu', slug: 'bà_rịa_-_vũng_tàu' },
  { code: 'ha-noi', name: 'Hà Nội', slug: 'hà_nội' },
  { code: 'bac-ninh', name: 'Bắc Ninh', slug: 'bắc_ninh' },
  { code: 'hai-phong', name: 'Hải Phòng', slug: 'hải_phòng' },
  { code: 'da-nang', name: 'Đà Nẵng', slug: 'đà_nẵng' },
  { code: 'can-tho', name: 'Cần Thơ', slug: 'cần_thơ' },
  { code: 'hung-yen', name: 'Hưng Yên', slug: 'hưng_yên' },
  { code: 'hai-duong', name: 'Hải Dương', slug: 'hải_dương' },
  { code: 'thai-nguyen', name: 'Thái Nguyên', slug: 'thái_nguyên' },
  { code: 'vinh-phuc', name: 'Vĩnh Phúc', slug: 'vĩnh_phúc' },
  { code: 'thanh-hoa', name: 'Thanh Hóa', slug: 'thanh_hóa' },
  { code: 'nghe-an', name: 'Nghệ An', slug: 'nghệ_an' },
  { code: 'khanh-hoa', name: 'Khánh Hòa', slug: 'khánh_hòa' },
  { code: 'tien-giang', name: 'Tiền Giang', slug: 'tiền_giang' },
  { code: 'kien-giang', name: 'Kiên Giang', slug: 'kiên_giang' },
  { code: 'phu-tho', name: 'Phú Thọ', slug: 'phú_thọ' },
  { code: 'ninh-binh', name: 'Ninh Bình', slug: 'ninh_bình' },
  { code: 'quang-ninh', name: 'Quảng Ninh', slug: 'quảng_ninh' },
  { code: 'hue', name: 'Thừa Thiên Huế', slug: 'thừa_thiên_huế' },
  { code: 'lam-dong', name: 'Lâm Đồng', slug: 'lâm_đồng' },
  { code: 'dak-lak', name: 'Đắk Lắk', slug: 'đắk_lắk' },
  { code: 'gia-lai', name: 'Gia Lai', slug: 'gia_lai' },
  { code: 'an-giang', name: 'An Giang', slug: 'an_giang' },
  { code: 'dong-thap', name: 'Đồng Tháp', slug: 'đồng_tháp' },
  { code: 'vinh-long', name: 'Vĩnh Long', slug: 'vĩnh_long' },
  { code: 'ca-mau', name: 'Cà Mau', slug: 'cà_mau' },
  { code: 'quang-ngai', name: 'Quảng Ngãi', slug: 'quảng_ngãi' },
  { code: 'quang-tri', name: 'Quảng Trị', slug: 'quảng_trị' },
  { code: 'ha-tinh', name: 'Hà Tĩnh', slug: 'hà_tĩnh' },
];

export const TVVN_DEFAULT_CATEGORIES: Array<{
  code: string;
  name: string;
  keyword: string;
  fallbackKeywords?: string[];
}> = [
  { code: 'psearch-email', name: 'Danh bạ công ty có Email (/psearch/email.html)', keyword: '' },
  { code: 'co-khi', name: 'Cơ khí - Gia công cơ khí', keyword: 'cơ khí' },
  {
    code: 'cong-nghiep-thiet-bi',
    name: 'Công nghiệp - Máy móc & Thiết bị',
    keyword: 'máy móc',
    fallbackKeywords: ['thiết bị công nghiệp'],
  },
  { code: 'bao-bi', name: 'Bao bì - In ấn bao bì', keyword: 'bao bì' },
  { code: 'hoa-chat', name: 'Hóa chất - Dung môi công nghiệp', keyword: 'hóa chất' },
  { code: 'dien-thiet-bi-dien', name: 'Điện & Thiết bị điện công nghiệp', keyword: 'thiết bị điện' },
  {
    code: 'van-tai-giao-nhan',
    name: 'Vận tải - Giao nhận - Logistics',
    keyword: 'vận tải',
    fallbackKeywords: ['logistics'],
  },
  { code: 'nhua', name: 'Nhựa & Sản phẩm từ nhựa', keyword: 'nhựa' },
  { code: 'may-mac', name: 'May mặc - Dệt may thời trang', keyword: 'may mặc' },
  { code: 'go-do-go', name: 'Gỗ & Đồ gỗ nội thất', keyword: 'đồ gỗ' },
  { code: 'xay-dung', name: 'Xây dựng & Nhà thầu xây dựng', keyword: 'xây dựng' },
  { code: 'vat-lieu-xay-dung', name: 'Vật liệu xây dựng - Thép - Xi măng', keyword: 'vật liệu xây dựng' },
  { code: 'xuat-nhap-khau', name: 'Xuất nhập khẩu & Hải quan', keyword: 'xuất nhập khẩu' },
  { code: 'in-an', name: 'In ấn & Quảng cáo thương hiệu', keyword: 'in ấn' },
  { code: 'thuc-pham', name: 'Thực phẩm & Đồ uống', keyword: 'thực phẩm' },
  { code: 'nong-san', name: 'Nông sản - Thức ăn chăn nuôi', keyword: 'nông sản' },
  {
    code: 'du-lich-khach-san',
    name: 'Du lịch - Khách sạn - Nhà hàng',
    keyword: 'khách sạn',
    fallbackKeywords: ['du lịch'],
  },
  { code: 'bat-dong-san', name: 'Bất động sản & Khu công nghiệp', keyword: 'bất động sản' },
  { code: 'y-te-duoc-pham', name: 'Y tế - Dược phẩm - Thiết bị y tế', keyword: 'dược phẩm' },
  { code: 'cong-nghe-thong-tin', name: 'Công nghệ thông tin - Phần mềm', keyword: 'công nghệ thông tin' },
  { code: 'dien-lanh', name: 'Điện lạnh & Điều hòa không khí', keyword: 'điện lạnh' },
  { code: 'o-to-xe-may', name: 'Ô tô - Xe tải - Phụ tùng', keyword: 'ô tô' },
  {
    code: 'giay-carton',
    name: 'Giấy & Bao bì carton',
    keyword: 'bao bì',
    fallbackKeywords: ['giấy'],
  },
  {
    code: 'inox-thep',
    name: 'Inox - Sắt thép kim loại',
    keyword: 'inox',
    fallbackKeywords: ['thép'],
  },
  { code: 'bao-ho-lao-dong', name: 'Bảo hộ lao động & PCCC', keyword: 'bảo hộ lao động' },
  { code: 'moi-truong', name: 'Môi trường - Xử lý nước thải', keyword: 'môi trường' },
  { code: 'ke-toan-kiem-toan', name: 'Kế toán - Kiểm toán - Tư vấn thuế', keyword: 'kế toán' },
  {
    code: 'luat-tu-van',
    name: 'Tư vấn doanh nghiệp - Sở hữu trí tuệ',
    keyword: 'luật',
    fallbackKeywords: ['tư vấn'],
  },
  { code: 'my-pham', name: 'Mỹ phẩm - Hóa mỹ phẩm', keyword: 'mỹ phẩm' },
  { code: 'thuy-san', name: 'Thủy hải sản chế biến', keyword: 'thủy sản' },
  { code: 'cao-su', name: 'Cao su & Vật liệu đàn hồi', keyword: 'cao su' },
  { code: 'noi-that', name: 'Trang trí nội thất - Kiến trúc', keyword: 'nội thất' },
  {
    code: 'an-ninh-bao-ve',
    name: 'Dịch vụ bảo vệ - Camera an ninh',
    keyword: 'bảo vệ',
    fallbackKeywords: ['camera'],
  },
  { code: 'nang-luong', name: 'Năng lượng mặt trời & Dầu khí', keyword: 'năng lượng' },
];

const TVVN_COMPOUND_KEYWORD_ALIASES: Record<string, { primary: string; fallbacks: string[] }> = {
  'du lịch khách sạn': { primary: 'khách sạn', fallbacks: ['du lịch'] },
  'du_lịch_khách_sạn': { primary: 'khách sạn', fallbacks: ['du lịch'] },
  'vận tải giao nhận': { primary: 'vận tải', fallbacks: ['logistics'] },
  'vận_tải_giao_nhận': { primary: 'vận tải', fallbacks: ['logistics'] },
  'máy móc thiết bị công nghiệp': { primary: 'máy móc', fallbacks: ['thiết bị công nghiệp'] },
  'máy_móc_thiết_bị_công_nghiệp': { primary: 'máy móc', fallbacks: ['thiết bị công nghiệp'] },
  'giấy carton': { primary: 'bao bì', fallbacks: ['giấy'] },
  'giấy_carton': { primary: 'bao bì', fallbacks: ['giấy'] },
  'thép inox': { primary: 'inox', fallbacks: ['thép'] },
  'thép_inox': { primary: 'inox', fallbacks: ['thép'] },
  'tư vấn doanh nghiệp': { primary: 'luật', fallbacks: ['tư vấn'] },
  'tư_vấn_doanh_nghiệp': { primary: 'luật', fallbacks: ['tư vấn'] },
  'sản xuất nhựa': { primary: 'nhựa', fallbacks: [] },
  'sản_xuất_nhựa': { primary: 'nhựa', fallbacks: [] },
  'phụ tùng ô tô': { primary: 'ô tô', fallbacks: [] },
  'phụ_tùng_ô_tô': { primary: 'ô tô', fallbacks: [] },
  'xử lý nước thải': { primary: 'môi trường', fallbacks: [] },
  'xử_lý_nước_thải': { primary: 'môi trường', fallbacks: [] },
  'dịch vụ kế toán': { primary: 'kế toán', fallbacks: [] },
  'dịch_vụ_kế_toán': { primary: 'kế toán', fallbacks: [] },
  'dịch vụ bảo vệ': { primary: 'bảo vệ', fallbacks: ['camera'] },
  'dịch_vụ_bảo_vệ': { primary: 'bảo vệ', fallbacks: ['camera'] },
  'năng lượng mặt trời': { primary: 'năng lượng', fallbacks: [] },
  'năng_lượng_mặt_trời': { primary: 'năng lượng', fallbacks: [] },
};

export function resolveTvvnNormalizedKeywords(
  rawKeyword: string,
  catCode?: string
): { primary: string; fallbacks: string[] } {
  const cleanRaw = rawKeyword.trim().toLowerCase().replace(/\s+/g, ' ');
  const alias = TVVN_COMPOUND_KEYWORD_ALIASES[cleanRaw];
  if (alias) {
    return { primary: alias.primary, fallbacks: [...alias.fallbacks] };
  }

  const normalizedCatCode = (catCode || '').replace(TVVN_CAT_PREFIX, '').trim();
  const catObj = TVVN_DEFAULT_CATEGORIES.find((c) => c.code === normalizedCatCode);
  if (catObj && catObj.keyword) {
    if (!cleanRaw || cleanRaw === catObj.keyword.toLowerCase()) {
      return {
        primary: catObj.keyword,
        fallbacks: [...(catObj.fallbackKeywords || [])],
      };
    }
  }

  const words = cleanRaw.split(' ').filter(Boolean);
  const autoFallbacks: string[] = [];
  if (words.length >= 3) {
    autoFallbacks.push(words.slice(0, 2).join(' '));
  }
  if (catObj?.fallbackKeywords) {
    for (const fb of catObj.fallbackKeywords) {
      if (fb.toLowerCase() !== cleanRaw && !autoFallbacks.includes(fb)) {
        autoFallbacks.push(fb);
      }
    }
  }
  return {
    primary: cleanRaw || catObj?.keyword || 'doanh nghiệp',
    fallbacks: autoFallbacks,
  };
}

export interface ParsedTvvnEntry {
  kind: 'LIST' | 'DETAIL' | 'INVALID';
  provinceSlug?: string;
  categorySlug?: string;
  keyword?: string;
  page?: number;
  directListUrl?: string;
  detailUrl?: string;
}

export interface TvvnParsedCompanyCard {
  listingUrl: string;
  slug: string;
  companyName: string;
  regionName: string;
  categoryName: string;
  address: string | null;
  phone: string | null;
  rawWebsiteUrl: string | null;
  websiteUrl: string | null;
  cleanDomain: string | null;
  websiteStatus: 'VALID' | 'SOCIAL_SKIPPED' | 'MISSING';
  directGmails: Array<{ canonicalGmail: string; email: string }>;
  directWorkEmails: string[];
}

export function isTvvnCloudflareBlocked(status: number, html: string): boolean {
  return isCloudflareChallengeHtml(status, html);
}

function cleanTvvnText(raw: string): string {
  return stripDecorativeEmoji(raw || '').replace(/\s+/g, ' ').trim();
}

function isTvvnSystemBlockText(text: string): boolean {
  return /CÔNG TY CỔ PHẦN CÔNG NGHỆ VÀ THÔNG TIN DOANH NGHIỆP VIỆT|1900\s*54\s*55\s*80|0934\s*498\s*168|0912\s*005\s*564/i.test(
    text
  );
}

function filterValidDirectoryEmails(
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

  for (const em of rawEmails) {
    const cls = classifyAndNormalizeAnyEmail(em);
    if (!cls.valid || !cls.email) continue;
    const guard = evaluateEntityEmailCoherence({
      email: cls.email,
      emailType: cls.emailType,
      emailDomain: cls.emailDomain,
      companyName,
      cleanCompanyDomain: cleanDomain,
      foundOnUrl,
      foundOrigin: 'TVVN_DIRECT',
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

export function parseTrangVangVietNamUrl(rawUrl: string): ParsedTvvnEntry {
  const trimmed = rawUrl.trim();
  if (!trimmed) return { kind: 'INVALID' };
  const withProto = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `${TVVN_ORIGIN}/${trimmed.replace(/^\/+/, '')}`;

  let u: URL;
  try {
    u = new URL(withProto);
  } catch {
    return { kind: 'INVALID' };
  }

  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if (host !== 'trangvangvietnam.com' && host !== 'yellowpages.vn') {
    return { kind: 'INVALID' };
  }

  const page = Math.max(1, Number(u.searchParams.get('page') || '1') || 1);
  const pathLower = u.pathname.toLowerCase();

  if (pathLower.includes('/listings/') || pathLower.includes('/lgs/')) {
    return { kind: 'DETAIL', detailUrl: u.toString() };
  }

  const segs = u.pathname.split('/').filter(Boolean);
  if (pathLower.startsWith('/srch/') && segs.length >= 3) {
    const rawProvSeg = segs[1];
    const rawKwSeg = segs[2].replace(/\.html$/i, '');
    const normalizedUrl = new URL(u.toString());
    if (!/\.html$/i.test(normalizedUrl.pathname)) {
      normalizedUrl.pathname = `/srch/${rawProvSeg}/${rawKwSeg}.html`;
    }
    return {
      kind: 'LIST',
      provinceSlug: decodeURIComponent(rawProvSeg),
      keyword: decodeURIComponent(rawKwSeg).replace(/_/g, ' '),
      page,
      directListUrl: normalizedUrl.toString(),
    };
  }

  if (
    pathLower.startsWith('/cateprovinces/') ||
    pathLower.startsWith('/tagprovince/') ||
    pathLower.startsWith('/categories/') ||
    pathLower.startsWith('/cls/') ||
    pathLower.startsWith('/class/') ||
    pathLower.startsWith('/findex') ||
    pathLower.startsWith('/cate') ||
    pathLower.startsWith('/psearch/')
  ) {
    return {
      kind: 'LIST',
      page,
      directListUrl: u.toString(),
    };
  }

  return { kind: 'LIST', page, directListUrl: u.toString() };
}

export function buildTvvnEntryUrl(params: {
  provinceSlug?: string;
  categorySlug?: string;
  keyword?: string;
  directUrl?: string;
  page: number;
}): { url: string; regionLabel: string; categoryLabel: string } {
  const page = Math.max(1, params.page);

  if (params.directUrl?.trim()) {
    const parsed = parseTrangVangVietNamUrl(params.directUrl);
    if (parsed.kind === 'LIST' && parsed.directListUrl) {
      const u = new URL(parsed.directListUrl);
      u.searchParams.set('page', String(page));
      return {
        url: u.toString(),
        regionLabel: parsed.provinceSlug || 'Trang Vàng VN',
        categoryLabel: parsed.keyword || u.pathname,
      };
    }
  }

  const rawRegionCode = (params.provinceSlug || '').replace(TVVN_REGION_PREFIX, '').trim();
  const rawCatCode = (params.categorySlug || '').replace(TVVN_CAT_PREFIX, '').trim();

  const regionObj = TVVN_PRIORITY_REGIONS.find(
    (r) =>
      r.code === rawRegionCode ||
      r.slug === rawRegionCode ||
      r.name.toLowerCase() === rawRegionCode.toLowerCase()
  );
  const catObj = TVVN_DEFAULT_CATEGORIES.find((c) => c.code === rawCatCode);

  if (rawCatCode === 'psearch-email') {
    return {
      url: `${TVVN_ORIGIN}/psearch/email.html?page=${page}`,
      regionLabel: regionObj?.name || 'Toàn quốc',
      categoryLabel: catObj?.name || 'Danh bạ công ty có Email',
    };
  }

  const rawKeywordText = (
    params.keyword?.trim() ||
    catObj?.keyword ||
    rawCatCode.replace(/-/g, ' ') ||
    'doanh nghiệp'
  ).trim();
  const normalizedKw = resolveTvvnNormalizedKeywords(rawKeywordText, rawCatCode);
  const kwSlug = normalizedKw.primary.toLowerCase().replace(/\s+/g, '_');
  const provSlug =
    regionObj?.slug ||
    (rawRegionCode
      ? rawRegionCode.toLowerCase().trim().replace(/\s+/g, '_')
      : 'tp._hồ_chí_minh_(tphcm)');

  return {
    url: `${TVVN_ORIGIN}/srch/${encodeURIComponent(provSlug)}/${encodeURIComponent(kwSlug)}.html?page=${page}`,
    regionLabel: regionObj?.name || rawRegionCode || 'TP. Hồ Chí Minh (TPHCM)',
    categoryLabel: params.keyword?.trim() || catObj?.name || normalizedKw.primary,
  };
}

/**
 * Parses company cards from trangvangvietnam.com list pages (/srch, /cateprovinces, /psearch/email.html).
 * Strips footer/operator blocks so platform hotline email contact@trangvangvietnam.com never leaks.
 */
export function parseTvvnListingCardsHtml(
  html: string,
  pageUrl: string,
  fallbackRegion = 'Việt Nam',
  fallbackCategory = 'Tổng hợp'
): {
  items: TvvnParsedCompanyCard[];
  hasNextPage: boolean;
  totalEstimate: number | null;
} {
  const $ = cheerio.load(html);
  $('footer, .footer, .site-footer, #footer, script, style, noscript').remove();

  // Remove TrangVangVietNam operator address/hotline blocks if present outside <footer>
  $('div, section').each((_, el) => {
    const txt = $(el).text();
    if (txt.length < 700 && isTvvnSystemBlockText(txt)) {
      $(el).remove();
    }
  });

  const currentPageNum = Math.max(
    1,
    Number(new URL(pageUrl, TVVN_ORIGIN).searchParams.get('page') || '1') || 1
  );

  let hasNextPage = false;
  $('a[href*="page="]').each((_, a) => {
    const href = $(a).attr('href') || '';
    const m = href.match(/[?&]page=(\d+)/i);
    if (m && Number(m[1]) > currentPageNum) {
      hasNextPage = true;
    }
  });

  let totalEstimate: number | null = null;
  const totalMatch = $('body')
    .text()
    .match(/(\d[\d.,]{0,9})\s*(?:doanh nghiệp|công ty|kết quả)/i);
  if (totalMatch) {
    const num = Number(totalMatch[1].replace(/[.,]/g, ''));
    if (Number.isFinite(num) && num > 0) totalEstimate = num;
  }

  const seenListingUrls = new Set<string>();
  const items: TvvnParsedCompanyCard[] = [];

  $('a[href*="/listings/"], a[href*="/lgs/"]').each((_, anchor) => {
    const rawHref = $(anchor).attr('href')?.trim() || '';
    if (!rawHref) return;
    let absListingUrl = '';
    try {
      const baseOrigin = pageUrl.includes('yellowpages.vn') ? TVVN_MIRROR_ORIGIN : TVVN_ORIGIN;
      absListingUrl = new URL(rawHref, baseOrigin).toString().split('#')[0];
    } catch {
      return;
    }
    if (
      (!absListingUrl.includes('/listings/') && !absListingUrl.includes('/lgs/')) ||
      seenListingUrls.has(absListingUrl)
    ) {
      return;
    }

    const titleFromAnchor = cleanTvvnText($(anchor).text());
    if (titleFromAnchor.length < 3 || /^(xem thêm|chi tiết|liên hệ|chi tiết →)$/i.test(titleFromAnchor)) {
      return;
    }

    // Climb to nearest card container wrapping 1-2 listing anchors cleanly
    let cardEl = $(anchor).closest(
      '.ypx-card, .yp_noidunglistings, .w-100.h-auto.shadow, .listings_center, .listing_box, .div_list_cty, article'
    );
    if (cardEl.length === 0) {
      let parent = $(anchor).parent();
      for (let depth = 0; depth < 6; depth += 1) {
        if (!parent.length) break;
        const distinctListings = new Set(
          parent
            .find('a[href*="/listings/"], a[href*="/lgs/"]')
            .map((__, el) => $(el).attr('href') || '')
            .get()
        );
        if (distinctListings.size === 1 && parent.text().trim().length >= titleFromAnchor.length + 20) {
          cardEl = parent;
        } else if (distinctListings.size > 1) {
          break;
        }
        parent = parent.parent();
      }
    }

    if (cardEl.length === 0) {
      cardEl = $(anchor).parent();
    }

    const cardHtml = cardEl.html() || '';
    const cardText = cleanTvvnText(cardEl.text());
    if (!cardText || isTvvnSystemBlockText(cardText)) return;

    seenListingUrls.add(absListingUrl);

    const slugMatch = absListingUrl.match(/\/(?:listings|lgs)\/([^?#]+)/i);
    const slug = slugMatch ? slugMatch[1].replace(/\.html$/i, '') : absListingUrl;

    let rawWebsiteUrl: string | null = null;
    cardEl.find('a[href^="http"], a[href^="www."]').each((__, webAnchor) => {
      if (rawWebsiteUrl) return;
      const href = ($(webAnchor).attr('href') || '').trim();
      if (!href || href.includes('..')) return;
      const san = sanitizeOfficialCompanyWebsite(href);
      if (san.cleanDomain && san.websiteUrl) {
        rawWebsiteUrl = san.websiteUrl;
      }
    });

    if (!rawWebsiteUrl) {
      const textWebMatch = cardText.match(/(?:Website|Web)\s*[:\-]?\s*([a-z0-9.-]+\.[a-z]{2,})/i);
      if (textWebMatch?.[1] && !textWebMatch[1].includes('..')) {
        const san = sanitizeOfficialCompanyWebsite(textWebMatch[1]);
        if (san.cleanDomain && san.websiteUrl) {
          rawWebsiteUrl = san.websiteUrl;
        }
      }
    }

    const normWeb = normalizeBusinessWebsiteUrl(rawWebsiteUrl);
    const cleanDomain = normWeb.cleanDomain;

    const extracted = extractEmailsFromHtml(cardHtml, absListingUrl);
    const rawCandidateEmails = [
      ...extracted.gmails.map((g) => g.email),
      ...extracted.workEmails,
    ];
    const filtered = filterValidDirectoryEmails(
      rawCandidateEmails,
      titleFromAnchor,
      cleanDomain,
      absListingUrl
    );

    const phoneMatch = cardText.match(/(?:0\d{2,3}[\s.-]?\d{3,4}[\s.-]?\d{3,4})/);
    const rawPhone = phoneMatch ? phoneMatch[0].trim() : null;
    const cleanPhone = rawPhone && !isTvvnSystemBlockText(rawPhone) ? rawPhone : null;
    const addrMatch = cardText.match(/(?:Địa chỉ|Đ\/c)\s*[:\-]?\s*([^|\n]{8,140})/i);
    const rawAddr = addrMatch ? addrMatch[1].trim() : null;
    const cleanAddr = rawAddr && !isTvvnSystemBlockText(rawAddr) ? rawAddr : null;

    items.push({
      listingUrl: absListingUrl,
      slug,
      companyName: titleFromAnchor,
      regionName: fallbackRegion,
      categoryName: fallbackCategory,
      address: cleanAddr,
      phone: cleanPhone,
      rawWebsiteUrl,
      websiteUrl: normWeb.websiteUrl,
      cleanDomain,
      websiteStatus:
        normWeb.status === 'VALID'
          ? 'VALID'
          : normWeb.status === 'SOCIAL_SKIPPED'
            ? 'SOCIAL_SKIPPED'
            : 'MISSING',
      directGmails: filtered.gmails,
      directWorkEmails: filtered.workEmails,
    });
  });

  return { items, hasNextPage, totalEstimate };
}

function normalizeProvinceMatchKey(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/\btp\.?\s*/g, '')
    .replace(/\(tphcm\)/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Parses the authentic A-Z industry directory (/findex on trangvangvietnam.com
 * or /cate on yellowpages.vn mirror), preserving parent bold flags and listed
 * company counts in parentheses (N).
 */
export function parseTvvnFindexHtml(
  html: string,
  pageUrl = `${TVVN_ORIGIN}/findex`,
  explicitLetter?: string
): {
  items: TvvnFindexItem[];
  totalPages: number;
  letters: string[];
} {
  const $ = cheerio.load(html || '');
  const baseOrigin = pageUrl.includes('yellowpages.vn') ? TVVN_MIRROR_ORIGIN : TVVN_ORIGIN;
  const byId = new Map<string, TvvnFindexItem>();

  $('a[href*="/categories/"], a[href*="/cls/"]').each((_, anchor) => {
    const rawHref = ($(anchor).attr('href') || '').trim();
    if (!rawHref) return;
    let absUrl = '';
    try {
      absUrl = new URL(rawHref, baseOrigin).toString().split('#')[0];
    } catch {
      return;
    }

    const m = absUrl.match(/\/(?:categories|cls)\/(\d+)\/([^/?#]+?)\.html/i);
    if (!m?.[1] || !m?.[2]) return;
    const catId = m[1];
    const slug = m[2].toLowerCase();
    if (byId.has(catId)) return;

    const parentEl = $(anchor).parent();
    const rawAnchorText = cleanTvvnText($(anchor).text());
    const rawParentText = cleanTvvnText(parentEl.text());
    if (rawAnchorText.length < 2) return;

    // Extract count (N) from .counter_number or trailing parentheses
    let companyCount = 0;
    const counterSpan = $(anchor).find('.counter_number').first().text() ||
      parentEl.find('.counter_number').first().text();
    const counterMatch =
      counterSpan.match(/(\d[\d.,]*)/) ||
      rawAnchorText.match(/\((\d[\d.,]*)\)\s*$/) ||
      rawParentText.match(/\((\d[\d.,]*)\)\s*$/);
    if (counterMatch?.[1]) {
      const parsed = Number(counterMatch[1].replace(/[.,]/g, ''));
      if (Number.isFinite(parsed) && parsed >= 0) companyCount = parsed;
    }

    const name = rawAnchorText.replace(/\s*\(\d[\d.,]*\)\s*$/, '').trim();
    if (name.length < 2) return;

    const classBundle = `${$(anchor).attr('class') || ''} ${parentEl.attr('class') || ''} ${parentEl.parent().attr('class') || ''}`;
    const isParentBold =
      $(anchor).find('strong, b').length > 0 ||
      $(anchor).closest('strong, b').length > 0 ||
      /\b(?:fw-semibold|fw-bold|font-bold|bold)\b/i.test(classBundle);

    const firstChar = (explicitLetter || name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd').charAt(0) || 'A')
      .toUpperCase()
      .replace(/[^A-Z]/, 'A');

    const canonicalUrl = `${TVVN_ORIGIN}/categories/${catId}/${slug}.html`;
    const mirrorUrl = `${TVVN_MIRROR_ORIGIN}/cls/${catId}/${slug}.html`;

    byId.set(catId, {
      catId,
      code: `${TVVN_FINDEX_PREFIX}${catId}`,
      slug,
      name,
      url: canonicalUrl,
      mirrorUrl,
      companyCount,
      letter: firstChar,
      isParentBold,
    });
  });

  let totalPages = 1;
  const pageIndMatch = $('body')
    .text()
    .match(/Trang\s*\d+\s*\/\s*(\d+)/i);
  if (pageIndMatch?.[1]) {
    const n = Number(pageIndMatch[1]);
    if (Number.isFinite(n) && n > totalPages) totalPages = n;
  }
  $('a[href*="page="]').each((_, a) => {
    const href = $(a).attr('href') || '';
    const pm = href.match(/[?&]page=(\d+)/i);
    if (pm?.[1]) {
      const n = Number(pm[1]);
      if (Number.isFinite(n) && n > totalPages) totalPages = n;
    }
  });

  const lettersSet = new Set<string>();
  $('a[href*="/findex/"], a[href*="/cate/"]').each((_, a) => {
    const txt = cleanTvvnText($(a).text());
    if (/^[A-Z]$/i.test(txt)) lettersSet.add(txt.toUpperCase());
  });

  return {
    items: Array.from(byId.values()),
    totalPages,
    letters: lettersSet.size > 0 ? Array.from(lettersSet) : [...TVVN_FINDEX_LETTERS],
  };
}

/**
 * Extracts real province-filtered links (/cateprovinces/ or /class/) present
 * inside a Trang Vang category page so non-existent province combinations are
 * skipped with zero empty /srch/ requests.
 */
export function extractTvvnCateProvinceLinks(
  html: string,
  pageUrl = TVVN_ORIGIN
): Array<{ provinceCode: string | null; provinceName: string; url: string }> {
  if (!html) return [];
  const $ = cheerio.load(html);
  const baseOrigin = pageUrl.includes('yellowpages.vn') ? TVVN_MIRROR_ORIGIN : TVVN_ORIGIN;
  const byUrl = new Map<string, { provinceCode: string | null; provinceName: string; url: string }>();

  $('a[href*="/cateprovinces/"], a[href*="/class/"]').each((_, a) => {
    const rawHref = ($(a).attr('href') || '').trim();
    if (!rawHref) return;
    let absUrl = '';
    try {
      absUrl = new URL(rawHref, baseOrigin).toString().split('#')[0];
    } catch {
      return;
    }
    if (byUrl.has(absUrl)) return;

    const rawText = cleanTvvnText($(a).text());
    if (!rawText || rawText.length < 2) return;

    const normText = normalizeProvinceMatchKey(rawText);
    const matchedReg = TVVN_PRIORITY_REGIONS.find((r) => {
      const rKey = normalizeProvinceMatchKey(r.name);
      return normText === rKey || normText.endsWith(` ${rKey}`) || normText.includes(rKey);
    });

    byUrl.set(absUrl, {
      provinceCode: matchedReg?.code || null,
      provinceName: matchedReg?.name || rawText,
      url: absUrl,
    });
  });

  return Array.from(byUrl.values());
}

/**
 * Extracts authentic directory category / province-category links
 * (/categories/{id}/{slug}.html, /cateprovinces/..., /tagprovince/...) from TVVN HTML.
 */
export function extractTvvnCategoryLinksFromHtml(
  html: string
): Array<{ code: string; name: string; url: string }> {
  if (!html) return [];
  const $ = cheerio.load(html);
  const byCode = new Map<string, { code: string; name: string; url: string }>();

  $('a[href*="/categories/"], a[href*="/cateprovinces/"], a[href*="/tagprovince/"]').each(
    (_, anchor) => {
      const rawHref = ($(anchor).attr('href') || '').trim();
      if (!rawHref) return;
      let absUrl = '';
      try {
        absUrl = new URL(rawHref, TVVN_ORIGIN).toString().split('#')[0];
      } catch {
        return;
      }

      const m = absUrl.match(/\/(categories|cateprovinces|tagprovince)\/([^?#]+)/i);
      if (!m?.[2]) return;
      const cleanSlug = m[2]
        .replace(/\.html$/i, '')
        .replace(/\//g, '_')
        .toLowerCase();
      if (!cleanSlug) return;

      const code = `${TVVN_CAT_PREFIX}${cleanSlug}`;
      if (byCode.has(code)) return;

      const textName = cleanTvvnText($(anchor).text());
      const fallbackName = cleanSlug.replace(/[-_]+/g, ' ').trim();
      const name = textName.length >= 2 ? textName : fallbackName;
      byCode.set(code, { code, name, url: absUrl });
    }
  );

  return Array.from(byCode.values());
}

/**
 * Parses a single /listings/{id}/{slug}.html detail page on trangvangvietnam.com.
 */
export function parseTvvnDetailHtml(
  html: string,
  detailUrl: string,
  fallbackCompanyName = ''
): {
  companyName: string;
  address: string | null;
  phone: string | null;
  rawWebsiteUrl: string | null;
  websiteUrl: string | null;
  cleanDomain: string | null;
  websiteStatus: 'VALID' | 'SOCIAL_SKIPPED' | 'MISSING';
  directGmails: Array<{ canonicalGmail: string; email: string }>;
  directWorkEmails: string[];
} {
  const $ = cheerio.load(html);
  $('footer, .footer, .site-footer, #footer, header, nav, script, style, noscript').remove();

  const companyName =
    cleanTvvnText($('h1').first().text()) || cleanTvvnText(fallbackCompanyName) || 'Doanh nghiệp';

  let rawWebsiteUrl: string | null = null;
  $('a[href^="http"], a[href^="www."]').each((_, a) => {
    if (rawWebsiteUrl) return;
    const href = ($(a).attr('href') || '').trim();
    const san = sanitizeOfficialCompanyWebsite(href);
    if (san.cleanDomain && san.websiteUrl) {
      rawWebsiteUrl = san.websiteUrl;
    }
  });

  const bodyText = cleanTvvnText($('main, body').first().text());
  if (!rawWebsiteUrl) {
    const webMatch = bodyText.match(/(?:Website|Trang web)\s*[:\-]?\s*([a-z0-9.-]+\.[a-z]{2,})/i);
    if (webMatch?.[1]) {
      const san = sanitizeOfficialCompanyWebsite(webMatch[1]);
      if (san.cleanDomain && san.websiteUrl) {
        rawWebsiteUrl = san.websiteUrl;
      }
    }
  }

  const normWeb = normalizeBusinessWebsiteUrl(rawWebsiteUrl);
  const extracted = extractEmailsFromHtml($('body').html() || html, detailUrl);
  const filtered = filterValidDirectoryEmails(
    [...extracted.gmails.map((g) => g.email), ...extracted.workEmails],
    companyName,
    normWeb.cleanDomain,
    detailUrl
  );

  const phoneMatch = bodyText.match(/(?:0\d{2,3}[\s.-]?\d{3,4}[\s.-]?\d{3,4})/);
  const addrMatch = bodyText.match(/(?:Địa chỉ|Trụ sở)\s*[:\-]?\s*([^|\n]{8,160})/i);

  return {
    companyName,
    address: addrMatch ? addrMatch[1].trim() : null,
    phone: phoneMatch ? phoneMatch[0].trim() : null,
    rawWebsiteUrl,
    websiteUrl: normWeb.websiteUrl,
    cleanDomain: normWeb.cleanDomain,
    websiteStatus:
      normWeb.status === 'VALID'
        ? 'VALID'
        : normWeb.status === 'SOCIAL_SKIPPED'
          ? 'SOCIAL_SKIPPED'
          : 'MISSING',
    directGmails: filtered.gmails,
    directWorkEmails: filtered.workEmails,
  };
}

export async function syncTvvnFindexCatalog(options: {
  letter?: string;
  maxPages?: number;
  fullSync?: boolean;
  useChrome9222?: boolean;
} = {}): Promise<{
  regions: TaxonomyItemData[];
  categories: TaxonomyItemData[];
  syncedCount: number;
  totalPagesDetected: number;
  usedMirror: boolean;
}> {
  const maxPages = Math.max(1, Math.min(95, options.maxPages ?? (options.fullSync ? 91 : 6)));
  const cleanLetter = options.letter?.trim().toUpperCase().replace(/[^A-Z]/g, '').slice(0, 1) || '';
  const allFound = new Map<string, TvvnFindexItem>();
  let totalPagesDetected = 1;
  let usedMirror = false;

  const baseEntry = cleanLetter
    ? `${TVVN_ORIGIN}/findex/${cleanLetter}`
    : `${TVVN_ORIGIN}/findex`;

  const pagesToFetch: string[] = [];
  if (cleanLetter || options.fullSync) {
    pagesToFetch.push(baseEntry);
  } else {
    // Quick curated sync: first 2 global pages + letter pages covering major VN B2B sectors
    pagesToFetch.push(`${TVVN_ORIGIN}/findex?page=1`, `${TVVN_ORIGIN}/findex?page=2`);
    for (const ltr of ['B', 'C', 'D', 'G', 'I', 'K', 'M', 'N', 'T', 'V', 'X']) {
      pagesToFetch.push(`${TVVN_ORIGIN}/findex/${ltr}`);
    }
  }

  // Fetch initial batch
  for (let i = 0; i < Math.min(pagesToFetch.length, maxPages + 11); i += 1) {
    const targetUrl = pagesToFetch[i];
    const ltrMatch = targetUrl.match(/\/findex\/([A-Z])/i);
    const res = await fetchTvvnOrMirrorHtml(targetUrl, {
      useChrome9222: options.useChrome9222,
      allowBridge: false,
      maxRetries: 0,
      headerTimeoutMs: 10000,
      totalTimeoutMs: 14000,
    });
    if (!res.ok) continue;
    if (res.usedMirror) usedMirror = true;
    const parsed = parseTvvnFindexHtml(res.body, res.finalUrl, ltrMatch?.[1]);
    if (i === 0 && parsed.totalPages > 1) {
      totalPagesDetected = parsed.totalPages;
    }
    for (const item of parsed.items) {
      const prev = allFound.get(item.catId);
      if (!prev || item.companyCount > prev.companyCount) {
        allFound.set(item.catId, item);
      }
    }
    // If single letter or full sync, paginate subsequent pages of that view
    if (i === 0 && (cleanLetter || options.fullSync) && parsed.totalPages > 1) {
      const limit = Math.min(maxPages, parsed.totalPages);
      for (let p = 2; p <= limit; p += 1) {
        const pageUrl = `${baseEntry}?page=${p}`;
        const pRes = await fetchTvvnOrMirrorHtml(pageUrl, {
          useChrome9222: options.useChrome9222,
          allowBridge: false,
          maxRetries: 0,
          headerTimeoutMs: 10000,
          totalTimeoutMs: 14000,
        });
        if (!pRes.ok) continue;
        if (pRes.usedMirror) usedMirror = true;
        const pParsed = parseTvvnFindexHtml(pRes.body, pRes.finalUrl, cleanLetter || undefined);
        for (const item of pParsed.items) {
          const prev = allFound.get(item.catId);
          if (!prev || item.companyCount > prev.companyCount) {
            allFound.set(item.catId, item);
          }
        }
      }
    }
  }

  // Save regions & synced /findex categories into TaxonomyItem without schema changes
  await prisma.$transaction(async (tx) => {
    for (const r of TVVN_PRIORITY_REGIONS) {
      const code = `${TVVN_REGION_PREFIX}${r.code}`;
      await tx.taxonomyItem.upsert({
        where: { type_code: { type: 'REGION', code } },
        update: { name: r.name, url: `${TVVN_ORIGIN}/srch/${encodeURIComponent(r.slug)}/doanh_nghi%E1%BB%87p.html?page=1` },
        create: {
          type: 'REGION',
          code,
          name: r.name,
          url: `${TVVN_ORIGIN}/srch/${encodeURIComponent(r.slug)}/doanh_nghi%E1%BB%87p.html?page=1`,
        },
      });
    }

    await tx.taxonomyItem.upsert({
      where: { type_code: { type: 'CATEGORY', code: `${TVVN_CAT_PREFIX}psearch-email` } },
      update: {
        name: 'Danh bạ công ty có Email (/psearch/email.html)',
        url: `${TVVN_ORIGIN}/psearch/email.html?page=1`,
      },
      create: {
        type: 'CATEGORY',
        code: `${TVVN_CAT_PREFIX}psearch-email`,
        name: 'Danh bạ công ty có Email (/psearch/email.html)',
        url: `${TVVN_ORIGIN}/psearch/email.html?page=1`,
      },
    });

    for (const item of Array.from(allFound.values())) {
      const meta = encodeFindexMeta({
        letter: item.letter,
        companyCount: item.companyCount,
        isParentBold: item.isParentBold,
      });
      await tx.taxonomyItem.upsert({
        where: { type_code: { type: 'CATEGORY', code: item.code } },
        update: {
          name: item.name,
          url: item.url,
          parentCode: meta,
        },
        create: {
          type: 'CATEGORY',
          code: item.code,
          name: item.name,
          url: item.url,
          parentCode: meta,
        },
      });
    }
  });

  const grouped = await getTvvnTaxonomyGrouped();
  return {
    ...grouped,
    syncedCount: allFound.size,
    totalPagesDetected,
    usedMirror,
  };
}

export async function getTvvnTaxonomyGrouped(): Promise<{
  regions: TaxonomyItemData[];
  categories: TaxonomyItemData[];
}> {
  const rows = await prisma.taxonomyItem.findMany({
    where: {
      OR: [
        { type: 'REGION', code: { startsWith: TVVN_REGION_PREFIX } },
        { type: 'CATEGORY', code: { startsWith: TVVN_FINDEX_PREFIX } },
        { type: 'CATEGORY', code: { startsWith: TVVN_CAT_PREFIX } },
      ],
    },
    orderBy: { name: 'asc' },
  });

  if (rows.length === 0) {
    return syncTrangVangVietNamTaxonomy();
  }

  const regions: TaxonomyItemData[] = rows
    .filter((r) => r.type === 'REGION')
    .map((r) => ({
      id: r.id,
      type: 'REGION',
      code: r.code,
      name: r.name,
      url: r.url,
    }));

  const findexRows: TaxonomyItemData[] = rows
    .filter((r) => r.type === 'CATEGORY' && r.code.startsWith(TVVN_FINDEX_PREFIX))
    .map((r) => {
      const meta = parseFindexMeta(r.parentCode);
      return {
        id: r.id,
        type: 'CATEGORY' as const,
        code: r.code,
        name: r.name,
        url: r.url,
        companyCount: meta.companyCount ?? 0,
        letter: meta.letter,
        isParentBold: meta.isParentBold,
      };
    })
    .sort((a, b) => (b.companyCount ?? 0) - (a.companyCount ?? 0));

  const legacyRows: TaxonomyItemData[] = rows
    .filter(
      (r) =>
        r.type === 'CATEGORY' &&
        r.code.startsWith(TVVN_CAT_PREFIX) &&
        (findexRows.length === 0 || r.code === `${TVVN_CAT_PREFIX}psearch-email`)
    )
    .map((r) => ({
      id: r.id,
      type: 'CATEGORY' as const,
      code: r.code,
      name: r.name,
      url: r.url,
      companyCount: null,
      letter: null,
      isParentBold: false,
    }));

  return {
    regions,
    categories: findexRows.length > 0 ? [...legacyRows, ...findexRows] : legacyRows,
  };
}

export async function syncTrangVangVietNamTaxonomy(): Promise<{
  regions: TaxonomyItemData[];
  categories: TaxonomyItemData[];
}> {
  const regionUpserts = TVVN_PRIORITY_REGIONS.map((r) => ({
    type: 'REGION' as const,
    code: `${TVVN_REGION_PREFIX}${r.code}`,
    name: r.name,
    url: `${TVVN_ORIGIN}/srch/${encodeURIComponent(r.slug)}/doanh_nghi%E1%BB%87p.html?page=1`,
  }));

  const categoryMap = new Map<string, { type: 'CATEGORY'; code: string; name: string; url: string }>();
  for (const c of TVVN_DEFAULT_CATEGORIES) {
    categoryMap.set(`${TVVN_CAT_PREFIX}${c.code}`, {
      type: 'CATEGORY',
      code: `${TVVN_CAT_PREFIX}${c.code}`,
      name: c.name,
      url:
        c.code === 'psearch-email'
          ? `${TVVN_ORIGIN}/psearch/email.html?page=1`
          : `${TVVN_ORIGIN}/srch/tp._h%E1%BB%93_ch%C3%AD_minh_(tphcm)/${encodeURIComponent(c.keyword.replace(/\s+/g, '_'))}.html?page=1`,
    });
  }

  // Opportunistically merge live categories from homepage when reachable without Cloudflare block
  try {
    const home = await fetchTvvnResilient(`${TVVN_ORIGIN}/`, { maxRetries: 1, headerTimeoutMs: 7000 });
    if (home.ok && !isTvvnCloudflareBlocked(home.status, home.body)) {
      const $ = cheerio.load(home.body);
      $('a[href*="/categories/"]').each((_, a) => {
        const href = $(a).attr('href') || '';
        const name = cleanTvvnText($(a).text());
        const m = href.match(/\/categories\/([^/?#]+?)(?:\.html)?$/i);
        if (m?.[1] && name.length >= 3) {
          const slug = m[1].toLowerCase();
          const code = `${TVVN_CAT_PREFIX}${slug}`;
          if (!categoryMap.has(code)) {
            categoryMap.set(code, {
              type: 'CATEGORY',
              code,
              name,
              url: new URL(href, TVVN_ORIGIN).toString(),
            });
          }
        }
      });
    }
  } catch {
    // Fallback cleanly to curated 34 sectors
  }

  const allItems = [...regionUpserts, ...Array.from(categoryMap.values())];
  await prisma.$transaction(async (tx) => {
    for (const item of allItems) {
      await tx.taxonomyItem.upsert({
        where: { type_code: { type: item.type, code: item.code } },
        update: { name: item.name, url: item.url },
        create: { type: item.type, code: item.code, name: item.name, url: item.url },
      });
    }
  });

  const saved = await prisma.taxonomyItem.findMany({
    where: {
      OR: [
        { type: 'REGION', code: { startsWith: TVVN_REGION_PREFIX } },
        { type: 'CATEGORY', code: { startsWith: TVVN_CAT_PREFIX } },
      ],
    },
    orderBy: { name: 'asc' },
  });

  return {
    regions: saved
      .filter((r) => r.type === 'REGION')
      .map((r) => ({ id: r.id, type: 'REGION', code: r.code, name: r.name, url: r.url })),
    categories: saved
      .filter((r) => r.type === 'CATEGORY')
      .map((r) => ({ id: r.id, type: 'CATEGORY', code: r.code, name: r.name, url: r.url })),
  };
}

export async function previewTrangVangVietNam(params: {
  provinceSlug?: string;
  categorySlug?: string;
  keyword?: string;
  directUrl?: string;
  useChrome9222?: boolean;
  allowTvvnCfBridge?: boolean;
}): Promise<{
  totalEstimate: number | null;
  pageUrl: string;
  items: PreviewBusinessItem[];
  warningNote?: string;
}> {
  const allowBridge = params.allowTvvnCfBridge !== false;

  if (params.directUrl?.trim()) {
    const parsed = parseTrangVangVietNamUrl(params.directUrl);
    if (parsed.kind === 'DETAIL' && parsed.detailUrl) {
      let detRes =
        params.useChrome9222 === true
          ? await fetchTvvnViaChromeBridge(parsed.detailUrl, {
              mode: 'LIST_NAV',
              actionLabel: '[Chrome 9222] Xem hồ sơ TrangVangVN',
            })
          : await fetchTvvnResilient(parsed.detailUrl, { maxRetries: 1 });
      if (isTvvnCloudflareBlocked(detRes.status, detRes.body) && allowBridge && params.useChrome9222 !== true) {
        diagnosticLogger.log({
          level: 'WARN',
          lane: 'CHROME_9222',
          source: 'TRANGVANGVIETNAM',
          code: 'CF_403_BLOCKED',
          message: '[CHROME_9222] Phát hiện Cloudflare HTTP 403 -> Đang tự động chuyển sang Cầu nối Chrome 9222...',
          url: parsed.detailUrl,
          httpStatus: 403,
        });
        detRes = await fetchTvvnViaChromeBridge(parsed.detailUrl, {
          mode: 'LIST_NAV',
          actionLabel: '[Chrome 9222] Vượt CF hồ sơ TrangVangVN',
        });
      }
      if (isTvvnCloudflareBlocked(detRes.status, detRes.body)) {
        return {
          totalEstimate: 0,
          pageUrl: parsed.detailUrl,
          items: [],
          warningNote:
            'www.trangvangvietnam.com đang yêu cầu xác nhận Cloudflare trên Chrome 9222. Hãy bấm "Mở Cầu Nối Vượt Cloudflare 403 Ngay" và xác nhận 1 lần.',
        };
      }
      if (!detRes.ok) {
        const diag = detRes.status === 0 ? ` (${detRes.error || 'NET_ERR'})` : '';
        throw new Error(`Không tải được hồ sơ trangvangvietnam.com (HTTP ${detRes.status}${diag}).`);
      }
      const det = parseTvvnDetailHtml(detRes.body, parsed.detailUrl);
      return {
        totalEstimate: 1,
        pageUrl: parsed.detailUrl,
        items: [
          {
            slug: parsed.detailUrl.split('/').pop() || 'detail',
            sourceDirectory: 'TRANGVANGVIETNAM',
            tv247ListingUrl: parsed.detailUrl,
            companyName: det.companyName,
            regionName: 'Việt Nam',
            categoryName: 'Tổng hợp',
            address: det.address,
            phone: det.phone,
            rawWebsiteUrl: det.rawWebsiteUrl,
            websiteUrl: det.websiteUrl,
            cleanDomain: det.cleanDomain,
            websiteStatus: det.websiteStatus,
            websiteSourceMethod: 'TVVN_DETAIL',
            directoryGmails: det.directGmails,
            directoryWorkEmails: det.directWorkEmails,
          },
        ],
      };
    }
  }

  const entry = buildTvvnEntryUrl({ ...params, page: 1 });
  let res =
    params.useChrome9222 === true
      ? await fetchTvvnViaChromeBridge(entry.url, {
          mode: 'LIST_NAV',
          actionLabel: `[Chrome 9222] Xem thử Trang Vàng VN: ${entry.categoryLabel}`,
        })
      : await fetchTvvnResilient(entry.url, { maxRetries: 1 });

  if (isTvvnCloudflareBlocked(res.status, res.body) && allowBridge && params.useChrome9222 !== true) {
    diagnosticLogger.log({
      level: 'WARN',
      lane: 'CHROME_9222',
      source: 'TRANGVANGVIETNAM',
      code: 'CF_403_BLOCKED',
      message:
        '[CHROME_9222] Phát hiện Cloudflare HTTP 403 trên Trang Vàng VN -> Đang tự động chuyển sang Cầu nối Chrome 9222 để vượt tường lửa...',
      url: entry.url,
      httpStatus: 403,
    });
    res = await fetchTvvnViaChromeBridge(entry.url, {
      mode: 'LIST_NAV',
      actionLabel: `[Chrome 9222] Vượt CF Trang Vàng VN: ${entry.categoryLabel}`,
    });
  }

  if (isTvvnCloudflareBlocked(res.status, res.body)) {
    return {
      totalEstimate: 0,
      pageUrl: entry.url,
      items: [],
      warningNote:
        'www.trangvangvietnam.com đang yêu cầu xác nhận Cloudflare. Hãy bấm "Mở Cầu Nối Vượt Cloudflare 403 Ngay" và xác nhận 1 lần trên cửa sổ Chrome 9222.',
    };
  }

  if (!res.ok) {
    const diag = res.status === 0 ? ` (${res.error || 'NET_ERR'})` : '';
    throw new Error(`Không kết nối được trangvangvietnam.com (HTTP ${res.status}${diag}).`);
  }

  const parsedList = parseTvvnListingCardsHtml(
    res.body,
    entry.url,
    entry.regionLabel,
    entry.categoryLabel
  );

  return {
    totalEstimate: parsedList.totalEstimate ?? parsedList.items.length,
    pageUrl: entry.url,
    items: parsedList.items.map((c) => ({
      slug: c.slug,
      sourceDirectory: 'TRANGVANGVIETNAM',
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
      websiteSourceMethod: 'TVVN_LIST',
      directoryGmails: c.directGmails,
      directoryWorkEmails: c.directWorkEmails,
    })),
  };
}

export async function checkTvvnHealth(): Promise<DirectorySourceHealthItem> {
  const startedAt = Date.now();
  try {
    const bridge = await isTvvnChromeBridgeReady();
    if (bridge.open && bridge.hasTvvnTab) {
      const bridgeRes = await fetchTvvnViaChromeBridge(`${TVVN_ORIGIN}/psearch/email.html?page=1`, {
        mode: 'DETAIL_FETCH',
        waitChallengeMs: 3000,
      });
      const latencyMs = Date.now() - startedAt;
      if (bridgeRes.ok && !isTvvnCloudflareBlocked(bridgeRes.status, bridgeRes.body)) {
        diagnosticLogger.resolveIssue('TRANGVANGVIETNAM', 'CF_403_BLOCKED');
        return {
          source: 'TRANGVANGVIETNAM',
          status: 'ONLINE',
          statusCode: bridgeRes.status || 200,
          latencyMs,
          recommendation: 'Trang Vàng VN: Đã thông suốt qua Cầu nối Chrome 9222 (HTTP 200).',
        };
      }
    }

    const res = await fetchTvvnResilient(`${TVVN_ORIGIN}/`, {
      headerTimeoutMs: 7000,
      bodyTimeoutMs: 6000,
      maxRetries: 0,
      minGateDelayOverrideMs: 0,
      maxGateDelayOverrideMs: 0,
      silentDiagnostic: true,
    });
    const latencyMs = Date.now() - startedAt;

    if (isTvvnCloudflareBlocked(res.status, res.body)) {
      return {
        source: 'TRANGVANGVIETNAM',
        status: 'CLOUDFLARE_BLOCKED',
        statusCode: res.status || 403,
        latencyMs,
        recommendation:
          'Cloudflare 403 đang bật trên HTTP trần. Bấm "Mở Cầu Nối Vượt Cloudflare 403 Ngay" để mở Chrome 9222 (lưu bền cookie cf_clearance).',
      };
    }

    if (res.ok) {
      return {
        source: 'TRANGVANGVIETNAM',
        status: latencyMs > 3500 ? 'SLOW' : 'ONLINE',
        statusCode: res.status,
        latencyMs,
        recommendation:
          latencyMs > 3500
            ? 'Trang Vàng Việt Nam phản hồi chậm, nên dùng chế độ An Toàn Đa Máy.'
            : 'Trang Vàng Việt Nam hoạt động bình thường.',
      };
    }

    return {
      source: 'TRANGVANGVIETNAM',
      status: res.status >= 500 ? 'UPSTREAM_502' : 'OFFLINE',
      statusCode: res.status,
      latencyMs,
      recommendation:
        res.status === 0
          ? `Trang Vàng Việt Nam: ${res.error || `HTTP 0 [${res.errorCode || 'NET_ERR'}]`}.`
          : `Trang Vàng Việt Nam phản hồi HTTP ${res.status}.`,
    };
  } catch (err) {
    return {
      source: 'TRANGVANGVIETNAM',
      status: 'OFFLINE',
      statusCode: 0,
      latencyMs: Date.now() - startedAt,
      recommendation: `Không thể kết nối tới www.trangvangvietnam.com (${
        err instanceof Error ? err.message : 'NET_ERR'
      }).`,
    };
  }
}

export async function streamHarvestTrangVangVietNamForTurbo(params: {
  batchId: string;
  provinceSlug?: string;
  categorySlug?: string;
  categoryUrl?: string;
  tvvnProvinceCodes?: string[];
  tvvnFindexAutoSweep?: boolean;
  keyword?: string;
  directUrl?: string;
  maxPages?: number;
  deepFetchListingDetail?: boolean;
  incrementalFastSkip?: boolean;
  knownIndex?: KnownEntityMemoryIndex;
  tv247PaceMode?: Tv247PaceMode;
  useChrome9222?: boolean;
  allowTvvnCfBridge?: boolean;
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
  tvvnOriginGate.setMode(params.tv247PaceMode ?? 'SINGLE_MACHINE');

  const incrementalFastSkip = params.incrementalFastSkip !== false;
  const activeKnownIndex = params.knownIndex ?? (await loadKnownEntityMemoryIndex());

  // Auto-sweep authentic /findex catalog (prioritizing bold parent industries with largest (N))
  if (params.tvvnFindexAutoSweep) {
    let totalPagesScanned = 0;
    let totalCompaniesSaved = 0;
    let totalWebsitesQueued = 0;
    let totalDirectGmailsSaved = 0;
    let totalSkippedOld = 0;

    let findexCatRows = await prisma.taxonomyItem.findMany({
      where: { type: 'CATEGORY', code: { startsWith: TVVN_FINDEX_PREFIX } },
    });
    if (findexCatRows.length < 20) {
      params.onLog?.(formatTimeLog('[TVVN /findex] Chưa có đủ mục lục -> Đang đồng bộ nhanh từ /findex (mirror /cate)...'));
      await syncTvvnFindexCatalog({ maxPages: 4, useChrome9222: params.useChrome9222 });
      findexCatRows = await prisma.taxonomyItem.findMany({
        where: { type: 'CATEGORY', code: { startsWith: TVVN_FINDEX_PREFIX } },
      });
    }

    const sortedCats = findexCatRows
      .filter((c) => Boolean(c.url))
      .map((c) => ({ ...c, meta: parseFindexMeta(c.parentCode) }))
      .sort((a, b) => {
        if (a.meta.isParentBold !== b.meta.isParentBold) return a.meta.isParentBold ? -1 : 1;
        return (b.meta.companyCount ?? 0) - (a.meta.companyCount ?? 0);
      })
      .slice(0, 15);

    params.onLog?.(
      formatTimeLog(
        `[TVVN /findex AUTO] Bắt đầu quét vét ${sortedCats.length} ngành cấp cha đông doanh nghiệp nhất (tối đa ${params.maxPages ?? 5} trang/ngành).`
      )
    );

    for (const cat of sortedCats) {
      if (params.signal?.aborted || isGlobalStopRequested()) break;
      const subRes = await streamHarvestTrangVangVietNamForTurbo({
        ...params,
        knownIndex: activeKnownIndex,
        tvvnFindexAutoSweep: false,
        categorySlug: cat.code,
        categoryUrl: cat.url || undefined,
        directUrl: undefined,
      });
      totalPagesScanned += subRes.pagesScanned;
      totalCompaniesSaved += subRes.companiesSaved;
      totalWebsitesQueued += subRes.websitesQueued;
      totalDirectGmailsSaved += subRes.directGmailsSaved;
      totalSkippedOld += subRes.skippedOldCount;
    }

    return {
      pagesScanned: totalPagesScanned,
      companiesSaved: totalCompaniesSaved,
      websitesQueued: totalWebsitesQueued,
      directGmailsSaved: totalDirectGmailsSaved,
      skippedOldCount: totalSkippedOld,
    };
  }

  // Native /categories/{id}/{slug}.html + optional real /cateprovinces/ filter (zero fake /srch/)
  let resolvedCatUrl = params.categoryUrl?.trim() || '';
  if (!resolvedCatUrl && params.categorySlug?.startsWith(TVVN_FINDEX_PREFIX)) {
    const dbCat = await prisma.taxonomyItem.findUnique({
      where: { type_code: { type: 'CATEGORY', code: params.categorySlug } },
    });
    if (dbCat?.url) resolvedCatUrl = dbCat.url;
  }

  const maxPages = Math.max(1, params.maxPages ?? 50);
  const deepFetchDetail = params.deepFetchListingDetail !== false;
  const allowBridge = params.allowTvvnCfBridge !== false;

  const initialBridge = allowBridge ? await isTvvnChromeBridgeReady() : { open: false, hasTvvnTab: false };
  let usingCfBridge = Boolean(
    params.useChrome9222 === true || (allowBridge && initialBridge.open && initialBridge.hasTvvnTab)
  );

  if (
    resolvedCatUrl &&
    params.tvvnProvinceCodes &&
    params.tvvnProvinceCodes.length > 0 &&
    !params.directUrl?.trim()
  ) {
    const firstRes = await fetchTvvnOrMirrorHtml(resolvedCatUrl, {
      useChrome9222: usingCfBridge,
      allowBridge,
      maxRetries: 0,
      signal: params.signal,
    });
    if (firstRes.usedBridge) usingCfBridge = true;
    if (!firstRes.ok) {
      params.onLog?.(formatTimeLog(`[TVVN] Không tải được trang ngành gốc ${resolvedCatUrl} (HTTP ${firstRes.status}).`));
      return { pagesScanned: 0, companiesSaved: 0, websitesQueued: 0, directGmailsSaved: 0, skippedOldCount: 0 };
    }
    const provinceLinks = extractTvvnCateProvinceLinks(firstRes.body, firstRes.finalUrl);
    const wantedBare = new Set(
      params.tvvnProvinceCodes.map((c) => c.replace(TVVN_REGION_PREFIX, '').trim().toLowerCase())
    );
    const matchedLinks = provinceLinks.filter((pl) => pl.provinceCode && wantedBare.has(pl.provinceCode));

    if (matchedLinks.length === 0) {
      diagnosticLogger.log({
        level: 'INFO',
        lane: 'LANE1_DIR',
        source: 'TRANGVANGVIETNAM',
        code: 'TVVN_PROVINCE_LINK_SKIPPED',
        message: `Trang ngành ${resolvedCatUrl} không có link /cateprovinces/ khớp với các tỉnh đã chọn -> Bỏ qua tức thì (0 URL /srch/ rỗng).`,
        url: resolvedCatUrl,
      });
      return { pagesScanned: 0, companiesSaved: 0, websitesQueued: 0, directGmailsSaved: 0, skippedOldCount: 0 };
    }

    let pScanned = 0;
    let cSaved = 0;
    let wQueued = 0;
    let dSaved = 0;
    let sSkipped = 0;
    for (const ml of matchedLinks) {
      if (params.signal?.aborted || isGlobalStopRequested()) break;
      const r = await streamHarvestTrangVangVietNamForTurbo({
        ...params,
        knownIndex: activeKnownIndex,
        useChrome9222: usingCfBridge,
        tvvnProvinceCodes: undefined,
        categoryUrl: undefined,
        directUrl: ml.url,
      });
      pScanned += r.pagesScanned;
      cSaved += r.companiesSaved;
      wQueued += r.websitesQueued;
      dSaved += r.directGmailsSaved;
      sSkipped += r.skippedOldCount;
    }
    return {
      pagesScanned: pScanned,
      companiesSaved: cSaved,
      websitesQueued: wQueued,
      directGmailsSaved: dSaved,
      skippedOldCount: sSkipped,
    };
  }

  let pagesScanned = 0;
  let companiesSaved = 0;
  let websitesQueued = 0;
  let directGmailsSaved = 0;
  let skippedOldCount = 0;
  let consecutiveZeroNewPages = 0;

  const siteIdByDedupeKey = activeKnownIndex.siteIdByDedupeKey;
  const knownCanonicalGmails = activeKnownIndex.knownCanonicalGmails;
  const ramWriteQueue = new DynamicWorkerQueue<() => Promise<void>>(
    async (task) => {
      await task();
    },
    { concurrency: 1, signal: params.signal }
  );

  let prevPageListingSig = '';
  let activeEntryUrlOverride: string | null = null;
  const effectiveDirectUrl = params.directUrl?.trim() || resolvedCatUrl || undefined;

  const resolvePageEntry = (pageNum: number) => {
    const base = buildTvvnEntryUrl({
      provinceSlug: params.provinceSlug,
      categorySlug: params.categorySlug,
      keyword: params.keyword,
      directUrl: effectiveDirectUrl,
      page: pageNum,
    });
    if (activeEntryUrlOverride) {
      try {
        const u = new URL(activeEntryUrlOverride);
        u.searchParams.set('page', String(pageNum));
        return { ...base, url: u.toString() };
      } catch {
        // fallback to base URL
      }
    }
    return base;
  };

  for (let page = 1; page <= maxPages; page += 1) {
    if (params.signal?.aborted || isGlobalStopRequested()) break;
    while (params.isPaused?.() && !params.signal?.aborted) {
      await sleep(150);
    }

    let entry = resolvePageEntry(page);

    if (page === 1 && isTvvnDedupeableListPath(entry.url)) {
      const claim = tryClaimTvvnFirstPageUrl(params.batchId, entry.url);
      if (!claim.claimed) {
        const msg = `[TVVN DEDUPE] Đã quét URL trang 1 trong cùng phiên: ${claim.normalizedKey} -> Bỏ qua để tiết kiệm lượt điều hướng Chrome 9222.`;
        params.onLog?.(formatTimeLog(msg));
        diagnosticLogger.log({
          level: 'INFO',
          lane: 'LANE1_DIR',
          source: 'TRANGVANGVIETNAM',
          code: 'TVVN_DUPLICATE_FIRST_PAGE_SKIPPED',
          message: msg,
          url: entry.url,
        });
        break;
      }
    }

    const smartRes = await fetchTvvnOrMirrorHtml(entry.url, {
      useChrome9222: usingCfBridge,
      allowBridge,
      mode: 'LIST_NAV',
      actionLabel: `[TVVN] Trang ${page}: ${entry.categoryLabel}`,
      signal: params.signal,
      onRetryLog: params.onLog,
    });
    let listRes: { ok: boolean; status: number; body: string; error?: string } = smartRes;
    if (smartRes.usedBridge) usingCfBridge = true;
    if (smartRes.usedMirror && smartRes.finalUrl) {
      entry = { ...entry, url: smartRes.finalUrl };
      if (!activeEntryUrlOverride) activeEntryUrlOverride = smartRes.finalUrl;
    }

    if (isTvvnCloudflareBlocked(listRes.status, listRes.body) && allowBridge && !usingCfBridge) {
      usingCfBridge = true;
      const bridgeMsg =
        '[CHROME_9222] Phát hiện Cloudflare HTTP 403 trên Trang Vàng VN -> Đang tự động chuyển sang Cầu nối Chrome 9222 để vượt tường lửa...';
      params.onLog?.(formatTimeLog(bridgeMsg));
      diagnosticLogger.log({
        level: 'WARN',
        lane: 'CHROME_9222',
        source: 'TRANGVANGVIETNAM',
        code: 'CF_403_BLOCKED',
        message: bridgeMsg,
        url: entry.url,
        httpStatus: 403,
      });
      listRes = await fetchTvvnViaChromeBridge(entry.url, {
        mode: 'LIST_NAV',
        actionLabel: `[TVVN] Vượt CF Trang ${page}: ${entry.categoryLabel}`,
      });
    }

    if (isTvvnCloudflareBlocked(listRes.status, listRes.body)) {
      params.onLog?.(
        formatTimeLog(
          `[TVVN CLOUDFLARE 403] Máy chủ trangvangvietnam.com chưa vượt được xác nhận Cloudflare tại trang ${page}. Dừng nhánh TVVN an toàn.`
        )
      );
      break;
    }

    if (!listRes.ok) {
      params.onLog?.(
        formatTimeLog(`[TVVN HTTP ${listRes.status}] Bỏ qua trang ${page}: ${listRes.error || 'Lỗi mạng'}`)
      );
      break;
    }

    let parsed = parseTvvnListingCardsHtml(
      listRes.body,
      entry.url,
      entry.regionLabel,
      entry.categoryLabel
    );

    if (
      parsed.items.length === 0 &&
      page === 1 &&
      !params.directUrl?.trim() &&
      !resolvedCatUrl &&
      !params.categorySlug?.startsWith(TVVN_FINDEX_PREFIX)
    ) {
      const fallbackUrls: string[] = [];
      const discoveredLinks = extractTvvnCategoryLinksFromHtml(listRes.body);
      const cateProvinceLink = discoveredLinks.find((l) => l.url.includes('/cateprovinces/'));
      if (cateProvinceLink?.url && cateProvinceLink.url !== entry.url) {
        fallbackUrls.push(cateProvinceLink.url);
      }

      const rawCatCode = (params.categorySlug || '').replace(TVVN_CAT_PREFIX, '').trim();
      const rawRegionCode = (params.provinceSlug || '').replace(TVVN_REGION_PREFIX, '').trim();
      const regionObj = TVVN_PRIORITY_REGIONS.find(
        (r) =>
          r.code === rawRegionCode ||
          r.slug === rawRegionCode ||
          r.name.toLowerCase() === rawRegionCode.toLowerCase()
      );
      const provSlug =
        regionObj?.slug ||
        (rawRegionCode
          ? rawRegionCode.toLowerCase().trim().replace(/\s+/g, '_')
          : 'tp._hồ_chí_minh_(tphcm)');
      const catObj = TVVN_DEFAULT_CATEGORIES.find((c) => c.code === rawCatCode);
      const kwPlan = resolveTvvnNormalizedKeywords(
        params.keyword?.trim() || catObj?.keyword || '',
        rawCatCode
      );
      for (const altKw of kwPlan.fallbacks) {
        const altSlug = altKw.toLowerCase().trim().replace(/\s+/g, '_');
        const altUrl = `${TVVN_ORIGIN}/srch/${encodeURIComponent(provSlug)}/${encodeURIComponent(altSlug)}.html?page=1`;
        if (altUrl !== entry.url && !fallbackUrls.includes(altUrl)) {
          fallbackUrls.push(altUrl);
        }
      }

      for (const candidateUrl of fallbackUrls.slice(0, 2)) {
        if (params.signal?.aborted || isGlobalStopRequested()) break;
        if (isTvvnDedupeableListPath(candidateUrl)) {
          const fbClaim = tryClaimTvvnFirstPageUrl(params.batchId, candidateUrl);
          if (!fbClaim.claimed) {
            const msg = `[TVVN DEDUPE] URL dự phòng trang 1 đã quét trong phiên: ${fbClaim.normalizedKey} -> Bỏ qua.`;
            params.onLog?.(formatTimeLog(msg));
            diagnosticLogger.log({
              level: 'INFO',
              lane: 'LANE1_DIR',
              source: 'TRANGVANGVIETNAM',
              code: 'TVVN_DUPLICATE_FIRST_PAGE_SKIPPED',
              message: msg,
              url: candidateUrl,
            });
            continue;
          }
        }
        const fbRes = usingCfBridge
          ? await fetchTvvnViaChromeBridge(candidateUrl, {
              mode: 'LIST_NAV',
              actionLabel: `[TVVN Fallback] ${entry.categoryLabel}`,
            })
          : await fetchTvvnResilient(candidateUrl, {
              signal: params.signal,
              maxRetries: 0,
            });
        if (!fbRes.ok || isTvvnCloudflareBlocked(fbRes.status, fbRes.body)) continue;
        const fbParsed = parseTvvnListingCardsHtml(
          fbRes.body,
          candidateUrl,
          entry.regionLabel,
          entry.categoryLabel
        );
        if (fbParsed.items.length > 0) {
          activeEntryUrlOverride = candidateUrl;
          entry = { ...entry, url: candidateUrl };
          listRes = fbRes;
          parsed = fbParsed;
          diagnosticLogger.log({
            level: 'INFO',
            lane: 'LANE1_DIR',
            source: 'TRANGVANGVIETNAM',
            code: 'TVVN_FALLBACK_HIT',
            message: `Tự động chuyển URL dự phòng thành công (+${fbParsed.items.length} DN): ${candidateUrl}`,
            url: candidateUrl,
            httpStatus: fbRes.status,
          });
          break;
        }
      }
    }

    if (parsed.items.length === 0) {
      diagnosticLogger.log({
        level: 'INFO',
        lane: 'LANE1_DIR',
        source: 'TRANGVANGVIETNAM',
        code: 'ZERO_COMPANIES_ON_PAGE',
        message: `Trang Vàng VN (${entry.regionLabel} / ${entry.categoryLabel}) trang ${page} không có doanh nghiệp (${listRes.body.length} bytes).`,
        url: entry.url,
        httpStatus: listRes.status,
      });
      break;
    }

    const curListingSig = parsed.items
      .map((x) => x.listingUrl)
      .sort()
      .join('|');
    if (prevPageListingSig && curListingSig === prevPageListingSig) {
      break;
    }
    prevPageListingSig = curListingSig;

    pagesScanned += 1;

    let pageCompaniesSaved = 0;
    let pageSkippedOld = 0;
    const STREAM_CHUNK_SIZE = 5;
    let cloudflareStoppedMidPage = false;

    for (let cIdx = 0; cIdx < parsed.items.length; cIdx += STREAM_CHUNK_SIZE) {
      if (params.signal?.aborted || isGlobalStopRequested() || cloudflareStoppedMidPage) break;
      const chunk = parsed.items.slice(cIdx, cIdx + STREAM_CHUNK_SIZE);

      if (deepFetchDetail) {
        const needDetail: typeof chunk = [];
        for (const card of chunk) {
          const skipCheck = shouldSkipTvvnDetailFetch(card, activeKnownIndex);
          if (skipCheck.skip) {
            if (skipCheck.reason === 'KNOWN_IN_DB') {
              pageSkippedOld += 1;
              skippedOldCount += 1;
            }
            continue;
          }
          needDetail.push(card);
        }

        if (needDetail.length > 0 && !params.signal?.aborted) {
          const applyDetailHtml = (card: (typeof chunk)[number], body: string) => {
            const det = parseTvvnDetailHtml(body, card.listingUrl, card.companyName);
            if (!card.websiteUrl && det.websiteUrl) {
              card.rawWebsiteUrl = det.rawWebsiteUrl;
              card.websiteUrl = det.websiteUrl;
              card.cleanDomain = det.cleanDomain;
              card.websiteStatus = det.websiteStatus;
            }
            const gmMap = new Map(card.directGmails.map((g) => [g.canonicalGmail, g]));
            for (const g of det.directGmails) gmMap.set(g.canonicalGmail, g);
            card.directGmails = Array.from(gmMap.values());
            card.directWorkEmails = Array.from(
              new Set([...card.directWorkEmails, ...det.directWorkEmails])
            );
            if (!card.address && det.address) card.address = det.address;
            if (!card.phone && det.phone) card.phone = det.phone;
          };

          if (usingCfBridge) {
            const batchResults = await fetchTvvnDetailsBatchViaChromeBridge(
              needDetail.map((c) => c.listingUrl),
              {
                concurrency: 3,
                minJitterMs: 180,
                maxJitterMs: 350,
                signal: params.signal,
              }
            );
            for (let i = 0; i < needDetail.length; i += 1) {
              const card = needDetail[i];
              const detRes = batchResults[i];
              if (!detRes) continue;
              if (detRes.challengeBlocked || isTvvnCloudflareBlocked(detRes.status, detRes.body)) {
                cloudflareStoppedMidPage = true;
                continue;
              }
              if (!detRes.ok) continue;
              applyDetailHtml(card, detRes.body);
            }
          } else {
            await runConcurrent(
              needDetail,
              async (card) => {
                if (params.signal?.aborted || isGlobalStopRequested() || cloudflareStoppedMidPage) {
                  return;
                }
                const detRes = await withHardTimeout(
                  fetchTvvnResilient(card.listingUrl, {
                    maxRetries: 1,
                    totalTimeoutMs: 14000,
                    signal: params.signal,
                    onRetryLog: params.onLog,
                  }),
                  18000,
                  undefined,
                  null as unknown as Awaited<ReturnType<typeof fetchTvvnResilient>>
                ).catch(() => null);
                if (!detRes) return;
                if (isTvvnCloudflareBlocked(detRes.status, detRes.body)) {
                  cloudflareStoppedMidPage = true;
                  return;
                }
                if (!detRes.ok) return;
                applyDetailHtml(card, detRes.body);
              },
              { concurrency: 3, minDelayMs: 30, maxDelayMs: 90 }
            );
          }
        }
      }

      if (!params.signal?.aborted) {
        await new Promise<void>((resolveDone) => {
          const onAbort = () => resolveDone();
          params.signal?.addEventListener('abort', onAbort, { once: true });
          ramWriteQueue.push(async () => {
            try {
              const newWebsites: TurboDiscoveredWebsiteItem[] = [];
              const newDirectEmails: TurboDiscoveredDirectEmail[] = [];

              await prisma.$transaction(async (tx) => {
                for (const biz of chunk) {
                  const dedupeKey = biz.cleanDomain || biz.listingUrl;
                  let siteId = siteIdByDedupeKey.get(dedupeKey);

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
                          sourceDirectory: 'TRANGVANGVIETNAM',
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
                          foundOrigin: 'TVVN_DIRECT',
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
      }
    }

    params.onPageDone?.({
      page,
      totalPages: maxPages,
      companiesSaved,
      pageCompaniesSaved,
      pageSkippedOld,
    });
    params.onLog?.(
      formatTimeLog(
        `[TVVN] Trang ${page}: +${parsed.items.length} hồ sơ, bỏ qua cũ ${pageSkippedOld}, tích lũy ${companiesSaved} DN mới, +${directGmailsSaved} Email.`
      )
    );

    if (parsed.items.length >= 10 && pageCompaniesSaved === 0) {
      consecutiveZeroNewPages += 1;
    } else if (pageCompaniesSaved > 0) {
      consecutiveZeroNewPages = 0;
    }
    if (incrementalFastSkip && consecutiveZeroNewPages >= 2) {
      const skipMsg = `[FAST-SKIP] TVVN ${entry.regionLabel} / ${entry.categoryLabel}: 2 trang liên tiếp không có DN mới -> Đã có đủ dữ liệu ở đợt trước -> Chuyển ngay sang danh mục mới.`;
      params.onLog?.(formatTimeLog(skipMsg));
      diagnosticLogger.log({
        level: 'INFO',
        lane: 'LANE1_DIR',
        source: 'TRANGVANGVIETNAM',
        code: 'INCREMENTAL_FAST_SKIP',
        message: skipMsg,
        url: entry.url,
      });
      break;
    }

    if (cloudflareStoppedMidPage || page >= maxPages) break;
    if (parsed.items.length < 5 && !parsed.hasNextPage) break;
  }

  ramWriteQueue.markProducerDone();
  await ramWriteQueue.waitIdle();
  return { pagesScanned, companiesSaved, websitesQueued, directGmailsSaved, skippedOldCount };
}
