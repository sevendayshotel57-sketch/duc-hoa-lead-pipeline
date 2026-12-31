import { prisma } from '@/lib/prisma';
import { ensureMobileHarvestTable } from '@/services/mobile-harvest-schema';
import type {
  MobileAiFilterMode,
  MobileCarrier,
  MobileConfidenceTier,
  MobileFilterResponse,
  MobileFilterSummary,
  MobileLeadItem,
} from '@/types/tv247';

const VN_MOBILE_REGEX = /^0(3[2-9]|5[25689]|7[06-9]|8[1-9]|9[0-46-9])\d{7}$/;

const OTHER_PROVINCE_PATTERNS: RegExp[] = [
  /\bho chi minh\b/,
  /\btp\s*\.?\s*hcm\b/,
  /\btphcm\b/,
  /\bsai gon\b/,
  /\bbinh duong\b/,
  /\bdong nai\b/,
  /\bquang ngai\b/,
  /\bha noi\b/,
  /\bbac giang\b/,
  /\bda nang\b/,
  /\bcan tho\b/,
  /\bhai phong\b/,
  /\bba ria\b/,
  /\bvung tau\b/,
  /\btien giang\b/,
  /\bdong thap\b/,
  /\bbinh phuoc\b/,
  /\bkhanh hoa\b/,
  /\bbinh dinh\b/,
  /\bnghe an\b/,
  /\bthanh hoa\b/,
  /\bbac ninh\b/,
  /\bhai duong\b/,
  /\bhung yen\b/,
  /\bvinh phuc\b/,
  /\bquang ninh\b/,
  /\blam dong\b/,
  /\bdak lak\b/,
  /\bdak nong\b/,
  /\bgia lai\b/,
  /\bkon tum\b/,
  /\bbinh thuan\b/,
  /\bninh thuan\b/,
  /\ban giang\b/,
  /\bkien giang\b/,
  /\bben tre\b/,
  /\bvinh long\b/,
  /\btra vinh\b/,
  /\bsoc trang\b/,
  /\bbac lieu\b/,
  /\bca mau\b/,
  /\bhau giang\b/,
  /\bphu yen\b/,
  /\bquang nam\b/,
  /\bquang tri\b/,
  /\bquang binh\b/,
  /\bthua thien\b/,
  /\bha tinh\b/,
  /\bthai nguyen\b/,
  /\bthai binh\b/,
  /\bnam dinh\b/,
  /\bninh binh\b/,
  /\bha nam\b/,
  /\blang son\b/,
  /\bcao bang\b/,
  /\blao cai\b/,
  /\byen bai\b/,
  /\bphu tho\b/,
  /\btuyen quang\b/,
  /\bson la\b/,
  /\bdien bien\b/,
  /\blai chau\b/,
  /\bhoa binh\b/,
  /\bha giang\b/,
  /\bbac kan\b/,
  // Tightened out-of-Duc-Hoa districts (TP.HCM & neighboring)
  /\btan son nhat\b/,
  /\bbinh chanh\b/,
  /\bcu chi\b/,
  /\bhoc mon\b/,
  /\bgo vap\b/,
  /\btan binh\b/,
  /\bquan tan phu\b/,
  /\bq\s+tan phu\b/,
  /\bbinh thanh\b/,
  /\bphu nhuan\b/,
  /\bthu duc\b/,
  /\bbinh tan\b/,
  /\bnha be\b/,
  /\bcan gio\b/,
  /\bquan\s+(?:[1-9]|1[0-2])\b/,
];

// Districts belonging to Long An / Tây Ninh OUTSIDE Đức Hòa (should never be Tier 1)
const OUTSIDE_DUC_HOA_DISTRICT_PATTERNS: RegExp[] = [
  /\bben luc\b/,
  /\bcan giuoc\b/,
  /\bcan duoc\b/,
  /\btrang bang\b/,
  /\bgo dau\b/,
  /\btan an\b/,
  /\bduc hue\b/,
  /\bthu thua\b/,
  /\bvinh hung\b/,
  /\btan hung\b/,
  /\bmoc hoa\b/,
  /\bkien tuong\b/,
  /\btan tru\b/,
  /\bben cau\b/,
  /\bduong minh chau\b/,
  /\btan chau\b/,
  /\btan bien\b/,
  /\bhoa thanh\b/,
];

const NEW_COMMUNE_LIST = [
  'Xã Đức Hòa',
  'Xã Mỹ Hạnh',
  'Xã Đức Lập',
  'Xã Hậu Nghĩa',
  'Xã Hòa Khánh',
  'Xã Hiệp Hòa',
  'Xã An Ninh',
] as const;

const CARRIER_LIST: MobileCarrier[] = [
  'Viettel',
  'Vinaphone',
  'Mobifone',
  'Vietnamobile',
  'Khác',
];

