import { prisma } from '@/lib/prisma';

const TVVN_LISTING_ID_RE = /\/(?:listings|lgs)\/(\d+)\//i;
const DCDN_LISTING_ID_RE = /diachidoanhnghiep\.com\/(?:m\/)?\?(?:[^#]*&)?x=(\d+)/i;

export function extractTvvnListingId(url: string | null | undefined): string | null {
  if (!url) return null;
  const match = url.match(TVVN_LISTING_ID_RE);
  return match?.[1] || null;
}

export function extractDcdnListingId(url: string | null | undefined): string | null {
  if (!url) return null;
  const match = url.match(DCDN_LISTING_ID_RE);
  return match?.[1] || null;
}

function normalizeDomainKey(domain: string | null | undefined): string {
  if (!domain) return '';
  return domain.trim().toLowerCase().replace(/^www\./, '');
}

/**
 * In-memory deduplication & incremental fast-skip index loaded once per Turbo run.
 * Avoids repeated SQLite full-table scans per category and skips /listings/ detail
 * fetches in 0ms for companies already stored from earlier batches.
 */
export class KnownEntityMemoryIndex {
  public readonly knownListingIds = new Set<string>();
  public readonly knownDcdnIds = new Set<string>();
  public readonly knownDomains = new Set<string>();
  public readonly siteIdByDedupeKey = new Map<string, string>();
  public readonly knownCanonicalGmails = new Set<string>();

  hasTvvnListingId(url: string | null | undefined): boolean {
    const id = extractTvvnListingId(url);
    return Boolean(id && this.knownListingIds.has(id));
  }

  hasDcdnListingId(url: string | null | undefined): boolean {
    const id = extractDcdnListingId(url);
    return Boolean(id && this.knownDcdnIds.has(id));
  }

  hasDomain(cleanDomain: string | null | undefined): boolean {
    const norm = normalizeDomainKey(cleanDomain);
    return Boolean(norm && this.knownDomains.has(norm));
  }

  getSiteId(dedupeKey: string): string | undefined {
    return this.siteIdByDedupeKey.get(dedupeKey);
  }

  hasEmail(canonicalKey: string): boolean {
    return this.knownCanonicalGmails.has(canonicalKey);
  }

  registerSite(site: {
    id: string;
    dedupeKey: string;
    cleanDomain?: string | null;
    listingUrl?: string | null;
  }): void {
    this.siteIdByDedupeKey.set(site.dedupeKey, site.id);
    const normDom = normalizeDomainKey(site.cleanDomain);
    if (normDom) {
      this.knownDomains.add(normDom);
    }
    const listingId = extractTvvnListingId(site.listingUrl);
    if (listingId) {
      this.knownListingIds.add(listingId);
    }
    const dcdnId = extractDcdnListingId(site.listingUrl);
    if (dcdnId) {
      this.knownDcdnIds.add(dcdnId);
    }
  }

  registerEmail(canonicalKey: string): void {
    if (canonicalKey) {
      this.knownCanonicalGmails.add(canonicalKey);
    }
  }

  get stats(): {
    sitesCount: number;
    listingIdsCount: number;
    dcdnIdsCount: number;
    domainsCount: number;
    emailsCount: number;
  } {
    return {
      sitesCount: this.siteIdByDedupeKey.size,
      listingIdsCount: this.knownListingIds.size,
      dcdnIdsCount: this.knownDcdnIds.size,
      domainsCount: this.knownDomains.size,
      emailsCount: this.knownCanonicalGmails.size,
    };
  }
}

export function createEmptyKnownEntityMemoryIndex(): KnownEntityMemoryIndex {
  return new KnownEntityMemoryIndex();
}

export async function loadKnownEntityMemoryIndex(): Promise<KnownEntityMemoryIndex> {
  const index = new KnownEntityMemoryIndex();
  const [sites, gmails] = await Promise.all([
    prisma.businessSite.findMany({
      select: {
        id: true,
        dedupeKey: true,
        cleanDomain: true,
        tv247ListingUrl: true,
      },
    }),
    prisma.businessGmail.findMany({
      select: { canonicalGmail: true },
    }),
  ]);

  for (const s of sites) {
    index.registerSite({
      id: s.id,
      dedupeKey: s.dedupeKey,
      cleanDomain: s.cleanDomain,
      listingUrl: s.tv247ListingUrl,
    });
  }
  for (const g of gmails) {
    index.registerEmail(g.canonicalGmail);
  }
  return index;
}

export function shouldSkipTvvnDetailFetch(
  card: {
    listingUrl: string;
    cleanDomain?: string | null;
    rawWebsiteUrl?: string | null;
    websiteUrl?: string | null;
    directGmails: Array<unknown>;
    directWorkEmails: Array<unknown>;
  },
  knownIndex?: KnownEntityMemoryIndex
): { skip: boolean; reason: 'KNOWN_IN_DB' | 'COMPLETE_CARD' | 'NEED_DETAIL' } {
  if (knownIndex) {
    const dedupeKey = card.cleanDomain || card.listingUrl;
    if (
      knownIndex.hasTvvnListingId(card.listingUrl) ||
      knownIndex.hasDomain(card.cleanDomain) ||
      Boolean(knownIndex.getSiteId(dedupeKey))
    ) {
      return { skip: true, reason: 'KNOWN_IN_DB' };
    }
  }

  const rawWeb = card.rawWebsiteUrl || '';
  const finalWeb = card.websiteUrl || '';
  const hasCompleteWebsite =
    Boolean(finalWeb) &&
    !rawWeb.includes('..') &&
    !rawWeb.includes('…') &&
    !finalWeb.includes('..');
  const hasExposedEmail = card.directGmails.length > 0 || card.directWorkEmails.length > 0;

  if (hasCompleteWebsite && hasExposedEmail) {
    return { skip: true, reason: 'COMPLETE_CARD' };
  }

  return { skip: false, reason: 'NEED_DETAIL' };
}
