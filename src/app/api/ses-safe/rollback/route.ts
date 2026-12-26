import { NextRequest, NextResponse } from 'next/server';
import { restoreSesSnapshot } from '@/services/ses-snapshot.service';
import { UI_CONFIG } from '@/config/ui-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      fileName?: string;
      restoreExclusions?: boolean;
    };
    const result = await restoreSesSnapshot(body.fileName, {
      restoreExclusions: Boolean(body.restoreExclusions),
    });
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 400 }
    );
  }
}
