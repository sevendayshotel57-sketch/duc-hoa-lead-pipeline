const MAIL_PROVIDER_DOMAINS = [
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'yahoo.com.vn',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'icloud.com',
  'msn.com',
  'ymail.com',
  'zoho.com',
  'proton.me',
  'protonmail.com',
  'mail.com',
  'vnn.vn',
  'hcm.vnn.vn',
  'hn.vnn.vn',
  'fpt.vn',
  'hcm.fpt.vn',
  'hn.fpt.vn',
];

const PLACEHOLDER_JUNK_DOMAINS = [
  'addresshere.com',
  'yourdomain.com',
  'domain.com',
  'example.com',
  'email.com',
];

const LEGAL_TAX_REGISTRY_DOMAINS = [
  'thuvienphapluat.vn',
  'luatvietnam.vn',
  'luatminhkhue.vn',
  'luatsux.vn',
  'masothue.com',
  'hosocongty.vn',
  'thongtindoanhnghiep.co',
  'tratencongty.com',
  'infodoanhnghiep.com',
  'doanhnghiepmoi.vn',
  'hsctvn.com',
  'congbobanan.toaan.gov.vn',
  'dangkykinhdoanh.gov.vn',
  'online.gov.vn',
  'dichvucong.online.gov.vn',
];

const PRESS_NEWS_MAGAZINE_DOMAINS = [
  'vnexpress.net',
  'tuoitre.vn',
  'thanhnien.vn',
  'dantri.com.vn',
  'vietnamnet.vn',
  'laodong.vn',
  'tienphong.vn',
  'nld.com.vn',
  'sggp.org.vn',
  'baochinhphu.vn',
  'vtv.vn',
  'vov.vn',
  'znews.vn',
  'cafef.vn',
  'cafebiz.vn',
  'vneconomy.vn',
  'baodautu.vn',
  'congthuong.vn',
  'moitruong.net.vn',
  'tapchimoitruong.vn',
  'baotainguyenmoitruong.vn',
  'baolongan.vn',
  'baotayninh.vn',
  'baobinhduong.vn',
  'baodongnai.com.vn',
];

const DIRECTORY_DOMAINS = [
  'trangvang247.com',
  'trangvangvietnam.com',
  'yellowpages.vn',
  'yellowpages.com.vn',
  'niengiamtrangvang.com',
  'nhungtrangvang.com',
  'trangvang.asia',
  'nganlink.com',
  'khucongnghiep.com.vn',
  'dulieukhucongnghiep.vn',
  'congdongdoanhnghiep.vn',
  'cms.congdongdoanhnghiep.vn',
  'solutions.congdongdoanhnghiep.vn',
  'wiki.congdongdoanhnghiep.vn',
  'diachidoanhnghiep.com',
];

const BLOCKED_DIRECTORY_EXACT_EMAILS = new Set([
  'contact@trangvangvietnam.com',
  'cddoanhnghiepvietnam@gmail.com',
  'truyenthongcongnghe@gmail.com',
]);

const BLOCKED_DIRECTORY_EMAIL_DOMAINS = [
  'trangvang247.com',
  'trangvangvietnam.com',
  'yellowpages.vn',
  'yellowpages.com.vn',
  'niengiamtrangvang.com',
  'nhungtrangvang.com',
  'congdongdoanhnghiep.vn',
  'diachidoanhnghiep.com',
  'online.gov.vn',
  'dichvucong.online.gov.vn',
  'moit.gov.vn',
];

const JOB_PORTAL_DOMAINS = [
  'topcv.vn',
  'vietnamworks.com',
  'vieclam24h.vn',
  'careerlink.vn',
  'careerviet.vn',
  'timviec365.vn',
  '123job.vn',
  'jobsgo.vn',
  'glints.com',
  'joboko.com',
  'ybox.vn',
  'vieclamtot.com',
];

const ECOMMERCE_SOCIAL_DOMAINS = [
  'chotot.com',
  'muaban.net',
  'batdongsan.com.vn',
  'shopee.vn',
  'lazada.vn',
  'tiki.vn',
  'sendo.vn',
  'facebook.com',
  'fb.com',
  'zalo.me',
  'youtube.com',
  'youtu.be',
  'tiktok.com',
  'linkedin.com',
  'licdn.com',
  'google.com',
  'goo.gl',
  'maps.app.goo.gl',
  't.me',
  'telegram.me',
  'instagram.com',
  'twitter.com',
  'x.com',
  'wikipedia.org',
];

const WEB_AGENCY_HOSTING_DOMAINS = [
  'nina.vn',
  'sikido.vn',
  'mona.media',
  'halink.vn',
  'mypage.vn',
  'webico.vn',
  'chili.vn',
  'bizweb.vn',
  'sapo.vn',
  'haravan.com',
  'kiotviet.vn',
  'matbao.net',
  'pavietnam.vn',
  'inet.vn',
  'tenten.vn',
  'nhanhoa.com',
  'zozo.vn',
  'ladipage.vn',
  'systeme.io',
  'wixsite.com',
  'blogspot.com',
  'wordpress.com',
  'sites.google.com',
  'myshopify.com',
  'myharavan.com',
  'mysapo.net',
  'weebly.com',
  'carrd.co',
  'canva.site',
  'linktr.ee',
  'beacons.ai',
  'bio.link',
  'notion.site',
];

