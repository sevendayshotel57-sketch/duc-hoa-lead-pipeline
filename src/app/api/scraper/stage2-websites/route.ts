import { NextRequest, NextResponse } from 'next/server';
import { crawlPendingWebsitesBatch } from '@/services/website-crawler.service';
import { APP_FEATURES, UI_CONFIG } from '@/config/ui-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      batchId?: string;
      limit?: number;
      useChrome9222?: boolean;
    };

    const result = await crawlPendingWebsitesBatch({
      batchId: body.batchId || undefined,
      limit: body.limit ?? APP_FEATURES.websiteBatchSize,
      useChrome9222: Boolean(body.useChrome9222),
    });

    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
