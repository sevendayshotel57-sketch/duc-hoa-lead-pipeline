import { NextRequest, NextResponse } from 'next/server';
import { getDryRunSummary } from '@/services/signalhire.service';
import { LinkedinChannelLockedError } from '@/services/settings.service';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const zoneCodesParam = searchParams.get('zoneCodes');
    const segmentsParam = searchParams.get('segments');

    const zoneCodes = zoneCodesParam
      ? zoneCodesParam.split(',').map((s) => s.trim()).filter(Boolean)
      : undefined;
    const segments = segmentsParam
      ? segmentsParam.split(',').map((s) => s.trim()).filter(Boolean)
      : undefined;

    const summary = await getDryRunSummary({ zoneCodes, segments });
    return NextResponse.json(summary);
  } catch (err) {
    if (err instanceof LinkedinChannelLockedError) {
      return NextResponse.json({ error: err.message, locked: true }, { status: 403 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Lỗi tải thống kê Dry-run' },
      { status: 500 }
    );
  }
}
