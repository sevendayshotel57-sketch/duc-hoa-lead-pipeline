import * as cheerio from 'cheerio';
import { prisma } from '@/lib/prisma';
import {
  OnlineGovCookieJar,
  dcdnOriginGate,
  fetchDcdnResilient,
  formatTimeLog,
  isGlobalStopRequested,
  sleep,
  type Tv247PaceMode,
} from '@/lib/async-queue';
import { mirrorObserverUrlNonBlocking } from '@/lib/chrome-temp-9222';
import {
  classifyAndNormalizeAnyEmail,
  normalizeBusinessWebsiteUrl,
  stripDecorativeEmoji,
} from '@/lib/email-extractor';
import {
  evaluateEntityEmailCoherence,
  isGovernmentAgencyCompanyName,
  sanitizeOfficialCompanyWebsite,
} from '@/lib/entity-email-guard';
import {
  loadKnownEntityMemoryIndex,
  type KnownEntityMemoryIndex,
} from '@/lib/known-entity-index';
import type {
  TurboDiscoveredDirectEmail,
  TurboDiscoveredWebsiteItem,
} from '@/services/trangvang247.service';
import type {
  DirectorySourceHealthItem,
  PreviewBusinessItem,
  TaxonomyItemData,
} from '@/types/tv247';

export const DCDN_ORIGIN = 'https://diachidoanhnghiep.com';
export const DCDN_REGION_PREFIX = 'DCDN_REGION_';
export const DCDN_CAT_PREFIX = 'DCDN_CAT_';
export const DCDN_SUB_PREFIX = 'DCDN_SUB_';

export const DCDN_EXCLUDED_CAT_IDS = new Set(['80', '82', '92', '218']);
export const DCDN_NON_B2B_PARENT_IDS = new Set(['80', '82', '92', '218', '73']);
const DCDN_NON_B2B_SUB_RE =
  /(?:tòa\s*án|toa\s*an|tang\s*lễ|ma\s*chay|tỉnh\s*-\s*thành|quận\s*-\s*huyện|phường\s*-\s*xã|bộ\s*-\s*sở|ban\s*ngành|di\s*tích|bảo\s*tàng|công\s*viên|đền\s*chùa|nhà\s*thờ|báo\s*chí)/i;

const DCDN_ADMIN_EMAIL = 'truyenthongcongnghe@gmail.com';
const DCDN_ADMIN_PHONE_DIGITS = '0915050067';

export interface DcdnRegionDef {
  id: string;
  code: string;
  name: string;
}

export interface DcdnCategoryDef {
  id: string;
  code: string;
  name: string;
  url?: string;
  isSpecial?: boolean;
}

export const DCDN_PRIORITY_PROVINCE_CODES = [
  'ho-chi-minh',
  'binh-duong',
  'dong-nai',
  'tay-ninh',
  'long-an',
  'br-vung-tau',
  'ha-noi',
  'bac-ninh',
  'hai-phong',
  'da-nang',
  'can-tho',
] as const;

const DCDN_PRIORITY_RANK = new Map<string, number>(
  DCDN_PRIORITY_PROVINCE_CODES.map((code, idx) => [code, idx])
);

// Verified live province IDs from https://diachidoanhnghiep.com/ (63 provinces, priority first)
export const DCDN_DEFAULT_REGIONS: DcdnRegionDef[] = [
  { id: '90', code: 'ho-chi-minh', name: 'TP. Hồ Chí Minh' },
  { id: '171', code: 'binh-duong', name: 'Bình Dương' },
  { id: '178', code: 'dong-nai', name: 'Đồng Nai' },
  { id: '208', code: 'tay-ninh', name: 'Tây Ninh' },
  { id: '197', code: 'long-an', name: 'Long An' },
  { id: '164', code: 'br-vung-tau', name: 'Bà Rịa - Vũng Tàu' },
  { id: '89', code: 'ha-noi', name: 'Hà Nội' },
  { id: '168', code: 'bac-ninh', name: 'Bắc Ninh' },
  { id: '186', code: 'hai-phong', name: 'Hải Phòng' },
  { id: '92', code: 'da-nang', name: 'Đà Nẵng' },
  { id: '213', code: 'can-tho', name: 'Cần Thơ' },
  { id: '163', code: 'an-giang', name: 'An Giang' },
  { id: '165', code: 'bac-can', name: 'Bắc Cạn' },
  { id: '166', code: 'bac-giang', name: 'Bắc Giang' },
  { id: '167', code: 'bac-lieu', name: 'Bạc Liêu' },
  { id: '169', code: 'ben-tre', name: 'Bến Tre' },
  { id: '170', code: 'binh-dinh', name: 'Bình Định' },
  { id: '172', code: 'binh-phuoc', name: 'Bình Phước' },
  { id: '173', code: 'binh-thuan', name: 'Bình Thuận' },
  { id: '174', code: 'ca-mau', name: 'Cà Mau' },
  { id: '175', code: 'cao-bang', name: 'Cao Bằng' },
  { id: '176', code: 'dak-lak', name: 'Đắk Lắk' },
  { id: '214', code: 'dak-nong', name: 'Đắk Nông' },
  { id: '177', code: 'dien-bien', name: 'Điện Biên' },
  { id: '179', code: 'dong-thap', name: 'Đồng Tháp' },
  { id: '180', code: 'gia-lai', name: 'Gia Lai' },
  { id: '181', code: 'ha-giang', name: 'Hà Giang' },
  { id: '182', code: 'ha-nam', name: 'Hà Nam' },
  { id: '61', code: 'ha-tinh', name: 'Hà Tĩnh' },
  { id: '185', code: 'hai-duong', name: 'Hải Dương' },
  { id: '187', code: 'hau-giang', name: 'Hậu Giang' },
  { id: '188', code: 'hoa-binh', name: 'Hòa Bình' },
  { id: '189', code: 'hung-yen', name: 'Hưng Yên' },
  { id: '190', code: 'khanh-hoa', name: 'Khánh Hòa' },
  { id: '191', code: 'kien-giang', name: 'Kiên Giang' },
  { id: '192', code: 'kon-tum', name: 'Kon Tum' },
  { id: '193', code: 'lai-chau', name: 'Lai Châu' },
  { id: '194', code: 'lam-dong', name: 'Lâm Đồng' },
  { id: '195', code: 'lang-son', name: 'Lạng Sơn' },
  { id: '196', code: 'lao-cai', name: 'Lào Cai' },
  { id: '198', code: 'nam-dinh', name: 'Nam Định' },
  { id: '60', code: 'nghe-an', name: 'Nghệ An' },
  { id: '199', code: 'ninh-binh', name: 'Ninh Bình' },
  { id: '184', code: 'ninh-thuan', name: 'Ninh Thuận' },
  { id: '200', code: 'phu-tho', name: 'Phú Thọ' },
  { id: '201', code: 'phu-yen', name: 'Phú Yên' },
  { id: '88', code: 'quang-binh', name: 'Quảng Bình' },
  { id: '202', code: 'quang-nam', name: 'Quảng Nam' },
  { id: '203', code: 'quang-ngai', name: 'Quảng Ngãi' },
  { id: '204', code: 'quang-ninh', name: 'Quảng Ninh' },
  { id: '205', code: 'quang-tri', name: 'Quảng Trị' },
  { id: '206', code: 'soc-trang', name: 'Sóc Trăng' },
  { id: '207', code: 'son-la', name: 'Sơn La' },
  { id: '209', code: 'thai-binh', name: 'Thái Bình' },
  { id: '210', code: 'thai-nguyen', name: 'Thái Nguyên' },
  { id: '62', code: 'thanh-hoa', name: 'Thanh Hóa' },
  { id: '211', code: 'thua-thien-hue', name: 'Thừa Thiên Huế' },
  { id: '212', code: 'tien-giang', name: 'Tiền Giang' },
  { id: '215', code: 'tra-vinh', name: 'Trà Vinh' },
  { id: '216', code: 'tuyen-quang', name: 'Tuyên Quang' },
  { id: '217', code: 'vinh-long', name: 'Vĩnh Long' },
  { id: '162', code: 'vinh-phuc', name: 'Vĩnh Phúc' },
  { id: '183', code: 'yen-bai', name: 'Yên Bái' },
];

