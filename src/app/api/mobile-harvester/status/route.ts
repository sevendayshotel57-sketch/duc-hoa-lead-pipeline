import { NextResponse } from 'next/server';
import { getHarvesterStatus } from '@/services/mobile-harvester-runner.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const status = await getHarvesterStatus();
    return NextResponse.json(status, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    console.error('[api/mobile-harvester/status] error:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Lỗi lấy trạng thái.' },
      { status: 500 }
    );
  }
}
