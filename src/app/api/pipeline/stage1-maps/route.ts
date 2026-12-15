import { NextRequest, NextResponse } from 'next/server';
import { runStage1Maps } from '@/services/serper.service';
import { UI_CONFIG } from '@/config/ui-config';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as {
      zoneCodes?: string[];
      keywords?: string[];
      maxPagesPerQuery?: number;
      enableWebsiteScrape?: boolean;
    };

    const zoneCodes = Array.isArray(body.zoneCodes) ? body.zoneCodes.filter(Boolean) : [];
    const keywords = Array.isArray(body.keywords) ? body.keywords.filter(Boolean) : [];

    if (zoneCodes.length === 0) {
      return NextResponse.json(
        { error: UI_CONFIG.errors.selectAtLeastOneZone },
        { status: 400 }
      );
    }
    if (keywords.length === 0) {
      return NextResponse.json(
        { error: UI_CONFIG.errors.selectAtLeastOneKeyword },
        { status: 400 }
      );
    }

    const result = await runStage1Maps({
      zoneCodes,
      keywords,
      maxPagesPerQuery: body.maxPagesPerQuery,
      enableWebsiteScrape: body.enableWebsiteScrape,
    });

    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