export const DCDN_DEFAULT_CATEGORIES: DcdnCategoryDef[] = [
  {
    id: 'vnr500',
    code: 'vnr500',
    name: 'Top 500 Doanh nghiệp lớn nhất Việt Nam (?vnr=1)',
    url: `${DCDN_ORIGIN}/?vnr=1`,
    isSpecial: true,
  },
  {
    id: 'chung-khoan',
    code: 'chung-khoan',
    name: 'Doanh nghiệp niêm yết Sàn Chứng Khoán (?ck=1)',
    url: `${DCDN_ORIGIN}/?ck=1`,
    isSpecial: true,
  },
  { id: '12', code: 'dich-vu-thuong-mai-xnk', name: 'Dịch vụ - Thương mại - XNK' },
  { id: '27', code: 'vien-thong-cntt-buu-chinh', name: 'Viễn thông CNTT - Bưu chính' },
  { id: '58', code: 'thoi-trangdet-mayda-giay', name: 'Thời trang - Dệt may - Da giày' },
  { id: '53', code: 'khach-san-nha-hang', name: 'Khách sạn - Nhà hàng' },
  { id: '13', code: 'du-lich-resort', name: 'Du lịch - Resort' },
  { id: '61', code: 'giao-thongvan-taihang-hai', name: 'Giao thông - Vận tải - Hàng hải' },
  { id: '66', code: 'co-khi-sat-thep-may-moc', name: 'Cơ khí - Sắt thép - Máy móc' },
  { id: '76', code: 'xay-dung-xay-lap', name: 'Xây dựng - Xây lắp' },
  { id: '90', code: 'vat-lieu-xay-dung', name: 'Vật liệu xây dựng' },
  { id: '77', code: 'bat-dong-san', name: 'Bất động sản' },
  { id: '62', code: 'noi-thatdo-gophong-thuy', name: 'Nội thất - Đồ gỗ - Phong thủy' },
  { id: '95', code: 'nhua-cao-su-thuy-tinh', name: 'Nhựa - Cao su - Thủy tinh' },
  { id: '11', code: 'duoc-hoa-chat-my-pham', name: 'Dược - Hóa chất - Mỹ phẩm' },
  { id: '68', code: 'ngan-hangbao-hiemtai-chinh', name: 'Ngân hàng - Bảo hiểm - Tài chính' },
  { id: '67', code: 'luat-tu-van-toa-an', name: 'Luật - Tư vấn' },
  { id: '93', code: 'tham-dinh-kiem-toan', name: 'Thẩm định - Kiểm toán' },
  { id: '63', code: 'quang-cao-in-an-xuat-ban', name: 'Quảng cáo - In ấn - Xuất bản' },
  { id: '96', code: 'su-kien-truyen-thong', name: 'Sự kiện - Truyền thông' },
  { id: '69', code: 'o-to-xe-may-xe-dap', name: 'Ô tô - Xe máy - Xe đạp' },
  { id: '51', code: 'do-dien-dien-tu-dien-thoai', name: 'Đồ điện - Điện tử - Điện thoại' },
  { id: '48', code: 'hang-gia-dung-tieu-dung', name: 'Hàng gia dụng - Tiêu dùng' },
  { id: '70', code: 'ruou-bia-do-uong-sua', name: 'Rượu bia - Đồ uống - Sữa' },
  { id: '83', code: 'nong-lamluong-thucgia-suc', name: 'Nông lâm - Lương thực - Gia súc' },
  { id: '91', code: 'thuy-hai-san', name: 'Thủy Hải sản' },
  { id: '50', code: 'xi-mangkhoang-san', name: 'Xi măng - Khoáng sản' },
  { id: '60', code: 'giao-duc-dao-tao', name: 'Giáo dục - Đào tạo' },
  { id: '71', code: 'benh-vien-y-te-suc-khoe', name: 'Bệnh viện - Y tế - Sức khỏe' },
  { id: '72', code: 'tham-my-lam-dep-spa', name: 'Thẩm mỹ - Làm đẹp - Spa' },
  { id: '75', code: 'vang-bac-trang-suc', name: 'Vàng bạc - Trang sức' },
  { id: '74', code: 'van-hoa-pham-qua-tang', name: 'Văn hóa phẩm - Quà tặng' },
  { id: '78', code: 'the-duc-the-thao', name: 'Thể dục - Thể thao' },
  { id: '73', code: 'bao-chithong-tinvan-hoa', name: 'Báo chí - Thông tin - Văn hóa' },
  { id: '82', code: 'don-vi-hanh-chinh', name: 'Đơn vị hành chính' },
  { id: '80', code: 'bo-so-ban-nganh', name: 'Bộ - Sở - Ban ngành' },
  { id: '92', code: 'di-tichbao-tangcong-vien', name: 'Di tích - Bảo tàng - Công viên' },
  { id: '218', code: 'den-chua-nha-tho', name: 'Đền Chùa - Nhà thờ' },
  { id: '81', code: 'trung-tamto-chuchiep-hoi', name: 'Trung tâm - Tổ chức - Hiệp hội' },
  { id: '94', code: 'dong-vat-thu-chim-ca-canh', name: 'Động vật - Thú chim cá cảnh' },
  { id: '88', code: 'nganh-nghe-khac', name: 'Ngành nghề khác' },
];

export interface DcdnSubcategoryDef {
  subId: string;
  parentSlug: string;
  parentId: string;
  subSlug: string;
  name: string;
  url: string;
  isAdmin: boolean;
}

export const DCDN_DEFAULT_SUBCATEGORIES: DcdnSubcategoryDef[] = [
  {
    subId: '109',
    parentId: '12',
    parentSlug: 'dich-vu-thuong-mai-xnk',
    subSlug: 'thuong-mai',
    name: 'Thương mại',
    url: `${DCDN_ORIGIN}/?s=109/dich-vu-thuong-mai-xnk/thuong-mai`,
    isAdmin: false,
  },
];

const SPECIAL_NATIONAL_CAT_CODES = new Set(['vnr500', 'chung-khoan']);

function isNonCommercialDcdnCategory(id: string, name: string): boolean {
  if (DCDN_NON_B2B_PARENT_IDS.has(id)) return true;
  const lower = name.toLowerCase();
  return (
    lower.includes('bộ - sở - ban ngành') ||
    lower.includes('đơn vị hành chính') ||
    lower.includes('đền chùa') ||
    lower.includes('di tích') ||
    lower.includes('bảo tàng') ||
    lower.includes('báo chí')
  );
}

function isNonCommercialDcdnSubcategory(parentId: string, name: string): boolean {
  if (DCDN_NON_B2B_PARENT_IDS.has(parentId)) return true;
  return DCDN_NON_B2B_SUB_RE.test(name);
}

