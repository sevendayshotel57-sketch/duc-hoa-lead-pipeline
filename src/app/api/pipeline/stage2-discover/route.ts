import { NextRequest, NextResponse } from 'next/server';
import { runStage2Discover } from '@/services/serper.service';
import { LinkedinChannelLockedError } from '@/services/settings.service';
import { UI_CONFIG } from '@/config/ui-config';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as {
      zoneCodes?: string[];
      enableSignalHireSearch?: boolean;
      rescanEmptyDiscovered?: boolean;
    };

    const zoneCodes = Array.isArray(body.zoneCodes) ? body.zoneCodes.filter(Boolean) : [];
    if (zoneCodes.length === 0) {
      return NextResponse.json(
        { error: UI_CONFIG.errors.selectAtLeastOneZone },
        { status: 400 }
      );
    }

    const result = await runStage2Discover({
      zoneCodes,
      enableSignalHireSearch: body.enableSignalHireSearch,
      rescanEmptyDiscovered: body.rescanEmptyDiscovered,
    });

    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof LinkedinChannelLockedError) {
      return NextResponse.json({ error: err.message, locked: true }, { status: 403 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
