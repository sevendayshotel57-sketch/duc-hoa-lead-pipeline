import * as cheerio from 'cheerio';
import { ensureSqliteWalMode, prisma } from '@/lib/prisma';
import {
  DynamicWorkerQueue,
  cddnAuthOriginGate,
  fetchCddnResilient,
  formatTimeLog,
  isGlobalStopRequested,
  runConcurrent,
  sleep,
  type Tv247PaceMode,
} from '@/lib/async-queue';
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
import {
  loadKnownEntityMemoryIndex,
  type KnownEntityMemoryIndex,
} from '@/lib/known-entity-index';
import { diagnosticLogger } from '@/lib/diagnostic-logger';
import type {
  CddnAuthStatus,
  DirectorySourceHealthItem,
  PreviewBusinessItem,
  TaxonomyItemData,
} from '@/types/tv247';
import type {
  TurboDiscoveredDirectEmail,
  TurboDiscoveredWebsiteItem,
} from '@/services/trangvang247.service';

export const CDDN_ORIGIN = 'https://congdongdoanhnghiep.vn';
export const CDDN_REGION_PREFIX = 'CDDN_REGION_';
export const CDDN_CAT_PREFIX = 'CDDN_CAT_';

const APP_KEY_CDDN_COOKIE = 'cddn_auth_cookie';
const APP_KEY_CDDN_UA = 'cddn_auth_ua';
const APP_KEY_CDDN_USER_LABEL = 'cddn_auth_user_label';
const APP_KEY_CDDN_VERIFIED_AT = 'cddn_auth_verified_at';
const SAMPLE_VERIFY_PROFILE_URL = `${CDDN_ORIGIN}/doanh-nghiep/dich-vu-bao-ve-bach-thang`;

export const CDDN_DEFAULT_REGIONS: Array<{ code: string; name: string; kvName: string }> = [
  { code: 'ho-chi-minh', name: 'TP. Hồ Chí Minh', kvName: 'Hồ Chí Minh' },
  { code: 'tay-ninh', name: 'Tây Ninh', kvName: 'Tây Ninh' },
  { code: 'dong-nai', name: 'Đồng Nai', kvName: 'Đồng Nai' },
  { code: 'ha-noi', name: 'Hà Nội', kvName: 'Hà Nội' },
  { code: 'hai-phong', name: 'Hải Phòng', kvName: 'Hải Phòng' },
  { code: 'da-nang', name: 'Đà Nẵng', kvName: 'Đà Nẵng' },
  { code: 'can-tho', name: 'Cần Thơ', kvName: 'Cần Thơ' },
  { code: 'bac-ninh', name: 'Bắc Ninh', kvName: 'Bắc Ninh' },
  { code: 'an-giang', name: 'An Giang', kvName: 'An Giang' },
  { code: 'ca-mau', name: 'Cà Mau', kvName: 'Cà Mau' },
  { code: 'cao-bang', name: 'Cao Bằng', kvName: 'Cao Bằng' },
  { code: 'dak-lak', name: 'Đắk Lắk', kvName: 'Đắk Lắk' },
  { code: 'dien-bien', name: 'Điện Biên', kvName: 'Điện Biên' },
  { code: 'dong-thap', name: 'Đồng Tháp', kvName: 'Đồng Tháp' },
  { code: 'gia-lai', name: 'Gia Lai', kvName: 'Gia Lai' },
  { code: 'ha-tinh', name: 'Hà Tĩnh', kvName: 'Hà Tĩnh' },
  { code: 'hue', name: 'Huế', kvName: 'Huế' },
  { code: 'hung-yen', name: 'Hưng Yên', kvName: 'Hưng Yên' },
  { code: 'khanh-hoa', name: 'Khánh Hòa', kvName: 'Khánh Hòa' },
  { code: 'lai-chau', name: 'Lai Châu', kvName: 'Lai Châu' },
  { code: 'lam-dong', name: 'Lâm Đồng', kvName: 'Lâm Đồng' },
  { code: 'lang-son', name: 'Lạng Sơn', kvName: 'Lạng Sơn' },
  { code: 'lao-cai', name: 'Lào Cai', kvName: 'Lào Cai' },
  { code: 'nghe-an', name: 'Nghệ An', kvName: 'Nghệ An' },
  { code: 'ninh-binh', name: 'Ninh Bình', kvName: 'Ninh Bình' },
  { code: 'phu-tho', name: 'Phú Thọ', kvName: 'Phú Thọ' },
  { code: 'quang-ngai', name: 'Quảng Ngãi', kvName: 'Quảng Ngãi' },
  { code: 'quang-ninh', name: 'Quảng Ninh', kvName: 'Quảng Ninh' },
  { code: 'quang-tri', name: 'Quảng Trị', kvName: 'Quảng Trị' },
  { code: 'son-la', name: 'Sơn La', kvName: 'Sơn La' },
  { code: 'thai-nguyen', name: 'Thái Nguyên', kvName: 'Thái Nguyên' },
  { code: 'thanh-hoa', name: 'Thanh Hóa', kvName: 'Thanh Hóa' },
  { code: 'tuyen-quang', name: 'Tuyên Quang', kvName: 'Tuyên Quang' },
  { code: 'vinh-long', name: 'Vĩnh Long', kvName: 'Vĩnh Long' },
];

export const CDDN_DEFAULT_CATEGORIES: Array<{ code: string; name: string }> = [
  { code: 'CDDN_FULL_SITEMAP', name: 'Tất cả - Quét vét /doanh-nghiep & Sitemap VBC (/sitemap.xml)' },
  { code: 'bat-dong-san', name: 'Bất động sản' },
  { code: 'cong-nghe-thong-tin', name: 'Công nghệ thông tin' },
  { code: 'co-khi-che-tao', name: 'Cơ khí – Chế tạo' },
  { code: 'du-lich-khach-san', name: 'Du lịch – Khách sạn' },
  { code: 'det-may-da-giay', name: 'Dệt may – Da giày' },
  { code: 'giao-duc-dao-tao', name: 'Giáo dục – Đào tạo' },
  { code: 'hoa-chat-nhua', name: 'Hóa chất – Nhựa' },
  { code: 'khac', name: 'Khác' },
  { code: 'logistics-van-tai', name: 'Logistics – Vận tải' },
  { code: 'nong-nghiep-thuc-pham', name: 'Nông nghiệp – Thực phẩm' },
  { code: 'nang-luong', name: 'Năng lượng' },
  { code: 'thuong-mai-ban-le', name: 'Thương mại – Bán lẻ' },
  { code: 'thuy-san', name: 'Thủy sản' },
  { code: 'truyen-thong-quang-cao', name: 'Truyền thông – Quảng cáo' },
  { code: 'tai-chinh-ngan-hang', name: 'Tài chính – Ngân hàng' },
  { code: 'tu-van-dich-vu-doanh-nghiep', name: 'Tư vấn – Dịch vụ doanh nghiệp' },
  { code: 'xay-dung-vat-lieu', name: 'Xây dựng – Vật liệu' },
  { code: 'y-te-duoc-pham', name: 'Y tế – Dược phẩm' },
  { code: 'dien-dien-tu', name: 'Điện – Điện tử' },
  { code: 'do-go-noi-that', name: 'Đồ gỗ – Nội thất' },
];

export interface ParsedCddnEntry {
  kind: 'PROVINCE' | 'INDUSTRY' | 'MST_SEARCH' | 'PROFILE' | 'SITEMAP_ALL' | 'DIRECTORY_ALL' | 'INVALID';
  slug?: string;
  kv?: string;
  page?: number;
  url?: string;
}

export interface ParsedCddnProfile {
  profileUrl: string;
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
  isEmailLocked: boolean;
  hasEmailSection: boolean;
  maskedEmailDomain: string | null;
  directGmails: Array<{ canonicalGmail: string; email: string }>;
  directWorkEmails: string[];
}

function cleanCddnText(raw: string): string {
  return stripDecorativeEmoji(raw || '').replace(/\s+/g, ' ').trim();
}

function maskEmailProof(email: string): string {
  const [local = '', domain = ''] = email.trim().split('@');
  if (!domain) return '***';
  const head = local.slice(0, Math.min(2, local.length));
  return `${head}***@${domain}`;
}