export const NON_COMPANY_WEBSITE_DOMAINS: string[] = Array.from(
  new Set([
    ...MAIL_PROVIDER_DOMAINS,
    ...LEGAL_TAX_REGISTRY_DOMAINS,
    ...PRESS_NEWS_MAGAZINE_DOMAINS,
    ...DIRECTORY_DOMAINS,
    ...JOB_PORTAL_DOMAINS,
    ...ECOMMERCE_SOCIAL_DOMAINS,
    ...WEB_AGENCY_HOSTING_DOMAINS,
  ])
);

const THIRD_PARTY_CONTENT_DOMAINS: string[] = Array.from(
  new Set([
    ...LEGAL_TAX_REGISTRY_DOMAINS,
    ...PRESS_NEWS_MAGAZINE_DOMAINS,
    ...JOB_PORTAL_DOMAINS,
    'trangvang.asia',
    'wikipedia.org',
  ])
);

function matchesDomainList(host: string, list: string[]): boolean {
  const clean = host.toLowerCase().trim().replace(/^www\./, '');
  if (!clean) return false;
  return list.some((d) => clean === d || clean.endsWith(`.${d}`));
}

export function isNonCompanyWebsiteDomain(host: string): boolean {
  const clean = host.toLowerCase().trim().replace(/^www\./, '');
  if (!clean) return true;
  if (clean.endsWith('.gov.vn')) return true;
  return matchesDomainList(clean, NON_COMPANY_WEBSITE_DOMAINS);
}

export function isThirdPartyContentDomain(host: string): boolean {
  const clean = host.toLowerCase().trim().replace(/^www\./, '');
  if (!clean) return false;
  if (clean.endsWith('.gov.vn')) return true;
  return matchesDomainList(clean, THIRD_PARTY_CONTENT_DOMAINS);
}

