import {
  ALL_ZONES,
  COMPANY_STOP_WORDS,
  DUC_HOA_ADDRESS_ANCHORS,
  FORBIDDEN_OUTSIDE_LOCATIONS,
  INVALID_STANDALONE_BRANDS,
  MAX_DUC_HOA_RADIUS_KM,
  NON_ENTERPRISE_KEYWORDS,
  P1_MANAGER_TITLES,
  SPAM_SERVICE_KEYWORDS,
  getZoneByCode,
  type IndustrialZone,
} from '@/config/duc-hoa-zones';

export type LeadSegment = 'P1_MANAGER' | 'P2_OFFICE';

export interface TitleClassification {
  excluded: boolean;
  excludeReason?: string;
  segment: LeadSegment | null;
}

export interface EnterpriseValidationResult {
  valid: boolean;
  status: 'VALID' | 'SPAM_OR_OUTSIDE' | 'NON_ENTERPRISE';
  rejectReason?: string;
  nearestZoneCode?: string;
  distanceKm?: number;
}

export interface ResolvedSearchBrand {
  usable: boolean;
  coreBrand: string;
  searchBrand: string;
  reason?: string;
}

export function removeVietnameseDiacritics(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

export function normalizeAsciiLower(input: string): string {
  return removeVietnameseDiacritics(input)
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function haversineDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const earthRadiusKm = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return earthRadiusKm * c;
}

export function findNearestDucHoaZone(
  lat: number,
  lng: number
): { zone: IndustrialZone; distanceKm: number } {
  let bestZone = ALL_ZONES[0];
  let bestDist = Number.POSITIVE_INFINITY;
  for (const zone of ALL_ZONES) {
    const dist = haversineDistanceKm(lat, lng, zone.lat, zone.lng);
    if (dist < bestDist) {
      bestDist = dist;
      bestZone = zone;
    }
  }
  return { zone: bestZone, distanceKm: bestDist };
}

const CJK_HANGUL_REGEX =
  /[\u3000-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]+/g;

const EMBEDDED_ADDRESS_REGEX =
  /\b(?:ấp|ap|lô|lo|đường\s*số|duong\s*so|kcn|khu\s*công\s*nghiệp|khu\s*cong\s*nghiep|đức\s*hòa\s*hạ|duc\s*hoa\s*ha|đức\s*hòa\s*thượng|duc\s*hoa\s*thuong|đức\s*hòa\s*đông|duc\s*hoa\s*dong|mỹ\s*hạnh\s*bắc|my\s*hanh\s*bac|mỹ\s*hạnh\s*nam|my\s*hanh\s*nam|hựu\s*thạnh|huu\s*thanh|đức\s*lập\s*hạ|duc\s*lap\s*ha|đức\s*lập\s*thượng|duc\s*lap\s*thuong)\b.*$/i;

const LEGAL_AND_TYPO_STOP_WORDS = Array.from(
  new Set([
    ...COMPANY_STOP_WORDS,
    'Công ty',
    'THNN',
    'TNHN',
    'CTY',
    'C.TY',
    'NM',
    'Xí nghiệp',
    'Cơ sở',
    'Liên doanh',
    'Đầu tư',
    'Phát triển',
    'Tập đoàn',
    'Group',
    'Co.,Ltd',
    'Corp',
    'Corporation',
    'Limited',
    'Ltd',
  ])
).sort((a, b) => b.length - a.length);

const LEADING_ACTIVITY_PREFIXES = [
  'SX - TM - DV',
  'SX-TM-DV',
  'SX TM DV',
  'Sản xuất Thương mại Dịch vụ',
  'Sản xuất - Thương mại - Dịch vụ',
  'Xuất nhập khẩu',
  'Thương mại',
  'Sản xuất',
  'Dịch vụ',
  'SX TM',
  'SX-TM',
  'TM DV',
  'TM-DV',
  'XNK',
  'SX',
  'TM',
  'DV',
].sort((a, b) => b.length - a.length);

const LEADING_CATEGORY_PREFIXES = [
  'Suất ăn công nghiệp',
  'Dược mỹ phẩm',
  'Thực phẩm',
  'Chế biến',
  'Xây dựng',
  'Nhựa',
].sort((a, b) => b.length - a.length);

const TRAILING_LOCATION_SUFFIXES = [
  'Việt Nam',
  'Viet Nam',
  'Long An',
  'Tây Ninh',
  'Tay Ninh',
  'Đức Hòa',
  'Duc Hoa',
  'VN',
];

const PRESERVED_UPPER_ACRONYMS = new Set([
  'ACE',
  'YSG',
  'TTB',
  'CNC',
  'PVC',
  'ABS',
  'PP',
  'PE',
  'HDPE',
  'FDI',
  'ISO',
  'VIP',
]);

const SOCIAL_AND_DIRECTORY_DOMAINS = [
  'facebook.com',
  'fb.com',
  'zalo.me',
  'youtube.com',
  'tiktok.com',
  'linkedin.com',
  'instagram.com',
  'masothue.com',
  'hosocongty.vn',
  'thongtindoanhnghiep.co',
  'tratencongty.com',
  'doanhnghiepmoi.vn',
  'ma-so-thue.com',
  'yellowpages.vnn.vn',
  'yellowpages.vn',
  'trangvangvietnam.com',
  'topcv.vn',
  'vietnamworks.com',
  'careerviet.vn',
  'careerlink.vn',
  'vieclam24h.vn',
  'timviec365.vn',
  'jobsgo.vn',
  '123job.vn',
  'google.com',
  'sites.google.com',
  'maps.google.com',
  'bit.ly',
];

function stripConnectors(input: string): string {
  return input
    .replace(/^(?:và|va|&|[-_,.;:|/]+)\s+/i, '')
    .replace(/\s+(?:và|va|&|[-_,.;:|/]+)$/i, '')
    .replace(/^[-_,.;:|/&\s]+|[-_,.;:|/&\s]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function formatSmartTitleCase(input: string): string {
  const lettersOnly = input.replace(/[^A-Za-zÀ-ỹ]/g, '');
  const isAllUpper =
    lettersOnly.length >= 2 && lettersOnly === lettersOnly.toUpperCase();

  if (!isAllUpper) {
    return input;
  }

  return input
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => {
      const upperToken = token.toUpperCase();
      if (PRESERVED_UPPER_ACRONYMS.has(upperToken)) {
        return upperToken;
      }
      if (/^[0-9]+$/.test(token)) return token;
      const lower = token.toLowerCase();
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(' ');
}

function stripTrailingLocationSuffixes(input: string): string {
  let current = input.trim();
  let changed = true;

  while (changed) {
    changed = false;
    const asciiCurrent = removeVietnameseDiacritics(current).toLowerCase();

    for (const suffix of TRAILING_LOCATION_SUFFIXES) {
      const suffixAscii = removeVietnameseDiacritics(suffix).toLowerCase();
      const pattern = new RegExp(`(?:^|\\s)${escapeRegExp(suffixAscii)}$`, 'i');
      if (pattern.test(asciiCurrent)) {
        const words = current.split(/\s+/).filter(Boolean);
        const suffixWordCount = suffix.split(/\s+/).filter(Boolean).length;
        if (words.length - suffixWordCount >= 2) {
          current = words.slice(0, words.length - suffixWordCount).join(' ').trim();
          changed = true;
          break;
        }
      }
    }
  }

  return current;
}

function stripLeadingPhraseList(input: string, phrases: string[], minRemainingWords: number): string {
  let current = input.trim();
  let stripped = true;

  while (stripped) {
    stripped = false;
    const currentAscii = removeVietnameseDiacritics(current).toLowerCase();

    for (const phrase of phrases) {
      const phraseAscii = removeVietnameseDiacritics(phrase).toLowerCase();
      const phraseTokensNorm = phraseAscii.replace(/[-/&,]+/g, ' ').replace(/\s+/g, ' ').trim();
      const re = new RegExp(`^${escapeRegExp(phraseAscii)}(?:\\s*[-/&,]\\s*|\\s+)(.+)$`, 'i');
      const altRe = new RegExp(
        `^${escapeRegExp(phraseTokensNorm)}(?:\\s*[-/&,]\\s*|\\s+)(.+)$`,
        'i'
      );

      const normalizedStart = currentAscii.replace(/[-/&,]+/g, ' ').replace(/\s+/g, ' ').trim();
      if (re.test(currentAscii) || altRe.test(normalizedStart)) {
        const tokens = current.split(/\s+/).filter(Boolean);
        let sliceCount = 0;
        for (let k = 1; k <= tokens.length; k += 1) {
          const candidate = removeVietnameseDiacritics(
            tokens.slice(0, k).join(' ').replace(/[-/&,]+/g, ' ')
          )
            .toLowerCase()
            .replace(/\s+/g, ' ')
            .trim();
          if (candidate === phraseTokensNorm) {
            sliceCount = k;
            break;
          }
        }
        if (sliceCount > 0) {
          const rest = stripConnectors(tokens.slice(sliceCount).join(' '));
          const restWords = rest.split(/\s+/).filter(Boolean);
          if (restWords.length >= minRemainingWords) {
            current = rest;
            stripped = true;
            break;
          }
        }
      }
    }
  }

  return current;
}

function cleanRawBaseName(rawName: string): string {
  let cleaned = rawName.replace(CJK_HANGUL_REGEX, ' ').trim();
  if (!cleaned) return rawName.trim();

  // Remove embedded address suffixes if something valid exists before them
  const addrMatch = cleaned.match(EMBEDDED_ADDRESS_REGEX);
  if (addrMatch && addrMatch.index && addrMatch.index >= 4) {
    const prefix = cleaned.slice(0, addrMatch.index).trim();
    if (prefix.split(/\s+/).filter(Boolean).length >= 2) {
      cleaned = prefix;
    }
  }

  for (const stopWord of LEGAL_AND_TYPO_STOP_WORDS) {
    const escaped = escapeRegExp(stopWord);
    const pattern = new RegExp(`(^|[\\s,.;:/\\-()])${escaped}(?=$|[\\s,.;:/\\-()])`, 'gi');
    cleaned = cleaned.replace(pattern, ' ');
  }

  cleaned = cleaned
    .replace(/[()[\]{}]/g, ' ')
    .replace(/[-_,.;:|/]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return stripConnectors(cleaned);
}

function containsWholeKeyword(haystack: string, keyword: string): boolean {
  const escaped = escapeRegExp(keyword.trim());
  if (!escaped) return false;
  const re = new RegExp(`(?:^|[^a-z0-9])${escaped}(?=$|[^a-z0-9])`, 'i');
  return re.test(haystack);
}

/**
 * Validates whether a Google Maps / DB record is a legitimate enterprise inside Duc Hoa
 * using strict outside-location blocking, spam/landmark rejection, Haversine GPS radius,
 * and Duc Hoa address anchors (accepting both Long An and Tay Ninh administrative names).
 */
export function isValidDucHoaEnterprise(
  rawName: string,
  address?: string | null,
  coords?: { lat?: number | null; lng?: number | null }
): EnterpriseValidationResult {
  const nameNorm = normalizeAsciiLower(rawName);
  const addrNorm = normalizeAsciiLower(address || '');
  const combinedNorm = `${nameNorm} ${addrNorm}`.trim();

  for (const spamKw of SPAM_SERVICE_KEYWORDS) {
    if (combinedNorm.includes(spamKw)) {
      return {
        valid: false,
        status: 'SPAM_OR_OUTSIDE',
        rejectReason: `Dịch vụ rác/không phải doanh nghiệp KCN (${spamKw})`,
      };
    }
  }

  const districtMatch = combinedNorm.match(/(?:^|[^a-z0-9])(quan\s+(?:1[0-2]|[1-9]))(?=$|[^a-z0-9])/i);
  if (districtMatch) {
    return {
      valid: false,
      status: 'SPAM_OR_OUTSIDE',
      rejectReason: `Địa điểm nằm ngoài khu vực Đức Hòa (${districtMatch[1]})`,
    };
  }

  for (const outsideKw of FORBIDDEN_OUTSIDE_LOCATIONS) {
    if (outsideKw === 'tai quan ') {
      if (combinedNorm.includes(outsideKw)) {
        return {
          valid: false,
          status: 'SPAM_OR_OUTSIDE',
          rejectReason: `Địa điểm nằm ngoài Đức Hòa (${outsideKw.trim()})`,
        };
      }
      continue;
    }
    if (containsWholeKeyword(combinedNorm, outsideKw) || combinedNorm.includes(outsideKw)) {
      return {
        valid: false,
        status: 'SPAM_OR_OUTSIDE',
        rejectReason: `Địa điểm nằm ngoài khu vực Đức Hòa (${outsideKw})`,
      };
    }
  }

  for (const nonEntKw of NON_ENTERPRISE_KEYWORDS) {
    if (combinedNorm.includes(nonEntKw)) {
      return {
        valid: false,
        status: 'NON_ENTERPRISE',
        rejectReason: `Hạ tầng/địa điểm không phải doanh nghiệp (${nonEntKw.trim()})`,
      };
    }
  }

  let strippedLandmark = nameNorm
    .replace(/\b(khu cong nghiep|industrial park|cong vien cong nghiep|kcn|cong ty|ip)\b/gi, ' ')
    .trim();
  for (const z of ALL_ZONES) {
    const terms = [
      normalizeAsciiLower(z.name),
      normalizeAsciiLower(z.asciiName),
      ...z.aliases.map((a) => normalizeAsciiLower(a)),
    ];
    for (const t of terms) {
      if (!t) continue;
      strippedLandmark = strippedLandmark.replace(new RegExp(escapeRegExp(t), 'gi'), ' ');
      const noPrefix = t.replace(/^kcn\s+/i, '').trim();
      if (noPrefix.length >= 4) {
        strippedLandmark = strippedLandmark.replace(new RegExp(escapeRegExp(noPrefix), 'gi'), ' ');
      }
    }
  }
  strippedLandmark = strippedLandmark.replace(/[^a-z0-9]+/g, ' ').trim();
  if (!strippedLandmark) {
    return {
      valid: false,
      status: 'NON_ENTERPRISE',
      rejectReason: 'Địa danh/hạ tầng KCN không phải doanh nghiệp sản xuất',
    };
  }

  let nearestZoneCode: string | undefined;
  let distanceKm: number | undefined;
  if (
    coords?.lat != null &&
    coords?.lng != null &&
    Number.isFinite(coords.lat) &&
    Number.isFinite(coords.lng)
  ) {
    const nearest = findNearestDucHoaZone(coords.lat, coords.lng);
    nearestZoneCode = nearest.zone.code;
    distanceKm = Number(nearest.distanceKm.toFixed(2));
    if (nearest.distanceKm > MAX_DUC_HOA_RADIUS_KM) {
      return {
        valid: false,
        status: 'SPAM_OR_OUTSIDE',
        rejectReason: `Tọa độ GPS cách ${nearest.zone.name} ${distanceKm} km (vượt giới hạn ${MAX_DUC_HOA_RADIUS_KM} km)`,
        nearestZoneCode,
        distanceKm,
      };
    }
  }

  const anchorTarget = addrNorm || nameNorm;
  const hasAnchor = DUC_HOA_ADDRESS_ANCHORS.some((anchor) => anchorTarget.includes(anchor));
  if (!hasAnchor) {
    if (!addrNorm && distanceKm !== undefined && distanceKm <= MAX_DUC_HOA_RADIUS_KM) {
      return {
        valid: true,
        status: 'VALID',
        nearestZoneCode,
        distanceKm,
      };
    }
    return {
      valid: false,
      status: 'SPAM_OR_OUTSIDE',
      rejectReason: 'Địa chỉ không có từ khóa địa bàn Đức Hòa',
      nearestZoneCode,
      distanceKm,
    };
  }

  return {
    valid: true,
    status: 'VALID',
    nearestZoneCode,
    distanceKm,
  };
}

export function classifyEnterpriseRecord(
  rawName: string,
  address?: string | null
): { status: 'VALID' | 'SPAM_OR_OUTSIDE' | 'NON_ENTERPRISE'; rejectReason?: string } {
  const res = isValidDucHoaEnterprise(rawName, address);
  return {
    status: res.status,
    rejectReason: res.rejectReason,
  };
}

export function normalizeCompanyName(rawName: string): string {
  const base = cleanRawBaseName(rawName);
  const withoutActivity = stripLeadingPhraseList(base, LEADING_ACTIVITY_PREFIXES, 2);
  const withoutTrailingLoc = stripTrailingLocationSuffixes(withoutActivity);
  const finalClean = stripConnectors(withoutTrailingLoc);
  const formatted = formatSmartTitleCase(finalClean);
  return formatted.length >= 2 ? formatted : rawName.trim();
}

export function extractCoreBrand(rawName: string): string {
  const base = cleanRawBaseName(rawName);
  const withoutActivity = stripLeadingPhraseList(base, LEADING_ACTIVITY_PREFIXES, 2);
  const withoutCategory = stripLeadingPhraseList(withoutActivity, LEADING_CATEGORY_PREFIXES, 2);
  const withoutTrailingLoc = stripTrailingLocationSuffixes(withoutCategory);
  const finalClean = stripConnectors(withoutTrailingLoc);
  const formatted = formatSmartTitleCase(finalClean);
  return formatted.length >= 2 ? formatted : normalizeCompanyName(rawName);
}

export function sanitizeSearchPhrase(input: string): string {
  return input
    .replace(/[()[\]{}|"'`:;\/\\\-_,!?*]+/g, ' ')
    .replace(/\b(?:OR|AND)\b/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function isDucHoaLocationMatch(
  text: string,
  zoneCode?: string,
  localWindow?: string
): boolean {
  const norm = normalizeAsciiLower(text);
  if (!norm) return false;

  const zone = zoneCode ? getZoneByCode(zoneCode) : undefined;
  const zoneTerms = zone
    ? [
        normalizeAsciiLower(zone.shortQueryName),
        normalizeAsciiLower(zone.asciiName),
        ...zone.aliases.map((a) => normalizeAsciiLower(a)),
      ].filter((t) => t.length >= 4)
    : [];

  const matchesZone = zoneTerms.some((t) => norm.includes(t));
  const matchesAnchor = DUC_HOA_ADDRESS_ANCHORS.some((anchor) => norm.includes(anchor));

  if (!matchesZone && !matchesAnchor) {
    return false;
  }

  const checkText = localWindow ? normalizeAsciiLower(localWindow) : norm;
  const localHasAnchor =
    DUC_HOA_ADDRESS_ANCHORS.some((anchor) => checkText.includes(anchor)) ||
    zoneTerms.some((t) => checkText.includes(t));

  const districtMatch = checkText.match(/(?:^|[^a-z0-9])(quan\s+(?:1[0-2]|[1-9]))(?=$|[^a-z0-9])/i);
  if (districtMatch && !localHasAnchor) {
    return false;
  }

  const hasForbiddenOutside = FORBIDDEN_OUTSIDE_LOCATIONS.some(
    (loc) => loc !== 'tai quan ' && checkText.includes(loc)
  );
  if (hasForbiddenOutside && !localHasAnchor) {
    return false;
  }

  if (!localWindow) {
    const hasStrongDucHoa =
      norm.includes('duc hoa') ||
      norm.includes('my hanh') ||
      norm.includes('duc lap') ||
      norm.includes('huu thanh') ||
      norm.includes('hau nghia') ||
      norm.includes('loc giang') ||
      matchesZone;
    if (!hasStrongDucHoa && hasForbiddenOutside) {
      return false;
    }
  }

  return true;
}

export const hasDucHoaGeographicContext = isDucHoaLocationMatch;

export function isCommonShortBrand(coreBrand: string): boolean {
  const ascii = normalizeAsciiLower(coreBrand);
  if (!ascii) return true;
  if (INVALID_STANDALONE_BRANDS.includes(ascii)) return true;
  const words = ascii.split(/\s+/).filter(Boolean);
  if (words.length <= 1) return true;
  if (ascii.length < 4) return true;
  return false;
}

export function resolveSearchBrand(input: {
  rawName: string;
  normalizedName: string;
  websiteDomain?: string | null;
}): ResolvedSearchBrand {
  const coreBrand = extractCoreBrand(input.rawName);
  const coreAscii = normalizeAsciiLower(coreBrand);
  const normalized = input.normalizedName || normalizeCompanyName(input.rawName);
  const normalizedAscii = normalizeAsciiLower(normalized);
  const hasDomain = isValidCorporateDomain(input.websiteDomain);

  const isInvalidCore =
    coreAscii.length < 4 || INVALID_STANDALONE_BRANDS.includes(coreAscii);

  if (!isInvalidCore) {
    return {
      usable: true,
      coreBrand,
      searchBrand: sanitizeSearchPhrase(coreBrand) || coreBrand,
    };
  }

  const isInvalidNormalized =
    normalizedAscii.length < 4 || INVALID_STANDALONE_BRANDS.includes(normalizedAscii);

  if (!isInvalidNormalized && normalizedAscii.split(/\s+/).filter(Boolean).length >= 2) {
    return {
      usable: true,
      coreBrand,
      searchBrand: sanitizeSearchPhrase(normalized) || normalized,
    };
  }

  if (hasDomain) {
    return {
      usable: true,
      coreBrand,
      searchBrand: input.websiteDomain!,
    };
  }

  return {
    usable: false,
    coreBrand,
    searchBrand: normalized,
    reason: 'Bỏ qua tên quá ngắn/trùng tên địa danh để tránh ghép sai nhân sự',
  };
}

export function extractDomain(website?: string | null): string | null {
  if (!website) return null;
  const trimmed = website.trim();
  if (!trimmed) return null;
  try {
    const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(withProtocol);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    return host || null;
  } catch {
    return null;
  }
}

export function isValidCorporateDomain(domain?: string | null): boolean {
  if (!domain) return false;
  const clean = domain.toLowerCase().replace(/^www\./, '').trim();
  if (!clean) return false;
  return !SOCIAL_AND_DIRECTORY_DOMAINS.some(
    (blocked) => clean === blocked || clean.endsWith(`.${blocked}`)
  );
}

const DISALLOWED_LINKEDIN_PATHS = [
  '/company/',
  '/jobs/',
  '/posts/',
  '/pulse/',
  '/dir/',
  '/pub/',
];

export function normalizeLinkedinProfileUrl(url: string): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;

  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const lower = withProtocol.toLowerCase();
  if (DISALLOWED_LINKEDIN_PATHS.some((seg) => lower.includes(seg))) {
    return null;
  }

  const match = withProtocol.match(
    /^https?:\/\/(?:[a-z0-9-]+\.)?linkedin\.com\/in\/([^\/\?#]+)/i
  );
  if (!match || !match[1]) {
    return null;
  }

  let exactSlug = match[1].trim();
  try {
    exactSlug = decodeURIComponent(exactSlug);
  } catch {
    // Keep raw slug if malformed percent encoding
  }
  exactSlug = exactSlug.replace(/\/+$/, '').trim();

  if (!exactSlug || exactSlug.toLowerCase() === 'dir' || exactSlug.toLowerCase() === 'pub') {
    return null;
  }

  return `https://www.linkedin.com/in/${exactSlug}`;
}

export const normalizeLinkedinUrl = normalizeLinkedinProfileUrl;

export function parseLinkedinSearchResult(
  title: string,
  snippet?: string
): { fullName: string; jobTitle: string; headline: string } {
  const cleanTitle = title.replace(/\s*\|\s*LinkedIn.*$/i, '').trim();
  const parts = cleanTitle
    .split(/\s+[-–—|]\s+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const fullName = parts[0] || 'Unknown';
  const titleFromHeading = parts.slice(1).join(' - ');
  const headline = (snippet || titleFromHeading || cleanTitle).trim();
  const jobTitle = titleFromHeading || headline.split(/[.|\n]/)[0]?.trim() || '';

  return {
    fullName,
    jobTitle,
    headline,
  };
}

function matchesKeyword(haystackOriginal: string, haystackAscii: string, keyword: string): boolean {
  const kwLower = keyword.toLowerCase().trim();
  const kwAscii = removeVietnameseDiacritics(kwLower);
  if (!kwLower) return false;

  const escapedOrig = escapeRegExp(kwLower);
  const escapedAscii = escapeRegExp(kwAscii);

  const reOrig = new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapedOrig}(?=$|[^\\p{L}\\p{N}])`, 'iu');
  const reAscii = new RegExp(`(?:^|[^a-z0-9])${escapedAscii}(?=$|[^a-z0-9])`, 'i');

  return reOrig.test(haystackOriginal) || reAscii.test(haystackAscii);
}

export function classifyLeadTitle(
  fullName: string,
  jobTitle?: string | null,
  headline?: string | null
): TitleClassification {
  const currentTitleText = `${fullName || ''} ${jobTitle || ''}`.toLowerCase();
  const currentTitleAscii = removeVietnameseDiacritics(currentTitleText);

  if (/\blinkedin\s+member\b/i.test(currentTitleAscii)) {
    return {
      excluded: true,
      excludeReason: 'LinkedIn Member',
      segment: null,
    };
  }

  if (
    /\b(intern|internship|student|worker|driver|security|former)\b/i.test(currentTitleAscii) ||
    /(?:^|[\s(\[-])ex-(?=[a-z])/i.test(currentTitleAscii) ||
    /(?:^|[^\p{L}\p{N}])(thực tập sinh|sinh viên|công nhân|tài xế|bảo vệ)(?=$|[^\p{L}\p{N}])/iu.test(
      currentTitleText
    ) ||
    /\b(thuc tap sinh|sinh vien|cong nhan|tai xe|bao ve)\b/i.test(currentTitleAscii)
  ) {
    return {
      excluded: true,
      excludeReason: 'EXCLUDED_TITLE',
      segment: null,
    };
  }

  const fullContext = `${fullName || ''} ${jobTitle || ''} ${headline || ''}`.toLowerCase();
  const fullContextAscii = removeVietnameseDiacritics(fullContext);

  for (const p1Kw of P1_MANAGER_TITLES) {
    if (matchesKeyword(fullContext, fullContextAscii, p1Kw)) {
      return {
        excluded: false,
        segment: 'P1_MANAGER',
      };
    }
  }

  return {
    excluded: false,
    segment: 'P2_OFFICE',
  };
}

export function isGmailAddress(email?: string | null): boolean {
  if (!email) return false;
  return /^[a-z0-9._%+-]+@(?:gmail|googlemail)\.com$/i.test(email.trim());
}
