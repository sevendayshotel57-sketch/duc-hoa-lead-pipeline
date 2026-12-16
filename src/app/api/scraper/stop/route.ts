import { NextRequest, NextResponse } from 'next/server';
import { requestGlobalStop, resetGlobalStop } from '@/lib/async-queue';
import { closeAndCleanTempChrome } from '@/lib/chrome-temp-9222';
import { UI_CONFIG } from '@/config/ui-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      action?: 'STOP' | 'RESET' | 'CLOSE_CHROME';
    };

    if (body.action === 'CLOSE_CHROME') {
      const chromeStatus = await closeAndCleanTempChrome();
      return NextResponse.json({ ok: true, chromeStatus });
    }

    if (body.action === 'RESET') {
      resetGlobalStop();
      return NextResponse.json({ ok: true, stopped: false });
    }

    requestGlobalStop();
    return NextResponse.json({ ok: true, stopped: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
