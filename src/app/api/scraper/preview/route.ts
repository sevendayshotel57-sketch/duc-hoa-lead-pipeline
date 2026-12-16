import { NextRequest, NextResponse } from 'next/server';
import { previewTrangVang247 } from '@/services/trangvang247.service';
import { tv247OriginGate, type Tv247PaceMode } from '@/lib/async-queue';
import { UI_CONFIG } from '@/config/ui-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      provinceSlug?: string;
      categorySlug?: string;
      keyword?: string;
      directUrl?: string;
      useChrome9222?: boolean;
      tv247PaceMode?: Tv247PaceMode;
    };

    if (body.tv247PaceMode === 'MULTI_MACHINE_SAFE' || body.tv247PaceMode === 'SINGLE_MACHINE') {
      tv247OriginGate.setMode(body.tv247PaceMode);
    }

    const result = await previewTrangVang247({
      provinceSlug: body.provinceSlug?.trim() || undefined,
      categorySlug: body.categorySlug?.trim() || undefined,
      keyword: body.keyword?.trim() || undefined,
      directUrl: body.directUrl?.trim() || undefined,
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
