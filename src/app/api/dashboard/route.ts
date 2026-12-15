import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { syncBackfillGmailsFromDb } from '@/services/gmail-store.service';
import { getSystemSettings } from '@/services/settings.service';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    await syncBackfillGmailsFromDb();
    const settings = await getSystemSettings();

    const [
      totalCompanies,
      totalGmails,
      liveGmails,
      syntaxMxGmails,
      unverifiedGmails,
      invalidGmails,
      cachedQueriesCount,
      totalLeads,
      pendingLeads,
      p1PendingLeads,
      gmailContacts,
      companies,
      leads,
      jobs,
      webhooks,
      runs,
    ] = await Promise.all([
      prisma.company.count(),
      prisma.gmailContact.count({ where: { verifyStatus: { not: 'INVALID' } } }),
      prisma.gmailContact.count({ where: { isLive: true } }),
      prisma.gmailContact.count({ where: { verifyStatus: 'SYNTAX_MX_OK' } }),
      prisma.gmailContact.count({ where: { verifyStatus: 'UNVERIFIED' } }),
      prisma.gmailContact.count({ where: { verifyStatus: 'INVALID' } }),
      prisma.searchQueryCache.count(),
      prisma.lead.count(),
      prisma.lead.count({ where: { enrichStatus: 'PENDING' } }),
      prisma.lead.count({ where: { enrichStatus: 'PENDING', segment: 'P1_MANAGER' } }),
      prisma.gmailContact.findMany({
        orderBy: [{ isLive: 'desc' }, { updatedAt: 'desc' }],
        take: 2000,
        include: {
          company: {
            select: {
              rawName: true,
              website: true,
              googleMapsUrl: true,
            },
          },
        },
      }),
      prisma.company.findMany({
        orderBy: { createdAt: 'desc' },
        take: 1000,
        include: {
          _count: {
            select: { gmailContacts: true },
          },
        },
      }),
      settings.linkedinEnabled
        ? prisma.lead.findMany({
            orderBy: [{ segment: 'asc' }, { createdAt: 'desc' }],
            take: 500,
            include: {
              company: {
                select: {
                  rawName: true,
                  website: true,
                  googleMapsUrl: true,
                },
              },
            },
          })
        : Promise.resolve([]),
      prisma.enrichmentJob.findMany({
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
      prisma.webhookEvent.findMany({
        orderBy: { receivedAt: 'desc' },
        take: 50,
      }),
      prisma.pipelineRun.findMany({
        orderBy: { createdAt: 'desc' },
        take: 60,
      }),
    ]);

    const safeGmailContacts = settings.linkedinEnabled
      ? gmailContacts
      : gmailContacts.map((gc) => {
          const hasLinkedinUrl = Boolean(gc.sourceUrl && /linkedin\.com/i.test(gc.sourceUrl));
          return hasLinkedinUrl
            ? {
                ...gc,
                sourceUrl: null,
              }
            : gc;
        });

    return NextResponse.json({
      settings,
      stats: {
        totalCompanies,
        totalGmails,
        liveGmails,
        syntaxMxGmails,
        unverifiedGmails,
        invalidGmails,
        cachedQueriesCount,
        totalLeads,
        pendingLeads,
        p1PendingLeads,
      },
      gmailContacts: safeGmailContacts,
      companies,
      leads,
      jobs,
      webhooks,
      runs,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Lỗi tải dữ liệu dashboard' },
      { status: 500 }
    );
  }
}