export function toDcdnMobileListUrl(desktopUrl: string): string {
  const clean = String(desktopUrl || '').trim();
  if (!clean) return clean;
  if (/diachidoanhnghiep\.com\/m\//i.test(clean)) return clean;
  return clean
    .replace(/^http:\/\//i, 'https://')
    .replace(/^(https:\/\/)(?:www\.)?diachidoanhnghiep\.com\/?\?/i, '$1diachidoanhnghiep.com/m/?');
}

export function toDcdnDesktopListUrl(url: string): string {
  const clean = String(url || '').trim();
  if (!clean) return clean;
  return clean
    .replace(/^http:\/\//i, 'https://')
    .replace(/^(https:\/\/)(?:www\.)?diachidoanhnghiep\.com\/m\/\?/i, '$1diachidoanhnghiep.com/?');
}

export function parseDcdnTwoLevelMenuHtml(html: string): {
  parents: DcdnCategoryDef[];
  subcategories: DcdnSubcategoryDef[];
} {
  const parentMap = new Map<string, DcdnCategoryDef>();
  const parentIdBySlug = new Map<string, string>();

  for (const def of DCDN_DEFAULT_CATEGORIES) {
    if (!def.isSpecial) {
      parentMap.set(def.code, def);
      parentIdBySlug.set(def.code, def.id);
    }
  }

  const subMap = new Map<string, DcdnSubcategoryDef>();
  if (html) {
    const $ = cheerio.load(html);
    $('a[href]').each((_i, el) => {
      const href = ($(el).attr('href') || '').trim();
      const text = stripDecorativeEmoji($(el).text().replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim());
      if (!text || text.length < 2) return;

      const nMatch = href.match(/[?&]n=(\d+)\/([a-z0-9-]+)/i);
      if (nMatch?.[1] && nMatch[2]) {
        const id = nMatch[1];
        const slug = nMatch[2].toLowerCase();
        if (!parentMap.has(slug)) {
          parentMap.set(slug, { id, code: slug, name: text });
        }
        parentIdBySlug.set(slug, id);
        return;
      }

      const sMatch = href.match(/[?&]s=(\d+)\/([a-z0-9-]+)\/([a-z0-9-]+)/i);
      if (sMatch?.[1] && sMatch[2] && sMatch[3]) {
        const subId = sMatch[1];
        const parentSlug = sMatch[2].toLowerCase();
        const subSlug = sMatch[3].toLowerCase();
        const parentId = parentIdBySlug.get(parentSlug) || '';
        const isAdmin = isNonCommercialDcdnSubcategory(parentId, text);
        if (!subMap.has(subId)) {
          subMap.set(subId, {
            subId,
            parentId,
            parentSlug,
            subSlug,
            name: text,
            url: `${DCDN_ORIGIN}/?s=${subId}/${parentSlug}/${subSlug}`,
            isAdmin,
          });
        }
      }
    });
  }

  return {
    parents: Array.from(parentMap.values()),
    subcategories: Array.from(subMap.values()),
  };
}

function getRegionDefByCodeOrId(raw?: string): DcdnRegionDef | undefined {
  if (!raw) return undefined;
  const bare = raw.trim().replace(/^DCDN_REGION_/i, '').toLowerCase();
  return DCDN_DEFAULT_REGIONS.find(
    (r) => r.code.toLowerCase() === bare || r.id === bare
  );
}

function getCategoryDefByCodeOrId(raw?: string): DcdnCategoryDef | undefined {
  if (!raw) return undefined;
  const bare = raw.trim().replace(/^DCDN_CAT_/i, '').toLowerCase();
  return DCDN_DEFAULT_CATEGORIES.find(
    (c) => c.code.toLowerCase() === bare || c.id.toLowerCase() === bare
  );
}

export function normalizeDcdnListingUrl(rawHref: string | null | undefined): string | null {
  if (!rawHref) return null;
  const cleaned = String(rawHref)
    .replace(/&nbsp;/gi, '')
    .replace(/\u00a0/g, '')
    .trim();
  if (!cleaned) return null;

  let full = cleaned;
  if (cleaned.startsWith('?')) {
    full = `${DCDN_ORIGIN}/${cleaned}`;
  } else if (cleaned.startsWith('/')) {
    full = `${DCDN_ORIGIN}${cleaned}`;
  } else if (!/^https?:\/\//i.test(cleaned)) {
    full = `${DCDN_ORIGIN}/${cleaned}`;
  }

  // Strip /m/ mobile prefix and www.
  full = full
    .replace(/^http:\/\//i, 'https://')
    .replace(/^(https:\/\/)www\.diachidoanhnghiep\.com/i, '$1diachidoanhnghiep.com')
    .replace(/^(https:\/\/diachidoanhnghiep\.com)\/m\//i, '$1/');

  const match = full.match(/[?&]x=(\d+)(?:\/([^&#\s]+))?/i);
  if (!match?.[1]) return null;
  const id = match[1];
  const slug = (match[2] || '').replace(/\/+$/, '').trim();
  return slug ? `${DCDN_ORIGIN}/?x=${id}/${slug}` : `${DCDN_ORIGIN}/?x=${id}`;
}

export function cleanDcdnPhone(rawPhone: string | null | undefined): string | null {
  if (!rawPhone) return null;
  const text = String(rawPhone)
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return null;

  const segments = text
    .split(/\s*(?:\/|;|,|\|)\s*/)
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((seg) => {
      const digits = seg.replace(/\D/g, '');
      if (!digits || digits.length < 7) return false;
      if (digits.includes(DCDN_ADMIN_PHONE_DIGITS)) return false;
      return true;
    });

  if (segments.length === 0) return null;
  return segments.join(' / ').slice(0, 100);
}

function cleanDcdnWebsiteCandidate(rawWeb: string | null | undefined): {
  rawWebsiteUrl: string | null;
  websiteUrl: string | null;
  cleanDomain: string | null;
  websiteStatus: 'VALID' | 'SOCIAL_SKIPPED' | 'MISSING';
} {
  if (!rawWeb) {
    return {
      rawWebsiteUrl: null,
      websiteUrl: null,
      cleanDomain: null,
      websiteStatus: 'MISSING',
    };
  }
  const firstToken = String(rawWeb)
    .replace(/\u00a0/g, ' ')
    .replace(/^(?:Website|Web)\s*[:\-]?\s*/i, '')
    .split(/[\s,;|\n\r]+/)[0]
    ?.replace(/[.,;)]+$/, '')
    .trim();

  if (!firstToken || firstToken === '-' || !firstToken.includes('.')) {
    return {
      rawWebsiteUrl: null,
      websiteUrl: null,
      cleanDomain: null,
      websiteStatus: 'MISSING',
    };
  }
  if (firstToken.includes('@') || /diachidoanhnghiep\.com/i.test(firstToken)) {
    return {
      rawWebsiteUrl: null,
      websiteUrl: null,
      cleanDomain: null,
      websiteStatus: 'MISSING',
    };
  }

  const sanitized = sanitizeOfficialCompanyWebsite(firstToken);
  if (sanitized.websiteUrl && sanitized.cleanDomain) {
    return {
      rawWebsiteUrl: firstToken,
      websiteUrl: sanitized.websiteUrl,
      cleanDomain: sanitized.cleanDomain,
      websiteStatus: 'VALID',
    };
  }

  const norm = normalizeBusinessWebsiteUrl(firstToken);
  if (norm.status === 'SOCIAL_SKIPPED') {
    return {
      rawWebsiteUrl: firstToken,
      websiteUrl: null,
      cleanDomain: norm.cleanDomain,
      websiteStatus: 'SOCIAL_SKIPPED',
    };
  }

  return {
    rawWebsiteUrl: null,
    websiteUrl: null,
    cleanDomain: null,
    websiteStatus: 'MISSING',
  };
}

export function extractDcdnFieldEmails(
  rawEmailSegment: string | null | undefined,
  companyName: string,
  cleanDomain: string | null,
  foundOnUrl: string
): Array<{
  canonicalKey: string;
  email: string;
  emailType: 'GMAIL' | 'CORPORATE' | 'OTHER_PROVIDER';
  emailDomain: string;
}> {
  if (!rawEmailSegment) return [];
  let work = String(rawEmailSegment)
    .replace(/\u00a0/g, ' ')
    .replace(/^(?:Email|E-mail)\s*[:\-]?\s*/i, '')
    .trim();

  // Cut any trailing Vietnamese field label glued onto the email segment
  work = work.split(
    /\s*(?:Đại\s*diện|Điện\s*thoại|ĐT|Đ\.T|Website|Web|Địa\s*chỉ|ĐC|Fax|MST)\s*[:\-]/i
  )[0] || '';

  // Repair stray spaces around "@" (e.g. "tdnguyenminh@ gmail.com" -> "tdnguyenminh@gmail.com")
  work = work
    .replace(/\s*@\s*/g, '@')
    .replace(/([a-zA-Z0-9._+-])@\s+/g, '$1@')
    .trim();

  if (!work || !work.includes('@')) return [];

  const tokens = work.split(/[;,|/\s]+/).map((t) => t.trim()).filter(Boolean);
  const outMap = new Map<
    string,
    {
      canonicalKey: string;
      email: string;
      emailType: 'GMAIL' | 'CORPORATE' | 'OTHER_PROVIDER';
      emailDomain: string;
    }
  >();

  for (const tok of tokens) {
    if (!tok.includes('@')) continue;
    const norm = classifyAndNormalizeAnyEmail(tok);
    if (!norm.valid) continue;
    if (norm.email.toLowerCase() === DCDN_ADMIN_EMAIL) continue;
    if (norm.emailDomain.toLowerCase().includes('diachidoanhnghiep.com')) continue;

    const coherence = evaluateEntityEmailCoherence({
      email: norm.email,
      emailType: norm.emailType,
      emailDomain: norm.emailDomain,
      companyName,
      cleanCompanyDomain: cleanDomain,
      foundOnUrl,
      foundOrigin: 'DCDN_DIRECT',
    });
    if (coherence.severity === 'HARD_MISMATCH') continue;

    if (!outMap.has(norm.canonicalKey)) {
      outMap.set(norm.canonicalKey, {
        canonicalKey: norm.canonicalKey,
        email: norm.email,
        emailType: norm.emailType,
        emailDomain: norm.emailDomain,
      });
    }
  }

  return Array.from(outMap.values());
}

export interface DcdnParsedCompany {
  id: string;
  listingUrl: string;
  companyName: string;
  regionName: string;
  categoryName: string;
  address: string | null;
  phone: string | null;
  rawWebsiteUrl: string | null;
  websiteUrl: string | null;
  cleanDomain: string | null;
  websiteStatus: 'VALID' | 'SOCIAL_SKIPPED' | 'MISSING';
  directEmails: Array<{
    canonicalKey: string;
    email: string;
    emailType: 'GMAIL' | 'CORPORATE' | 'OTHER_PROVIDER';
    emailDomain: string;
  }>;
}

export interface DcdnListParseResult {
  companies: DcdnParsedCompany[];
  lockedProvinceName: string | null;
  maxPage: number;
  hasNextPage: boolean;
}

function stripSiteHeaderNoise($: cheerio.CheerioAPI): void {
  $('script, style, noscript').remove();
  $('td, div, tr, p, span').each((_i, el) => {
    const cls = ($(el).attr('class') || '').toLowerCase();
    const text = $(el).text().replace(/\s+/g, ' ').trim();
    const lower = text.toLowerCase();
    const isSiteBanner =
      lower.includes('đăng ký doanh nghiệp vào danh bạ') ||
      (text.includes('0915.050.067') && lower.includes(DCDN_ADMIN_EMAIL));
    if (
      text.length < 220 &&
      isSiteBanner &&
      $(el).find('a[href*="?x="]').length === 0 &&
      !cls.includes('content')
    ) {
      $(el).remove();
    }
  });
}

function extractLabeledFields(lines: string[]): {
  address: string | null;
  rawEmail: string | null;
  rawPhone: string | null;
  rawWebsite: string | null;
} {
  let address: string | null = null;
  let rawEmail: string | null = null;
  let rawPhone: string | null = null;
  let rawWebsite: string | null = null;

  for (const line of lines) {
    const text = line.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    if (
      text.toLowerCase().includes('đăng ký doanh nghiệp vào danh bạ') ||
      (text.includes('0915.050.067') && text.toLowerCase().includes(DCDN_ADMIN_EMAIL))
    ) {
      continue;
    }

    if (!address) {
      const m = text.match(/^(?:Địa\s*chỉ|ĐC)\s*:\s*(.+)$/i);
      if (m?.[1]?.trim()) {
        address = m[1].trim().slice(0, 260);
        continue;
      }
    }

    if (!rawEmail) {
      const m = text.match(/(?:Email|E-mail)\s*:\s*(.+)$/i);
      if (m?.[1]?.trim()) {
        rawEmail = m[1].trim();
        // If phone/web are appended on the same line, capture them too
        const pInline = rawEmail.match(/(?:Điện\s*thoại|ĐT)\s*:\s*([^|]+?)(?=(?:Website|Web|Đại\s*diện|Fax)\s*:|$)/i);
        if (pInline?.[1] && !rawPhone) rawPhone = pInline[1].trim();
        const wInline = rawEmail.match(/(?:Website|Web)\s*:\s*(\S+)/i);
        if (wInline?.[1] && !rawWebsite) rawWebsite = wInline[1].trim();
        continue;
      }
    }

    if (!rawPhone) {
      const m = text.match(/(?:Điện\s*thoại|ĐT)\s*:\s*(.+)$/i);
      if (m?.[1]?.trim()) {
        rawPhone = m[1]
          .split(/\s*(?:Website|Web|Fax|Đại\s*diện|Email)\s*:/i)[0]
          ?.trim() || null;
        continue;
      }
    }

    if (!rawWebsite) {
      const m = text.match(/(?:Website|Web)\s*:\s*(.+)$/i);
      if (m?.[1]?.trim()) {
        rawWebsite = m[1].trim();
        continue;
      }
    }
  }

  return { address, rawEmail, rawPhone, rawWebsite };
}

export function parseDcdnListHtml(
  html: string,
  pageUrl: string,
  fallbackRegion = 'Toàn quốc',
  fallbackCategory = 'Danh bạ Địa Chỉ DN'
): DcdnListParseResult {
  if (!html) {
    return { companies: [], lockedProvinceName: null, maxPage: 1, hasNextPage: false };
  }

  const $ = cheerio.load(html);
  // Capture locked province badge before stripping noise
  let lockedProvinceName: string | null = null;
  $('a[href="exit.asp"], a[href*="exit.asp"]').each((_i, el) => {
    const prev = $(el).prev('a').text().replace(/\s+/g, ' ').trim();
    if (prev && !lockedProvinceName) {
      lockedProvinceName = prev;
    }
  });

  // Capture pagination numbers
  let maxPage = 1;
  const currentPageMatch = pageUrl.match(/[?&]page=(\d+)/i);
  const currentPage = currentPageMatch ? Math.max(1, Number(currentPageMatch[1])) : 1;
  maxPage = Math.max(maxPage, currentPage);
  $('a[href*="page="]').each((_i, el) => {
    const href = $(el).attr('href') || '';
    const m = href.match(/[?&]page=(\d+)/i);
    if (m?.[1]) {
      const p = Number(m[1]);
      if (Number.isFinite(p) && p > maxPage) {
        maxPage = p;
      }
    }
  });

  stripSiteHeaderNoise($);

  const seenIds = new Set<string>();
  const companies: DcdnParsedCompany[] = [];

  let anchors = $('a.dento[href*="?x="]');
  if (anchors.length === 0) {
    anchors = $('a[href*="?x="]');
  }

  anchors.each((_i, el) => {
    const rawHref = $(el).attr('href') || '';
    const listingUrl = normalizeDcdnListingUrl(rawHref);
    if (!listingUrl) return;
    const idMatch = listingUrl.match(/[?&]x=(\d+)/i);
    const id = idMatch?.[1];
    if (!id || seenIds.has(id)) return;

    const rawName = stripDecorativeEmoji($(el).text().replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim());
    if (!rawName || rawName.length < 2) return;
    if (isGovernmentAgencyCompanyName(rawName)) return;

    seenIds.add(id);

    // Find enclosing card table/container
    let cardEl = $(el).closest('table');
    if (cardEl.length === 0 || cardEl.find('a.dento[href*="?x="]').length > 2) {
      cardEl = $(el).parent().parent();
    }

    const lines: string[] = [];
    cardEl.find('td, p, li').each((_j, cell) => {
      if ($(cell).find('table').length > 0) return;
      const t = $(cell).text().replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
      if (t) lines.push(t);
    });

    if (lines.length === 0) {
      const fallbackText = cardEl.text().replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
      if (fallbackText) lines.push(fallbackText);
    }

    const fields = extractLabeledFields(lines);
    const web = cleanDcdnWebsiteCandidate(fields.rawWebsite);
    const phone = cleanDcdnPhone(fields.rawPhone);
    const directEmails = extractDcdnFieldEmails(
      fields.rawEmail,
      rawName,
      web.cleanDomain,
      listingUrl
    );

    companies.push({
      id,
      listingUrl,
      companyName: rawName,
      regionName: lockedProvinceName || fallbackRegion,
      categoryName: fallbackCategory,
      address: fields.address,
      phone,
      rawWebsiteUrl: web.rawWebsiteUrl,
      websiteUrl: web.websiteUrl,
      cleanDomain: web.cleanDomain,
      websiteStatus: web.websiteStatus,
      directEmails,
    });
  });

  return {
    companies,
    lockedProvinceName,
    maxPage,
    hasNextPage: currentPage < maxPage,
  };
}

export function parseDcdnDetailHtml(
  html: string,
  detailUrl: string,
  fallbackCompany = ''
): {
  companyName: string;
  address: string | null;
  phone: string | null;
  rawWebsiteUrl: string | null;
  websiteUrl: string | null;
  cleanDomain: string | null;
  websiteStatus: 'VALID' | 'SOCIAL_SKIPPED' | 'MISSING';
  directEmails: Array<{
    canonicalKey: string;
    email: string;
    emailType: 'GMAIL' | 'CORPORATE' | 'OTHER_PROVIDER';
    emailDomain: string;
  }>;
} {
  const normalizedUrl = normalizeDcdnListingUrl(detailUrl) || detailUrl;
  const $ = cheerio.load(html || '');
  stripSiteHeaderNoise($);

  const titleName = stripDecorativeEmoji(
    $('td.tieude').first().text().replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim()
  );
  const companyName = titleName || fallbackCompany;

  const lines: string[] = [];
  $('td.textbody, div.textbody').each((_i, el) => {
    if ($(el).find('table').length > 0) return;
    const t = $(el).text().replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
    if (t) lines.push(t);
  });

  const fields = extractLabeledFields(lines);
  const web = cleanDcdnWebsiteCandidate(fields.rawWebsite);
  const phone = cleanDcdnPhone(fields.rawPhone);
  const directEmails = extractDcdnFieldEmails(
    fields.rawEmail,
    companyName,
    web.cleanDomain,
    normalizedUrl
  );

  return {
    companyName,
    address: fields.address,
    phone,
    rawWebsiteUrl: web.rawWebsiteUrl,
    websiteUrl: web.websiteUrl,
    cleanDomain: web.cleanDomain,
    websiteStatus: web.websiteStatus,
    directEmails,
  };
}

export async function syncDcdnTaxonomy(): Promise<{
  regions: TaxonomyItemData[];
  categories: TaxonomyItemData[];
  subcategoriesCount: number;
}> {
  const regionMap = new Map<string, DcdnRegionDef>();
  for (const r of DCDN_DEFAULT_REGIONS) {
    regionMap.set(r.code, r);
  }

  const catMap = new Map<string, DcdnCategoryDef>();
  for (const c of DCDN_DEFAULT_CATEGORIES) {
    catMap.set(c.code, c);
  }

  const subMap = new Map<string, DcdnSubcategoryDef>();
  for (const s of DCDN_DEFAULT_SUBCATEGORIES) {
    subMap.set(s.subId, s);
  }

  let res = await fetchDcdnResilient(`${DCDN_ORIGIN}/`);
  if (!res.ok || !res.body) {
    res = await fetchDcdnResilient(`${DCDN_ORIGIN}/?s=109/dich-vu-thuong-mai-xnk/thuong-mai&page=1`);
  }

  if (res.ok && res.body) {
    const $ = cheerio.load(res.body);
    $('a[href]').each((_i, el) => {
      const href = ($(el).attr('href') || '').trim();
      const text = stripDecorativeEmoji($(el).text().replace(/\s+/g, ' ').trim());
      if (!text) return;

      const ddMatch = href.match(/[?&]diadanh=(\d+)\/([a-z0-9-]+)/i);
      if (ddMatch?.[1] && ddMatch[2]) {
        const id = ddMatch[1];
        const slug = ddMatch[2].toLowerCase();
        if (id !== '799' && slug !== 'toan-quoc' && !regionMap.has(slug)) {
          regionMap.set(slug, { id, code: slug, name: text });
        }
      }
    });

    const parsedMenu = parseDcdnTwoLevelMenuHtml(res.body);
    for (const p of parsedMenu.parents) {
      if (!catMap.has(p.code)) {
        catMap.set(p.code, p);
      }
    }
    for (const sub of parsedMenu.subcategories) {
      subMap.set(sub.subId, sub);
    }
  }

  for (const r of regionMap.values()) {
    const code = `${DCDN_REGION_PREFIX}${r.code}`;
    const url = `${DCDN_ORIGIN}/?diadanh=${r.id}/${r.code}`;
    await prisma.taxonomyItem.upsert({
      where: { type_code: { type: 'REGION', code } },
      update: { name: r.name, url, parentCode: null },
      create: { type: 'REGION', code, name: r.name, url, parentCode: null },
    });
  }

  for (const c of catMap.values()) {
    const code = `${DCDN_CAT_PREFIX}${c.code}`;
    const url = c.url || `${DCDN_ORIGIN}/?n=${c.id}/${c.code}`;
    await prisma.taxonomyItem.upsert({
      where: { type_code: { type: 'CATEGORY', code } },
      update: { name: c.name, url, parentCode: null },
      create: { type: 'CATEGORY', code, name: c.name, url, parentCode: null },
    });
  }

  for (const s of subMap.values()) {
    const code = `${DCDN_SUB_PREFIX}${s.subId}`;
    const parentCode = `${DCDN_CAT_PREFIX}${s.parentSlug}`;
    await prisma.taxonomyItem.upsert({
      where: { type_code: { type: 'CATEGORY', code } },
      update: { name: s.name, url: s.url, parentCode },
      create: { type: 'CATEGORY', code, name: s.name, url: s.url, parentCode },
    });
  }

  const grouped = await getDcdnTaxonomyGrouped();
  return { ...grouped, subcategoriesCount: subMap.size };
}

function classifyDcdnTaxLetter(code: string, name: string, url?: string | null): 'SPECIAL' | 'ADMIN' | 'B2B' {
  const bare = code.replace(/^(?:DCDN_CAT_|DCDN_SUB_)/i, '').toLowerCase();
  if (SPECIAL_NATIONAL_CAT_CODES.has(bare)) return 'SPECIAL';
  const idMatch = (url || '').match(/[?&]n=(\d+)\//i);
  const id = idMatch?.[1] || '';
  if (id && isNonCommercialDcdnCategory(id, name)) return 'ADMIN';
  if (DCDN_NON_B2B_SUB_RE.test(name)) return 'ADMIN';
  return 'B2B';
}

export async function getDcdnTaxonomyGrouped(): Promise<{
  regions: TaxonomyItemData[];
  categories: TaxonomyItemData[];
}> {
  const existing = await prisma.taxonomyItem.findMany({
    where: { code: { startsWith: 'DCDN_' } },
  });

  const existingRegions = existing.filter((i) => i.type === 'REGION');
  const existingCats = existing.filter((i) => i.type === 'CATEGORY');

  if (existingRegions.length > 0 && existingCats.length > 0) {
    const orderRank = new Map(
      DCDN_DEFAULT_REGIONS.map((r, idx) => [`${DCDN_REGION_PREFIX}${r.code}`, idx])
    );
    const catRank = new Map(
      DCDN_DEFAULT_CATEGORIES.map((c, idx) => [`${DCDN_CAT_PREFIX}${c.code}`, idx])
    );
    const catList: TaxonomyItemData[] = existingCats
      .sort((a, b) => {
        const aIsSub = a.code.startsWith(DCDN_SUB_PREFIX);
        const bIsSub = b.code.startsWith(DCDN_SUB_PREFIX);
        if (aIsSub !== bIsSub) return aIsSub ? 1 : -1;
        if (!aIsSub) {
          const ra = catRank.get(a.code) ?? 999;
          const rb = catRank.get(b.code) ?? 999;
          if (ra !== rb) return ra - rb;
        }
        return a.name.localeCompare(b.name, 'vi');
      })
      .map((c) => {
        const isSub = c.code.startsWith(DCDN_SUB_PREFIX);
        return {
          id: c.id,
          type: 'CATEGORY' as const,
          code: c.code,
          name: c.name,
          url: c.url || `${DCDN_ORIGIN}/`,
          parentCode: c.parentCode || null,
          isParentBold: !isSub,
          letter: classifyDcdnTaxLetter(c.code, c.name, c.url),
        };
      });

    // Ensure all 39 default parents are visible even if DB has older subset
    const presentCodes = new Set(catList.map((x) => x.code));
    for (const def of DCDN_DEFAULT_CATEGORIES) {
      const code = `${DCDN_CAT_PREFIX}${def.code}`;
      if (!presentCodes.has(code)) {
        const url = def.url || `${DCDN_ORIGIN}/?n=${def.id}/${def.code}`;
        catList.push({
          id: code,
          type: 'CATEGORY',
          code,
          name: def.name,
          url,
          parentCode: null,
          isParentBold: true,
          letter: classifyDcdnTaxLetter(code, def.name, url),
        });
      }
    }

    return {
      regions: existingRegions
        .sort((a, b) => {
          const ra = orderRank.get(a.code) ?? 999;
          const rb = orderRank.get(b.code) ?? 999;
          if (ra !== rb) return ra - rb;
          return a.name.localeCompare(b.name, 'vi');
        })
        .map((r) => ({
          id: r.id,
          type: 'REGION' as const,
          code: r.code,
          name: r.name,
          url: r.url || `${DCDN_ORIGIN}/`,
          parentCode: null,
        })),
      categories: catList,
    };
  }

  return {
    regions: DCDN_DEFAULT_REGIONS.map((r) => ({
      id: `${DCDN_REGION_PREFIX}${r.code}`,
      type: 'REGION' as const,
      code: `${DCDN_REGION_PREFIX}${r.code}`,
      name: r.name,
      url: `${DCDN_ORIGIN}/?diadanh=${r.id}/${r.code}`,
      parentCode: null,
    })),
    categories: [
      ...DCDN_DEFAULT_CATEGORIES.map((c) => {
        const code = `${DCDN_CAT_PREFIX}${c.code}`;
        const url = c.url || `${DCDN_ORIGIN}/?n=${c.id}/${c.code}`;
        return {
          id: code,
          type: 'CATEGORY' as const,
          code,
          name: c.name,
          url,
          parentCode: null,
          isParentBold: true,
          letter: classifyDcdnTaxLetter(code, c.name, url),
        };
      }),
      ...DCDN_DEFAULT_SUBCATEGORIES.map((s) => ({
        id: `${DCDN_SUB_PREFIX}${s.subId}`,
        type: 'CATEGORY' as const,
        code: `${DCDN_SUB_PREFIX}${s.subId}`,
        name: s.name,
        url: s.url,
        parentCode: `${DCDN_CAT_PREFIX}${s.parentSlug}`,
        isParentBold: false,
        letter: s.isAdmin ? 'ADMIN' : 'B2B',
      })),
    ],
  };
}

export interface DcdnComboPlanItem {
  provinceSlug?: string;
  categorySlug?: string;
  label: string;
}

/**
 * Smart DCDN combo planner:
 * - Never auto-injects vnr500 / chung-khoan unless explicitly checked.
 * - Drops redundant parent DCDN_CAT_* whenever any child DCDN_SUB_* is selected.
 * - Case 1: Only provinces selected -> direct province listing (/?diadanh=...).
 * - Case 2: Categories/subcategories selected AND (0 or >= 4 provinces) -> ONLY those category/sub combos (no 65-combo bloat).
 * - Case 3: 1-3 provinces x 1-3 regular categories/subcategories -> short-lived local session cross-filter.
 */
export function buildDcdnOptimizedCombos(params: {
  regionCodes?: string[];
  categoryCodes?: string[];
  subParentMap?: Record<string, string>;
}): DcdnComboPlanItem[] {
  const rawRegCodes = Array.from(
    new Set((params.regionCodes || []).filter((c) => c.startsWith(DCDN_REGION_PREFIX)))
  );
  const specificRegCodes = rawRegCodes.filter((c) => {
    const bare = c.replace(DCDN_REGION_PREFIX, '').toLowerCase();
    return bare !== 'toan-quoc' && bare !== '799';
  });
  const regCodes = specificRegCodes.sort((a, b) => {
    const bareA = a.replace(DCDN_REGION_PREFIX, '').toLowerCase();
    const bareB = b.replace(DCDN_REGION_PREFIX, '').toLowerCase();
    const ra = DCDN_PRIORITY_RANK.get(bareA) ?? 999;
    const rb = DCDN_PRIORITY_RANK.get(bareB) ?? 999;
    if (ra !== rb) return ra - rb;
    return bareA.localeCompare(bareB, 'vi');
  });

  const allCatCodes = Array.from(
    new Set(
      (params.categoryCodes || []).filter(
        (c) => c.startsWith(DCDN_CAT_PREFIX) || c.startsWith(DCDN_SUB_PREFIX)
      )
    )
  );

  // Deduplicate redundant parent when child DCDN_SUB_* is selected
  const parentCodesWithSelectedSub = new Set<string>();
  for (const code of allCatCodes) {
    if (!code.startsWith(DCDN_SUB_PREFIX)) continue;
    const mappedParent = params.subParentMap?.[code];
    if (mappedParent) {
      parentCodesWithSelectedSub.add(mappedParent);
      continue;
    }
    const defSub = DCDN_DEFAULT_SUBCATEGORIES.find(
      (s) => `${DCDN_SUB_PREFIX}${s.subId}` === code
    );
    if (defSub) {
      parentCodesWithSelectedSub.add(`${DCDN_CAT_PREFIX}${defSub.parentSlug}`);
    }
  }

  const dedupedCatCodes = allCatCodes.filter((c) => {
    if (c.startsWith(DCDN_CAT_PREFIX) && parentCodesWithSelectedSub.has(c)) {
      return false;
    }
    return true;
  });

  const combos: DcdnComboPlanItem[] = [];
  const specialCats = dedupedCatCodes
    .filter(
      (c) =>
        c.startsWith(DCDN_CAT_PREFIX) &&
        SPECIAL_NATIONAL_CAT_CODES.has(c.replace(DCDN_CAT_PREFIX, '').toLowerCase())
    )
    .sort((a, b) => {
      const aVnr = a.toLowerCase().includes('vnr500') ? 0 : 1;
      const bVnr = b.toLowerCase().includes('vnr500') ? 0 : 1;
      return aVnr - bVnr;
    });
  const regularCats = dedupedCatCodes.filter(
    (c) =>
      c.startsWith(DCDN_SUB_PREFIX) ||
      !SPECIAL_NATIONAL_CAT_CODES.has(c.replace(DCDN_CAT_PREFIX, '').toLowerCase())
  );

  for (const sc of specialCats) {
    const def = getCategoryDefByCodeOrId(sc);
    combos.push({
      categorySlug: sc,
      label: `[DCDN] Toàn quốc x ${def?.name || sc.replace(DCDN_CAT_PREFIX, '')}`,
    });
  }

  // Case 2: Categories/subcategories chosen + nationwide or >=4 provinces -> ONLY those categories/subs
  if (regularCats.length > 0 && (regCodes.length === 0 || regCodes.length >= 4)) {
    for (const rc of regularCats) {
      const def = getCategoryDefByCodeOrId(rc);
      const subDef = DCDN_DEFAULT_SUBCATEGORIES.find(
        (s) => `${DCDN_SUB_PREFIX}${s.subId}` === rc
      );
      const displayLabel = def?.name || subDef?.name || rc.replace(/^(?:DCDN_CAT_|DCDN_SUB_)/, '');
      combos.push({
        categorySlug: rc,
        label: `[DCDN] ${displayLabel}`,
      });
    }
    return combos;
  }

  // Case 1: Only provinces chosen (0 categories/subs)
  if (regCodes.length > 0 && regularCats.length === 0) {
    for (const r of regCodes) {
      const rDef = getRegionDefByCodeOrId(r);
      combos.push({
        provinceSlug: r,
        label: `[DCDN] ${rDef?.name || r.replace(DCDN_REGION_PREFIX, '')} (Tất cả ngành)`,
      });
    }
    return combos;
  }

  // Case 3: 1-3 provinces x 1-3 regular categories/subcategories
  if (regCodes.length > 0 && regularCats.length > 0) {
    if (regularCats.length >= 4) {
      for (const rc of regularCats) {
        const def = getCategoryDefByCodeOrId(rc);
        combos.push({
          categorySlug: rc,
          label: `[DCDN] ${def?.name || rc.replace(/^(?:DCDN_CAT_|DCDN_SUB_)/, '')}`,
        });
      }
    } else {
      for (const r of regCodes) {
        const rDef = getRegionDefByCodeOrId(r);
        for (const c of regularCats) {
          const cDef = getCategoryDefByCodeOrId(c);
          const subDef = DCDN_DEFAULT_SUBCATEGORIES.find(
            (s) => `${DCDN_SUB_PREFIX}${s.subId}` === c
          );
          combos.push({
            provinceSlug: r,
            categorySlug: c,
            label: `[DCDN] ${rDef?.name || r.replace(DCDN_REGION_PREFIX, '')} x ${cDef?.name || subDef?.name || c.replace(/^(?:DCDN_CAT_|DCDN_SUB_)/, '')}`,
          });
        }
      }
    }
    return combos;
  }

  // Empty fallback: ONLY TP. Hồ Chí Minh (never auto-inject vnr500)
  if (combos.length === 0) {
    combos.push({
      provinceSlug: `${DCDN_REGION_PREFIX}ho-chi-minh`,
      label: '[DCDN] TP. Hồ Chí Minh (Tất cả ngành)',
    });
  }

  return combos;
}

async function fetchDcdnListPageSmart(
  desktopUrl: string,
  options: {
    cookieHeader?: string;
    signal?: AbortSignal;
    onRetryLog?: (msg: string) => void;
    regionLabel?: string;
    categoryLabel?: string;
  } = {}
): Promise<{
  ok: boolean;
  status: number;
  finalUrl: string;
  body: string;
  errorCode?: string;
  setCookies?: string[];
  usedMobile: boolean;
}> {
  const mobileUrl = toDcdnMobileListUrl(desktopUrl);
  if (mobileUrl && mobileUrl !== desktopUrl) {
    const mobRes = await fetchDcdnResilient(mobileUrl, {
      ...(options.cookieHeader ? { cookieHeader: options.cookieHeader } : {}),
      signal: options.signal,
      onRetryLog: options.onRetryLog,
      maxRetries: 0,
      idleBodyCutMs: 1800,
    });
    if (mobRes.ok && mobRes.body) {
      const probe = parseDcdnListHtml(
        mobRes.body,
        mobileUrl,
        options.regionLabel || 'Toàn quốc',
        options.categoryLabel || 'Địa Chỉ DN'
      );
      const validWithContact = probe.companies.filter(
        (c) => c.directEmails.length > 0 || Boolean(c.websiteUrl)
      ).length;
      if (probe.companies.length >= 2 && validWithContact >= 2) {
        return { ...mobRes, usedMobile: true };
      }
    }
  }

  const deskRes = await fetchDcdnResilient(desktopUrl, {
    ...(options.cookieHeader ? { cookieHeader: options.cookieHeader } : {}),
    signal: options.signal,
    onRetryLog: options.onRetryLog,
    idleBodyCutMs: 1800,
  });
  return { ...deskRes, usedMobile: false };
}

function buildDcdnPageUrl(params: {
  provinceSlug?: string;
  categorySlug?: string;
  directUrl?: string;
  subUrlOverride?: string | null;
  subNameOverride?: string | null;
  page: number;
}): {
  url: string;
  sessionProvinceUrl: string | null;
  regionLabel: string;
  categoryLabel: string;
} {
  const page = Math.max(1, Math.floor(params.page));

  if (params.directUrl?.trim()) {
    const clean = toDcdnDesktopListUrl(params.directUrl.trim());
    const hasQuery = clean.includes('?');
    const withoutPage = clean.replace(/([?&])page=\d+/gi, '$1').replace(/[?&]+$/, '');
    const sep = withoutPage.includes('?') ? '&' : hasQuery ? '?' : '?';
    return {
      url: `${withoutPage}${sep}page=${page}`,
      sessionProvinceUrl: null,
      regionLabel: 'URL trực tiếp',
      categoryLabel: 'Địa Chỉ DN',
    };
  }

  const rDef = getRegionDefByCodeOrId(params.provinceSlug);

  if (params.categorySlug?.startsWith(DCDN_SUB_PREFIX)) {
    const defSub = DCDN_DEFAULT_SUBCATEGORIES.find(
      (s) => `${DCDN_SUB_PREFIX}${s.subId}` === params.categorySlug
    );
    const baseSubUrl = params.subUrlOverride || defSub?.url || `${DCDN_ORIGIN}/?s=109/dich-vu-thuong-mai-xnk/thuong-mai`;
    const subLabel = params.subNameOverride || defSub?.name || params.categorySlug;
    return {
      url: `${baseSubUrl}${baseSubUrl.includes('?') ? '&' : '?'}page=${page}`,
      sessionProvinceUrl: rDef ? `${DCDN_ORIGIN}/?diadanh=${rDef.id}/${rDef.code}` : null,
      regionLabel: rDef?.name || 'Toàn quốc',
      categoryLabel: subLabel,
    };
  }

  const cDef = getCategoryDefByCodeOrId(params.categorySlug);

  if (cDef?.code === 'vnr500') {
    return {
      url: `${DCDN_ORIGIN}/?vnr=1&page=${page}`,
      sessionProvinceUrl: null,
      regionLabel: 'Toàn quốc',
      categoryLabel: cDef.name,
    };
  }

  if (cDef?.code === 'chung-khoan') {
    return {
      url: `${DCDN_ORIGIN}/?ck=1&page=${page}`,
      sessionProvinceUrl: null,
      regionLabel: 'Toàn quốc',
      categoryLabel: cDef.name,
    };
  }

  if (rDef && cDef) {
    return {
      url: `${DCDN_ORIGIN}/?n=${cDef.id}/${cDef.code}&page=${page}`,
      sessionProvinceUrl: `${DCDN_ORIGIN}/?diadanh=${rDef.id}/${rDef.code}`,
      regionLabel: rDef.name,
      categoryLabel: cDef.name,
    };
  }

  if (rDef) {
    return {
      url: `${DCDN_ORIGIN}/?diadanh=${rDef.id}/${rDef.code}&page=${page}`,
      sessionProvinceUrl: null,
      regionLabel: rDef.name,
      categoryLabel: 'Tổng hợp ngành',
    };
  }

  if (cDef) {
    return {
      url: `${DCDN_ORIGIN}/?n=${cDef.id}/${cDef.code}&page=${page}`,
      sessionProvinceUrl: null,
      regionLabel: 'Toàn quốc',
      categoryLabel: cDef.name,
    };
  }

  return {
    url: `${DCDN_ORIGIN}/?diadanh=90/ho-chi-minh&page=${page}`,
    sessionProvinceUrl: null,
    regionLabel: 'TP. Hồ Chí Minh',
    categoryLabel: 'Tổng hợp ngành',
  };
}

export async function checkDcdnHealth(): Promise<DirectorySourceHealthItem> {
  const startedAt = Date.now();
  const res = await fetchDcdnResilient(`${DCDN_ORIGIN}/?diadanh=90/ho-chi-minh&page=1`, {
    maxBytes: 160 * 1024,
    maxRetries: 0,
    silentDiagnostic: true,
  });
  const latencyMs = res.elapsedMs || Date.now() - startedAt;

  if (res.ok && res.status === 200) {
    return {
      source: 'DIACHIDOANHNGHIEP',
      status: latencyMs > 12000 ? 'SLOW' : 'ONLINE',
      statusCode: res.status,
      latencyMs,
      recommendation:
        latencyMs > 12000
          ? 'diachidoanhnghiep.com phản hồi chậm (> 12s), hệ thống đang chạy tuần tự 1 luồng không cookie.'
          : 'diachidoanhnghiep.com hoạt động ổn định (HTTP 200).',
    };
  }

  if (res.status === 403) {
    return {
      source: 'DIACHIDOANHNGHIEP',
      status: 'CLOUDFLARE_BLOCKED',
      statusCode: 403,
      latencyMs,
      recommendation: 'Máy chủ diachidoanhnghiep.com trả HTTP 403.',
    };
  }

  return {
    source: 'DIACHIDOANHNGHIEP',
    status: res.status >= 500 ? 'UPSTREAM_502' : 'OFFLINE',
    statusCode: res.status,
    latencyMs,
    recommendation: `Không kết nối được diachidoanhnghiep.com (HTTP ${res.status}).`,
  };
}

export async function previewDcdn(params: {
  provinceSlug?: string;
  categorySlug?: string;
  directUrl?: string;
}): Promise<{
  items: PreviewBusinessItem[];
  total: number;
  totalPages: number;
  resolvedQueryUrl: string;
  logs: string[];
}> {
  const logs: string[] = [];
  const target = buildDcdnPageUrl({ ...params, page: 1 });
  const useSession = Boolean(target.sessionProvinceUrl);
  const localJar = useSession ? new OnlineGovCookieJar() : null;

  if (target.sessionProvinceUrl && localJar) {
    const lockRes = await fetchDcdnResilient(target.sessionProvinceUrl);
    if (lockRes.setCookies) localJar.capture(lockRes.setCookies);
    logs.push(
      formatTimeLog(`[DCDN PREVIEW] Đã khóa phiên tỉnh: ${target.regionLabel} (${target.sessionProvinceUrl}).`)
    );
  }

  const res = await fetchDcdnResilient(
    target.url,
    localJar ? { cookieHeader: localJar.toHeader() } : {}
  );

  if (!res.ok) {
    throw new Error(`Không tải được trang ${target.url} (HTTP ${res.status})`);
  }

  const parsed = parseDcdnListHtml(
    res.body,
    target.url,
    target.regionLabel,
    target.categoryLabel
  );

  logs.push(
    formatTimeLog(
      `[DCDN PREVIEW] Tải thành công ${parsed.companies.length} doanh nghiệp (Trang tối đa nhìn thấy: ${parsed.maxPage}).`
    )
  );

  const items: PreviewBusinessItem[] = parsed.companies.map((c) => ({
    slug: `dcdn-${c.id}`,
    sourceDirectory: 'DIACHIDOANHNGHIEP',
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
    websiteSourceMethod: c.websiteUrl ? 'DCDN_LIST_CARD' : 'NONE',
    directoryGmails: c.directEmails
      .filter((e) => e.emailType === 'GMAIL')
      .map((e) => ({ canonicalGmail: e.canonicalKey, email: e.email })),
    directoryWorkEmails: c.directEmails
      .filter((e) => e.emailType !== 'GMAIL')
      .map((e) => e.email),
  }));

  return {
    items,
    total: items.length,
    totalPages: parsed.maxPage,
    resolvedQueryUrl: target.url,
    logs,
  };
}

export async function streamHarvestDcdnForTurbo(params: {
  batchId: string;
  provinceSlug?: string;
  categorySlug?: string;
  directUrl?: string;
  maxPages?: number;
  deepFetchDetail?: boolean;
  useChrome9222?: boolean;
  getHudStatsLine?: () => string;
  incrementalFastSkip?: boolean;
  knownIndex?: KnownEntityMemoryIndex;
  tv247PaceMode?: Tv247PaceMode;
  signal?: AbortSignal;
  isPaused?: () => boolean;
  onLog?: (msg: string) => void;
  onPageDone?: (info: {
    page: number;
    totalPages: number;
    companiesSaved: number;
    pageCompaniesSaved: number;
    pageSkippedOld: number;
  }) => void;
  onSitesDiscovered?: (sites: TurboDiscoveredWebsiteItem[]) => void;
  onDirectEmailsSaved?: (emails: TurboDiscoveredDirectEmail[]) => void;
}): Promise<{
  pagesScanned: number;
  companiesSaved: number;
  websitesQueued: number;
  directEmailsSaved: number;
  skippedOldCount: number;
}> {
  if (params.tv247PaceMode) {
    dcdnOriginGate.setMode(params.tv247PaceMode);
  }

  const maxPages = Math.max(1, Math.min(200, params.maxPages ?? 5));
  const incrementalFastSkip = params.incrementalFastSkip !== false;
  const activeKnownIndex = params.knownIndex ?? (await loadKnownEntityMemoryIndex());

  let subUrlOverride: string | null = null;
  let subNameOverride: string | null = null;
  if (params.categorySlug?.startsWith(DCDN_SUB_PREFIX)) {
    const dbSub = await prisma.taxonomyItem.findUnique({
      where: { type_code: { type: 'CATEGORY', code: params.categorySlug } },
      select: { url: true, name: true },
    });
    if (dbSub) {
      subUrlOverride = dbSub.url;
      subNameOverride = dbSub.name;
    }
  }

  const firstTarget = buildDcdnPageUrl({
    provinceSlug: params.provinceSlug,
    categorySlug: params.categorySlug,
    directUrl: params.directUrl,
    subUrlOverride,
    subNameOverride,
    page: 1,
  });

  // Strictly stateless fetch for single-dimension queries (?diadanh=, ?n=, ?vnr=1, ?ck=1).
  // Only create a short-lived local cookie jar for 1-3 province x 1-3 category cross-filters.
  const useProvinceSession = Boolean(firstTarget.sessionProvinceUrl);
  const localJar = useProvinceSession ? new OnlineGovCookieJar() : null;

  const initLocalSession = async (): Promise<boolean> => {
    if (!firstTarget.sessionProvinceUrl || !localJar) return false;
    localJar.clear();
    const lockRes = await fetchDcdnResilient(firstTarget.sessionProvinceUrl, {
      signal: params.signal,
      onRetryLog: params.onLog,
    });
    if (lockRes.ok && lockRes.setCookies) {
      localJar.capture(lockRes.setCookies);
      params.onLog?.(
        formatTimeLog(
          `[DCDN SESSION] Đã khóa phiên tỉnh ${firstTarget.regionLabel} cục bộ (${localJar.size()} cookie).`
        )
      );
      return true;
    }
    return false;
  };

  if (useProvinceSession) {
    await initLocalSession();
  }

  let pagesScanned = 0;
  let companiesSaved = 0;
  let websitesQueued = 0;
  let directEmailsSaved = 0;
  let skippedOldCount = 0;
  let consecutiveZeroNewPages = 0;
  let consecutiveTimeouts = 0;
  let discoveredMaxPage = maxPages;

  for (let page = 1; page <= maxPages; page += 1) {
    if (params.signal?.aborted || isGlobalStopRequested()) break;
    while (params.isPaused?.() && !params.signal?.aborted) {
      await sleep(150);
    }

    const target = buildDcdnPageUrl({
      provinceSlug: params.provinceSlug,
      categorySlug: params.categorySlug,
      directUrl: params.directUrl,
      subUrlOverride,
      subNameOverride,
      page,
    });

    let res = await fetchDcdnListPageSmart(target.url, {
      ...(useProvinceSession && localJar ? { cookieHeader: localJar.toHeader() } : {}),
      signal: params.signal,
      onRetryLog: params.onLog,
      regionLabel: target.regionLabel,
      categoryLabel: target.categoryLabel,
    });

    if (useProvinceSession && localJar && res.ok && res.setCookies) {
      localJar.capture(res.setCookies);
    }

    if ((!res.ok || !res.body) && useProvinceSession && localJar && !params.signal?.aborted) {
      params.onLog?.(
        formatTimeLog(
          `[DCDN SESSION RESET] Trang ${page} gặp HTTP ${res.status} -> Hủy cookie cũ, cấp phiên mới và thử lại 1 lần.`
        )
      );
      const refreshed = await initLocalSession();
      if (refreshed) {
        res = await fetchDcdnListPageSmart(target.url, {
          cookieHeader: localJar.toHeader(),
          signal: params.signal,
          onRetryLog: params.onLog,
          regionLabel: target.regionLabel,
          categoryLabel: target.categoryLabel,
        });
      }
    }

    if (!res.ok || !res.body) {
      consecutiveTimeouts += 1;
      params.onLog?.(
        formatTimeLog(
          `[DCDN SKIP] Trang ${page} không phản hồi (HTTP ${res.status}${res.errorCode ? ` ${res.errorCode}` : ''}) - lần liên tiếp ${consecutiveTimeouts}/2.`
        )
      );
      if (consecutiveTimeouts >= 2) {
        params.onLog?.(
          formatTimeLog(
            `[DCDN EARLY EXIT] Kết thúc sớm chặng ${target.regionLabel} / ${target.categoryLabel} sau 2 lần lỗi liên tiếp để không treo luồng.`
          )
        );
        break;
      }
      continue;
    }

    consecutiveTimeouts = 0;

    const parsed = parseDcdnListHtml(
      res.body,
      target.url,
      target.regionLabel,
      target.categoryLabel
    );
    if (parsed.maxPage > discoveredMaxPage) {
      discoveredMaxPage = Math.min(maxPages, parsed.maxPage);
    }

    if (parsed.companies.length === 0) {
      pagesScanned += 1;
      params.onPageDone?.({
        page,
        totalPages: Math.max(page, discoveredMaxPage),
        companiesSaved,
        pageCompaniesSaved: 0,
        pageSkippedOld: 0,
      });
      break;
    }

    let pageCompaniesSaved = 0;
    let pageSkippedOld = 0;
    const newWebsites: TurboDiscoveredWebsiteItem[] = [];
    const newDirectEmails: TurboDiscoveredDirectEmail[] = [];

    for (const card of parsed.companies) {
      if (params.signal?.aborted || isGlobalStopRequested()) break;

      const dedupeKey = card.cleanDomain || card.listingUrl;
      const knownSiteId = activeKnownIndex.getSiteId(dedupeKey);
      const isKnownById = activeKnownIndex.hasDcdnListingId(card.listingUrl);
      const isKnownByDomain = activeKnownIndex.hasDomain(card.cleanDomain);
      const alreadyExists = Boolean(knownSiteId || isKnownById || isKnownByDomain);

      let workingCard = card;
      if (
        params.deepFetchDetail &&
        !alreadyExists &&
        !workingCard.websiteUrl &&
        workingCard.directEmails.length === 0
      ) {
        const detRes = await fetchDcdnResilient(workingCard.listingUrl, {
          signal: params.signal,
          onRetryLog: params.onLog,
        });
        if (detRes.ok && detRes.body) {
          const det = parseDcdnDetailHtml(
            detRes.body,
            workingCard.listingUrl,
            workingCard.companyName
          );
          workingCard = {
            ...workingCard,
            companyName: det.companyName || workingCard.companyName,
            address: det.address || workingCard.address,
            phone: det.phone || workingCard.phone,
            rawWebsiteUrl: det.rawWebsiteUrl || workingCard.rawWebsiteUrl,
            websiteUrl: det.websiteUrl || workingCard.websiteUrl,
            cleanDomain: det.cleanDomain || workingCard.cleanDomain,
            websiteStatus:
              det.websiteUrl ? 'VALID' : workingCard.websiteStatus,
            directEmails:
              det.directEmails.length > 0
                ? det.directEmails
                : workingCard.directEmails,
          };
        }
      }

      let siteIdForEmails = knownSiteId;

      if (alreadyExists) {
        pageSkippedOld += 1;
        skippedOldCount += 1;
        if (!siteIdForEmails && workingCard.directEmails.length > 0) {
          const found = await prisma.businessSite.findFirst({
            where: {
              OR: [
                { dedupeKey },
                ...(workingCard.cleanDomain
                  ? [{ cleanDomain: workingCard.cleanDomain }]
                  : []),
              ],
            },
            select: { id: true },
          });
          siteIdForEmails = found?.id;
        }
      } else {
        const workNote = workingCard.directEmails
          .filter((e) => e.emailType !== 'GMAIL')
          .map((e) => e.email)
          .slice(0, 6)
          .join(', ') || null;

        const webCrawlStatus =
          workingCard.websiteStatus === 'VALID' && workingCard.websiteUrl
            ? 'PENDING'
            : workingCard.websiteStatus === 'SOCIAL_SKIPPED'
              ? 'SOCIAL_SKIPPED'
              : workingCard.directEmails.some((e) => e.emailType === 'GMAIL')
                ? 'DONE_HAS_GMAIL'
                : workingCard.directEmails.length > 0
                  ? 'DONE_WORK_EMAIL_ONLY'
                  : 'NO_WEBSITE';

        try {
          const savedSite = await prisma.businessSite.create({
            data: {
              dedupeKey,
              batchId: params.batchId,
              sourceDirectory: 'DIACHIDOANHNGHIEP',
              companyName: workingCard.companyName,
              regionName: workingCard.regionName,
              categoryName: workingCard.categoryName,
              address: workingCard.address,
              phone: workingCard.phone,
              tv247ListingUrl: workingCard.listingUrl,
              rawWebsiteUrl: workingCard.rawWebsiteUrl,
              websiteUrl: workingCard.websiteUrl,
              cleanDomain: workingCard.cleanDomain,
              directoryEmail: workingCard.directEmails[0]?.email || null,
              webCrawlStatus,
              workEmailsNote: workNote,
            },
          });
          siteIdForEmails = savedSite.id;
          activeKnownIndex.registerSite({
            id: savedSite.id,
            dedupeKey,
            cleanDomain: savedSite.cleanDomain,
            listingUrl: savedSite.tv247ListingUrl,
          });
          companiesSaved += 1;
          pageCompaniesSaved += 1;

          if (savedSite.webCrawlStatus === 'PENDING' && savedSite.websiteUrl) {
            websitesQueued += 1;
            newWebsites.push({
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
        } catch {
          // Concurrent duplicate
          const existing = await prisma.businessSite.findUnique({
            where: { dedupeKey },
            select: { id: true },
          });
          siteIdForEmails = existing?.id;
        }
      }

      // Always save brand-new DCDN_DIRECT emails even for already-known companies!
      if (siteIdForEmails && workingCard.directEmails.length > 0) {
        for (const em of workingCard.directEmails) {
          if (activeKnownIndex.hasEmail(em.canonicalKey)) continue;
          activeKnownIndex.registerEmail(em.canonicalKey);
          try {
            const createdEmail = await prisma.businessGmail.create({
              data: {
                canonicalGmail: em.canonicalKey,
                email: em.email,
                emailType: em.emailType,
                emailDomain: em.emailDomain,
                isCatchAll: false,
                businessId: siteIdForEmails,
                batchId: params.batchId,
                companyName: workingCard.companyName,
                regionName: workingCard.regionName,
                categoryName: workingCard.categoryName,
                phone: workingCard.phone,
                address: workingCard.address,
                websiteUrl: workingCard.websiteUrl,
                foundOnUrl: workingCard.listingUrl,
                foundOrigin: 'DCDN_DIRECT',
                verifyStatus: 'UNVERIFIED',
              },
            });
            directEmailsSaved += 1;
            newDirectEmails.push({
              id: createdEmail.id,
              canonicalGmail: createdEmail.canonicalGmail,
              email: createdEmail.email,
              emailType: em.emailType,
              emailDomain: em.emailDomain,
            });
          } catch {
            // Skip concurrent duplicate
          }
        }
      }
    }

    if (newWebsites.length > 0) {
      params.onSitesDiscovered?.(newWebsites);
    }
    if (newDirectEmails.length > 0) {
      params.onDirectEmailsSaved?.(newDirectEmails);
    }

    if (params.useChrome9222) {
      mirrorObserverUrlNonBlocking({
        url: target.url,
        hudTitle: `DCDN Trang ${page}: ${target.categoryLabel}`,
        statsLine:
          params.getHudStatsLine?.() ||
          `DN mới: ${companiesSaved} | Web đẩy Làn 2: ${websitesQueued} | Email DCDN: ${directEmailsSaved}`,
        recentEmails: newDirectEmails.map((e) => e.email).slice(0, 4),
      });
    }

    pagesScanned += 1;
    if (parsed.companies.length >= 5 && pageCompaniesSaved === 0 && newDirectEmails.length === 0) {
      consecutiveZeroNewPages += 1;
    } else if (pageCompaniesSaved > 0 || newDirectEmails.length > 0) {
      consecutiveZeroNewPages = 0;
    }

    params.onPageDone?.({
      page,
      totalPages: Math.max(page, discoveredMaxPage),
      companiesSaved,
      pageCompaniesSaved,
      pageSkippedOld,
    });

    if (incrementalFastSkip && consecutiveZeroNewPages >= 2) {
      params.onLog?.(
        formatTimeLog(
          `[FAST-SKIP] DCDN ${target.regionLabel} / ${target.categoryLabel}: 2 trang liên tiếp không có dữ liệu mới -> Chuyển ngay sang chặng kế.`
        )
      );
      break;
    }

    if (!parsed.hasNextPage) {
      break;
    }
  }

  await prisma.scrapeBatch
    .update({
      where: { id: params.batchId },
      data: {
        companiesFound: { increment: companiesSaved },
        websitesFound: { increment: websitesQueued },
        gmailsFound: { increment: directEmailsSaved },
      },
    })
    .catch(() => {});

  return {
    pagesScanned,
    companiesSaved,
    websitesQueued,
    directEmailsSaved,
    skippedOldCount,
  };
}
