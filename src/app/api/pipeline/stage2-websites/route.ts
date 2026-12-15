import { NextRequest, NextResponse } from 'next/server';
import { runStage2WebsitesAndMissingDiscovery } from '@/services/serper.service';
import { UI_CONFIG } from '@/config/ui-config';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      zoneCodes?: string[];
      maxCompanies?: number;
      forceRecrawl?: boolean;
    };

    const zoneCodes = Array.isArray(body.zoneCodes) ? body.zoneCodes.filter(Boolean) : [];
    if (zoneCodes.length === 0) {
      return NextResponse.json(
        { error: UI_CONFIG.errors.selectAtLeastOneZone },
        { status: 400 }
      );
    }

    const result = await runStage2WebsitesAndMissingDiscovery({
      zoneCodes,
      maxCompanies: typeof body.maxCompanies === 'number' ? body.maxCompanies : undefined,
      forceRecrawl: Boolean(body.forceRecrawl),
    });

    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
