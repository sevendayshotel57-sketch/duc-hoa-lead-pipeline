import { NextRequest, NextResponse } from 'next/server';
import { isMockMode } from '@/lib/rate-limiter';
import { triggerMockCallbackForRequest } from '@/services/signalhire.service';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  if (!isMockMode()) {
    return NextResponse.json(
      { error: 'Mock callback chỉ hoạt động khi MOCK_EXTERNAL_APIS="true".' },
      { status: 403 }
    );
  }

  try {
    const body = (await request.json().catch(() => ({}))) as { requestId?: string };
    let targetRequestId = body.requestId;

    if (!targetRequestId) {
      const latestOpenJob = await prisma.enrichmentJob.findFirst({
        where: { status: { in: ['SUBMITTED', 'CALLBACK_RECEIVED'] } },
        orderBy: { createdAt: 'desc' },
      });
      targetRequestId = latestOpenJob?.requestId;
    }

    if (!targetRequestId) {
      return NextResponse.json(
        { error: 'Không có EnrichmentJob nào đang chờ callback.' },
        { status: 404 }
      );
    }

    const result = await triggerMockCallbackForRequest(targetRequestId);
    return NextResponse.json({
      requestId: targetRequestId,
      ...result,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Lỗi giả lập mock callback' },
      { status: 500 }
    );
  }
}
