import {
  COMPANY_STOP_WORDS,
  EXCLUDED_TITLES,
  P1_MANAGER_TITLES,
  P2_OFFICE_TITLES,
} from '@/config/duc-hoa-zones';

export type LeadSegment = 'P1_MANAGER' | 'P2_OFFICE';

export interface TitleClassification {
  excluded: boolean;
  excludeReason?: string;
  segment: LeadSegment | null;
}

export function removeVietnameseDiacritics(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const SORTED_STOP_WORDS = [...COMPANY_STOP_WORDS].sort((a, b) => b.length - a.length);

/**
 * Strips Vietnamese/English legal prefixes & suffixes to yield a clean searchable company name.
 */
export function normalizeCompanyName(rawName: string): string {
  let cleaned = rawName.trim();
  if (!cleaned) return '';

  for (const stopWord of SORTED_STOP_WORDS) {
    const escaped = escapeRegExp(stopWord);
    const pattern = new RegExp(`(^|[\\s,.;:/\\-()])${escaped}(?=$|[\\s,.;:/\\-()])`, 'gi');
    cleaned = cleaned.replace(pattern, ' ');
  }

  cleaned = cleaned
    .replace(/\b(vn|viet\s*nam)\b/gi, (m) => m)
    .replace(/[()[\]{}]/g, ' ')
    .replace(/[-_,.;:|/]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return cleaned.length >= 2 ? cleaned : rawName.trim();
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

/**
 * Normalizes any LinkedIn profile URL (including vn.linkedin.com, query strings, trailing slashes)
 * into https://www.linkedin.com/in/<slug>. Returns null if not a valid /in/ profile URL.
 */
export function normalizeLinkedinUrl(url: string): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;

  try {
    const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(withProtocol);
    const host = parsed.hostname.toLowerCase();
    if (host !== 'linkedin.com' && !host.endsWith('.linkedin.com')) {
      return null;
    }

    const match = parsed.pathname.match(/\/in\/([^/?#]+)/i);
    if (!match || !match[1]) {
      return null;
    }

    const slug = decodeURIComponent(match[1]).trim().replace(/\/+$/, '').toLowerCase();
    if (!slug || slug === 'dir' || slug === 'pub') {
      return null;
    }
    return `https://www.linkedin.com/in/${slug}`;
  } catch {
    return null;
  }
}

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

  if (kwLower.endsWith('-')) {
    const escaped = escapeRegExp(kwLower);
    const regex = new RegExp(`(?:^|[^a-z0-9])${escaped}`, 'i');
    return regex.test(haystackOriginal) || regex.test(haystackAscii);
  }

  const escapedOrig = escapeRegExp(kwLower);
  const escapedAscii = escapeRegExp(kwAscii);

  const reOrig = new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapedOrig}(?=$|[^\\p{L}\\p{N}])`, 'iu');
  const reAscii = new RegExp(`(?:^|[^a-z0-9])${escapedAscii}(?=$|[^a-z0-9])`, 'i');

  return reOrig.test(haystackOriginal) || reAscii.test(haystackAscii);
}

/**
 * Classifies a LinkedIn profile into P1_MANAGER, P2_OFFICE, or excluded (EXCLUDED_TITLES / out of scope).
 */
export function classifyLeadTitle(
  fullName: string,
  jobTitle?: string | null,
  headline?: string | null
): TitleClassification {
  const combined = `${fullName || ''} ${jobTitle || ''} ${headline || ''}`.toLowerCase();
  const combinedAscii = removeVietnameseDiacritics(combined);

  for (const excludedKw of EXCLUDED_TITLES) {
    if (matchesKeyword(combined, combinedAscii, excludedKw)) {
      return {
        excluded: true,
        excludeReason: excludedKw,
        segment: null,
      };
    }
  }

  for (const p1Kw of P1_MANAGER_TITLES) {
    if (matchesKeyword(combined, combinedAscii, p1Kw)) {
      return {
        excluded: false,
        segment: 'P1_MANAGER',
      };
    }
  }

  for (const p2Kw of P2_OFFICE_TITLES) {
    if (matchesKeyword(combined, combinedAscii, p2Kw)) {
      return {
        excluded: false,
        segment: 'P2_OFFICE',
      };
    }
  }

  return {
    excluded: true,
    excludeReason: 'NO_TARGET_TITLE_MATCH',
    segment: null,
  };
}

export function isGmailAddress(email?: string | null): boolean {
  if (!email) return false;
  return /^[a-z0-9._%+-]+@gmail\.com$/i.test(email.trim());
}
