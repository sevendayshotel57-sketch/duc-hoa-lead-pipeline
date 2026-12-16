import { NextRequest, NextResponse } from 'next/server';
import { verifyPendingGmailsBatch } from '@/services/gmail-verifier.service';
import { APP_FEATURES, UI_CONFIG } from '@/config/ui-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      batchId?: string;
      emailType?: 'ALL' | 'CORPORATE' | 'GMAIL' | 'OTHER_PROVIDER';
      reverifyAll?: boolean;
      limit?: number;
    };

    const result = await verifyPendingGmailsBatch({
      batchId: body.batchId || undefined,
      emailType: body.emailType || 'ALL',
      reverifyAll: Boolean(body.reverifyAll),
      limit: body.limit ?? APP_FEATURES.verifyBatchSize,
    });

    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
