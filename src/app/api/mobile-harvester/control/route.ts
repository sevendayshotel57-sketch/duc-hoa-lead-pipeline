import { NextRequest, NextResponse } from 'next/server';
import {
  getHarvesterStatus,
  pauseHarvester,
  resetHarvesterCheckpoint,
  resumeHarvester,
  startHarvester,
  stopHarvester,
} from '@/services/mobile-harvester-runner.service';
import type { MobileHarvesterConfig } from '@/types/tv247';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      action?: string;
      config?: MobileHarvesterConfig;
      resumeFromCheckpoint?: boolean;
    };

    const action = body.action || '';

    if (action === 'start') {
      if (!body.config) {
        return NextResponse.json({ error: 'Thiếu cấu hình config.' }, { status: 400 });
      }
      await startHarvester(body.config, body.resumeFromCheckpoint !== false);
    } else if (action === 'pause') {
      pauseHarvester();
    } else if (action === 'resume') {
      resumeHarvester();
    } else if (action === 'stop') {
      stopHarvester();
    } else if (action === 'reset_checkpoint') {
      await resetHarvesterCheckpoint();
    } else {
      return NextResponse.json({ error: 'Hành động không hợp lệ.' }, { status: 400 });
    }

    const status = await getHarvesterStatus();
    return NextResponse.json(status, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    console.error('[api/mobile-harvester/control] error:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Lỗi điều khiển tiến trình.' },
      { status: 400 }
    );
  }
}
