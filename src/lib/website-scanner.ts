import { isMockMode } from '@/lib/rate-limiter';

export interface WebsiteScanResult {
  englishName: string | null;
  publicGmail: string | null;
  linkedinCompanyUrl: string | null;
}

const GMAIL_REGEX = /[a-z0-9._%+-]+@gmail\.com/gi;
const LINKEDIN_COMPANY_REGEX = /https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/company\/[a-z0-9\-_%]+/i;
const TITLE_REGEX = /<title[^>]*>([\s\S]*?)<\/title>/i;

const IGNORED_GMAILS = new Set([
  'example@gmail.com',
  'yourname@gmail.com',
  'test@gmail.com',
  'email@gmail.com',
  'name@gmail.com',
]);

async function fetchHtmlWithTimeout(url: string, timeoutMs: number): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (compatible; DucHoaLeadPipeline/1.0; +https://localhost)',
        Accept: 'text/html,application/xhtml+xml',
      },
      redirect: 'follow',
    });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('text/html') && !contentType.includes('text/plain')) {
      return null;
    }
    const text = await res.text();
    return text.slice(0, 250_000);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function extractTitle(html: string): string | null {
  const match = html.match(TITLE_REGEX);
  if (!match || !match[1]) return null;
  const cleaned = match[1]
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || cleaned.length > 140) return null;
  return cleaned;
}

function extractFirstValidGmail(html: string): string | null {
  const matches = html.match(GMAIL_REGEX);
  if (!matches) return null;
  for (const candidate of matches) {
    const lower = candidate.toLowerCase();
    if (!IGNORED_GMAILS.has(lower)) {
      return lower;
    }
  }
  return null;
}

/**
 * Lightweight website scraper (5s timeout, ignores all connection errors) to capture
 * page <title> as an English name hint and any public @gmail.com on homepage / contact page.
 */
export async function scanCompanyWebsite(
  websiteUrl?: string | null,
  timeoutMs = 5000
): Promise<WebsiteScanResult> {
  if (!websiteUrl || isMockMode()) {
    return { englishName: null, publicGmail: null, linkedinCompanyUrl: null };
  }

  let normalizedUrl = websiteUrl.trim();
  if (!/^https?:\/\//i.test(normalizedUrl)) {
    normalizedUrl = `https://${normalizedUrl}`;
  }

  const homeHtml = await fetchHtmlWithTimeout(normalizedUrl, timeoutMs);
  if (!homeHtml) {
    return { englishName: null, publicGmail: null, linkedinCompanyUrl: null };
  }

  const englishName = extractTitle(homeHtml);
  let publicGmail = extractFirstValidGmail(homeHtml);
  let linkedinCompanyUrl = homeHtml.match(LINKEDIN_COMPANY_REGEX)?.[0] ?? null;

  if (!publicGmail) {
    try {
      const origin = new URL(normalizedUrl).origin;
      for (const path of ['/lien-he', '/contact']) {
        const contactHtml = await fetchHtmlWithTimeout(`${origin}${path}`, Math.min(timeoutMs, 3500));
        if (contactHtml) {
          publicGmail = extractFirstValidGmail(contactHtml);
          if (!linkedinCompanyUrl) {
            linkedinCompanyUrl = contactHtml.match(LINKEDIN_COMPANY_REGEX)?.[0] ?? null;
          }
          if (publicGmail) break;
        }
      }
    } catch {
      // Ignore invalid origin errors
    }
  }

  return {
    englishName,
    publicGmail,
    linkedinCompanyUrl,
  };
}