export function normalizeCookieHeaderInput(raw: string): string {
  return (raw || '')
    .trim()
    .replace(/^Cookie:\s*/i, '')
    .split(/[;\r\n]+/)
    .map((part) => part.trim())
    .filter((part) => part.includes('='))
    .join('; ');
}

function countCookiesInHeader(cookieHeader: string): number {
  if (!cookieHeader.trim()) return 0;
  return cookieHeader
    .split(';')
    .map((p) => p.trim())
    .filter((p) => p.includes('=')).length;
}

async function loadStoredCddnSession(): Promise<{
  cookieHeader: string;
  userAgent: string;
  userLabel: string | null;
  verifiedAt: string | null;
}> {
  const rows = await prisma.appSetting.findMany({
    where: {
      key: {
        in: [
          APP_KEY_CDDN_COOKIE,
          APP_KEY_CDDN_UA,
          APP_KEY_CDDN_USER_LABEL,
          APP_KEY_CDDN_VERIFIED_AT,
        ],
      },
    },
  });
  const byKey = new Map(rows.map((r) => [r.key, r.value]));
  return {
    cookieHeader: byKey.get(APP_KEY_CDDN_COOKIE)?.trim() || '',
    userAgent: byKey.get(APP_KEY_CDDN_UA)?.trim() || '',
    userLabel: byKey.get(APP_KEY_CDDN_USER_LABEL)?.trim() || null,
    verifiedAt: byKey.get(APP_KEY_CDDN_VERIFIED_AT)?.trim() || null,
  };
}

export function parseCddnUrl(rawUrl: string): ParsedCddnEntry {
  const trimmed = rawUrl.trim();
  if (!trimmed) return { kind: 'INVALID' };
  const withProto = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `${CDDN_ORIGIN}/${trimmed.replace(/^\/+/, '')}`;

  let u: URL;
  try {
    u = new URL(withProto);
  } catch {
    return { kind: 'INVALID' };
  }

  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if (host !== 'congdongdoanhnghiep.vn') {
    return { kind: 'INVALID' };
  }

  const page = Math.max(1, Number(u.searchParams.get('trang') || u.searchParams.get('page') || '1') || 1);
  const segs = u.pathname.split('/').filter(Boolean);

  if (u.pathname === '/sitemap.xml') {
    return { kind: 'SITEMAP_ALL', url: u.toString() };
  }
  if (segs[0] === 'doanh-nghiep-tai' && segs[1]) {
    return { kind: 'PROVINCE', slug: segs.slice(1).join('/'), page, url: u.toString() };
  }
  if (segs[0] === 'nganh-nghe' && segs[1]) {
    return { kind: 'INDUSTRY', slug: segs[1], page, url: u.toString() };
  }
  if (segs[0] === 'ma-so-thue') {
    return {
      kind: 'MST_SEARCH',
      kv: u.searchParams.get('kv')?.trim() || '',
      page,
      url: u.toString(),
    };
  }
  if (segs[0] === 'doanh-nghiep' && segs[1]) {
    return { kind: 'PROFILE', slug: segs[1], url: u.toString() };
  }
  if (segs[0] === 'doanh-nghiep') {
    return { kind: 'DIRECTORY_ALL', page, url: u.toString() };
  }

  return { kind: 'DIRECTORY_ALL', page, url: u.toString() };
}

/**
 * Parses profile URLs (/doanh-nghiep/{slug}), MST URLs (/ma-so-thue/{slug}),
 * and ?trang=N pagination on congdongdoanhnghiep.vn list pages.
 */
export function parseCddnListHtml(
  html: string,
  pageUrl: string
): {
  profileUrls: string[];
  mstDetailUrls: string[];
  hasNextPage: boolean;
  nextPageUrl: string | null;
} {
  const $ = cheerio.load(html);
  $('footer, .site-footer, header, nav, script, style, noscript').remove();

  const u = new URL(pageUrl, CDDN_ORIGIN);
  const currentPage = Math.max(1, Number(u.searchParams.get('trang') || '1') || 1);

  const profileSet = new Set<string>();
  const mstSet = new Set<string>();
  let hasNextPage = false;
  let nextPageUrl: string | null = null;

  $('a[href]').each((_, a) => {
    const href = ($(a).attr('href') || '').trim();
    if (!href) return;
    let abs = '';
    try {
      abs = new URL(href, CDDN_ORIGIN).toString().split('#')[0];
    } catch {
      return;
    }
    const parsed = new URL(abs);
    if (parsed.hostname.replace(/^www\./, '').toLowerCase() !== 'congdongdoanhnghiep.vn') {
      return;
    }

    if (/^\/doanh-nghiep\/[^/]+$/i.test(parsed.pathname)) {
      profileSet.add(abs);
    } else if (/^\/ma-so-thue\/[^/]+$/i.test(parsed.pathname)) {
      mstSet.add(abs);
    }

    const trangParam = Number(parsed.searchParams.get('trang') || '0');
    if (trangParam > currentPage) {
      hasNextPage = true;
      if (!nextPageUrl || trangParam === currentPage + 1) {
        nextPageUrl = abs;
      }
    }
  });

  return {
    profileUrls: Array.from(profileSet),
    mstDetailUrls: Array.from(mstSet),
    hasNextPage,
    nextPageUrl,
  };
}

/**
 * Parses a /doanh-nghiep/{slug} profile page on congdongdoanhnghiep.vn.
 * Strictly removes footer/header/nav BEFORE scanning emails so VBC support email
 * (cddoanhnghiepvietnam@gmail.com) never leaks into company records.
 */
