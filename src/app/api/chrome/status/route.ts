import { NextResponse } from 'next/server';
import { getChromeObserverStatus } from '@/lib/chrome-observer';
import { UI_CONFIG } from '@/config/ui-config';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  try {
    const status = await getChromeObserverStatus();
    return NextResponse.json(status);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
