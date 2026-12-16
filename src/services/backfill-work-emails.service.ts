import { prisma } from '@/lib/prisma';
import { formatTimeLog } from '@/lib/async-queue';
import {
  classifyAndNormalizeAnyEmail,
  isDomainMatchOrSubdomain,
  type EmailType,
} from '@/lib/email-extractor';

export interface BackfillResult {
  sitesScanned: number;
  sitesWithNotes: number;
  candidatesEvaluated: number;
  createdCount: number;
  updatedExistingCount: number;
  skippedAgencySpamCount: number;
  skippedInvalidCount: number;
  totalsByType: {
    CORPORATE: number;
    GMAIL: number;
    OTHER_PROVIDER: number;
    total: number;
  };
  logs: string[];
}

export async function backfillCorporateEmailsFromExistingSites(): Promise<BackfillResult> {
  const sites = await prisma.businessSite.findMany({
    where: {
      OR: [{ workEmailsNote: { not: null } }, { directoryEmail: { not: null } }],
    },
    orderBy: { createdAt: 'asc' },
  });

  const totalSitesCount = await prisma.businessSite.count();

  interface CandidateItem {
    canonicalKey: string;
    email: string;
    emailType: EmailType;
    emailDomain: string;
    foundOrigin: 'COMPANY_WEBSITE' | 'TV247_DIRECT';
    site: (typeof sites)[number];
  }

  const parsedCandidates: CandidateItem[] = [];
  const offDomainSiteTracker = new Map<string, Set<string>>();
  let skippedInvalidCount = 0;

  for (const site of sites) {
    const rawEntries: Array<{ rawText: string | null; origin: 'COMPANY_WEBSITE' | 'TV247_DIRECT' }> = [
      { rawText: site.workEmailsNote, origin: 'COMPANY_WEBSITE' },
      { rawText: site.directoryEmail, origin: 'TV247_DIRECT' },
    ];

    const seenInThisSite = new Set<string>();

    for (const entry of rawEntries) {
      if (!entry.rawText) continue;
      const tokens = entry.rawText
        .split(/[,;\s|]+/)
        .map((t) => t.trim())
        .filter((t) => t.includes('@'));

      for (const token of tokens) {
        const norm = classifyAndNormalizeAnyEmail(token);
        if (!norm.valid) {
          skippedInvalidCount += 1;
          continue;
        }
        if (seenInThisSite.has(norm.canonicalKey)) continue;
        seenInThisSite.add(norm.canonicalKey);

        if (!isDomainMatchOrSubdomain(norm.emailDomain, site.cleanDomain)) {
          let tracker = offDomainSiteTracker.get(norm.canonicalKey);
          if (!tracker) {
            tracker = new Set<string>();
            offDomainSiteTracker.set(norm.canonicalKey, tracker);
          }
          tracker.add(site.cleanDomain || site.id);
        }

        parsedCandidates.push({
          canonicalKey: norm.canonicalKey,
          email: norm.email,
          emailType: norm.emailType,
          emailDomain: norm.emailDomain,
          foundOrigin: entry.origin,
          site,
        });
      }
    }
  }

  let createdCount = 0;
  let updatedExistingCount = 0;
  let skippedAgencySpamCount = 0;

  for (const cand of parsedCandidates) {
    const offDomainCount = offDomainSiteTracker.get(cand.canonicalKey)?.size ?? 0;
    const isOffDomain = !isDomainMatchOrSubdomain(cand.emailDomain, cand.site.cleanDomain);
    if (isOffDomain && offDomainCount >= 4) {
      skippedAgencySpamCount += 1;
      continue;
    }

    const existing = await prisma.businessGmail.findUnique({
      where: { canonicalGmail: cand.canonicalKey },
      select: { id: true, emailType: true, emailDomain: true },
    });

    if (existing) {
      if (existing.emailType !== cand.emailType || existing.emailDomain !== cand.emailDomain) {
        await prisma.businessGmail.update({
          where: { id: existing.id },
          data: {
            emailType: cand.emailType,
            emailDomain: cand.emailDomain,
          },
        });
      }
      updatedExistingCount += 1;
    } else {
      await prisma.businessGmail.create({
        data: {
          canonicalGmail: cand.canonicalKey,
          email: cand.email,
          emailType: cand.emailType,
          emailDomain: cand.emailDomain,
          isCatchAll: false,
          businessId: cand.site.id,
          batchId: cand.site.batchId,
          companyName: cand.site.companyName,
          regionName: cand.site.regionName,
          categoryName: cand.site.categoryName,
          phone: cand.site.phone,
          address: cand.site.address,
          websiteUrl: cand.site.websiteUrl,
          foundOnUrl:
            cand.foundOrigin === 'TV247_DIRECT'
              ? cand.site.tv247ListingUrl
              : cand.site.websiteUrl || cand.site.tv247ListingUrl,
          foundOrigin: cand.foundOrigin,
          verifyStatus: 'UNVERIFIED',
        },
      });
      createdCount += 1;
    }
  }

  // Ensure all pre-existing BusinessGmail rows have accurate emailType & emailDomain
  const existingRows = await prisma.businessGmail.findMany({
    select: { id: true, email: true, emailType: true, emailDomain: true },
  });
  for (const row of existingRows) {
    const norm = classifyAndNormalizeAnyEmail(row.email);
    if (norm.valid && (row.emailType !== norm.emailType || row.emailDomain !== norm.emailDomain)) {
      await prisma.businessGmail.update({
        where: { id: row.id },
        data: { emailType: norm.emailType, emailDomain: norm.emailDomain },
      });
    }
  }

  // Recompute gmailsFound counters on all ScrapeBatch records
  const batches = await prisma.scrapeBatch.findMany({ select: { id: true } });
  for (const b of batches) {
    const count = await prisma.businessGmail.count({ where: { batchId: b.id } });
    await prisma.scrapeBatch.update({
      where: { id: b.id },
      data: { gmailsFound: count },
    });
  }

  const [corpCount, gmailCount, otherCount, totalCount] = await Promise.all([
    prisma.businessGmail.count({ where: { emailType: 'CORPORATE' } }),
    prisma.businessGmail.count({ where: { emailType: 'GMAIL' } }),
    prisma.businessGmail.count({ where: { emailType: 'OTHER_PROVIDER' } }),
    prisma.businessGmail.count(),
  ]);

  const logs = [
    formatTimeLog(
      `Đồng bộ Email công ty hoàn tất: quét ${sites.length}/${totalSitesCount} DN có ghi chú email -> thêm mới ${createdCount} email, giữ nguyên/cập nhật ${updatedExistingCount} email, lọc bỏ ${skippedAgencySpamCount} agency spam.`
    ),
    formatTimeLog(
      `Tổng kho sau đồng bộ: ${totalCount} email (${corpCount} Email công ty | ${gmailCount} @gmail.com | ${otherCount} Yahoo/Outlook/Khác).`
    ),
  ];

  return {
    sitesScanned: totalSitesCount,
    sitesWithNotes: sites.length,
    candidatesEvaluated: parsedCandidates.length,
    createdCount,
    updatedExistingCount,
    skippedAgencySpamCount,
    skippedInvalidCount,
    totalsByType: {
      CORPORATE: corpCount,
      GMAIL: gmailCount,
      OTHER_PROVIDER: otherCount,
      total: totalCount,
    },
    logs,
  };
}
