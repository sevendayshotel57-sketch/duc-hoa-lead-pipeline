import { NextRequest, NextResponse } from 'next/server';
import { previewTrangVang247 } from '@/services/trangvang247.service';
import { previewTrangVangVietNam } from '@/services/trangvangvietnam.service';
import { previewCddn } from '@/services/congdongdoanhnghiep.service';
import { previewOnlineGov } from '@/services/onlinegov.service';
import { previewDcdn } from '@/services/diachidoanhnghiep.service';
import {
  cddnAuthOriginGate,
  dcdnOriginGate,
  onlineGovOriginGate,
  tv247OriginGate,
  tvvnOriginGate,
  type Tv247PaceMode,
} from '@/lib/async-queue';
import { closeTempChrome9222IfRunning } from '@/lib/chrome-temp-9222';
import { UI_CONFIG } from '@/config/ui-config';
import type { DirectorySourceId } from '@/types/tv247';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function detectSource(explicit?: DirectorySourceId, directUrl?: string): DirectorySourceId | null {
  if (directUrl) {
    const lower = directUrl.toLowerCase();
    if (lower.includes('online.gov.vn')) return 'ONLINEGOV';
    if (lower.includes('trangvangvietnam.com') || lower.includes('yellowpages.vn')) {
      return 'TRANGVANGVIETNAM';
    }
    if (lower.includes('congdongdoanhnghiep.vn')) return 'CONGDONGDOANHNGHIEP';
    if (lower.includes('diachidoanhnghiep.com')) return 'DIACHIDOANHNGHIEP';
    if (lower.includes('trangvang247.com')) return 'TRANGVANG247';
  }
  return explicit ?? null;
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      source?: DirectorySourceId;
      provinceSlug?: string;
      categorySlug?: string;
      keyword?: string;
      directUrl?: string;
      useChrome9222?: boolean;
      allowTvvnCfBridge?: boolean;
      tv247PaceMode?: Tv247PaceMode;
    };

    if (body.tv247PaceMode === 'MULTI_MACHINE_SAFE' || body.tv247PaceMode === 'SINGLE_MACHINE') {
      tv247OriginGate.setMode(body.tv247PaceMode);
      tvvnOriginGate.setMode(body.tv247PaceMode);
      cddnAuthOriginGate.setMode(body.tv247PaceMode);
      onlineGovOriginGate.setMode(body.tv247PaceMode);
      dcdnOriginGate.setMode(body.tv247PaceMode);
    }

    const activeSource = detectSource(body.source, body.directUrl?.trim());
    if (!activeSource) {
      return NextResponse.json(
        { error: UI_CONFIG.errors.noSourceSelected },
        { status: 400 }
      );
    }

    const allowTvvnCfBridge = body.allowTvvnCfBridge !== false;
    if (body.useChrome9222 !== true && !(activeSource === 'TRANGVANGVIETNAM' && allowTvvnCfBridge)) {
      await closeTempChrome9222IfRunning().catch(() => {});
    }

    if (activeSource === 'DIACHIDOANHNGHIEP') {
      const result = await previewDcdn({
        provinceSlug: body.provinceSlug?.trim() || undefined,
        categorySlug: body.categorySlug?.trim() || undefined,
        directUrl: body.directUrl?.trim() || undefined,
      });
      return NextResponse.json(result);
    }

    if (activeSource === 'ONLINEGOV') {
      const result = await previewOnlineGov({
        provinceSlug: body.provinceSlug?.trim() || undefined,
        categorySlug: body.categorySlug?.trim() || undefined,
        directUrl: body.directUrl?.trim() || undefined,
      });
      return NextResponse.json(result);
    }

    if (activeSource === 'TRANGVANGVIETNAM') {
      const result = await previewTrangVangVietNam({
        provinceSlug: body.provinceSlug?.trim() || undefined,
        categorySlug: body.categorySlug?.trim() || undefined,
        keyword: body.keyword?.trim() || undefined,
        directUrl: body.directUrl?.trim() || undefined,
        useChrome9222: body.useChrome9222 === true,
        allowTvvnCfBridge,
      });
      return NextResponse.json(result);
    }

    if (activeSource === 'CONGDONGDOANHNGHIEP') {
      const result = await previewCddn({
        provinceSlug: body.provinceSlug?.trim() || undefined,
        categorySlug: body.categorySlug?.trim() || undefined,
        keyword: body.keyword?.trim() || undefined,
        directUrl: body.directUrl?.trim() || undefined,
      });
      return NextResponse.json(result);
    }

    const result = await previewTrangVang247({
      provinceSlug: body.provinceSlug?.trim() || undefined,
      categorySlug: body.categorySlug?.trim() || undefined,
      keyword: body.keyword?.trim() || undefined,
      directUrl: body.directUrl?.trim() || undefined,
      useChrome9222: body.useChrome9222 === true,
    });

    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
