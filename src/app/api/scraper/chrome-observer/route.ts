import { NextRequest, NextResponse } from 'next/server';
import {
  closeAndCleanTempChrome,
  getTempChromeStatus,
  openObserverChrome,
  setChromeObserverKeepOpen,
} from '@/lib/chrome-temp-9222';
import { UI_CONFIG } from '@/config/ui-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const status = await getTempChromeStatus();
    return NextResponse.json(status);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      action?: 'OPEN' | 'CLOSE';
      url?: string;
    };

    if (body.action === 'CLOSE') {
      setChromeObserverKeepOpen(false);
      const status = await closeAndCleanTempChrome();
      return NextResponse.json({ ok: true, status });
    }

    const targetUrl =
      typeof body.url === 'string' && /^https?:\/\//i.test(body.url.trim())
        ? body.url.trim()
        : 'https://diachidoanhnghiep.com/';

    const status = await openObserverChrome(
      targetUrl,
      'Chrome 9222 đã mở sẵn sàng | Bấm Bắt Đầu Quét Tự Động để quan sát trực tiếp'
    );
    return NextResponse.json({ ok: true, status });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