const KCN_DEFINITIONS: Array<{ key: string; label: string; commune: string }> = [
  { key: 'tran anh tan phu', label: 'KCN Trần Anh Tân Phú', commune: 'Xã Hiệp Hòa' },
  { key: 'duc hoa dong', label: 'KCN Đức Hòa Đông', commune: 'Xã Mỹ Hạnh' },
  { key: 'duc hoa 3', label: 'KCN Đức Hòa 3', commune: 'Xã Đức Lập' },
  { key: 'duc hoa 1', label: 'KCN Đức Hòa 1', commune: 'Xã Đức Hòa' },
  { key: 'tan duc', label: 'KCN Tân Đức', commune: 'Xã Đức Hòa' },
  { key: 'hai son', label: 'KCN Hải Sơn', commune: 'Xã Đức Hòa' },
  { key: 'xuyen a', label: 'KCN Xuyên Á', commune: 'Xã Mỹ Hạnh' },
  { key: 'tan do', label: 'KCN Tân Đô', commune: 'Xã Đức Hòa' },
  { key: 'hanh phuc', label: 'KCN Hạnh Phúc', commune: 'Xã Đức Hòa' },
  { key: 'huu thanh', label: 'KCN Hựu Thạnh', commune: 'Xã Đức Hòa' },
  { key: 'nam thuan', label: 'KCN Nam Thuận', commune: 'Xã Mỹ Hạnh' },
  { key: 'viet hoa', label: 'KCN Việt Hóa', commune: 'Xã Mỹ Hạnh' },
  { key: 'anh hong', label: 'KCN Anh Hồng', commune: 'Xã Đức Lập' },
  { key: 'thai hoa', label: 'KCN Thái Hòa', commune: 'Xã Đức Lập' },
  { key: 'hong dat', label: 'KCN Hồng Đạt', commune: 'Xã Đức Lập' },
  { key: 'hoang gia', label: 'CCN Hoàng Gia', commune: 'Xã Mỹ Hạnh' },
  { key: 'lien hung', label: 'CCN Liên Hưng', commune: 'Xã Đức Lập' },
];

const AMBIGUOUS_COMMUNES = new Set([
  'tan phu',
  'hiep hoa',
  'an ninh',
  'hoa khanh',
  'tan my',
]);

/**
 * Normalize Vietnamese text to lowercase ASCII without diacritics,
 * expanding common administrative/industrial abbreviations.
 */