export function isDomainEqualOrSubdomain(domainA: string, domainB?: string | null): boolean {
  if (!domainB) return false;
  const a = domainA.toLowerCase().trim().replace(/^www\./, '');
  const b = domainB.toLowerCase().trim().replace(/^www\./, '');
  if (!a || !b) return false;
  return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

export function sanitizeOfficialCompanyWebsite(rawUrl?: string | null): {
  websiteUrl: string | null;
  cleanDomain: string | null;
} {
  if (!rawUrl) return { websiteUrl: null, cleanDomain: null };

  let candidate = rawUrl
    .trim()
    .replace(/[<>"'()]/g, '')
    .replace(/[.,;]+$/, '');

  if (
    !candidate ||
    candidate === '-' ||
    candidate.includes('..') ||
    candidate.startsWith('/go/') ||
    candidate.startsWith('/cdn-cgi/') ||
    /^(?:javascript:|mailto:|tel:)/i.test(candidate)
  ) {
    return { websiteUrl: null, cleanDomain: null };
  }

  if (!/^https?:\/\//i.test(candidate)) {
    candidate = `https://${candidate}`;
  }

  try {
    const u = new URL(candidate);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    if (
      !host ||
      !host.includes('.') ||
      host.includes('..') ||
      host.startsWith('.') ||
      host.endsWith('.') ||
      host.length < 4 ||
      !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host)
    ) {
      return { websiteUrl: null, cleanDomain: null };
    }
    if (/\.(?:png|jpe?g|gif|webp|svg|pdf|docx?|xlsx?|zip|rar)$/i.test(u.pathname)) {
      return { websiteUrl: null, cleanDomain: null };
    }
    if (isNonCompanyWebsiteDomain(host)) {
      return { websiteUrl: null, cleanDomain: null };
    }
    const normalizedUrl = `${u.protocol}//${u.hostname}${u.pathname === '/' ? '/' : u.pathname}`;
    return {
      websiteUrl: normalizedUrl,
      cleanDomain: host,
    };
  } catch {
    return { websiteUrl: null, cleanDomain: null };
  }
}

export function toAsciiSlug(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function stripVietnameseAccentsLower(input: string): string {
  return toAsciiSlug(input);
}

function decodeBasicHtmlEntities(raw: string): string {
  return (raw || '')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code < 0x110000
        ? String.fromCodePoint(code)
        : ' ';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code < 0x110000
        ? String.fromCodePoint(code)
        : ' ';
    });
}

const PARKED_EXACT_PHRASES = [
  'domain is for sale',
  'buy this domain',
  'sedoparking.com',
  'sedoparking',
  'hugedomains.com',
  'hugedomains',
  'afternic.com',
  'afternic',
  'dan.com/buy-domain',
  'expired domain',
] as const;

const HIJACKED_GAMBLING_PHRASES_ACCENTED = [
  'nhà cái uy tín',
  'cá cược thể thao',
  'cá độ bóng đá',
  'tài xỉu online',
  'nổ hũ đổi thưởng',
  'bắn cá đổi thưởng',
  'xóc đĩa online',
  'soi cầu lô đề',
  'sòng bài casino',
] as const;

const HIJACKED_GAMBLING_BRAND_REGEX =
  /\b(kubet|jun88|hi88|new88|789bet|f8bet|shbet|mb66|ok9|8kbet)\b/i;

const VN_TAX_CODE_REGEX =
  /(?:mã\s*số\s*thuế|mst|m\.s\.t)\s*[:\-]?\s*\d{10}(?:-\d{3})?/iu;

const VN_COMPANY_ENTITY_REGEX =
  /(?:công\s+ty\s+(?:tnhh|cổ\s+phần|cp|mtv|một\s+thành\s+viên|trách\s+nhiệm\s+hữu\s+hạn)|cty\s+(?:tnhh|cp|cổ\s+phần))/iu;

const VN_MOIT_BADGE_REGEX = /bộ\s+công\s+thương|online\.gov\.vn/iu;

const VN_ADDRESS_HINT_REGEX =
  /(?:địa\s*chỉ|trụ\s*sở|tp\.?\s*hcm|hồ\s*chí\s*minh|hà\s*nội|đà\s*nẵng|bình\s*dương|đồng\s*nai|long\s*an|tây\s*ninh|cần\s*thơ|hải\s*phòng|phường|quận|huyện|tỉnh)/iu;

/**
 * Detects expired business domains hijacked for gambling/casino spam or domain parking.
 * Keeps Vietnamese diacritics intact (never matches stripped substrings like "nha cai" in "cai tao nha"),
 * whitelists legitimate Vietnamese legal entities, and checks only <title>, <meta description>, and <h1>.
 */
export function isHijackedOrParkedWebsite(
  html: string,
  cleanDomain?: string | null
): { isBad: boolean; reason?: string } {
  if (!html) return { isBad: false };

  const visibleText = decodeBasicHtmlEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();

  if (!visibleText) return { isBad: false };

  // Whitelist legitimate Vietnamese legal entities immediately
  const domainLower = (cleanDomain || '').toLowerCase().trim();
  const isComVnWithAddress = domainLower.endsWith('.com.vn') && VN_ADDRESS_HINT_REGEX.test(visibleText);
  if (
    VN_TAX_CODE_REGEX.test(visibleText) ||
    VN_COMPANY_ENTITY_REGEX.test(visibleText) ||
    VN_MOIT_BADGE_REGEX.test(visibleText) ||
    isComVnWithAddress
  ) {
    return { isBad: false };
  }

  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const titleText = decodeBasicHtmlEntities(titleMatch?.[1] || '');

  const metaDescMatch =
    html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([\s\S]*?)["']/i) ||
    html.match(/<meta[^>]+content=["']([\s\S]*?)["'][^>]+name=["']description["']/i);
  const metaDesc = decodeBasicHtmlEntities(metaDescMatch?.[1] || '');

  const h1Matches = Array.from(html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/gi));
  const h1Text = decodeBasicHtmlEntities(
    h1Matches.map((m) => (m[1] || '').replace(/<[^>]+>/g, ' ')).join(' ')
  );

  const headerText = `${titleText} ${metaDesc} ${h1Text}`
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

  // Parked domain check ONLY when visible page text is very short (< 600 chars)
  if (visibleText.length < 600) {
    const parkedSpace = `${headerText} ${visibleText.toLowerCase()}`;
    for (const phrase of PARKED_EXACT_PHRASES) {
      if (parkedSpace.includes(phrase)) {
        return { isBad: true, reason: 'PARKED_OR_HIJACKED_DOMAIN' };
      }
    }
  }

  if (!headerText) return { isBad: false };

  // Known gambling brand names matched strictly on word boundaries inside headerText
  if (HIJACKED_GAMBLING_BRAND_REGEX.test(headerText)) {
    return { isBad: true, reason: 'PARKED_OR_HIJACKED_DOMAIN' };
  }

  // Require >= 2 independent exact Vietnamese accented gambling phrases in headerText
  let gamblingHits = 0;
  for (const phrase of HIJACKED_GAMBLING_PHRASES_ACCENTED) {
    if (headerText.includes(phrase)) {
      gamblingHits += 1;
      if (gamblingHits >= 2) {
        return { isBad: true, reason: 'PARKED_OR_HIJACKED_DOMAIN' };
      }
    }
  }

  return { isBad: false };
}

const JOB_HEADLINE_START_PREFIXES = [
  'tuyen ',
  'can tuyen ',
  'thong bao tuyen ',
  'tuyen dung ',
  'tuyen gap ',
  'viec lam ',
  'nhan vien ',
];

const LEGAL_ENTITY_NOUNS = [
  'cong ty',
  'cty',
  'tnhh',
  'co phan',
  'doanh nghiep',
  'dntn',
  'chi nhanh',
  'ho kinh doanh',
  'tap doan',
  'nha may',
  'xuong ',
];

export function isJobPostingHeadline(companyName?: string | null): boolean {
  if (!companyName) return false;
  const norm = toAsciiSlug(companyName);
  if (!norm) return false;
  const padded = `${norm} `;
  if (LEGAL_ENTITY_NOUNS.some((noun) => padded.includes(noun))) {
    return false;
  }
  if (JOB_HEADLINE_START_PREFIXES.some((prefix) => padded.startsWith(prefix))) {
    return true;
  }
  return /\b(?:tuyen nhan vien|tuyen dung|can tuyen|viec lam)\b/.test(norm);
}

const GENERIC_COMPANY_STOP_WORDS = new Set([
  'cong',
  'ty',
  'cty',
  'tnhh',
  'mot',
  'thanh',
  'vien',
  'co',
  'phan',
  'cp',
  'doanh',
  'nghiep',
  'dntn',
  'chi',
  'nhanh',
  'cn',
  'thuong',
  'mai',
  'tm',
  'san',
  'xuat',
  'sx',
  'dich',
  'vu',
  'dv',
  'xuat',
  'nhap',
  'khau',
  'xnk',
  'vn',
  'dau',
  'tu',
  'xay',
  'dung',
  'ky',
  'thuat',
  'nghe',
  'ltd',
  'jsc',
  'llc',
  'inc',
  'group',
  'tap',
  'doan',
  'tu',
  'nhan',
  'hop',
  'tac',
  'xa',
]);

const TRAILING_LOCATION_SUFFIXES = [
  'duchoa',
  'longan',
  'tayninh',
  'binhduong',
  'dongnai',
  'tphcm',
  'hochiminh',
  'hanoi',
  'danang',
  'cantho',
  'bienhoa',
  'hcm',
];

const INDUSTRY_DESCRIPTOR_PHRASES = [
  'bao ho lao dong',
  'thuong mai nguyen lieu',
  'vat lieu xay dung',
  'ho kinh doanh',
  'nguyen lieu',
  'xay dung',
  'co khi',
  'bao bi',
  'det nhuom',
  'may mac',
  'thuc pham',
  'duoc pham',
  'my pham',
  'van tai',
  'tiep van',
  'logistics',
  'dien tu',
  'dien lanh',
  'dien thoai',
  'noi that',
  'quang cao',
  'in an',
  'cua hang',
  'dai ly',
  'nha thuoc',
  'phong kham',
].sort((a, b) => b.length - a.length);

const COMPANY_TRAILING_PROVINCE_PHRASES = [
  'tp ho chi minh',
  'ho chi minh',
  'binh duong',
  'dong nai',
  'bien hoa',
  'tay ninh',
  'long an',
  'duc hoa',
  'can tho',
  'da nang',
  'ha noi',
  'tp hcm',
  'hcm',
];

export function extractCompanyBrandTokens(companyName: string): {
  normalized: string;
  coreTokens: string[];
  industryStrippedTokens: string[];
  coreCompact: string;
  industryStrippedCompact: string;
  tailBrand: string;
  withMtvCompact: string;
  acronym: string;
  compact: string;
} {
  const normalized = toAsciiSlug(companyName);
  const withoutCountry = normalized
    .replace(/(?:^|\s)viet nam(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const baseForTokens = withoutCountry || normalized;
  const rawTokens = baseForTokens.split(' ').filter(Boolean);
  const coreTokens = rawTokens.filter(
    (t) => !GENERIC_COMPANY_STOP_WORDS.has(t) && t !== 'mtv' && t.length >= 2
  );
  const coreCompact = coreTokens.join('');
  const withMtvCompact = rawTokens.some((t) => t === 'mtv' || t === 'mot')
    ? `mtv${coreCompact}`
    : coreCompact;

  let strippedNormalized = baseForTokens;
  for (const phrase of INDUSTRY_DESCRIPTOR_PHRASES) {
    strippedNormalized = strippedNormalized.replace(
      new RegExp(`(?:^|\\s)${phrase}(?=\\s|$)`, 'g'),
      ' '
    );
  }
  strippedNormalized = strippedNormalized.replace(/\s+/g, ' ').trim();

  const strippedTokensRaw = strippedNormalized
    .split(' ')
    .filter((t) => !GENERIC_COMPANY_STOP_WORDS.has(t) && t !== 'mtv' && t.length >= 2);
  const industryStrippedTokens = strippedTokensRaw.length > 0 ? strippedTokensRaw : coreTokens;
  const industryStrippedCompact = industryStrippedTokens.join('');

  // Strip trailing province name before taking tailBrand so "Tuong Danh Long An" -> "tuongdanh"
  let brandWithoutProv = strippedNormalized;
  for (const prov of COMPANY_TRAILING_PROVINCE_PHRASES) {
    if (brandWithoutProv.endsWith(` ${prov}`)) {
      brandWithoutProv = brandWithoutProv.slice(0, -(prov.length + 1)).trim();
      break;
    }
  }
  const provCleanTokens = brandWithoutProv
    .split(' ')
    .filter((t) => !GENERIC_COMPANY_STOP_WORDS.has(t) && t !== 'mtv' && t.length >= 2);
  const tailSource = provCleanTokens.length > 0 ? provCleanTokens : industryStrippedTokens;
  const tailBrand =
    tailSource.length >= 2
      ? tailSource.slice(-2).join('')
      : tailSource[0] || '';

  const acronym = coreTokens.map((t) => t[0]).join('');
  return {
    normalized,
    coreTokens,
    industryStrippedTokens,
    coreCompact,
    industryStrippedCompact,
    tailBrand,
    withMtvCompact,
    acronym,
    compact: coreCompact,
  };
}

/**
 * Checks whether the email local-part or domain clearly matches the company's
 * unaccented brand name, industry-stripped tailBrand, acronym, or MTV-prefixed slug.
 */
export function checkDirectCompanyBrandMatch(
  email: string,
  companyName?: string | null
): boolean {
  if (!companyName || isJobPostingHeadline(companyName)) return false;
  const brand = extractCompanyBrandTokens(companyName);
  if (!brand.coreCompact && brand.coreTokens.length === 0) return false;

  const lower = email.trim().toLowerCase();
  const [local = '', domain = ''] = lower.split('@');
  const cleanLocal = local.replace(/[^a-z0-9]/g, '');
  const cleanLocalNoDigits = cleanLocal.replace(/\d+$/g, '');
  const rawSegments = local
    .split(/[._+-]+/)
    .map((s) => s.replace(/[^a-z0-9]/g, ''))
    .filter(Boolean);
  const localSegments = Array.from(
    new Set([...rawSegments, ...rawSegments.map((s) => s.replace(/\d+$/g, '')).filter(Boolean)])
  );
  const domainRoot = domain.split('.')[0]?.replace(/[^a-z0-9]/g, '') || '';
  if (!cleanLocal) return false;

  const companyCompact = brand.normalized.replace(/\s+/g, '');
  let brandLocal = cleanLocalNoDigits;
  for (const loc of TRAILING_LOCATION_SUFFIXES) {
    if (brandLocal.endsWith(loc) && !companyCompact.includes(loc) && brandLocal.length > loc.length + 2) {
      brandLocal = brandLocal.slice(0, -loc.length);
      break;
    }
  }

  // Exact or clear containment of withMtvCompact
  if (brand.withMtvCompact.length >= 5) {
    if (
      cleanLocal === brand.withMtvCompact ||
      cleanLocalNoDigits === brand.withMtvCompact ||
      brandLocal === brand.withMtvCompact ||
      brandLocal.includes(brand.withMtvCompact)
    ) {
      return true;
    }
  }

  // Match either full coreCompact or industry-stripped brand compact
  const compactCandidates = Array.from(
    new Set([brand.coreCompact, brand.industryStrippedCompact].filter((c) => c.length >= 4))
  );
  for (const comp of compactCandidates) {
    if (
      brandLocal === comp ||
      cleanLocalNoDigits === comp ||
      cleanLocal.startsWith(comp) ||
      localSegments.includes(comp) ||
      (brandLocal.length >= 5 && comp.includes(brandLocal)) ||
      (comp.length >= 6 && brandLocal.includes(comp))
    ) {
      return true;
    }
    if (domainRoot.length >= 4 && !matchesDomainList(domain, MAIL_PROVIDER_DOMAINS)) {
      if (domainRoot === comp || domainRoot.includes(comp) || comp.includes(domainRoot)) {
        return true;
      }
    }
  }

  // Distinct tailBrand check (e.g., "namson" from "Cong ty TNHH Bao ho lao dong Nam Son")
  if (brand.tailBrand.length >= 5) {
    if (
      localSegments.includes(brand.tailBrand) ||
      brandLocal.startsWith(brand.tailBrand) ||
      brandLocal.endsWith(brand.tailBrand) ||
      (brand.tailBrand.length >= 6 && brandLocal.includes(brand.tailBrand)) ||
      (domainRoot.length >= 5 &&
        !matchesDomainList(domain, MAIL_PROVIDER_DOMAINS) &&
        domainRoot.includes(brand.tailBrand))
    ) {
      return true;
    }
  }

  // Adjacent multi-token tail check from full coreTokens (e.g., thinhphat from "det nhuom thinh phat")
  if (brand.coreTokens.length >= 2) {
    const tail2 = brand.coreTokens.slice(-2).join('');
    if (tail2.length >= 6 && (brandLocal.includes(tail2) || domainRoot.includes(tail2))) {
      return true;
    }
  }

  if (
    brand.acronym.length >= 3 &&
    (brandLocal === brand.acronym ||
      cleanLocalNoDigits === brand.acronym ||
      localSegments.includes(brand.acronym) ||
      domainRoot === brand.acronym)
  ) {
    return true;
  }

  return false;
}

export function doesEmailMatchCompanyBrand(email: string, companyName?: string | null): boolean {
  if (checkDirectCompanyBrandMatch(email, companyName)) return true;
  if (!companyName) return false;
  const brand = extractCompanyBrandTokens(companyName);
  const lower = email.trim().toLowerCase();
  const [local = '', domain = ''] = lower.split('@');
  const cleanLocal = local.replace(/[^a-z0-9]/g, '');
  const domainRoot = domain.split('.')[0]?.replace(/[^a-z0-9]/g, '') || '';
  const isFreeMail = matchesDomainList(domain, MAIL_PROVIDER_DOMAINS);
  const searchSpace = isFreeMail ? cleanLocal : `${cleanLocal} ${domainRoot}`;
  for (const tok of brand.coreTokens) {
    if (tok.length >= 4 && searchSpace.includes(tok)) {
      return true;
    }
  }
  return false;
}

const PRESS_LOCAL_TOKENS = [
  'toasoan',
  'banbientap',
  'tapchi',
  'phongvien',
  'baochi',
  'thukytoasoan',
  'quangcaobao',
];

const PRESS_COMPANY_INDICATORS = [
  'bao ',
  'tap chi',
  'truyen hinh',
  'phat thanh',
  'xuat ban',
  'truyen thong',
  'toa soan',
  'nha bao',
  'press',
  'media',
];

const PORTAL_ONLY_LOCAL_TOKENS = [
  'thuvienphapluat',
  'thvpl',
  'luatvietnam',
  'luatminhkhue',
  'masothue',
  'hosocongty',
  'thongtindoanhnghiep',
  'trangvang',
  'yellowpages',
];

const ALWAYS_TEST_LOCAL_TOKENS = ['qcqatest', 'qatest', 'autotest'];

const JOB_BOARD_LOCAL_TOKENS = [
  'sieuviet',
  'vieclam24h',
  'timviecnhanh',
  'vietnamworks',
  'navigos',
  'topcv',
  'careerviet',
  'careerbuilder',
  'timviec365',
  '123job',
  'jobsgo',
];

const SYSTEM_OR_WEB_AGENCY_SUBSTRINGS = [
  'thietkeweb',
  'dichvuweb',
  'lamweb',
  'webmaster',
  'sikido',
  'monamedia',
  'halink',
  'haravan',
  'matbao',
  'pavietnam',
  'mypage',
  'webico',
  'bizweb',
  'kiotviet',
  'tenten',
  'nhanhoa',
  'ladipage',
  'donotreply',
  'mailerdaemon',
];

const SYSTEM_OR_WEB_AGENCY_EXACT_TOKENS = ['nina', 'sapo', 'chili', 'wix', 'noreply'];

const DISPOSABLE_EMAIL_DOMAINS = [
  'mailinator.com',
  'guerrillamail.com',
  'tempmail.com',
  'temp-mail.org',
  '10minutemail.com',
  'yopmail.com',
  'sharklasers.com',
  'trashmail.com',
  'getnada.com',
  'mohmal.com',
  'fakeinbox.com',
  'dispostable.com',
  'maildrop.cc',
  'throwawaymail.com',
];

const ROLE_TRAP_EXACT_LOCALS = new Set([
  'postmaster',
  'hostmaster',
  'abuse',
  'spam',
  'spamtrap',
  'blackhole',
  'devnull',
  'bounce',
  'bounces',
  'unsubscribe',
  'root',
  'daemon',
  'null',
  'test',
  'demo',
  'example',
  'sample',
  'fake',
  'nobody',
]);

const TYPO_MAIL_DOMAINS = new Set([
  'gmai.com',
  'gnail.com',
  'gmial.com',
  'gamil.com',
  'gmail.con',
  'gmail.cm',
  'yaho.com',
  'yahoo.con',
  'outlok.com',
  'hotmial.com',
]);

export type CoherenceSeverity = 'OK' | 'HARD_MISMATCH' | 'SUSPECT_MISMATCH';
export type AuditBucket = 'LOCAL_MATCH_OK' | 'CONFIRMED_JUNK' | 'NEEDS_GOOGLE_CHECK';

export interface EntityCoherenceResult {
  valid: boolean;
  severity: CoherenceSeverity;
  auditBucket: AuditBucket;
  reason?: string;
  ruleCode?: string;
}

export function isGovernmentAgencyCompanyName(companyName?: string | null): boolean {
  if (!companyName) return false;
  return /\b(?:sở\s+công\s+thương|bộ\s+công\s+thương|ubnd|ủy\s+ban\s+nhân\s+dân|hội\s+đồng\s+nhân\s+dân|công\s+an|chi\s+cục\s+thuế|cục\s+thuế|kho\s+bạc\s+nhà\s+nước|viện\s+kiểm\s+sát|tòa\s+án\s+nhân\s+dân|sở\s+nông\s+nghiệp|sở\s+thương\s+mại|sở\s+tài\s+nguyên|sở\s+kế\s+hoạch|sở\s+giáo\s+dục|sở\s+y\s+tế|sở\s+văn\s+hóa|trung\s+tâm\s+cntt\s+và\s+truyền\s+thông|chi\s+cục|cục\s+thương\s+mại|ban\s+quản\s+lý|cơ\s+quan\s+nhà\s+nước)\b/i.test(
    companyName
  );
}

export function evaluateEntityEmailCoherence(params: {
  email: string;
  emailType: 'GMAIL' | 'CORPORATE' | 'OTHER_PROVIDER';
  emailDomain: string;
  companyName?: string | null;
  cleanCompanyDomain?: string | null;
  foundOnUrl?: string | null;
  foundOrigin?: string | null;
}): EntityCoherenceResult {
  const emailLower = (params.email || '').trim().toLowerCase();
  const atIdx = emailLower.indexOf('@');
  if (atIdx <= 0) {
    return {
      valid: false,
      severity: 'HARD_MISMATCH',
      auditBucket: 'CONFIRMED_JUNK',
      ruleCode: 'INVALID_SYNTAX',
      reason: 'Địa chỉ email không hợp lệ',
    };
  }

  const rawLocal = emailLower.slice(0, atIdx);
  const compactLocal = rawLocal.replace(/[^a-z0-9]/g, '');
  const localSegments = rawLocal.split(/[._+-]+/).filter(Boolean);
  const emailDomain = (params.emailDomain || emailLower.slice(atIdx + 1)).trim().toLowerCase();
  const normalizedCompany = toAsciiSlug(params.companyName || '');
  const companyCompact = normalizedCompany.replace(/\s+/g, '');

  // Priority 0: Blocked system/hotline emails belonging to B2B directories themselves
  if (
    BLOCKED_DIRECTORY_EXACT_EMAILS.has(emailLower) ||
    matchesDomainList(emailDomain, BLOCKED_DIRECTORY_EMAIL_DOMAINS)
  ) {
    return {
      valid: false,
      severity: 'HARD_MISMATCH',
      auditBucket: 'CONFIRMED_JUNK',
      ruleCode: 'DIRECTORY_SYSTEM_EMAIL',
      reason: 'Email tổng đài / quản trị hệ thống của sàn danh bạ B2B',
    };
  }

  // Priority 0b: Block .gov.vn regulator/ministry emails from attaching to private companies
  if (
    (emailDomain === 'gov.vn' || emailDomain.endsWith('.gov.vn')) &&
    !isGovernmentAgencyCompanyName(params.companyName)
  ) {
    return {
      valid: false,
      severity: 'HARD_MISMATCH',
      auditBucket: 'CONFIRMED_JUNK',
      ruleCode: 'GOV_REGULATOR_EMAIL',
      reason: 'Email cơ quan quản lý nhà nước (.gov.vn) không thuộc doanh nghiệp tư nhân',
    };
  }

  // Priority 0c: Block government/administrative agencies themselves from B2B lead pool
  if (isGovernmentAgencyCompanyName(params.companyName)) {
    return {
      valid: false,
      severity: 'HARD_MISMATCH',
      auditBucket: 'CONFIRMED_JUNK',
      ruleCode: 'GOV_AGENCY_ENTITY',
      reason: 'Cơ quan hành chính / nhà nước không thuộc đối tượng doanh nghiệp B2B',
    };
  }

  // Priority 1: CONFIRMED_JUNK (ONLY when the email address itself is press/portal/job-test/agency/placeholder)
  if (PRESS_LOCAL_TOKENS.some((tok) => compactLocal.includes(tok) || localSegments.includes(tok))) {
    const companyIsPress = PRESS_COMPANY_INDICATORS.some((ind) =>
      normalizedCompany.includes(ind.trim())
    );
    if (!companyIsPress) {
      return {
        valid: false,
        severity: 'HARD_MISMATCH',
        auditBucket: 'CONFIRMED_JUNK',
        ruleCode: 'PRESS_EDITORIAL_EMAIL',
        reason: 'Email tòa soạn/ban biên tập báo chí bị gán nhầm vào doanh nghiệp',
      };
    }
  }

  if (PORTAL_ONLY_LOCAL_TOKENS.some((tok) => compactLocal.includes(tok) || localSegments.includes(tok))) {
    return {
      valid: false,
      severity: 'HARD_MISMATCH',
      auditBucket: 'CONFIRMED_JUNK',
      ruleCode: 'PORTAL_DIRECTORY_EMAIL',
      reason: 'Email của cổng pháp luật / mã số thuế / danh bạ trung gian',
    };
  }

  if (ALWAYS_TEST_LOCAL_TOKENS.some((tok) => compactLocal.includes(tok) || localSegments.includes(tok))) {
    return {
      valid: false,
      severity: 'HARD_MISMATCH',
      auditBucket: 'CONFIRMED_JUNK',
      ruleCode: 'JOB_BOARD_QA_TEST_EMAIL',
      reason: 'Tài khoản QA/test nội bộ của sàn tuyển dụng hoặc hệ thống',
    };
  }

  const matchedJobBoard = JOB_BOARD_LOCAL_TOKENS.find(
    (tok) => compactLocal.includes(tok) || localSegments.includes(tok)
  );
  if (matchedJobBoard && !companyCompact.includes(matchedJobBoard)) {
    return {
      valid: false,
      severity: 'HARD_MISMATCH',
      auditBucket: 'CONFIRMED_JUNK',
      ruleCode: 'JOB_PORTAL_SYSTEM_EMAIL',
      reason: 'Email hệ thống của sàn tuyển dụng bị gán nhầm vào doanh nghiệp',
    };
  }

  if (matchesDomainList(emailDomain, PLACEHOLDER_JUNK_DOMAINS)) {
    return {
      valid: false,
      severity: 'HARD_MISMATCH',
      auditBucket: 'CONFIRMED_JUNK',
      ruleCode: 'PLACEHOLDER_JUNK_EMAIL',
      reason: 'Email mẫu mặc định của giao diện website',
    };
  }

  if (matchesDomainList(emailDomain, DISPOSABLE_EMAIL_DOMAINS)) {
    return {
      valid: false,
      severity: 'HARD_MISMATCH',
      auditBucket: 'CONFIRMED_JUNK',
      ruleCode: 'DISPOSABLE_TEMP_EMAIL',
      reason: 'Dịch vụ email ảo dùng 1 lần (disposable email)',
    };
  }

  if (ROLE_TRAP_EXACT_LOCALS.has(rawLocal)) {
    return {
      valid: false,
      severity: 'HARD_MISMATCH',
      auditBucket: 'CONFIRMED_JUNK',
      ruleCode: 'ROLE_TRAP_OR_TEST_EMAIL',
      reason: 'Hộp thư hệ thống/role-trap hoặc tài khoản test/demo',
    };
  }

  if (TYPO_MAIL_DOMAINS.has(emailDomain)) {
    return {
      valid: true,
      severity: 'SUSPECT_MISMATCH',
      auditBucket: 'NEEDS_GOOGLE_CHECK',
      ruleCode: 'TYPO_MAIL_DOMAIN',
      reason: 'Tên miền email nghi gõ sai chính tả (ví dụ @gmai.com/@gnail.com), cần Google API xác nhận',
    };
  }

  const matchedSubAgency = SYSTEM_OR_WEB_AGENCY_SUBSTRINGS.find((tok) => compactLocal.includes(tok));
  const matchedExactAgency = SYSTEM_OR_WEB_AGENCY_EXACT_TOKENS.find((tok) => localSegments.includes(tok));
  const matchedAgency = matchedSubAgency || matchedExactAgency;
  if (matchedAgency && !companyCompact.includes(matchedAgency)) {
    return {
      valid: false,
      severity: 'HARD_MISMATCH',
      auditBucket: 'CONFIRMED_JUNK',
      ruleCode: 'WEB_AGENCY_EMAIL',
      reason: 'Email chân trang của đơn vị thiết kế website hoặc hộp thư tự động',
    };
  }

  const isWebmailOrIsp = matchesDomainList(emailDomain, MAIL_PROVIDER_DOMAINS);
  if (params.emailType === 'CORPORATE' && !isWebmailOrIsp && isNonCompanyWebsiteDomain(emailDomain)) {
    const domainRoot = emailDomain.split('.')[0]?.replace(/[^a-z0-9]/g, '') || '';
    if (!domainRoot || !companyCompact.includes(domainRoot)) {
      return {
        valid: false,
        severity: 'HARD_MISMATCH',
        auditBucket: 'CONFIRMED_JUNK',
        ruleCode: 'NON_COMPANY_EMAIL_DOMAIN',
        reason: 'Tên miền Email thuộc đơn vị thiết kế web / cổng trung gian / báo chí',
      };
    }
  }

  // Priority 2: Direct unaccented brand match (even if extracted from tax/directory/import sources!)
  if (checkDirectCompanyBrandMatch(emailLower, params.companyName)) {
    return {
      valid: true,
      severity: 'OK',
      auditBucket: 'LOCAL_MATCH_OK',
    };
  }

  const sanitizedOfficial = sanitizeOfficialCompanyWebsite(params.cleanCompanyDomain);
  const officialDomain = sanitizedOfficial.cleanDomain;

  if (params.emailType === 'CORPORATE' && officialDomain && isDomainEqualOrSubdomain(emailDomain, officialDomain)) {
    return {
      valid: true,
      severity: 'OK',
      auditBucket: 'LOCAL_MATCH_OK',
    };
  }

  // Priority 3: Needs Google API Check (NEVER auto-delete!)
  if (isJobPostingHeadline(params.companyName)) {
    return {
      valid: true,
      severity: 'SUSPECT_MISMATCH',
      auditBucket: 'NEEDS_GOOGLE_CHECK',
      ruleCode: 'JOB_POSTING_COMPANY_NAME',
      reason: 'Tên doanh nghiệp có dấu hiệu là tiêu đề tin tuyển dụng, cần Google API tìm tên công ty thật',
    };
  }

  if (
    params.emailType === 'CORPORATE' &&
    !isWebmailOrIsp &&
    officialDomain &&
    !isDomainEqualOrSubdomain(emailDomain, officialDomain)
  ) {
    return {
      valid: true,
      severity: 'SUSPECT_MISMATCH',
      auditBucket: 'NEEDS_GOOGLE_CHECK',
      ruleCode: 'CORPORATE_DOMAIN_DIFFERS',
      reason: 'Tên miền Email khác Website đang lưu, cần Google API đối chiếu chi nhánh/thương hiệu',
    };
  }

  if (
    (params.emailType === 'GMAIL' || isWebmailOrIsp || params.emailType === 'OTHER_PROVIDER') &&
    params.foundOrigin !== 'COMPANY_WEBSITE' &&
    params.foundOrigin !== 'TV247_DIRECT' &&
    params.foundOrigin !== 'TVVN_DIRECT' &&
    params.foundOrigin !== 'CDDN_AUTH_DIRECT' &&
    params.foundOrigin !== 'DCDN_DIRECT'
  ) {
    return {
      valid: true,
      severity: 'SUSPECT_MISMATCH',
      auditBucket: 'NEEDS_GOOGLE_CHECK',
      ruleCode: 'UNVERIFIED_EXTERNAL_GMAIL',
      reason:
        'Gmail/Email từ nguồn tra cứu hoặc Import chưa khớp trực tiếp tên pháp nhân, cần Google API kiểm chứng',
    };
  }

  // Priority 4: Official Company Website or Authenticated Direct Directory Profile
  if (
    params.foundOrigin === 'TV247_DIRECT' ||
    params.foundOrigin === 'TVVN_DIRECT' ||
    params.foundOrigin === 'CDDN_AUTH_DIRECT' ||
    params.foundOrigin === 'DCDN_DIRECT' ||
    (officialDomain && params.foundOrigin === 'COMPANY_WEBSITE')
  ) {
    return {
      valid: true,
      severity: 'OK',
      auditBucket: 'LOCAL_MATCH_OK',
    };
  }

  return {
    valid: true,
    severity: 'SUSPECT_MISMATCH',
    auditBucket: 'NEEDS_GOOGLE_CHECK',
    ruleCode: 'UNCONFIRMED_NO_OFFICIAL_DOMAIN',
    reason: 'Chưa có website chính chủ đối chứng, cần Google API kiểm tra thực tế',
  };
}
