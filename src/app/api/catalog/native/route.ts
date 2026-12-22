import { NextRequest, NextResponse } from 'next/server';
import {
  TVVN_FINDEX_LETTERS,
  getTvvnTaxonomyGrouped,
  syncTvvnFindexCatalog,
} from '@/services/trangvangvietnam.service';
import {
  getCddnTaxonomyGrouped,
  syncCddnTaxonomy,
} from '@/services/congdongdoanhnghiep.service';
import {
  ONLINEGOV_MST_PROVINCE_PREFIXES,
  getOnlineGovLastPage,
  previewOnlineGovIndexTimKiem,
} from '@/services/onlinegov.service';
import { UI_CONFIG } from '@/config/ui-config';
import type { DirectorySourceId, OnlineGovRadioSearch } from '@/types/tv247';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const source = (request.nextUrl.searchParams.get('source') || 'ONLINEGOV') as DirectorySourceId;

    if (source === 'ONLINEGOV') {
      const lastSavedPage = await getOnlineGovLastPage();
      return NextResponse.json({
        source: 'ONLINEGOV',
        totalEstimate: 54795,
        lastSavedPage,
        mstPrefixes: ONLINEGOV_MST_PROVINCE_PREFIXES,
      });
    }

    if (source === 'TRANGVANGVIETNAM') {
      const grouped = await getTvvnTaxonomyGrouped();
      return NextResponse.json({
        source: 'TRANGVANGVIETNAM',
        letters: [...TVVN_FINDEX_LETTERS],
        ...grouped,
      });
    }

    if (source === 'CONGDONGDOANHNGHIEP') {
      const grouped = await getCddnTaxonomyGrouped();
      return NextResponse.json({
        source: 'CONGDONGDOANHNGHIEP',
        totalProfiles: 174,
        ...grouped,
      });
    }

    return NextResponse.json({ error: 'Nguồn không hỗ trợ API mục lục gốc.' }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      source?: DirectorySourceId;
      action?: string;
      letter?: string;
      maxPages?: number;
      fullSync?: boolean;
      useChrome9222?: boolean;
      keySearch?: string;
      btnRadioSearch?: OnlineGovRadioSearch;
      page?: number;
    };

    if (body.source === 'TRANGVANGVIETNAM' && body.action === 'SYNC_FINDEX') {
      const result = await syncTvvnFindexCatalog({
        letter: body.letter || undefined,
        maxPages: body.maxPages,
        fullSync: Boolean(body.fullSync),
        useChrome9222: Boolean(body.useChrome9222),
      });
      return NextResponse.json({
        ok: true,
        source: 'TRANGVANGVIETNAM',
        letters: [...TVVN_FINDEX_LETTERS],
        ...result,
      });
    }

    if (body.source === 'CONGDONGDOANHNGHIEP' && body.action === 'SYNC_NATIVE') {
      const result = await syncCddnTaxonomy();
      return NextResponse.json({
        ok: true,
        source: 'CONGDONGDOANHNGHIEP',
        ...result,
      });
    }

    if (body.source === 'ONLINEGOV' && body.action === 'PREVIEW_INDEXTIMKIEM') {
      const result = await previewOnlineGovIndexTimKiem({
        keySearch: typeof body.keySearch === 'string' ? body.keySearch : '',
        btnRadioSearch: body.btnRadioSearch || 'opt-domain-web-name-app',
        page: Number(body.page || 1),
      });
      return NextResponse.json({
        ok: true,
        source: 'ONLINEGOV',
        ...result,
      });
    }

    return NextResponse.json(
      { error: 'Hành động hoặc nguồn mục lục gốc không hợp lệ.' },
      { status: 400 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