export function normalizeVN(raw: string | null | undefined): string {
  if (!raw) return '';
  let s = String(raw)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase();

  // Expand abbreviations carefully with boundaries
  s = s
    .replace(/\btt\.\s*/g, 'thi tran ')
    .replace(/\btt\s+/g, 'thi tran ')
    .replace(/\bh\.\s*/g, 'huyen ')
    .replace(/\bx\.\s*/g, 'xa ')
    .replace(/\btp\.\s*/g, 'thanh pho ')
    .replace(/\bkcn\b\.?/g, 'khu cong nghiep')
    .replace(/\bccn\b\.?/g, 'cum cong nghiep')
    .replace(/\bk\.\s*c\.\s*n\.?/g, 'khu cong nghiep');

  // Replace punctuation with spaces and collapse whitespace
  s = s
    .replace(/[,;/|()[\]{}:–—\-]+/g, ' ')
    .replace(/\./g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return s;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasPhrase(normalizedText: string, phrase: string): boolean {
  const re = new RegExp(`(?:^|\\s)${escapeRegex(phrase)}(?:\\s|$)`);
  return re.test(normalizedText);
}

export function detectCarrier(normalizedPhone: string): MobileCarrier {
  const p3 = normalizedPhone.slice(0, 3);
  if (/^03[2-9]$/.test(p3) || p3 === '086' || p3 === '096' || p3 === '097' || p3 === '098') {
    return 'Viettel';
  }
  if (/^08[1-5]$/.test(p3) || p3 === '088' || p3 === '091' || p3 === '094') {
    return 'Vinaphone';
  }
  if (p3 === '070' || /^07[6-9]$/.test(p3) || p3 === '089' || p3 === '090' || p3 === '093') {
    return 'Mobifone';
  }
  if (p3 === '052' || p3 === '056' || p3 === '058' || p3 === '092') {
    return 'Vietnamobile';
  }
  return 'Khác';
}

export function normalizeMobileCandidate(rawToken: string): string | null {
  let digits = rawToken.replace(/[\s.\-()]/g, '');
  if (digits.startsWith('+84')) {
    digits = '0' + digits.slice(3);
  } else if (digits.startsWith('84') && (digits.length === 11 || digits.length === 12)) {
    digits = '0' + digits.slice(2);
  }
  digits = digits.replace(/[^\d]/g, '');
  if (digits.startsWith('84') && digits.length === 11) {
    digits = '0' + digits.slice(2);
  }
  if (VN_MOBILE_REGEX.test(digits)) {
    return digits;
  }
  return null;
}

export interface PhoneExtractionResult {
  mobiles: string[];
  rawTokensCount: number;
  mstRejectedCount: number;
  landlineRejectedCount: number;
}

/**
 * Extract valid 10-digit Vietnamese mobile numbers from a raw phone string.
 * Strips MST / tax code labeled numbers and fax numbers before matching.
 */
export function extractValidMobiles(
  rawPhone: string | null | undefined,
  knownTaxCode?: string | null
): PhoneExtractionResult {
  const result: PhoneExtractionResult = {
    mobiles: [],
    rawTokensCount: 0,
    mstRejectedCount: 0,
    landlineRejectedCount: 0,
  };
  if (!rawPhone || !rawPhone.trim()) return result;

  let text = String(rawPhone);

  // Normalize known tax code digits for exact exclusion
  const normalizedTaxDigits = knownTaxCode ? knownTaxCode.replace(/\D/g, '') : '';

  // Remove numbers adjacent to MST / Mã số thuế / Tax labels
  const mstRegex =
    /(?:mst|m\.s\.t|ma\s*so\s*thue|mã\s*số\s*thuế|tax\s*(?:code|id)?|ms\s*dn|msdn)\s*[:\-.\s]*[\d.\-\s]{7,18}/gi;
  text = text.replace(mstRegex, (match) => {
    const nums = match.match(/\d[\d.\-\s]{6,}/g);
    if (nums) result.mstRejectedCount += nums.length;
    return ' ';
  });

  // Remove fax numbers
  const faxRegex = /fax\s*[:\-.\s]*[+]?[\d.\-\s()]{7,18}/gi;
  text = text.replace(faxRegex, (match) => {
    const nums = match.match(/\d[\d.\-\s()]{6,}/g);
    if (nums) result.landlineRejectedCount += nums.length;
    return ' ';
  });

  // Split by common separators for phone lists
  const chunks = text.split(/[/,;\n|]+|(?:\s+-\s+)|(?:\s+hoac\s+)|(?:\s+or\s+)/i);
  const foundSet = new Set<string>();

  for (const chunk of chunks) {
    const trimmed = chunk.trim();
    if (!trimmed) continue;

    // Extract candidate phone patterns (+84..., 84..., 0...)
    const matches = trimmed.match(/(?:\+?84[\s.\-()]*)?\d[\d\s.\-()]{6,15}\d/g) || [];
    for (const m of matches) {
      const compactDigits = m.replace(/\D/g, '');
      if (compactDigits.length < 7) continue;
      result.rawTokensCount += 1;

      // Reject exact tax code match
      if (normalizedTaxDigits && normalizedTaxDigits.length >= 10) {
        if (
          compactDigits === normalizedTaxDigits ||
          compactDigits.startsWith(normalizedTaxDigits)
        ) {
          result.mstRejectedCount += 1;
          continue;
        }
      }

      // Reject 10-13 digit strings that look like MST branch (03xxxxxxxx-001)
      if (/^\d{10}-\d{3}$/.test(m.trim())) {
        result.mstRejectedCount += 1;
        continue;
      }

      // Explicitly reject toll-free 1800 / 1900 and landline 02xx
      const testDigits = compactDigits.startsWith('84') && compactDigits.length >= 11
        ? '0' + compactDigits.slice(2)
        : compactDigits;
      if (/^(1800|1900|02\d)/.test(testDigits)) {
        result.landlineRejectedCount += 1;
        continue;
      }

      const validMobile = normalizeMobileCandidate(m);
      if (validMobile) {
        if (!foundSet.has(validMobile)) {
          foundSet.add(validMobile);
        }
      } else if (testDigits.length >= 8 && testDigits.length <= 12) {
        result.landlineRejectedCount += 1;
      }
    }
  }

  result.mobiles = Array.from(foundSet);
  return result;
}

/**
 * Extract valid Vietnamese mobile numbers from raw HTML (for Tab 1 crawler enrichment):
 * looks at href="tel:..." and zalo.me/0... links.
 */
export function extractMobilesFromHtmlLinks(html: string): string[] {
  if (!html) return [];
  const found = new Set<string>();

  const telRegex = /href\s*=\s*["']tel:([^"']+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = telRegex.exec(html)) !== null) {
    const val = normalizeMobileCandidate(m[1] || '');
    if (val) found.add(val);
  }

  const zaloRegex = /zalo\.me\/(\+?84\d{9}|0\d{9})/gi;
  while ((m = zaloRegex.exec(html)) !== null) {
    const val = normalizeMobileCandidate(m[1] || '');
    if (val) found.add(val);
  }

  return Array.from(found);
}

export interface AddressClassification {
  matchesProvince: boolean;
  hasOtherProvince: boolean;
  matchesDucHoa: boolean;
  newCommune: string;
  kcn: string | null;
  baseTier: MobileConfidenceTier | 'OUTSIDE';
  tierReason: string;
}

/**
 * Dual-boundary address classifier (pre & post 01/07/2025 Long An / Tây Ninh merger).
 * Strictly evaluates ONLY the `address` field — never `companyName` or `email`.
 */
export function classifyDucHoaAddress(address: string | null | undefined): AddressClassification {
  const norm = normalizeVN(address);
  if (!norm) {
    return {
      matchesProvince: false,
      hasOtherProvince: false,
      matchesDucHoa: false,
      newCommune: 'Chưa xác định',
      kcn: null,
      baseTier: 'OUTSIDE',
      tierReason: 'Thiếu địa chỉ',
    };
  }

  const hasLongAn = hasPhrase(norm, 'long an');
  const hasTayNinh = hasPhrase(norm, 'tay ninh');
  const matchesProvince = hasLongAn || hasTayNinh;

  const hasOtherProvince = OTHER_PROVINCE_PATTERNS.some((re) => re.test(norm));
  const hasOutsideDistrict = OUTSIDE_DUC_HOA_DISTRICT_PATTERNS.some((re) => re.test(norm));
  const hasContextWord = hasPhrase(norm, 'duc hoa') || hasLongAn || hasTayNinh;

  let matchesDucHoa = false;
  let matchedKcn: string | null = null;
  let kcnDefaultCommune = '';
  let matchedNewCommune = '';

  // Group C: KCN / CCN specific to Đức Hòa
  for (const def of KCN_DEFINITIONS) {
    if (
      hasPhrase(norm, `khu cong nghiep ${def.key}`) ||
      hasPhrase(norm, `cum cong nghiep ${def.key}`)
    ) {
      matchesDucHoa = true;
      matchedKcn = def.label;
      kcnDefaultCommune = def.commune;
      break;
    }
  }

  // Group B (check specific full names FIRST so "xa duc hoa dong" does not get swallowed by "xa duc hoa")
  if (hasPhrase(norm, 'huu thanh') || hasPhrase(norm, 'duc hoa ha')) {
    matchesDucHoa = true;
    matchedNewCommune = 'Xã Đức Hòa';
  } else if (hasPhrase(norm, 'duc hoa dong') || hasPhrase(norm, 'my hanh nam')) {
    matchesDucHoa = true;
    matchedNewCommune = 'Xã Mỹ Hạnh';
  } else if (hasPhrase(norm, 'duc lap ha') || hasPhrase(norm, 'my hanh bac')) {
    matchesDucHoa = true;
    matchedNewCommune = 'Xã Đức Lập';
  } else if (hasPhrase(norm, 'duc hoa thuong')) {
    matchesDucHoa = true;
    // Split across Xã Mỹ Hạnh / Xã Đức Lập after 2025 merger
    matchedNewCommune = 'Xã Mỹ Hạnh';
  } else if (hasPhrase(norm, 'hau nghia') || hasPhrase(norm, 'duc lap thuong')) {
    matchesDucHoa = true;
    matchedNewCommune = 'Xã Hậu Nghĩa';
  } else if (
    hasPhrase(norm, 'hoa khanh tay') ||
    hasPhrase(norm, 'hoa khanh nam') ||
    hasPhrase(norm, 'hoa khanh dong')
  ) {
    matchesDucHoa = true;
    matchedNewCommune = 'Xã Hòa Khánh';
  } else if (
    hasPhrase(norm, 'loc giang') ||
    hasPhrase(norm, 'an ninh dong') ||
    hasPhrase(norm, 'an ninh tay')
  ) {
    matchesDucHoa = true;
    matchedNewCommune = 'Xã An Ninh';
  }

  // Group A: 7 new communes (from 01/07/2025) + bare "my hanh" / "duc lap" when in province context
  if (!matchedNewCommune) {
    if (hasPhrase(norm, 'xa my hanh') || (hasContextWord && hasPhrase(norm, 'my hanh'))) {
      matchesDucHoa = true;
      matchedNewCommune = 'Xã Mỹ Hạnh';
    } else if (hasPhrase(norm, 'xa duc lap') || (hasContextWord && hasPhrase(norm, 'duc lap'))) {
      matchesDucHoa = true;
      matchedNewCommune = 'Xã Đức Lập';
    } else if (hasPhrase(norm, 'xa hau nghia') || hasPhrase(norm, 'thi tran hau nghia')) {
      matchesDucHoa = true;
      matchedNewCommune = 'Xã Hậu Nghĩa';
    } else if (hasPhrase(norm, 'xa hoa khanh')) {
      matchesDucHoa = true;
      matchedNewCommune = 'Xã Hòa Khánh';
    } else if (hasPhrase(norm, 'xa hiep hoa') || hasPhrase(norm, 'thi tran hiep hoa')) {
      if (hasContextWord) {
        matchesDucHoa = true;
        matchedNewCommune = 'Xã Hiệp Hòa';
      }
    } else if (hasPhrase(norm, 'xa an ninh')) {
      if (hasContextWord) {
        matchesDucHoa = true;
        matchedNewCommune = 'Xã An Ninh';
      }
    } else if (hasPhrase(norm, 'xa duc hoa') || hasPhrase(norm, 'thi tran duc hoa')) {
      matchesDucHoa = true;
      matchedNewCommune = 'Xã Đức Hòa';
    }
  }

  // Ambiguous commune names strictly require duc hoa / long an / tay ninh in same address
  // (checked BEFORE generic "duc hoa" fallback so "X. Tân Phú, H. Đức Hòa" maps to Xã Hiệp Hòa)
  if (!matchedNewCommune && hasContextWord) {
    for (const amb of AMBIGUOUS_COMMUNES) {
      if (hasPhrase(norm, amb)) {
        matchesDucHoa = true;
        if (amb === 'tan phu' || amb === 'hiep hoa') matchedNewCommune = 'Xã Hiệp Hòa';
        else if (amb === 'an ninh') matchedNewCommune = 'Xã An Ninh';
        else if (amb === 'hoa khanh') matchedNewCommune = 'Xã Hòa Khánh';
        else if (amb === 'tan my') matchedNewCommune = 'Xã Hậu Nghĩa';
        break;
      }
    }
  }

  // Generic Đức Hòa district / KCN default fallback
  if (!matchedNewCommune && kcnDefaultCommune) {
    matchedNewCommune = kcnDefaultCommune;
  } else if (!matchedNewCommune && hasPhrase(norm, 'duc hoa')) {
    matchesDucHoa = true;
    matchedNewCommune = 'Xã Đức Hòa';
  } else if (!matchesDucHoa && hasPhrase(norm, 'duc hoa')) {
    matchesDucHoa = true;
  }

  // Fallback check: KCN name already flagged matchesDucHoa above
  if (matchesDucHoa && !matchedNewCommune) {
    matchedNewCommune = 'Xã Đức Hòa';
  }

  // Determine confidence tier (before agency suspect check)
  // Block neighboring non-Đức Hòa districts even if query/KCN text appeared
  if (matchesProvince && !hasOtherProvince && hasOutsideDistrict && !matchesDucHoa) {
    return {
      matchesProvince,
      hasOtherProvince,
      matchesDucHoa: false,
      newCommune: 'Ngoài Đức Hòa',
      kcn: null,
      baseTier: 'TIER_2',
      tierReason: hasLongAn ? 'Long An cũ (ngoài Đức Hòa)' : 'Tây Ninh (ngoài Đức Hòa)',
    };
  }
  if (matchesProvince && !hasOtherProvince && matchesDucHoa && hasOutsideDistrict) {
    return {
      matchesProvince,
      hasOtherProvince,
      matchesDucHoa: false,
      newCommune: 'Ngoài Đức Hòa',
      kcn: null,
      baseTier: 'TIER_2',
      tierReason: 'Địa chỉ chứa huyện/TX khác ngoài Đức Hòa',
    };
  }

  if (matchesProvince && !hasOtherProvince && matchesDucHoa) {
    return {
      matchesProvince,
      hasOtherProvince,
      matchesDucHoa,
      newCommune: matchedNewCommune || 'Xã Đức Hòa',
      kcn: matchedKcn,
      baseTier: 'TIER_1',
      tierReason: 'Chuẩn Đức Hòa (Đủ tỉnh + Khớp địa giới)',
    };
  }

  if (matchesProvince && !hasOtherProvince && !matchesDucHoa) {
    return {
      matchesProvince,
      hasOtherProvince,
      matchesDucHoa,
      newCommune: 'Ngoài Đức Hòa',
      kcn: null,
      baseTier: 'TIER_2',
      tierReason: hasLongAn ? 'Long An cũ (Tây Ninh mở rộng)' : 'Tây Ninh',
    };
  }

  if (matchesDucHoa && (!matchesProvince || hasOtherProvince)) {
    return {
      matchesProvince,
      hasOtherProvince,
      matchesDucHoa,
      newCommune: matchedNewCommune || 'Cần duyệt',
      kcn: matchedKcn,
      baseTier: 'TIER_3',
      tierReason: hasOtherProvince
        ? 'Có Đức Hòa kèm tỉnh/thành khác'
        : 'Có Đức Hòa/KCN nhưng thiếu tên tỉnh',
    };
  }

  return {
    matchesProvince,
    hasOtherProvince,
    matchesDucHoa,
    newCommune: 'Ngoài phạm vi',
    kcn: null,
    baseTier: 'OUTSIDE',
    tierReason: 'Ngoài vùng Long An / Tây Ninh',
  };
}

interface PhoneGroupAccumulator {
  phone: string;
  carrier: MobileCarrier;
  companyKeys: Set<string>;
  sources: Set<string>;
  linkedEmails: Set<string>;
  // Best representative record (prefer TIER_1 > TIER_2 > TIER_3 > OUTSIDE)
  bestRank: number;
  bestCompanyName: string;
  bestAddress: string;
  bestNewCommune: string;
  bestKcn: string | null;
  bestBaseTier: MobileConfidenceTier | 'OUTSIDE';
  bestTierReason: string;
  occurrenceCount: number;
  aiVerified: boolean;
  aiInDucHoa: boolean | null;
  aiNewCommune: string | null;
  aiReason: string | null;
}

const TIER_RANK: Record<MobileConfidenceTier | 'OUTSIDE', number> = {
  TIER_1: 4,
  TIER_2: 3,
  TIER_3: 2,
  OUTSIDE: 1,
};

interface CachedMobileDataset {
  builtAtMs: number;
  summary: MobileFilterSummary;
  leads: MobileLeadItem[];
}

let cachedDataset: CachedMobileDataset | null = null;
const CACHE_TTL_MS = 60_000;

function normalizeCompanyKey(name: string): string {
  return normalizeVN(name)
    .replace(/\b(cong ty|tnhh|co phan|cp|mtv|thuong mai|dich vu|tm|dv|sx|san xuat|xnk|xuat nhap khau)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function invalidateMobileFilterCache(): void {
  cachedDataset = null;
}

async function buildMobileDataset(): Promise<CachedMobileDataset> {
  const [sites, gmails, harvestedRows] = await Promise.all([
    prisma.businessSite.findMany({
      select: {
        id: true,
        companyName: true,
        address: true,
        phone: true,
        sourceDirectory: true,
      },
    }),
    prisma.businessGmail.findMany({
      select: {
        businessId: true,
        email: true,
        companyName: true,
        address: true,
        phone: true,
        foundOrigin: true,
      },
    }),
    (async () => {
      try {
        await ensureMobileHarvestTable();
        return (await prisma.$queryRawUnsafe(
          `SELECT "phone", "carrier", "companyName", "address", "newCommune", "kcn", "confidenceTier", "tierReason", "linkedEmails", "sources", "companyNamesJson", "companyCount", "isAgencySuspect", "aiVerified", "aiInDucHoa", "aiNewCommune", "aiReason" FROM "MobileHarvestLead"`
        )) as Array<{
          phone: string;
          carrier: string;
          companyName: string;
          address: string | null;
          newCommune: string;
          kcn: string | null;
          confidenceTier: string;
          tierReason: string | null;
          linkedEmails: string | null;
          sources: string;
          companyNamesJson: string | null;
          companyCount: number;
          isAgencySuspect: number | boolean;
          aiVerified: number | boolean;
          aiInDucHoa: number | boolean | null;
          aiNewCommune: string | null;
          aiReason: string | null;
        }>;
      } catch {
        return [];
      }
    })(),
  ]);

  // Index emails (and any extra phone/address) by businessId
  const emailsByBiz = new Map<string, string[]>();
  const extraPhoneByBiz = new Map<string, string[]>();
  const extraAddressByBiz = new Map<string, string>();

  for (const g of gmails) {
    let list = emailsByBiz.get(g.businessId);
    if (!list) {
      list = [];
      emailsByBiz.set(g.businessId, list);
    }
    if (list.length < 5 && !list.includes(g.email)) {
      list.push(g.email);
    }

    if (g.phone && g.phone.trim()) {
      let plist = extraPhoneByBiz.get(g.businessId);
      if (!plist) {
        plist = [];
        extraPhoneByBiz.set(g.businessId, plist);
      }
      if (!plist.includes(g.phone)) plist.push(g.phone);
    }

    if (g.address && g.address.trim() && !extraAddressByBiz.has(g.businessId)) {
      extraAddressByBiz.set(g.businessId, g.address);
    }
  }

  const groups = new Map<string, PhoneGroupAccumulator>();
  let totalRawPhoneTokens = 0;
  let excludedMstCount = 0;
  let excludedLandlineCount = 0;

  for (const site of sites) {
    const rawPhones: string[] = [];
    if (site.phone && site.phone.trim()) rawPhones.push(site.phone);
    const extras = extraPhoneByBiz.get(site.id);
    if (extras) {
      for (const ep of extras) rawPhones.push(ep);
    }
    if (rawPhones.length === 0) continue;

    const effectiveAddress =
      (site.address && site.address.trim()) || extraAddressByBiz.get(site.id) || '';
    const cls = classifyDucHoaAddress(effectiveAddress);
    const companyKey = normalizeCompanyKey(site.companyName) || site.id;
    const siteEmails = emailsByBiz.get(site.id) || [];

    const extractedForSite = new Set<string>();
    for (const rawP of rawPhones) {
      const ext = extractValidMobiles(rawP);
      totalRawPhoneTokens += ext.rawTokensCount;
      excludedMstCount += ext.mstRejectedCount;
      excludedLandlineCount += ext.landlineRejectedCount;
      for (const m of ext.mobiles) extractedForSite.add(m);
    }

    for (const phone of extractedForSite) {
      let acc = groups.get(phone);
      if (!acc) {
        acc = {
          phone,
          carrier: detectCarrier(phone),
          companyKeys: new Set(),
          sources: new Set(),
          linkedEmails: new Set(),
          bestRank: 0,
          bestCompanyName: site.companyName,
          bestAddress: effectiveAddress,
          bestNewCommune: cls.newCommune,
          bestKcn: cls.kcn,
          bestBaseTier: cls.baseTier,
          bestTierReason: cls.tierReason,
          occurrenceCount: 0,
          aiVerified: false,
          aiInDucHoa: null,
          aiNewCommune: null,
          aiReason: null,
        };
        groups.set(phone, acc);
      }

      acc.occurrenceCount += 1;
      acc.companyKeys.add(companyKey);
      if (site.sourceDirectory) acc.sources.add(site.sourceDirectory);
      for (const e of siteEmails) {
        if (acc.linkedEmails.size < 5) acc.linkedEmails.add(e);
      }

      const rank = TIER_RANK[cls.baseTier];
      if (
        rank > acc.bestRank ||
        (rank === acc.bestRank && !acc.bestAddress && effectiveAddress)
      ) {
        acc.bestRank = rank;
        acc.bestCompanyName = site.companyName;
        acc.bestAddress = effectiveAddress;
        acc.bestNewCommune = cls.newCommune;
        acc.bestKcn = cls.kcn;
        acc.bestBaseTier = cls.baseTier;
        acc.bestTierReason = cls.tierReason;
      }
    }
  }

  // Merge leads harvested via Tab 6 (4-source harvester: Warehouse/Web, Google Maps, Public MST, HR KCN)
  for (const h of harvestedRows) {
    const hTier =
      h.confidenceTier === 'TIER_1' || h.confidenceTier === 'TIER_2' || h.confidenceTier === 'TIER_3'
        ? h.confidenceTier
        : 'TIER_3';
    const hRank = TIER_RANK[hTier];
    const hSources = (h.sources || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const hEmails = (h.linkedEmails || '')
      .split(';')
      .map((e) => e.trim())
      .filter(Boolean);
    let hCompanyKeys: string[] = [];
    if (h.companyNamesJson) {
      try {
        const parsed = JSON.parse(h.companyNamesJson) as unknown;
        if (Array.isArray(parsed)) {
          hCompanyKeys = parsed.filter((x): x is string => typeof x === 'string' && x.length > 0);
        }
      } catch {
        // ignore malformed json
      }
    }
    if (hCompanyKeys.length === 0) {
      hCompanyKeys = [normalizeCompanyKey(h.companyName) || h.phone];
    }

    let acc = groups.get(h.phone);
    if (!acc) {
      acc = {
        phone: h.phone,
        carrier: detectCarrier(h.phone),
        companyKeys: new Set(),
        sources: new Set(),
        linkedEmails: new Set(),
        bestRank: hRank,
        bestCompanyName: h.companyName,
        bestAddress: h.address || '',
        bestNewCommune: h.newCommune,
        bestKcn: h.kcn,
        bestBaseTier: hTier,
        bestTierReason: h.tierReason || 'Từ Tab 6 Cào SĐT Đức Hòa',
        occurrenceCount: 1,
        aiVerified: Boolean(h.aiVerified),
        aiInDucHoa:
          h.aiInDucHoa === null || h.aiInDucHoa === undefined
            ? null
            : Boolean(h.aiInDucHoa),
        aiNewCommune: h.aiNewCommune || null,
        aiReason: h.aiReason || null,
      };
      groups.set(h.phone, acc);
    } else {
      if (hRank > acc.bestRank) {
        acc.bestRank = hRank;
        acc.bestCompanyName = h.companyName;
        acc.bestAddress = h.address || acc.bestAddress;
        acc.bestNewCommune = h.newCommune;
        acc.bestKcn = h.kcn || acc.bestKcn;
        acc.bestBaseTier = hTier;
        acc.bestTierReason = h.tierReason || acc.bestTierReason;
      }
      if (h.aiVerified) {
        acc.aiVerified = true;
        acc.aiInDucHoa =
          h.aiInDucHoa === null || h.aiInDucHoa === undefined
            ? null
            : Boolean(h.aiInDucHoa);
        acc.aiNewCommune = h.aiNewCommune || acc.aiNewCommune;
        acc.aiReason = h.aiReason || acc.aiReason;
      }
    }

    for (const k of hCompanyKeys) acc.companyKeys.add(k);
    for (const s of hSources) acc.sources.add(s);
    for (const e of hEmails) {
      if (acc.linkedEmails.size < 5) acc.linkedEmails.add(e);
    }
  }

  const leads: MobileLeadItem[] = [];
  let tier1Count = 0;
  let tier2Count = 0;
  let tier3Count = 0;
  let agencySuspectCount = 0;
  let aiVerifiedDucHoaCount = 0;
  let aiExcludedCount = 0;
  let aiUnverifiedCount = 0;
  let excludedAgencyCount = 0;
  let excludedDuplicateCount = 0;

  const communeMap = new Map<string, number>();
  const carrierMap = new Map<MobileCarrier, number>();

  for (const acc of groups.values()) {
    const companyCount = acc.companyKeys.size;
    const isAgencySuspect = companyCount >= 3;
    if (acc.occurrenceCount > 1) {
      excludedDuplicateCount += acc.occurrenceCount - 1;
    }

    if (acc.bestBaseTier === 'OUTSIDE') {
      if (isAgencySuspect) agencySuspectCount += 1;
      continue;
    }

    // Apply Gemini AI verification override (never hard-delete)
    let effectiveTier: MobileConfidenceTier = acc.bestBaseTier;
    let effectiveCommune = acc.aiNewCommune || acc.bestNewCommune;
    let effectiveReason = acc.bestTierReason;
    let aiExcluded = false;

    if (acc.aiVerified) {
      if (acc.aiInDucHoa === false) {
        aiExcluded = true;
        aiExcludedCount += 1;
        // Demote from Tier 1 to Tier 2 if Tây Ninh/Long An outside Đức Hòa
        const addrNorm = normalizeVN(acc.bestAddress);
        if (
          effectiveTier === 'TIER_1' &&
          (addrNorm.includes('tay ninh') || addrNorm.includes('long an'))
        ) {
          effectiveTier = 'TIER_2';
        }
        effectiveReason = acc.aiReason
          ? `AI loại: ${acc.aiReason}`
          : 'AI xác định ngoài Đức Hòa';
      } else if (acc.aiInDucHoa === true) {
        aiVerifiedDucHoaCount += 1;
        if (acc.aiNewCommune) effectiveCommune = acc.aiNewCommune;
        effectiveReason = acc.aiReason || 'AI đã xác nhận chuẩn Đức Hòa';
      }
    } else if (!isAgencySuspect) {
      aiUnverifiedCount += 1;
    }

    if (isAgencySuspect) {
      agencySuspectCount += 1;
      excludedAgencyCount += 1;
    } else if (effectiveTier === 'TIER_1' && !aiExcluded) {
      tier1Count += 1;
      communeMap.set(effectiveCommune, (communeMap.get(effectiveCommune) || 0) + 1);
      carrierMap.set(acc.carrier, (carrierMap.get(acc.carrier) || 0) + 1);
    } else if (effectiveTier === 'TIER_2' && !aiExcluded) {
      tier2Count += 1;
    } else if (effectiveTier === 'TIER_3' && !aiExcluded) {
      tier3Count += 1;
    }

    leads.push({
      phone: acc.phone,
      phoneE164: acc.phone.startsWith('0') ? `+84${acc.phone.slice(1)}` : acc.phone,
      carrier: acc.carrier,
      companyName: acc.bestCompanyName,
      newCommune: effectiveCommune,
      address: acc.bestAddress,
      kcn: acc.bestKcn,
      linkedEmails: Array.from(acc.linkedEmails),
      confidenceTier: effectiveTier,
      tierReason: isAgencySuspect
        ? `Nghi số cò/dịch vụ (${companyCount} công ty dùng chung)`
        : effectiveReason,
      sources: Array.from(acc.sources),
      companyCount,
      isAgencySuspect,
      aiVerified: acc.aiVerified,
      aiInDucHoa: acc.aiInDucHoa,
      aiNewCommune: acc.aiNewCommune,
      aiReason: acc.aiReason,
      aiExcluded,
    });
  }

  // Sort TIER_1 first, then TIER_2, then TIER_3, then companyName
  leads.sort((a, b) => {
    const ra = TIER_RANK[a.confidenceTier];
    const rb = TIER_RANK[b.confidenceTier];
    if (ra !== rb) return rb - ra;
    if (a.isAgencySuspect !== b.isAgencySuspect) return a.isAgencySuspect ? 1 : -1;
    return a.companyName.localeCompare(b.companyName, 'vi');
  });

  const summary: MobileFilterSummary = {
    totalAllMobile: groups.size,
    tier1Count,
    tier2Count,
    tier3Count,
    agencySuspectCount,
    aiVerifiedDucHoaCount,
    aiExcludedCount,
    aiUnverifiedCount,
    excludedDuplicateCount,
    excludedMstCount,
    excludedLandlineCount,
    excludedAgencyCount,
    excludedTotalCount:
      excludedDuplicateCount + excludedMstCount + excludedAgencyCount,
    totalCompaniesScanned: sites.length,
    totalRawPhoneTokens,
    communeBreakdown: Array.from(communeMap.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count),
    carrierBreakdown: CARRIER_LIST.map((name) => ({
      name,
      count: carrierMap.get(name) || 0,
    })).filter((c) => c.count > 0),
    computedAt: new Date().toISOString(),
  };

  return { builtAtMs: Date.now(), summary, leads };
}

async function getDataset(forceRefresh = false): Promise<CachedMobileDataset> {
  if (!forceRefresh && cachedDataset && Date.now() - cachedDataset.builtAtMs < CACHE_TTL_MS) {
    return cachedDataset;
  }
  cachedDataset = await buildMobileDataset();
  return cachedDataset;
}

export interface MobileFilterQuery {
  tier?: 'ALL' | MobileConfidenceTier;
  aiFilter?: MobileAiFilterMode;
  newCommune?: string;
  carrier?: string;
  q?: string;
  hideAgency?: boolean;
  page?: number;
  pageSize?: number;
  refresh?: boolean;
}

function applyFilters(leads: MobileLeadItem[], query: MobileFilterQuery): MobileLeadItem[] {
  const tier = query.tier || 'TIER_1';
  const aiFilter = query.aiFilter || 'ALL';
  const hideAgency = query.hideAgency !== false;
  const commune = query.newCommune && query.newCommune !== 'ALL' ? query.newCommune : '';
  const carrier = query.carrier && query.carrier !== 'ALL' ? query.carrier : '';
  const qNorm = normalizeVN(query.q || '');

  return leads.filter((item) => {
    if (hideAgency && item.isAgencySuspect) return false;
    if (aiFilter === 'AI_EXCLUDED') {
      if (!item.aiExcluded) return false;
    } else if (aiFilter === 'AI_CONFIRMED') {
      if (!item.aiVerified || item.aiInDucHoa !== true) return false;
    } else if (aiFilter === 'UNVERIFIED') {
      if (item.aiVerified) return false;
    } else {
      // Default ALL view hides AI-excluded numbers from Tier 1/2/3 clean lists unless viewing AI_EXCLUDED
      if (item.aiExcluded && tier === 'TIER_1') return false;
    }
    if (aiFilter !== 'AI_EXCLUDED' && tier !== 'ALL' && item.confidenceTier !== tier) {
      return false;
    }
    if (commune && item.newCommune !== commune) return false;
    if (carrier && item.carrier !== carrier) return false;
    if (qNorm) {
      const hay = normalizeVN(
        `${item.phone} ${item.companyName} ${item.address} ${item.kcn || ''} ${item.newCommune} ${item.linkedEmails.join(' ')}`
      );
      if (!hay.includes(qNorm)) return false;
    }
    return true;
  });
}

export async function queryMobileLeads(
  query: MobileFilterQuery
): Promise<MobileFilterResponse> {
  const dataset = await getDataset(Boolean(query.refresh));
  const filtered = applyFilters(dataset.leads, query);

  const pageSize = Math.min(200, Math.max(10, Number(query.pageSize) || 50));
  const totalFiltered = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));
  const page = Math.min(totalPages, Math.max(1, Number(query.page) || 1));
  const start = (page - 1) * pageSize;

  return {
    summary: dataset.summary,
    items: filtered.slice(start, start + pageSize),
    pagination: {
      page,
      pageSize,
      totalFiltered,
      totalPages,
    },
    filterOptions: {
      communes: [...NEW_COMMUNE_LIST],
      carriers: [...CARRIER_LIST],
    },
  };
}

export async function getAllFilteredMobileLeads(
  query: MobileFilterQuery
): Promise<{ summary: MobileFilterSummary; items: MobileLeadItem[] }> {
  const dataset = await getDataset(Boolean(query.refresh));
  return {
    summary: dataset.summary,
    items: applyFilters(dataset.leads, query),
  };
}
