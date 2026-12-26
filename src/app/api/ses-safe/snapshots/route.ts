import { NextRequest, NextResponse } from 'next/server';
import { createSesSnapshot, listSesSnapshots } from '@/services/ses-snapshot.service';
import { UI_CONFIG } from '@/config/ui-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const snapshots = listSesSnapshots();
    return NextResponse.json({ snapshots }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as { reason?: string };
    const created = await createSesSnapshot(body.reason || 'manual-snapshot-tab3');
    const snapshots = listSesSnapshots();
    return NextResponse.json({ created, snapshots });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
