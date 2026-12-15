import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { isMockMode } from '@/lib/rate-limiter';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const [
      totalCompanies,
      totalLeads,
      pendingLeads,
      inProgressLeads,
      enrichedLeads,
      validGmails,
      companies,
      leads,
      jobs,
      webhooks,
      runs,
    ] = await Promise.all([
      prisma.company.count(),
      prisma.lead.count(),
      prisma.lead.count({ where: { enrichStatus: 'PENDING' } }),
      prisma.lead.count({ where: { enrichStatus: 'IN_PROGRESS' } }),
      prisma.lead.count({ where: { enrichStatus: 'ENRICHED' } }),
      prisma.lead.count({ where: { readyForOutreach: true } }),
      prisma.company.findMany({
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
      prisma.lead.findMany({
        orderBy: [{ readyForOutreach: 'desc' }, { createdAt: 'desc' }],
        take: 300,
        include: {
          company: {
            select: {
              rawName: true,
              website: true,
              publicGmail: true,
            },
          },
        },
      }),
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
        take: 50,
      }),
    ]);

    return NextResponse.json({
      mode: isMockMode() ? 'MOCK' : 'LIVE',
      stats: {
        totalCompanies,
        totalLeads,
        pendingLeads,
        inProgressLeads,
        enrichedLeads,
        validGmails,
      },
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
