import { NextResponse } from 'next/server';
import {
  getTaxonomyGrouped,
  syncTaxonomyFromTrangVang247,
} from '@/services/trangvang247.service';
import { UI_CONFIG } from '@/config/ui-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const data = await getTaxonomyGrouped();
    return NextResponse.json(data);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}

export async function POST() {
  try {
    const syncRes = await syncTaxonomyFromTrangVang247();
    const data = await getTaxonomyGrouped();
    return NextResponse.json({
      ...data,
      syncRes,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
