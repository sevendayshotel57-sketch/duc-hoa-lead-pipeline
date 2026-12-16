import { NextRequest, NextResponse } from 'next/server';
import { previewTrangVang247 } from '@/services/trangvang247.service';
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
    };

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