export function parseCddnProfileHtml(
  html: string,
  profileUrl: string,
  fallbackRegion = 'Việt Nam',
  fallbackCategory = 'Doanh nghiệp VBC'
): ParsedCddnProfile {
  const $ = cheerio.load(html);

  const pageHasLockUi =
    $('.locked').length > 0 ||
    $('.op-lock').text().includes('Đăng nhập') ||
    /Đăng nhập để xem đầy đủ thông tin liên hệ/i.test($('body').text());

  const hydrationEmails: string[] = [];
  if (!pageHasLockUi) {
    const nextDataText = ($('script#__NEXT_DATA__').html() || '').trim();
    const rscChunks = $('script')
      .map((_, el) => $(el).html() || '')
      .get()
      .filter((txt) => txt.includes('__next_f') || txt.includes('"email"'))
      .join('\n');
    const combinedScripts = `${nextDataText}\n${rscChunks}`
      .replace(/\\u0040/gi, '@')
      .replace(/\\x40/gi, '@')
      .replace(/\\u002e/gi, '.');

    for (const m of combinedScripts.matchAll(
      /"email"\s*:\s*"([^"\r\n\u2022*]+@[^"\r\n\u2022*]+)"/gi
    )) {
      const cand = m[1].trim();
      const lower = cand.toLowerCase();
      if (
        cand &&
        lower !== 'cddoanhnghiepvietnam@gmail.com' &&
        !lower.endsWith('@congdongdoanhnghiep.vn')
      ) {
        hydrationEmails.push(cand);
      }
    }
  }

  $('footer, .site-footer, header, nav, script, style, noscript').remove();

  const companyName = cleanCddnText($('h1').first().text()) || profileUrl.split('/').pop() || 'Doanh nghiệp';
  const mainHtml = $('main').first().html() || $('body').html() || '';
  const mainText = cleanCddnText($('main').first().text() || $('body').text());

  let address = null as string | null;
  let rawWebsiteUrl = null as string | null;
  let phone = null as string | null;
  let hasEmailSection = false;
  let isEmailLocked = false;
  let maskedEmailDomain: string | null = null;
  const rawProfileEmails: string[] = [...hydrationEmails];

  $('.pf-contact li').each((_, li) => {
    const label = cleanCddnText($(li).find('small').first().text()).toLowerCase();
    const fullLiText = cleanCddnText($(li).text().replace($(li).find('small').first().text(), ''));
    const lockedSpan = $(li).find('.locked').first();

    if (label.includes('trụ sở') || label.includes('địa chỉ')) {
      if (fullLiText) address = fullLiText;
    } else if (label.includes('website') || label.includes('web')) {
      const href = $(li).find('a[href]').first().attr('href') || fullLiText;
      const san = sanitizeOfficialCompanyWebsite(href);
      if (san.cleanDomain && san.websiteUrl) {
        rawWebsiteUrl = san.websiteUrl;
      }
    } else if (label.includes('điện thoại') || label.includes('phone')) {
      if (fullLiText && !/(\*{3,}|•{3,})/.test(fullLiText)) {
        phone = fullLiText;
      }
    } else if (label.includes('email')) {
      hasEmailSection = true;
      const rawEmailText = cleanCddnText(lockedSpan.length ? lockedSpan.text() : fullLiText);
      if (lockedSpan.length > 0 || /[\u2022*]{2,}@/.test(rawEmailText)) {
        isEmailLocked = true;
        const domMatch = rawEmailText.match(/@([a-z0-9.-]+\.[a-z]{2,})/i);
        if (domMatch?.[1]) maskedEmailDomain = domMatch[1].toLowerCase();
      } else if (rawEmailText) {
        rawProfileEmails.push(rawEmailText);
      }
    }
  });

  if (!rawWebsiteUrl) {
    $('main a[href^="http"]').each((_, a) => {
      if (rawWebsiteUrl) return;
      const href = ($(a).attr('href') || '').trim();
      const san = sanitizeOfficialCompanyWebsite(href);
      if (san.cleanDomain && san.websiteUrl) {
        rawWebsiteUrl = san.websiteUrl;
      }
    });
  }

  if (
    /Đăng nhập để xem đầy đủ thông tin liên hệ/i.test(mainText) ||
    $('.op-lock').text().includes('Đăng nhập')
  ) {
    hasEmailSection = true;
    if (rawProfileEmails.length === 0) {
      isEmailLocked = true;
      if (!maskedEmailDomain) {
        const m = mainText.match(/[\u2022*]{2,}\s*@\s*([a-z0-9.-]+\.[a-z]{2,})/i);
        if (m?.[1]) maskedEmailDomain = m[1].toLowerCase();
      }
    }
  }

  const normWeb = normalizeBusinessWebsiteUrl(rawWebsiteUrl);
  const extracted = extractEmailsFromHtml(mainHtml, profileUrl);
  const combinedRaw = [
    ...rawProfileEmails,
    ...extracted.gmails.map((g) => g.email),
    ...extracted.workEmails,
  ];

  const gmMap = new Map<string, { canonicalGmail: string; email: string }>();
  const workSet = new Set<string>();
  for (const em of combinedRaw) {
    const cls = classifyAndNormalizeAnyEmail(em);
    if (!cls.valid || !cls.email) continue;
    const guard = evaluateEntityEmailCoherence({
      email: cls.email,
      emailType: cls.emailType,
      emailDomain: cls.emailDomain,
      companyName,
      cleanCompanyDomain: normWeb.cleanDomain,
      foundOnUrl: profileUrl,
      foundOrigin: 'CDDN_AUTH_DIRECT',
    });
    if (!guard.valid || guard.auditBucket === 'CONFIRMED_JUNK') continue;
    if (cls.emailType === 'GMAIL') {
      gmMap.set(cls.canonicalKey, { canonicalGmail: cls.canonicalKey, email: cls.email });
    } else {
      workSet.add(cls.email);
    }
  }

  if (gmMap.size > 0 || workSet.size > 0) {
    isEmailLocked = false;
  }

  const regionFromText =
    address?.match(/(?:TP\.?\s*Hồ Chí Minh|TP\.?\s*HCM|Tây Ninh|Long An|Bình Dương|Đồng Nai|Hà Nội|Hải Phòng|Đà Nẵng|Cần Thơ|Ninh Bình)/i)?.[0] ||
    fallbackRegion;

  const slugMatch = profileUrl.match(/\/doanh-nghiep\/([^/?#]+)/i);
  return {
    profileUrl,
    slug: slugMatch ? slugMatch[1] : profileUrl,
    companyName,
    regionName: regionFromText,
    categoryName: fallbackCategory,
    address,
    phone,
    rawWebsiteUrl,
    websiteUrl: normWeb.websiteUrl,
    cleanDomain: normWeb.cleanDomain,
    websiteStatus:
      normWeb.status === 'VALID'
        ? 'VALID'
        : normWeb.status === 'SOCIAL_SKIPPED'
          ? 'SOCIAL_SKIPPED'
          : 'MISSING',
    isEmailLocked,
    hasEmailSection,
    maskedEmailDomain,
    directGmails: Array.from(gmMap.values()),
    directWorkEmails: Array.from(workSet),
  };
}

export async function verifyCddnSessionUnlock(
  sampleProfileUrl = SAMPLE_VERIFY_PROFILE_URL
): Promise<CddnAuthStatus> {
  const session = await loadStoredCddnSession();
  const cookieCount = countCookiesInHeader(session.cookieHeader);

  if (!session.cookieHeader || cookieCount === 0) {
    return {
      status: 'NOT_CONFIGURED',
      hasCookie: false,
      cookieCount: 0,
      userLabel: session.userLabel,
      verifiedAt: null,
      sampleUnlockPreview: null,
      message: 'Chưa cấu hình phiên đăng nhập VBC (Email sẽ bị che ****@gmail.com).',
    };
  }

  const res = await fetchCddnResilient(sampleProfileUrl, {
    cookieHeader: session.cookieHeader,
    userAgent: session.userAgent || undefined,
    maxRetries: 1,
    headerTimeoutMs: 10000,
    minGateDelayOverrideMs: 0,
    maxGateDelayOverrideMs: 0,
  });

  if (!res.ok) {
    return {
      status: 'SESSION_EXPIRED_OR_LOCKED',
      hasCookie: true,
      cookieCount,
      userLabel: session.userLabel,
      verifiedAt: session.verifiedAt,
      sampleUnlockPreview: null,
      message: `Không kiểm tra được hồ sơ mẫu trên VBC (HTTP ${res.status}).`,
    };
  }

  const parsed = parseCddnProfileHtml(res.body, sampleProfileUrl);
  const firstUnlocked = parsed.directGmails[0]?.email ?? parsed.directWorkEmails[0] ?? null;

  if (!parsed.isEmailLocked && firstUnlocked) {
    const nowIso = new Date().toISOString();
    await prisma.appSetting.upsert({
      where: { key: APP_KEY_CDDN_VERIFIED_AT },
      update: { value: nowIso },
      create: { key: APP_KEY_CDDN_VERIFIED_AT, value: nowIso },
    });
    const proof = maskEmailProof(firstUnlocked);
    return {
      status: 'AUTHENTICATED_UNLOCKED',
      hasCookie: true,
      cookieCount,
      userLabel: session.userLabel,
      verifiedAt: nowIso,
      sampleUnlockPreview: proof,
      message: `Phiên đăng nhập HỢP LỆ - Đã xác nhận mở khóa được Email đầy đủ (mẫu: ${proof}).`,
    };
  }

  return {
    status: 'SESSION_EXPIRED_OR_LOCKED',
    hasCookie: true,
    cookieCount,
    userLabel: session.userLabel,
    verifiedAt: session.verifiedAt,
    sampleUnlockPreview: null,
    message:
      'Chưa đăng nhập hoặc phiên Cookie đã hết hạn (Email trên hồ sơ mẫu vẫn đang bị che ****@...). Hãy đăng nhập lại qua Chrome 9222 hoặc dán Cookie mới.',
  };
}

export async function getCddnAuthStatus(verifyLive = false): Promise<CddnAuthStatus> {
  if (verifyLive) {
    return verifyCddnSessionUnlock();
  }
  const session = await loadStoredCddnSession();
  const cookieCount = countCookiesInHeader(session.cookieHeader);
  if (!session.cookieHeader || cookieCount === 0) {
    return {
      status: 'NOT_CONFIGURED',
      hasCookie: false,
      cookieCount: 0,
      userLabel: session.userLabel,
      verifiedAt: null,
      sampleUnlockPreview: null,
      message: 'Chưa đăng nhập Cộng Đồng Doanh Nghiệp (chỉ lấy được Website, Email bị che).',
    };
  }

  return {
    status: session.verifiedAt ? 'AUTHENTICATED_UNLOCKED' : 'SESSION_EXPIRED_OR_LOCKED',
    hasCookie: true,
    cookieCount,
    userLabel: session.userLabel,
    verifiedAt: session.verifiedAt,
    sampleUnlockPreview: null,
    message: session.verifiedAt
      ? `Đã lưu phiên VBC (${cookieCount} cookies${session.userLabel ? ` | ${session.userLabel}` : ''}).`
      : `Đã lưu ${cookieCount} cookies VBC, hãy bấm "Kiểm Tra Mở Khóa Thật" để xác nhận.`,
  };
}

export async function saveCddnCookieSession(params: {
  cookieHeader: string;
  userAgent?: string;
  userLabel?: string;
}): Promise<CddnAuthStatus> {
  const cleanCookie = normalizeCookieHeaderInput(params.cookieHeader);
  if (!cleanCookie || countCookiesInHeader(cleanCookie) === 0) {
    throw new Error('Chuỗi Cookie không hợp lệ hoặc rỗng.');
  }

  const ops: Array<{ key: string; value: string }> = [
    { key: APP_KEY_CDDN_COOKIE, value: cleanCookie },
  ];
  if (params.userAgent?.trim()) {
    ops.push({ key: APP_KEY_CDDN_UA, value: params.userAgent.trim() });
  }
  if (params.userLabel?.trim()) {
    ops.push({ key: APP_KEY_CDDN_USER_LABEL, value: params.userLabel.trim() });
  }

  await prisma.$transaction(
    ops.map((item) =>
      prisma.appSetting.upsert({
        where: { key: item.key },
        update: { value: item.value },
        create: { key: item.key, value: item.value },
      })
    )
  );

  return verifyCddnSessionUnlock();
}

export async function clearCddnSession(): Promise<CddnAuthStatus> {
  await prisma.appSetting.deleteMany({
    where: {
      key: {
        in: [
          APP_KEY_CDDN_COOKIE,
          APP_KEY_CDDN_UA,
          APP_KEY_CDDN_USER_LABEL,
          APP_KEY_CDDN_VERIFIED_AT,
        ],
      },
    },
  });
  return getCddnAuthStatus(false);
}

/**
 * Direct credentials login via congdongdoanhnghiep.vn/dang-nhap (Next.js Server Action form).
 * Falls back cleanly with guidance to use Chrome 9222 login if OAuth/CAPTCHA or Server Action hash mismatch prevents raw POST.
 */
export async function loginCddnWithCredentials(
  email: string,
  password: string
): Promise<CddnAuthStatus> {
  const cleanEmail = (email || '').trim();
  if (!cleanEmail || !password) {
    throw new Error('Vui lòng nhập đầy đủ Email và Mật khẩu tài khoản congdongdoanhnghiep.vn.');
  }

  const loginPageUrl = `${CDDN_ORIGIN}/dang-nhap`;
  const pageRes = await fetchCddnResilient(loginPageUrl, {
    maxRetries: 1,
    minGateDelayOverrideMs: 0,
    maxGateDelayOverrideMs: 0,
  });
  if (!pageRes.ok || !pageRes.body) {
    throw new Error(
      `Không tải được trang đăng nhập VBC (HTTP ${pageRes.status}: ${pageRes.error || 'NET_ERR'}).`
    );
  }
  const loginHtml = pageRes.body;
  const initialCookies = pageRes.setCookies || [];

  const $ = cheerio.load(loginHtml);
  const loginForm = $('form')
    .filter((_, f) => $(f).find('input[name="password"]').length > 0)
    .first();

  if (loginForm.length === 0) {
    throw new Error(
      'Không tìm thấy form đăng nhập trực tiếp trên VBC. Vui lòng bấm "Mở Chrome 9222 Đăng Nhập VBC" để đăng nhập trực quan.'
    );
  }

  const formData = new FormData();
  loginForm.find('input[type="hidden"]').each((_, inp) => {
    const name = $(inp).attr('name');
    const val = $(inp).attr('value') ?? '';
    if (name) formData.append(name, val);
  });
  formData.set('email', cleanEmail);
  formData.set('password', password);
  if (!formData.has('next')) formData.set('next', '/');

  const initCookieStr = initialCookies
    .map((sc) => sc.split(';')[0]?.trim())
    .filter(Boolean)
    .join('; ');

  const postRes = await fetch(loginPageUrl, {
    method: 'POST',
    headers: {
      'User-Agent': cddnAuthOriginGate.nextUserAgent(),
      ...(initCookieStr ? { Cookie: initCookieStr } : {}),
      Referer: loginPageUrl,
      Origin: CDDN_ORIGIN,
    },
    body: formData,
    redirect: 'manual',
    cache: 'no-store',
  });

  const postCookies =
    typeof (postRes.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie === 'function'
      ? (postRes.headers as unknown as { getSetCookie: () => string[] }).getSetCookie()
      : [];

  const mergedCookieMap = new Map<string, string>();
  for (const sc of [...initialCookies, ...postCookies]) {
    const pair = sc.split(';')[0]?.trim() || '';
    const eq = pair.indexOf('=');
    if (eq > 0) {
      mergedCookieMap.set(pair.slice(0, eq), pair.slice(eq + 1));
    }
  }

  const mergedCookieHeader = Array.from(mergedCookieMap.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');

  if (postCookies.length === 0 || !mergedCookieHeader) {
    throw new Error(
      'Đăng nhập trực tiếp bằng mật khẩu chưa nhận được Cookie phiên từ VBC (có thể tài khoản dùng Google OAuth hoặc bảo vệ CSRF). Hãy bấm "Mở Chrome 9222 Đăng Nhập VBC" rồi bấm "Thu Hoạch Phiên".'
    );
  }

  const verifyStatus = await saveCddnCookieSession({
    cookieHeader: mergedCookieHeader,
    userLabel: cleanEmail,
  });

  if (verifyStatus.status !== 'AUTHENTICATED_UNLOCKED') {
    throw new Error(
      'Email/Mật khẩu không đúng hoặc tài khoản cần đăng nhập qua Google trên Chrome 9222.'
    );
  }
  return verifyStatus;
}

export async function fetchCddnSitemapUrls(): Promise<{
  provinces: string[];
  industries: string[];
  profileUrls: string[];
  extraSectionUrls: string[];
}> {
  const res = await fetchCddnResilient(`${CDDN_ORIGIN}/sitemap.xml`, {
    maxRetries: 2,
    headerTimeoutMs: 12000,
    maxBytes: 2500 * 1024,
    minGateDelayOverrideMs: 0,
    maxGateDelayOverrideMs: 0,
  });
  if (!res.ok) {
    return { provinces: [], industries: [], profileUrls: [], extraSectionUrls: [] };
  }
  const locs = Array.from(res.body.matchAll(/<loc>([^<]+)<\/loc>/g)).map((m) => m[1].trim());
  const provinces = locs.filter((u) => /^https:\/\/congdongdoanhnghiep\.vn\/doanh-nghiep-tai\/[^/]+$/i.test(u));
  const industries = locs.filter((u) => /^https:\/\/congdongdoanhnghiep\.vn\/nganh-nghe\/[^/]+$/i.test(u));
  const profileUrls = locs.filter((u) => /^https:\/\/congdongdoanhnghiep\.vn\/doanh-nghiep\/[^/]+$/i.test(u));
  const extraSectionUrls = locs.filter((u) =>
    /^https:\/\/congdongdoanhnghiep\.vn\/(?:tuyen-dung\/[^/]+|ket-noi-b2b\/[^/]+|bang-xep-hang(?:\/[^/]+)?|hiep-hoi(?:\/[^/]+)?)$/i.test(
      u
    )
  );
  return { provinces, industries, profileUrls, extraSectionUrls };
}

export async function syncCddnTaxonomy(): Promise<{
  regions: TaxonomyItemData[];
  categories: TaxonomyItemData[];
  totalProfiles: number;
}> {
  const regionMap = new Map<string, { type: 'REGION'; code: string; name: string; url: string }>();
  for (const r of CDDN_DEFAULT_REGIONS) {
    regionMap.set(`${CDDN_REGION_PREFIX}${r.code}`, {
      type: 'REGION',
      code: `${CDDN_REGION_PREFIX}${r.code}`,
      name: r.name,
      url: `${CDDN_ORIGIN}/doanh-nghiep?tinh=${encodeURIComponent(r.code)}`,
    });
  }

  const catMap = new Map<string, { type: 'CATEGORY'; code: string; name: string; url: string }>();
  for (const c of CDDN_DEFAULT_CATEGORIES) {
    catMap.set(`${CDDN_CAT_PREFIX}${c.code}`, {
      type: 'CATEGORY',
      code: `${CDDN_CAT_PREFIX}${c.code}`,
      name: c.name,
      url:
        c.code === 'CDDN_FULL_SITEMAP'
          ? `${CDDN_ORIGIN}/doanh-nghiep`
          : `${CDDN_ORIGIN}/doanh-nghiep?nganh=${encodeURIComponent(c.code)}`,
    });
  }

  let totalProfiles = 174;
  try {
    const liveRes = await fetchCddnResilient(`${CDDN_ORIGIN}/doanh-nghiep`, {
      maxRetries: 1,
      headerTimeoutMs: 10000,
      minGateDelayOverrideMs: 0,
      maxGateDelayOverrideMs: 0,
    });
    if (liveRes.ok && liveRes.body.length > 2000) {
      const $ = cheerio.load(liveRes.body);
      const countMatch = $('body')
        .text()
        .match(/(\d[\d.,]*)\s*(?:hồ sơ|doanh nghiệp)/i);
      if (countMatch?.[1]) {
        const parsed = Number(countMatch[1].replace(/[.,]/g, ''));
        if (Number.isFinite(parsed) && parsed > 0) totalProfiles = parsed;
      }

      $('select[name="nganh"] option').each((_, opt) => {
        const val = ($(opt).attr('value') || '').trim();
        const label = cleanCddnText($(opt).text());
        if (!val || !label) return;
        const code = `${CDDN_CAT_PREFIX}${val}`;
        catMap.set(code, {
          type: 'CATEGORY',
          code,
          name: label,
          url: `${CDDN_ORIGIN}/doanh-nghiep?nganh=${encodeURIComponent(val)}`,
        });
      });

      $('select[name="tinh"] option').each((_, opt) => {
        const val = ($(opt).attr('value') || '').trim();
        const label = cleanCddnText($(opt).text());
        if (!val || !label) return;
        const code = `${CDDN_REGION_PREFIX}${val}`;
        regionMap.set(code, {
          type: 'REGION',
          code,
          name: label,
          url: `${CDDN_ORIGIN}/doanh-nghiep?tinh=${encodeURIComponent(val)}`,
        });
      });
    }
  } catch {
    // Keep curated exact dropdown defaults
  }

  const allItems = [...Array.from(regionMap.values()), ...Array.from(catMap.values())];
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
        { type: 'REGION', code: { startsWith: CDDN_REGION_PREFIX } },
        { type: 'CATEGORY', code: { startsWith: CDDN_CAT_PREFIX } },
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
    totalProfiles,
  };
}

export async function getCddnTaxonomyGrouped(): Promise<{
  regions: TaxonomyItemData[];
  categories: TaxonomyItemData[];
}> {
  const rows = await prisma.taxonomyItem.findMany({
    where: {
      OR: [
        { type: 'REGION', code: { startsWith: CDDN_REGION_PREFIX } },
        { type: 'CATEGORY', code: { startsWith: CDDN_CAT_PREFIX } },
      ],
    },
    orderBy: { name: 'asc' },
  });
  if (rows.length === 0) {
    return syncCddnTaxonomy();
  }
  return {
    regions: rows
      .filter((r) => r.type === 'REGION')
      .map((r) => ({ id: r.id, type: 'REGION', code: r.code, name: r.name, url: r.url })),
    categories: rows
      .filter((r) => r.type === 'CATEGORY')
      .map((r) => ({ id: r.id, type: 'CATEGORY', code: r.code, name: r.name, url: r.url })),
  };
}

/**
 * Eliminates empty M x N Cartesian combinations on congdongdoanhnghiep.vn:
 * nationwide / multi-province selections collapse into a single sitemap pass.
 */
export function buildCddnOptimizedCombos(params: {
  regionCodes: string[];
  categoryCodes: string[];
  keyword?: string;
  scanSitemap?: boolean;
}): Array<{ provinceSlug?: string; categorySlug?: string; label: string }> {
  const srcRegions = Array.from(
    new Set((params.regionCodes || []).filter((r) => r.startsWith(CDDN_REGION_PREFIX)))
  );
  const srcCats = Array.from(
    new Set((params.categoryCodes || []).filter((c) => c.startsWith(CDDN_CAT_PREFIX)))
  );
  const hasSitemap =
    Boolean(params.scanSitemap) || srcCats.includes(`${CDDN_CAT_PREFIX}CDDN_FULL_SITEMAP`);
  const localCats = srcCats.filter((c) => c !== `${CDDN_CAT_PREFIX}CDDN_FULL_SITEMAP`);

  const result: Array<{ provinceSlug?: string; categorySlug?: string; label: string }> = [];

  // Never create Cartesian M x N combinations on /doanh-nghiep (~174 profiles nationwide)
  if (
    hasSitemap ||
    (srcRegions.length === 0 && localCats.length === 0) ||
    srcRegions.length >= 3 ||
    localCats.length >= 3 ||
    (srcRegions.length >= 2 && localCats.length >= 2)
  ) {
    result.push({
      provinceSlug: undefined,
      categorySlug: `${CDDN_CAT_PREFIX}CDDN_FULL_SITEMAP`,
      label: '[CONGDONGDOANHNGHIEP] Toàn quốc /doanh-nghiep + Sitemap VBC',
    });
    return result;
  }

  if (srcRegions.length === 1 && localCats.length === 1) {
    result.push({
      provinceSlug: srcRegions[0],
      categorySlug: localCats[0],
      label: `[CONGDONGDOANHNGHIEP] ${srcRegions[0]} x ${localCats[0]}`,
    });
    return result;
  }

  if (srcRegions.length > 0 && localCats.length === 0) {
    for (const r of srcRegions) {
      result.push({
        provinceSlug: r,
        categorySlug: undefined,
        label: `[CONGDONGDOANHNGHIEP] ${r}`,
      });
    }
    return result;
  }

  if (localCats.length > 0 && srcRegions.length === 0) {
    for (const c of localCats) {
      result.push({
        provinceSlug: undefined,
        categorySlug: c,
        label: `[CONGDONGDOANHNGHIEP] Toàn quốc x ${c}`,
      });
    }
    return result;
  }

  // Fallback for 1x2 or 2x1: scan single nationwide pass to avoid redundant requests
  result.push({
    provinceSlug: undefined,
    categorySlug: `${CDDN_CAT_PREFIX}CDDN_FULL_SITEMAP`,
    label: '[CONGDONGDOANHNGHIEP] Toàn quốc /doanh-nghiep + Sitemap VBC',
  });
  return result;
}

function buildCddnListEntryUrl(params: {
  provinceSlug?: string;
  categorySlug?: string;
  keyword?: string;
  directUrl?: string;
  page: number;
}): { url: string; regionLabel: string; categoryLabel: string; isSitemap?: boolean } {
  const page = Math.max(1, params.page);
  if (params.directUrl?.trim()) {
    const parsed = parseCddnUrl(params.directUrl);
    if (parsed.kind === 'SITEMAP_ALL') {
      return {
        url: `${CDDN_ORIGIN}/sitemap.xml`,
        regionLabel: 'Toàn quốc VBC',
        categoryLabel: 'Sitemap VBC',
        isSitemap: true,
      };
    }
    if (parsed.url) {
      const u = new URL(parsed.url);
      if (page > 1) u.searchParams.set('trang', String(page));
      return {
        url: u.toString(),
        regionLabel: parsed.slug || parsed.kv || 'VBC',
        categoryLabel: u.pathname,
      };
    }
  }

  const rawProv = (params.provinceSlug || '').replace(CDDN_REGION_PREFIX, '').trim();
  const rawCat = (params.categorySlug || '').replace(CDDN_CAT_PREFIX, '').trim();
  const regObj = CDDN_DEFAULT_REGIONS.find((r) => r.code === rawProv);
  const catObj = CDDN_DEFAULT_CATEGORIES.find((c) => c.code === rawCat);

  if (rawCat === 'CDDN_FULL_SITEMAP') {
    return {
      url: `${CDDN_ORIGIN}/sitemap.xml`,
      regionLabel: regObj?.name || 'Toàn quốc VBC',
      categoryLabel: 'Sitemap toàn bộ VBC',
      isSitemap: true,
    };
  }

  if (params.keyword?.trim() && regObj && !rawCat) {
    return {
      url: `${CDDN_ORIGIN}/ma-so-thue?kv=${encodeURIComponent(regObj.kvName)}&trang=${page}`,
      regionLabel: regObj.name,
      categoryLabel: params.keyword.trim(),
    };
  }

  const query = new URLSearchParams();
  if (rawCat && !rawCat.startsWith('CDDN_')) {
    query.set('nganh', rawCat);
  }
  if (rawProv && rawProv !== 'toan-quoc') {
    query.set('tinh', rawProv);
  }
  if (page > 1) {
    query.set('trang', String(page));
  }
  const qs = query.toString();

  return {
    url: `${CDDN_ORIGIN}/doanh-nghiep${qs ? `?${qs}` : ''}`,
    regionLabel: regObj?.name || (rawProv ? rawProv : 'Toàn quốc VBC'),
    categoryLabel: catObj?.name || (rawCat ? rawCat : 'Tất cả doanh nghiệp VBC'),
  };
}

export async function previewCddn(params: {
  provinceSlug?: string;
  categorySlug?: string;
  keyword?: string;
  directUrl?: string;
}): Promise<{
  totalEstimate: number | null;
  pageUrl: string;
  items: PreviewBusinessItem[];
  warningNote?: string;
}> {
  const session = await loadStoredCddnSession();
  const fetchOpts = {
    cookieHeader: session.cookieHeader || undefined,
    userAgent: session.userAgent || undefined,
    maxRetries: 1,
    minGateDelayOverrideMs: 0,
    maxGateDelayOverrideMs: 0,
  };

  if (params.directUrl?.trim()) {
    const parsed = parseCddnUrl(params.directUrl);
    if (parsed.kind === 'PROFILE' && parsed.url) {
      const pRes = await fetchCddnResilient(parsed.url, fetchOpts);
      if (!pRes.ok) {
        throw new Error(`Không tải được hồ sơ VBC (HTTP ${pRes.status}).`);
      }
      const prof = parseCddnProfileHtml(pRes.body, parsed.url);
      if (prof.isEmailLocked) {
        diagnosticLogger.log({
          level: 'WARN',
          lane: 'AUTH',
          source: 'CONGDONGDOANHNGHIEP',
          code: 'AUTH_SESSION_MASKED',
          message: `VBC vẫn đang che email (****@${prof.maskedEmailDomain || 'gmail.com'}). Phiên Cookie có thể chưa cấu hình hoặc đã hết hạn.`,
          url: parsed.url,
        });
      }
      return {
        totalEstimate: 1,
        pageUrl: parsed.url,
        warningNote: prof.isEmailLocked
          ? `Email đang bị VBC che (****@${prof.maskedEmailDomain || 'gmail.com'}). Hãy đăng nhập ở khung Quản lý Phiên VBC để mở khóa.`
          : undefined,
        items: [
          {
            slug: prof.slug,
            sourceDirectory: 'CONGDONGDOANHNGHIEP',
            tv247ListingUrl: prof.profileUrl,
            companyName: prof.companyName,
            regionName: prof.regionName,
            categoryName: prof.categoryName,
            address: prof.address,
            phone: prof.phone,
            rawWebsiteUrl: prof.rawWebsiteUrl,
            websiteUrl: prof.websiteUrl,
            cleanDomain: prof.cleanDomain,
            websiteStatus: prof.websiteStatus,
            websiteSourceMethod: prof.isEmailLocked ? 'CDDN_LOCKED' : 'CDDN_UNLOCKED',
            directoryGmails: prof.directGmails,
            directoryWorkEmails: prof.directWorkEmails,
          },
        ],
      };
    }
  }

  const entry = buildCddnListEntryUrl({ ...params, page: 1 });
  let profileUrls: string[] = [];

  if (entry.isSitemap) {
    const sm = await fetchCddnSitemapUrls();
    profileUrls = sm.profileUrls.slice(0, 12);
  } else {
    const listRes = await fetchCddnResilient(entry.url, fetchOpts);
    if (!listRes.ok) {
      throw new Error(`Không tải được danh sách congdongdoanhnghiep.vn (HTTP ${listRes.status}).`);
    }
    const listParsed = parseCddnListHtml(listRes.body, entry.url);
    profileUrls = listParsed.profileUrls.slice(0, 10);

    if (profileUrls.length === 0 && listParsed.mstDetailUrls.length > 0) {
      for (const mstUrl of listParsed.mstDetailUrls.slice(0, 6)) {
        const mstRes = await fetchCddnResilient(mstUrl, fetchOpts);
        if (!mstRes.ok) continue;
        const m = mstRes.body.match(/href="(\/doanh-nghiep\/[^"]+)"/i);
        if (m?.[1]) profileUrls.push(`${CDDN_ORIGIN}${m[1]}`);
      }
    }
  }

  const sampleProfiles = profileUrls.slice(0, 8);
  const items: PreviewBusinessItem[] = [];
  let lockedCount = 0;

  const profiles = await runConcurrent(
    sampleProfiles,
    async (pUrl) => {
      const pRes = await fetchCddnResilient(pUrl, fetchOpts);
      if (!pRes.ok) return null;
      return parseCddnProfileHtml(pRes.body, pUrl, entry.regionLabel, entry.categoryLabel);
    },
    { concurrency: 2, minDelayMs: 60, maxDelayMs: 140 }
  );

  for (const prof of profiles) {
    if (!prof) continue;
    if (prof.isEmailLocked) lockedCount += 1;
    items.push({
      slug: prof.slug,
      sourceDirectory: 'CONGDONGDOANHNGHIEP',
      tv247ListingUrl: prof.profileUrl,
      companyName: prof.companyName,
      regionName: prof.regionName,
      categoryName: prof.categoryName,
      address: prof.address,
      phone: prof.phone,
      rawWebsiteUrl: prof.rawWebsiteUrl,
      websiteUrl: prof.websiteUrl,
      cleanDomain: prof.cleanDomain,
      websiteStatus: prof.websiteStatus,
      websiteSourceMethod: prof.isEmailLocked ? 'CDDN_LOCKED' : 'CDDN_UNLOCKED',
      directoryGmails: prof.directGmails,
      directoryWorkEmails: prof.directWorkEmails,
    });
  }

  return {
    totalEstimate: profileUrls.length,
    pageUrl: entry.url,
    warningNote:
      lockedCount > 0 && !session.cookieHeader
        ? `${lockedCount}/${items.length} hồ sơ đang bị che Email (****@gmail.com) vì chưa đăng nhập VBC.`
        : lockedCount > 0 && session.cookieHeader
          ? `Phát hiện ${lockedCount}/${items.length} hồ sơ vẫn bị che Email — phiên Cookie có thể đã hết hạn.`
          : undefined,
    items,
  };
}

export async function checkCddnHealth(): Promise<DirectorySourceHealthItem> {
  const startedAt = Date.now();
  try {
    const res = await fetchCddnResilient(`${CDDN_ORIGIN}/doanh-nghiep`, {
      headerTimeoutMs: 7000,
      bodyTimeoutMs: 6000,
      maxRetries: 0,
      minGateDelayOverrideMs: 0,
      maxGateDelayOverrideMs: 0,
    });
    const latencyMs = Date.now() - startedAt;
    if (res.ok) {
      return {
        source: 'CONGDONGDOANHNGHIEP',
        status: latencyMs > 3500 ? 'SLOW' : 'ONLINE',
        statusCode: res.status,
        latencyMs,
        recommendation:
          latencyMs > 3500
            ? 'Cộng Đồng Doanh Nghiệp phản hồi chậm.'
            : 'Cộng Đồng Doanh Nghiệp (VBC) hoạt động bình thường.',
      };
    }
    return {
      source: 'CONGDONGDOANHNGHIEP',
      status: res.status >= 500 ? 'UPSTREAM_502' : 'OFFLINE',
      statusCode: res.status,
      latencyMs,
      recommendation:
        res.status === 0
          ? `Cộng Đồng Doanh Nghiệp (VBC): ${res.error || `HTTP 0 [${res.errorCode || 'NET_ERR'}]`}.`
          : `VBC phản hồi HTTP ${res.status}.`,
    };
  } catch (err) {
    return {
      source: 'CONGDONGDOANHNGHIEP',
      status: 'OFFLINE',
      statusCode: 0,
      latencyMs: Date.now() - startedAt,
      recommendation: `Không thể kết nối tới congdongdoanhnghiep.vn (${
        err instanceof Error ? err.message : 'NET_ERR'
      }).`,
    };
  }
}

export async function streamHarvestCddnForTurbo(params: {
  batchId: string;
  provinceSlug?: string;
  categorySlug?: string;
  keyword?: string;
  directUrl?: string;
  maxPages?: number;
  scanSitemap?: boolean;
  gmailOnlyUnlock?: boolean;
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
  sessionExpiredMidRun: boolean;
}> {
  await ensureSqliteWalMode();
  cddnAuthOriginGate.setMode(params.tv247PaceMode ?? 'SINGLE_MACHINE');

  const incrementalFastSkip = params.incrementalFastSkip !== false;
  const activeKnownIndex = params.knownIndex ?? (await loadKnownEntityMemoryIndex());

  const session = await loadStoredCddnSession();
  const hasCookie = countCookiesInHeader(session.cookieHeader) > 0;
  const maxPages = Math.max(1, params.maxPages ?? 30);

  if (!hasCookie) {
    params.onLog?.(
      formatTimeLog(
        '[VBC CHƯA ĐĂNG NHẬP] Email trực tiếp trên VBC đang bị che -> Hệ thống chỉ lấy nhanh Website doanh nghiệp trên VBC đẩy sang Làn 2 cào Email và chuyển ngay sang nguồn tiếp theo.'
      )
    );
  }

  const siteIdByDedupeKey = activeKnownIndex.siteIdByDedupeKey;
  const knownCanonicalGmails = activeKnownIndex.knownCanonicalGmails;
  const seenProfileUrls = new Set<string>();
  const ramWriteQueue = new DynamicWorkerQueue<() => Promise<void>>(
    async (task) => {
      await task();
    },
    { concurrency: 1, signal: params.signal }
  );

  let pagesScanned = 0;
  let companiesSaved = 0;
  let alreadyInDbCount = 0;
  let skippedOldCount = 0;
  let consecutiveZeroNewPages = 0;
  let totalProcessed = 0;
  let websitesQueued = 0;
  let directGmailsSaved = 0;
  let consecutiveLockedWithAuth = 0;
  let sessionExpiredMidRun = false;

  const persistParsedProfiles = async (
    profiles: ParsedCddnProfile[]
  ): Promise<{ pageCompaniesSaved: number; pageSkippedOld: number }> => {
    if (profiles.length === 0 || params.signal?.aborted) {
      return { pageCompaniesSaved: 0, pageSkippedOld: 0 };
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
            for (const prof of profiles) {
              totalProcessed += 1;
              const dedupeKey = prof.cleanDomain || prof.profileUrl;
              let siteId = siteIdByDedupeKey.get(dedupeKey);
              if (siteId) {
                alreadyInDbCount += 1;
                pageSkippedOld += 1;
                skippedOldCount += 1;
              }

              if (!siteId) {
                const initialStatus =
                  prof.websiteStatus === 'VALID'
                    ? 'PENDING'
                    : prof.websiteStatus === 'SOCIAL_SKIPPED'
                      ? 'SOCIAL_SKIPPED'
                      : 'NO_WEBSITE';

                const created = await tx.businessSite
                  .create({
                    data: {
                      dedupeKey,
                      batchId: params.batchId,
                      sourceDirectory: 'CONGDONGDOANHNGHIEP',
                      companyName: prof.companyName,
                      regionName: prof.regionName,
                      categoryName: prof.categoryName,
                      address: prof.address,
                      phone: prof.phone,
                      tv247ListingUrl: prof.profileUrl,
                      rawWebsiteUrl: prof.rawWebsiteUrl,
                      websiteUrl: prof.websiteUrl,
                      cleanDomain: prof.cleanDomain,
                      directoryEmail:
                        prof.directGmails[0]?.email ?? prof.directWorkEmails[0] ?? null,
                      webCrawlStatus: initialStatus,
                      workEmailsNote:
                        prof.directWorkEmails.length > 0
                          ? prof.directWorkEmails.join(', ')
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

              if (!siteId || prof.isEmailLocked) continue;

              const candidateEmails = params.gmailOnlyUnlock
                ? prof.directGmails.map((g) => g.email)
                : [...prof.directGmails.map((g) => g.email), ...prof.directWorkEmails];

              for (const rawEmail of candidateEmails) {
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
                      companyName: prof.companyName,
                      regionName: prof.regionName,
                      categoryName: prof.categoryName,
                      phone: prof.phone,
                      address: prof.address,
                      websiteUrl: prof.websiteUrl,
                      foundOnUrl: prof.profileUrl,
                      foundOrigin: 'CDDN_AUTH_DIRECT',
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
    return { pageCompaniesSaved, pageSkippedOld };
  };

  const processProfileBatch = async (
    urls: string[],
    regionLabel: string,
    categoryLabel: string
  ): Promise<{ pageCompaniesSaved: number; pageSkippedOld: number }> => {
    const uniqueFresh: string[] = [];
    let preSkippedOld = 0;
    for (const u of urls) {
      if (seenProfileUrls.has(u)) continue;
      seenProfileUrls.add(u);
      if (!hasCookie && siteIdByDedupeKey.has(u)) {
        alreadyInDbCount += 1;
        preSkippedOld += 1;
        skippedOldCount += 1;
        continue;
      }
      uniqueFresh.push(u);
    }
    if (uniqueFresh.length === 0) {
      return { pageCompaniesSaved: 0, pageSkippedOld: preSkippedOld };
    }

    const batchParsed: ParsedCddnProfile[] = [];
    for (const pUrl of uniqueFresh) {
      if (params.signal?.aborted || isGlobalStopRequested() || sessionExpiredMidRun) break;
      while (params.isPaused?.() && !params.signal?.aborted) {
        await sleep(150);
      }

      const pRes = await fetchCddnResilient(pUrl, {
        cookieHeader: hasCookie ? session.cookieHeader : undefined,
        userAgent: session.userAgent || undefined,
        signal: params.signal,
        maxRetries: 2,
        onRetryLog: params.onLog,
      });
      if (!pRes.ok) continue;

      const parsed = parseCddnProfileHtml(pRes.body, pUrl, regionLabel, categoryLabel);
      batchParsed.push(parsed);

      if (hasCookie && parsed.hasEmailSection && parsed.isEmailLocked) {
        consecutiveLockedWithAuth += 1;
        if (consecutiveLockedWithAuth >= 3) {
          sessionExpiredMidRun = true;
          params.onLog?.(
            formatTimeLog(
              '[CẢNH BÁO PHIÊN VBC] Gặp 3 hồ sơ liên tiếp bị che Email khi đang dùng Cookie -> Phiên VBC có thể vừa hết hạn hoặc chạm giới hạn xem. Tạm dừng nhánh VBC, Làn 2 vẫn tiếp tục cào Website đã gom!'
            )
          );
          break;
        }
      } else if (hasCookie && !parsed.isEmailLocked) {
        consecutiveLockedWithAuth = 0;
      }
    }

    const persisted = await persistParsedProfiles(batchParsed);
    return {
      pageCompaniesSaved: persisted.pageCompaniesSaved,
      pageSkippedOld: persisted.pageSkippedOld + preSkippedOld,
    };
  };

  // Mode A: Full Sitemap VBC
  const firstEntry = buildCddnListEntryUrl({
    provinceSlug: params.provinceSlug,
    categorySlug: params.categorySlug,
    keyword: params.keyword,
    directUrl: params.directUrl,
    page: 1,
  });

  if (params.scanSitemap || firstEntry.isSitemap) {
    const sm = await fetchCddnSitemapUrls();
    const regionFilterLower = (params.provinceSlug || '').replace(CDDN_REGION_PREFIX, '').trim();
    let filteredProfiles = sm.profileUrls;
    if (regionFilterLower && !['ho-chi-minh', 'toan-quoc'].includes(regionFilterLower)) {
      const regFiltered = filteredProfiles.filter((u) =>
        u.toLowerCase().includes(regionFilterLower)
      );
      if (regFiltered.length > 0) filteredProfiles = regFiltered;
    }

    const extraDiscovered = new Set<string>(sm.extraSectionUrls);
    for (const sectionPath of ['/tuyen-dung', '/ket-noi-b2b', '/bang-xep-hang', '/hiep-hoi']) {
      if (params.signal?.aborted || isGlobalStopRequested()) break;
      const secRes = await fetchCddnResilient(`${CDDN_ORIGIN}${sectionPath}`, {
        cookieHeader: hasCookie ? session.cookieHeader : undefined,
        userAgent: session.userAgent || undefined,
        signal: params.signal,
        maxRetries: 1,
        headerTimeoutMs: 10000,
      });
      if (!secRes.ok) continue;
      for (const m of secRes.body.matchAll(
        /href=["'](\/(?:doanh-nghiep|tuyen-dung|ket-noi-b2b)\/[^"'?#]+)["']/gi
      )) {
        extraDiscovered.add(`${CDDN_ORIGIN}${m[1]}`);
      }
    }

    const targets = Array.from(new Set([...filteredProfiles, ...extraDiscovered]));
    params.onLog?.(
      formatTimeLog(
        `[VBC SITEMAP] Phân khu /doanh-nghiep/ hiện có ${sm.profileUrls.length} hồ sơ xác minh (+${extraDiscovered.size} trang /tuyen-dung, /ket-noi-b2b, /hiep-hoi, /bang-xep-hang).`
      )
    );

    const chunkSize = 15;
    for (let i = 0; i < targets.length; i += chunkSize) {
      if (params.signal?.aborted || isGlobalStopRequested() || sessionExpiredMidRun) break;
      const slice = targets.slice(i, i + chunkSize);
      pagesScanned += 1;
      const pageDelta = await processProfileBatch(
        slice,
        firstEntry.regionLabel,
        firstEntry.categoryLabel
      );
      params.onPageDone?.({
        page: pagesScanned,
        totalPages: Math.ceil(targets.length / chunkSize),
        companiesSaved,
        pageCompaniesSaved: pageDelta.pageCompaniesSaved,
        pageSkippedOld: pageDelta.pageSkippedOld,
      });
      if (slice.length >= 10 && pageDelta.pageCompaniesSaved === 0) {
        consecutiveZeroNewPages += 1;
      } else if (pageDelta.pageCompaniesSaved > 0) {
        consecutiveZeroNewPages = 0;
      }
      if (incrementalFastSkip && consecutiveZeroNewPages >= 2) {
        params.onLog?.(
          formatTimeLog(
            '[FAST-SKIP] VBC Sitemap: 2 lô liên tiếp không có DN mới -> Đã có đủ dữ liệu ở đợt trước -> Kết thúc sớm nhánh VBC.'
          )
        );
        break;
      }
      if (pagesScanned >= maxPages) break;
    }
  } else if (params.directUrl && parseCddnUrl(params.directUrl).kind === 'PROFILE') {
    const parsedUrl = parseCddnUrl(params.directUrl);
    if (parsedUrl.url) {
      pagesScanned = 1;
      const pageDelta = await processProfileBatch([parsedUrl.url], 'VBC', 'Hồ sơ đơn lẻ');
      params.onPageDone?.({
        page: 1,
        totalPages: 1,
        companiesSaved,
        pageCompaniesSaved: pageDelta.pageCompaniesSaved,
        pageSkippedOld: pageDelta.pageSkippedOld,
      });
    }
  } else {
    // Mode B: List pages (/doanh-nghiep-tai, /nganh-nghe, /ma-so-thue?kv=...) with ?trang=N pagination
    let prevPageSignature = '';
    for (let page = 1; page <= maxPages; page += 1) {
      if (params.signal?.aborted || isGlobalStopRequested() || sessionExpiredMidRun) break;
      while (params.isPaused?.() && !params.signal?.aborted) {
        await sleep(150);
      }

      const entry = buildCddnListEntryUrl({
        provinceSlug: params.provinceSlug,
        categorySlug: params.categorySlug,
        keyword: params.keyword,
        directUrl: params.directUrl,
        page,
      });

      const listRes = await fetchCddnResilient(entry.url, {
        cookieHeader: hasCookie ? session.cookieHeader : undefined,
        userAgent: session.userAgent || undefined,
        signal: params.signal,
        onRetryLog: params.onLog,
      });
      if (!listRes.ok) {
        params.onLog?.(formatTimeLog(`[VBC HTTP ${listRes.status}] Dừng phân trang tại trang ${page}.`));
        break;
      }

      const parsedList = parseCddnListHtml(listRes.body, entry.url);
      pagesScanned += 1;
      const targetProfiles = [...parsedList.profileUrls];

      if (targetProfiles.length === 0 && parsedList.mstDetailUrls.length > 0) {
        for (const mstUrl of parsedList.mstDetailUrls.slice(0, 15)) {
          if (params.signal?.aborted || isGlobalStopRequested() || sessionExpiredMidRun) break;
          const mstRes = await fetchCddnResilient(mstUrl, {
            cookieHeader: hasCookie ? session.cookieHeader : undefined,
            userAgent: session.userAgent || undefined,
            signal: params.signal,
            maxRetries: 1,
          });
          if (!mstRes.ok) continue;
          const m = mstRes.body.match(/href="(\/doanh-nghiep\/[^"]+)"/i);
          if (m?.[1]) targetProfiles.push(`${CDDN_ORIGIN}${m[1]}`);
        }
      }

      if (targetProfiles.length === 0) break;
      const curSignature = [...targetProfiles].sort().join('|');
      if (prevPageSignature && curSignature === prevPageSignature) {
        break;
      }
      prevPageSignature = curSignature;

      const pageDelta = await processProfileBatch(
        targetProfiles,
        entry.regionLabel,
        entry.categoryLabel
      );
      params.onPageDone?.({
        page,
        totalPages: maxPages,
        companiesSaved,
        pageCompaniesSaved: pageDelta.pageCompaniesSaved,
        pageSkippedOld: pageDelta.pageSkippedOld,
      });
      params.onLog?.(
        formatTimeLog(
          `[VBC] Trang ${page}: +${targetProfiles.length} hồ sơ, bỏ qua cũ ${pageDelta.pageSkippedOld}, tích lũy ${companiesSaved} DN mới, +${directGmailsSaved} Email mở khóa.`
        )
      );

      if (targetProfiles.length >= 10 && pageDelta.pageCompaniesSaved === 0) {
        consecutiveZeroNewPages += 1;
      } else if (pageDelta.pageCompaniesSaved > 0) {
        consecutiveZeroNewPages = 0;
      }
      if (incrementalFastSkip && consecutiveZeroNewPages >= 2) {
        params.onLog?.(
          formatTimeLog(
            '[FAST-SKIP] VBC Danh sách: 2 trang liên tiếp không có DN mới -> Đã có đủ dữ liệu ở đợt trước -> Kết thúc sớm nhánh VBC.'
          )
        );
        break;
      }

      if (!parsedList.hasNextPage) break;
    }
  }

  ramWriteQueue.markProducerDone();
  await ramWriteQueue.waitIdle();
  params.onLog?.(
    formatTimeLog(
      `[VBC TỔNG KẾT] Đọc ${totalProcessed} hồ sơ: ${alreadyInDbCount} đã có trong kho, +${companiesSaved} DN mới, +${websitesQueued} Web đẩy Làn 2.`
    )
  );
  return {
    pagesScanned,
    companiesSaved,
    websitesQueued,
    directGmailsSaved,
    skippedOldCount,
    sessionExpiredMidRun,
  };
}
