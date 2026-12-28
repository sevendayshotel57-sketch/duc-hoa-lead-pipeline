import { NextRequest, NextResponse } from 'next/server';
import {
  getVerifierEngineStatus,
  pauseVerifierEngine,
  resumeVerifierEngine,
  startVerifierEngine,
  stopVerifierEngine,
  verifyPendingGmailsBatch,
} from '@/services/gmail-verifier.service';
import { APP_FEATURES, UI_CONFIG } from '@/config/ui-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return NextResponse.json(getVerifierEngineStatus());
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      action?: 'START' | 'PAUSE' | 'RESUME' | 'STOP';
      batchId?: string;
      regionName?: string;
      emailType?: 'ALL' | 'CORPORATE' | 'GMAIL' | 'OTHER_PROVIDER';
      reverifyAll?: boolean;
      limit?: number;
      corpConcurrency?: number;
      gmailConcurrency?: number;
    };

    if (body.action === 'START') {
      const result = await startVerifierEngine({
        emailType: body.emailType || 'ALL',
        regionName: body.regionName || undefined,
        batchId: body.batchId || undefined,
        reverifyAll: Boolean(body.reverifyAll),
        corpConcurrency: body.corpConcurrency,
        gmailConcurrency: body.gmailConcurrency,
      });
      if (result.alreadyRunning) {
        return NextResponse.json(result, { status: 409 });
      }
      return NextResponse.json(result);
    }

    if (body.action === 'PAUSE') {
      return NextResponse.json({ ok: true, status: pauseVerifierEngine() });
    }

    if (body.action === 'RESUME') {
      return NextResponse.json({ ok: true, status: resumeVerifierEngine() });
    }

    if (body.action === 'STOP') {
      return NextResponse.json({ ok: true, status: await stopVerifierEngine() });
    }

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
