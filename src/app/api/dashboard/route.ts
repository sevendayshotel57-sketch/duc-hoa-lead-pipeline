import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getTempChromeStatus } from '@/lib/chrome-temp-9222';
import { buildGmailWhereClause } from '@/services/export-rollback.service';
import { UI_CONFIG } from '@/config/ui-config';
import type { GmailFoundOriginFilter, SesTierFilterMode } from '@/types/tv247';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;

    const siteSource = sp.get('siteSource') || 'ALL';
    const siteRegion = sp.get('siteRegion') || 'ALL';
    const siteCategory = sp.get('siteCategory') || 'ALL';
    const siteStatus = sp.get('siteStatus') || 'ALL';
    const siteQ = sp.get('siteQ')?.trim() || '';

    const gmailEmailType = (sp.get('gmailEmailType') || 'ALL') as
      | 'ALL'
      | 'CORPORATE'
      | 'GMAIL'
      | 'OTHER_PROVIDER';
    const gmailRegion = sp.get('gmailRegion') || 'ALL';
    const gmailCategory = sp.get('gmailCategory') || 'ALL';
    const gmailStatusMode = (sp.get('gmailStatusMode') || 'ALL_USABLE') as
      | 'ALL_USABLE'
      | 'ALL_VALID'
      | 'LIVE'
      | 'CATCH_ALL_OR_MX'
      | 'UNVERIFIED'
      | 'DEAD';
    const gmailOrigin = (sp.get('gmailOrigin') || 'ALL') as GmailFoundOriginFilter;
    const rawSesTier = sp.get('gmailSesTier') || 'ALL';
    const gmailSesTier: SesTierFilterMode =
      rawSesTier === 'SAFE_TIER_1' ||
      rawSesTier === 'RISKY_TIER_2' ||
      rawSesTier === 'DEAD_REJECTED' ||
      rawSesTier === 'UNSCANNED'
        ? rawSesTier
        : 'ALL';
    const gmailQ = sp.get('gmailQ')?.trim() || '';

    const [
      totalCompanies,
      withWebsiteCount,
      pendingWebsitesCount,
      workEmailOnlyCount,
      webDeadCount,
      totalGmailsCount,
      totalRawGmailsCount,
      corporateEmailsCount,
      gmailOnlyCount,
      otherProviderEmailsCount,
      liveGmailsCount,
      catchAllEmailsCount,
      syntaxMxOkCount,
      deadGmailsCount,
      fromWebsiteGmailsCount,
      fromTv247GmailsCount,
      unverifiedGmailsCount,
      batchesCount,
      sesSafeTier1Count,
      sesRiskyTier2Count,
      sesDeadRejectedCount,
      sesUnscannedCount,
      distinctSiteRegions,
      distinctSiteCategories,
      distinctGmailRegions,
      distinctGmailCategories,
      batches,
      chromeStatus,
    ] = await Promise.all([
      prisma.businessSite.count(),
      prisma.businessSite.count({ where: { websiteUrl: { not: null } } }),
      prisma.businessSite.count({
        where: { webCrawlStatus: 'PENDING', websiteUrl: { not: null } },
      }),
      prisma.businessSite.count({ where: { webCrawlStatus: 'DONE_WORK_EMAIL_ONLY' } }),
      prisma.businessSite.count({ where: { webCrawlStatus: 'WEB_DEAD' } }),
      prisma.businessGmail.count({ where: { verifyStatus: { not: 'DEAD' } } }),
      prisma.businessGmail.count(),
      prisma.businessGmail.count({
        where: { emailType: 'CORPORATE', verifyStatus: { not: 'DEAD' } },
      }),
      prisma.businessGmail.count({
        where: { emailType: 'GMAIL', verifyStatus: { not: 'DEAD' } },
      }),
      prisma.businessGmail.count({
        where: { emailType: 'OTHER_PROVIDER', verifyStatus: { not: 'DEAD' } },
      }),
      prisma.businessGmail.count({ where: { verifyStatus: 'LIVE' } }),
      prisma.businessGmail.count({ where: { verifyStatus: 'CATCH_ALL' } }),
      prisma.businessGmail.count({ where: { verifyStatus: 'SYNTAX_MX_OK' } }),
      prisma.businessGmail.count({ where: { verifyStatus: 'DEAD' } }),
      prisma.businessGmail.count({
        where: { foundOrigin: 'COMPANY_WEBSITE', verifyStatus: { not: 'DEAD' } },
      }),
      prisma.businessGmail.count({
        where: { foundOrigin: 'TV247_DIRECT', verifyStatus: { not: 'DEAD' } },
      }),
      prisma.businessGmail.count({
        where: { verifyStatus: { in: ['UNVERIFIED', 'TEMP_DEFERRED'] } },
      }),
      prisma.scrapeBatch.count({ where: { status: { not: 'ROLLED_BACK' } } }),
      prisma.businessGmail.count({ where: { sesTier: 'SAFE_TIER_1' } }),
      prisma.businessGmail.count({ where: { sesTier: 'RISKY_TIER_2' } }),
      prisma.businessGmail.count({ where: { sesTier: 'DEAD_REJECTED' } }),
      prisma.businessGmail.count({ where: { sesTier: 'UNSCANNED' } }),
      prisma.businessSite.findMany({
        distinct: ['regionName'],
        select: { regionName: true },
        orderBy: { regionName: 'asc' },
      }),
      prisma.businessSite.findMany({
        distinct: ['categoryName'],
        select: { categoryName: true },
        orderBy: { categoryName: 'asc' },
      }),
      prisma.businessGmail.findMany({
        distinct: ['regionName'],
        select: { regionName: true },
        orderBy: { regionName: 'asc' },
      }),
      prisma.businessGmail.findMany({
        distinct: ['categoryName'],
        select: { categoryName: true },
        orderBy: { categoryName: 'asc' },
      }),
      prisma.scrapeBatch.findMany({
        orderBy: { createdAt: 'desc' },
        take: 40,
      }),
      getTempChromeStatus(),
    ]);

    const siteAnd: Array<Record<string, unknown>> = [];
    if (siteSource !== 'ALL') siteAnd.push({ sourceDirectory: siteSource });
    if (siteRegion !== 'ALL') siteAnd.push({ regionName: siteRegion });
    if (siteCategory !== 'ALL') siteAnd.push({ categoryName: siteCategory });
    if (siteStatus !== 'ALL') siteAnd.push({ webCrawlStatus: siteStatus });
    if (siteQ) {
      siteAnd.push({
        OR: [
          { companyName: { contains: siteQ } },
          { cleanDomain: { contains: siteQ } },
          { workEmailsNote: { contains: siteQ } },
          { phone: { contains: siteQ } },
          { address: { contains: siteQ } },
        ],
      });
    }

    const [sites, gmails] = await Promise.all([
      prisma.businessSite.findMany({
        where: siteAnd.length > 0 ? { AND: siteAnd } : {},
        include: {
          gmails: {
            select: {
              id: true,
              email: true,
              emailType: true,
              emailDomain: true,
              verifyStatus: true,
              foundOnUrl: true,
            },
          },
        },
        orderBy: [{ createdAt: 'desc' }],
        take: 250,
      }),
      prisma.businessGmail.findMany({
        where: buildGmailWhereClause({
          emailType: gmailEmailType,
          regionName: gmailRegion,
          categoryName: gmailCategory,
          statusMode: gmailStatusMode,
          origin: gmailOrigin,
          sesTier: gmailSesTier,
          q: gmailQ,
        }),
        orderBy: [{ verifyStatus: 'asc' }, { createdAt: 'desc' }],
        take: 500,
      }),
    ]);

    const usableEmailsCount = liveGmailsCount + catchAllEmailsCount + syntaxMxOkCount;

    return NextResponse.json({
      funnel: {
        totalCompanies,
        withWebsiteCount,
        pendingWebsitesCount,
        workEmailOnlyCount,
        webDeadCount,
        totalGmailsCount,
        totalRawGmailsCount,
        corporateEmailsCount,
        gmailOnlyCount,
        otherProviderEmailsCount,
        liveGmailsCount,
        catchAllEmailsCount,
        syntaxMxOkCount,
        usableEmailsCount,
        deadGmailsCount,
        fromWebsiteGmailsCount,
        fromTv247GmailsCount,
        unverifiedGmailsCount,
        batchesCount,
        sesSafeTier1Count,
        sesRiskyTier2Count,
        sesDeadRejectedCount,
        sesUnscannedCount,
      },
      filterOptions: {
        siteRegions: distinctSiteRegions.map((r) => r.regionName),
        siteCategories: distinctSiteCategories.map((c) => c.categoryName),
        gmailRegions: distinctGmailRegions.map((r) => r.regionName),
        gmailCategories: distinctGmailCategories.map((c) => c.categoryName),
      },
      sites,
      gmails,
      batches,
      chromeStatus,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
