import { NextRequest, NextResponse } from 'next/server';
import { requestGlobalStop, resetGlobalStop } from '@/lib/async-queue';
import { closeAndCleanTempChrome, closeTempChrome9222IfRunning } from '@/lib/chrome-temp-9222';
import {
  pauseTurboPipeline,
  resumeTurboPipeline,
  stopTurboPipeline,
} from '@/services/turbo-engine.service';
import { UI_CONFIG } from '@/config/ui-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      action?: 'STOP' | 'RESET' | 'CLOSE_CHROME' | 'PAUSE' | 'RESUME';
    };

    if (body.action === 'CLOSE_CHROME') {
      const chromeStatus = await closeAndCleanTempChrome();
      return NextResponse.json({ ok: true, chromeStatus });
    }

    if (body.action === 'RESET') {
      resetGlobalStop();
      return NextResponse.json({ ok: true, stopped: false });
    }

    if (body.action === 'PAUSE') {
      const status = pauseTurboPipeline();
      return NextResponse.json({ ok: true, paused: true, status });
    }

    if (body.action === 'RESUME') {
      const status = resumeTurboPipeline();
      return NextResponse.json({ ok: true, paused: false, status });
    }

    requestGlobalStop();
    const status = await stopTurboPipeline();
    await closeTempChrome9222IfRunning().catch(() => {});
    return NextResponse.json({ ok: true, stopped: true, status });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
