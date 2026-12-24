export interface CleanRegionDisplay {
  cleanName: string;
  regionGroup: string | null;
  countLabel: string | null;
  dedupeKey: string;
}

const TRAILING_DN_COUNT_RE = /(?:^|[^\d])(\d[\d.,]*)\s*DN\s*$/i;
const LEADING_REGION_GROUP_RE = /^(Miền\s+Bắc|Miền\s+Trung|Miền\s+Nam)\s*/i;
const LEADING_TW_PREFIX_RE = /^TW(?=\s|[A-ZÀÁẠẢÃÂẦẤẬẨẪĂẰẮẶẲẴÈÉẸẺẼÊỀẾỆỂỄÌÍỊỈĨÒÓỌỎÕÔỒỐỘỔỖƠỜỚỢỞỠÙÚỤỦŨƯỪỨỰỬỮỲÝỴỶỸĐ])/;
const LEADING_ADMIN_TYPE_RE = /^(?:Tỉnh|Thành\s+phố)\s+/i;

function normalizeRegionDedupeKey(cleanName: string, rawCode?: string): string {
  const base = (cleanName || rawCode || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/^(?:tvvn|cddn|ogov|dcdn)_region_/i, '')
    .replace(/^tp\.?\s*/i, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  if (base === 'tphcm' || base === 'tp-ho-chi-minh' || base === 'hcm') return 'ho-chi-minh';
  if (base === 'thua-thien-hue') return 'hue';
  if (base === 'ba-ria-vung-tau' || base === 'br-vt') return 'ba-ria-vung-tau';
  return base;
}

/**
 * Cleans glued Vietnamese province strings like:
 * "Miền NamTWTP. Hồ Chí Minh6317 DN" -> { cleanName: "TP. Hồ Chí Minh", regionGroup: "Miền Nam", countLabel: "6.317" }
 * "Miền BắcTWHà Nội8581 DN" -> { cleanName: "Hà Nội", regionGroup: "Miền Bắc", countLabel: "8.581" }
 * "Miền NamTây Ninh473 DN" -> { cleanName: "Tây Ninh", regionGroup: "Miền Nam", countLabel: "473" }
 */
export function formatCleanRegionDisplay(
  rawName: string | null | undefined,
  rawCode?: string
): CleanRegionDisplay {
  let work = String(rawName ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  let countLabel: string | null = null;
  const countMatch = work.match(TRAILING_DN_COUNT_RE);
  if (countMatch?.[1]) {
    const digits = countMatch[1].replace(/[^\d]/g, '');
    if (digits) {
      countLabel = Number(digits).toLocaleString('vi-VN');
    }
    const idx = work.search(/(\d[\d.,]*)\s*DN\s*$/i);
    if (idx >= 0) {
      work = work.slice(0, idx).trim();
    }
  }

  let regionGroup: string | null = null;
  const groupMatch = work.match(LEADING_REGION_GROUP_RE);
  if (groupMatch?.[1]) {
    const normalizedGroup = groupMatch[1].replace(/\s+/g, ' ').trim();
    regionGroup = normalizedGroup.replace(/^miền/i, 'Miền');
    work = work.slice(groupMatch[0].length).trim();
  }

  if (LEADING_TW_PREFIX_RE.test(work)) {
    work = work.replace(LEADING_TW_PREFIX_RE, '').trim();
  }

  // Only strip verbose "Tỉnh " / "Thành phố " if meaningful name remains (keep "TP." intact)
  if (LEADING_ADMIN_TYPE_RE.test(work)) {
    const stripped = work.replace(LEADING_ADMIN_TYPE_RE, '').trim();
    if (stripped.length >= 2) {
      work = stripped;
    }
  }

  // Clean stray dashes/separators left around edges
  work = work.replace(/^[\-:|,;/.\s]+|[\-:|,;/\s]+$/g, '').trim();

  if (!work && rawCode) {
    work = rawCode
      .replace(/^(?:TVVN|CDDN|OGOV|DCDN)_REGION_/i, '')
      .replace(/-/g, ' ')
      .trim();
  }

  const dedupeKey = normalizeRegionDedupeKey(work, rawCode);

  return {
    cleanName: work,
    regionGroup,
    countLabel,
    dedupeKey,
  };
}

/**
 * Validates and sanitizes a website URL strictly for safe UI rendering.
 * Rejects broken HTML fragments like "<a", "<a href=\"...", whitespace, javascript:,
 * or hostnames without a valid TLD so raw HTML debris never reaches the DOM.
 */
export function getSafeDisplayWebsite(
  rawUrl: string | null | undefined
): { href: string; label: string } | null {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) return null;
  if (/[<>"'`\s]/.test(trimmed)) return null;
  if (/(?:href=|javascript:|data:|vbscript:|<script)/i.test(trimmed)) return null;

  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (!host || !host.includes('.')) return null;
  if (host.startsWith('.') || host.endsWith('.') || host.startsWith('-') || host.endsWith('-')) {
    return null;
  }
  if (!/^[a-z0-9.-]+$/i.test(host)) return null;
  if (!/\.[a-z]{2,}$/i.test(host)) return null;

  return {
    href: parsed.toString(),
    label: host.replace(/^www\./i, ''),
  };
}
