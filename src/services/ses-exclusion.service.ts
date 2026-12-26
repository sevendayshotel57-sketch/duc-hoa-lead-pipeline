import * as XLSX from 'xlsx';
import { ensureSqliteWalMode, prisma } from '@/lib/prisma';
import { PUBLIC_FREE_EMAIL_DOMAINS, SES_SAFE_LIMITS } from '@/config/email-filter-rules';
import type { ExclusionSourceType, ExclusionStatsSummary } from '@/types/tv247';

const ZERO_WIDTH_AND_CTRL_REGEX = /[\u200B-\u200D\uFEFF\u00AD\u2060\u0000-\u001F\u007F]/g;
const ZERO_WIDTH_ONLY_REGEX = /[\u200B-\u200D\uFEFF\u00AD\u2060]/g;

/**
 * Strictly normalize any email string:
 * - Strip zero-width, BOM, soft-hyphen, and control characters
 * - Trim and lowercase
 * - Strip mailto: prefix and query/hash fragments
 * - Strip leading/trailing punctuation like dots, commas, semicolons, quotes, brackets
 */
export function normalizeStrictEmail(raw: string): string {
  if (!raw) return '';
  return String(raw)
    .replace(ZERO_WIDTH_AND_CTRL_REGEX, '')
    .trim()
    .toLowerCase()
    .replace(/^mailto:/i, '')
    .split(/[?#]/)[0]
    .replace(/^[,;:)>\]"'<(\[]+/, '')
    .replace(/[.,;:)>\]"'<(\[]+$/, '')
    .trim();
}

export function extractDomainFromNormalizedEmail(email: string): string {
  const atIdx = email.lastIndexOf('@');
  if (atIdx <= 0 || atIdx === email.length - 1) return '';
  return email.slice(atIdx + 1).trim().toLowerCase();
}

function isPlausibleExclusionEmail(email: string): boolean {
  const atIdx = email.indexOf('@');
  if (atIdx <= 0 || atIdx !== email.lastIndexOf('@')) return false;
  const local = email.slice(0, atIdx);
  const domain = email.slice(atIdx + 1);
  if (!local || !domain || !domain.includes('.')) return false;
  if (/\s/.test(email)) return false;
  return true;
}

export function extractNormalizedEmailsFromText(text: string): string[] {
  if (!text) return [];
  const cleanedText = text.replace(ZERO_WIDTH_ONLY_REGEX, '');
  const seen = new Set<string>();
  const out: string[] = [];

  const tokens = cleanedText.split(/[\r\n,;\t\s"']+/);
  for (const token of tokens) {
    if (!token || !token.includes('@')) continue;
    const norm = normalizeStrictEmail(token);
    if (!isPlausibleExclusionEmail(norm)) continue;
    if (seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
  }

  return out;
}

export function extractNormalizedEmailsFromFile(buffer: Buffer, fileName: string): string[] {
  const lowerName = (fileName || '').toLowerCase();
  if (lowerName.endsWith('.xlsx') || lowerName.endsWith('.xls')) {
    const workbook = XLSX.read(buffer, { type: 'buffer' });
    const seen = new Set<string>();
    const out: string[] = [];

    for (const sheetName of workbook.SheetNames) {
      const sheet = workbook.Sheets[sheetName];
      if (!sheet) continue;
      const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false });
      for (const row of rows) {
        if (!Array.isArray(row)) continue;
        for (const cell of row) {
          if (cell == null) continue;
          const str = String(cell);
          if (!str.includes('@')) continue;
          for (const email of extractNormalizedEmailsFromText(str)) {
            if (seen.has(email)) continue;
            seen.add(email);
            out.push(email);
          }
        }
      }
    }
    return out;
  }

  const text = buffer.toString('utf8').replace(/^\uFEFF/, '');
  return extractNormalizedEmailsFromText(text);
}

export async function importExclusions(params: {
  emails: string[];
  sourceType: ExclusionSourceType;
  sourceLabel?: string;
}): Promise<{
  importedCount: number;
  updatedCount: number;
  uniqueParsed: number;
  stats: ExclusionStatsSummary;
}> {
  await ensureSqliteWalMode();

  const seen = new Set<string>();
  const normalizedList: string[] = [];
  for (const raw of params.emails) {
    const norm = normalizeStrictEmail(raw);
    if (!isPlausibleExclusionEmail(norm)) continue;
    if (seen.has(norm)) continue;
    seen.add(norm);
    normalizedList.push(norm);
  }

  const label = params.sourceLabel?.trim() || params.sourceType;
  const chunkSize = SES_SAFE_LIMITS.dbFlushBatchSize;
  let importedCount = 0;
  let updatedCount = 0;

  const existingAll = await prisma.emailExclusion.findMany({
    select: { email: true, sourceType: true },
  });
  const existingMap = new Map(existingAll.map((r) => [r.email, r.sourceType]));

  const toCreate: Array<{
    email: string;
    emailDomain: string;
    sourceType: string;
    sourceLabel: string;
  }> = [];
  const toUpgradeBounce: string[] = [];

  for (const email of normalizedList) {
    const existingType = existingMap.get(email);
    if (!existingType) {
      toCreate.push({
        email,
        emailDomain: extractDomainFromNormalizedEmail(email),
        sourceType: params.sourceType,
        sourceLabel: label,
      });
    } else if (
      params.sourceType === 'HARD_BOUNCE_SUPPRESSION' &&
      existingType !== 'HARD_BOUNCE_SUPPRESSION'
    ) {
      toUpgradeBounce.push(email);
    }
  }

  for (let i = 0; i < toCreate.length; i += chunkSize) {
    const chunk = toCreate.slice(i, i + chunkSize);
    await prisma.$transaction(
      chunk.map((item) =>
        prisma.emailExclusion.upsert({
          where: { email: item.email },
          update: {},
          create: item,
        })
      )
    );
    importedCount += chunk.length;
  }

  for (let i = 0; i < toUpgradeBounce.length; i += chunkSize) {
    const chunk = toUpgradeBounce.slice(i, i + chunkSize);
    await prisma.emailExclusion.updateMany({
      where: { email: { in: chunk } },
      data: {
        sourceType: 'HARD_BOUNCE_SUPPRESSION',
        sourceLabel: label,
      },
    });
    updatedCount += chunk.length;
  }

  const stats = await getExclusionStats();
  return {
    importedCount,
    updatedCount,
    uniqueParsed: normalizedList.length,
    stats,
  };
}

export async function clearExclusions(
  sourceType: ExclusionSourceType | 'ALL'
): Promise<{ deletedCount: number; stats: ExclusionStatsSummary }> {
  await ensureSqliteWalMode();
  const res =
    sourceType === 'ALL'
      ? await prisma.emailExclusion.deleteMany({})
      : await prisma.emailExclusion.deleteMany({ where: { sourceType } });
  const stats = await getExclusionStats();
  return { deletedCount: res.count, stats };
}

export interface ExclusionLookup {
  sentSet: Set<string>;
  hardBounceSet: Set<string>;
  /** Corporate domains with >= hardBounceDomainThreshold hard bounces */
  penalizedDomainMap: Map<string, number>;
  /** Raw hard bounce counts per private corporate domain */
  domainBounceCounts: Map<string, number>;
}

export async function loadExclusionLookup(): Promise<ExclusionLookup> {
  const rows = await prisma.emailExclusion.findMany({
    select: { email: true, emailDomain: true, sourceType: true },
  });

  const sentSet = new Set<string>();
  const hardBounceSet = new Set<string>();
  const domainBounceCounts = new Map<string, number>();

  for (const row of rows) {
    const norm = normalizeStrictEmail(row.email);
    const domain = row.emailDomain?.toLowerCase().trim() || extractDomainFromNormalizedEmail(norm);
    if (row.sourceType === 'HARD_BOUNCE_SUPPRESSION') {
      hardBounceSet.add(norm);
      if (domain && !PUBLIC_FREE_EMAIL_DOMAINS.has(domain)) {
        domainBounceCounts.set(domain, (domainBounceCounts.get(domain) || 0) + 1);
      }
    } else {
      sentSet.add(norm);
    }
  }

  const penalizedDomainMap = new Map<string, number>();
  for (const [domain, count] of domainBounceCounts.entries()) {
    if (count >= SES_SAFE_LIMITS.hardBounceDomainThreshold) {
      penalizedDomainMap.set(domain, count);
    }
  }

  return {
    sentSet,
    hardBounceSet,
    penalizedDomainMap,
    domainBounceCounts,
  };
}

export async function getExclusionStats(): Promise<ExclusionStatsSummary> {
  const lookup = await loadExclusionLookup();
  const penalizedCorporateDomains = Array.from(lookup.penalizedDomainMap.entries())
    .map(([domain, bounceCount]) => ({ domain, bounceCount }))
    .sort((a, b) => b.bounceCount - a.bounceCount)
    .slice(0, 100);

  return {
    totalSentHistory: lookup.sentSet.size,
    totalHardBounce: lookup.hardBounceSet.size,
    totalExcluded: lookup.sentSet.size + lookup.hardBounceSet.size,
    penalizedCorporateDomains,
  };
}
