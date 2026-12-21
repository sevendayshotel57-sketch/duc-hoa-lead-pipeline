import { NextRequest, NextResponse } from 'next/server';
import {
  isTvvnChromeBridgeReady,
  openTvvnCloudflareBridge,
} from '@/lib/chrome-temp-9222';
import { UI_CONFIG } from '@/config/ui-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const status = await isTvvnChromeBridgeReady();
    return NextResponse.json(status, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as { url?: string };
    const targetUrl =
      typeof body.url === 'string' && body.url.trim().startsWith('http')
        ? body.url.trim()
        : 'https://www.trangvangvietnam.com/';
    const status = await openTvvnCloudflareBridge(targetUrl);
    const bridge = await isTvvnChromeBridgeReady();
    return NextResponse.json({
      ok: true,
      chrome: status,
      bridge,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
