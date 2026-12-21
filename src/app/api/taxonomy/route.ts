import { NextRequest, NextResponse } from 'next/server';
import {
  getTaxonomyGrouped,
  syncTaxonomyFromTrangVang247,
} from '@/services/trangvang247.service';
import {
  getTvvnTaxonomyGrouped,
  syncTrangVangVietNamTaxonomy,
} from '@/services/trangvangvietnam.service';
import {
  getCddnTaxonomyGrouped,
  syncCddnTaxonomy,
} from '@/services/congdongdoanhnghiep.service';
import {
  getOnlineGovTaxonomyGrouped,
  syncOnlineGovTaxonomy,
} from '@/services/onlinegov.service';
import { UI_CONFIG } from '@/config/ui-config';
import type { DirectorySourceId } from '@/types/tv247';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const source = (request.nextUrl.searchParams.get('source') || 'TRANGVANG247') as
      | DirectorySourceId
      | 'ALL';

    if (source === 'ALL') {
      const [tv247, tvvn, cddn, ogov] = await Promise.all([
        getTaxonomyGrouped(),
        getTvvnTaxonomyGrouped(),
        getCddnTaxonomyGrouped(),
        getOnlineGovTaxonomyGrouped(),
      ]);
      return NextResponse.json({
        regions: tv247.regions,
        categories: tv247.categories,
        bySource: {
          TRANGVANG247: tv247,
          TRANGVANGVIETNAM: tvvn,
          CONGDONGDOANHNGHIEP: cddn,
          ONLINEGOV: ogov,
        },
      });
    }

    if (source === 'ONLINEGOV') {
      return NextResponse.json(await getOnlineGovTaxonomyGrouped());
    }
    if (source === 'TRANGVANGVIETNAM') {
      return NextResponse.json(await getTvvnTaxonomyGrouped());
    }
    if (source === 'CONGDONGDOANHNGHIEP') {
      return NextResponse.json(await getCddnTaxonomyGrouped());
    }

    return NextResponse.json(await getTaxonomyGrouped());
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
      source?: DirectorySourceId | 'ALL';
    };
    const source = body.source || 'ALL';

    if (source === 'TRANGVANGVIETNAM') {
      const tvvn = await syncTrangVangVietNamTaxonomy();
      return NextResponse.json(tvvn);
    }
    if (source === 'CONGDONGDOANHNGHIEP') {
      const cddn = await syncCddnTaxonomy();
      return NextResponse.json(cddn);
    }
    if (source === 'TRANGVANG247') {
      const syncRes = await syncTaxonomyFromTrangVang247();
      const tv247 = await getTaxonomyGrouped();
      return NextResponse.json({ ...tv247, syncRes });
    }

    if (source === 'ONLINEGOV') {
      const ogov = await syncOnlineGovTaxonomy();
      return NextResponse.json(ogov);
    }
    const [syncRes, tvvn, cddn, ogov] = await Promise.all([
      syncTaxonomyFromTrangVang247().catch(() => null),
      syncTrangVangVietNamTaxonomy(),
      syncCddnTaxonomy(),
      syncOnlineGovTaxonomy(),
    ]);
    const tv247 = await getTaxonomyGrouped();
    return NextResponse.json({
      regions: tv247.regions,
      categories: tv247.categories,
      syncRes,
      bySource: {
        TRANGVANG247: tv247,
        TRANGVANGVIETNAM: tvvn,
        CONGDONGDOANHNGHIEP: cddn,
        ONLINEGOV: ogov,
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
