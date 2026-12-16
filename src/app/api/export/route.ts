import { NextRequest, NextResponse } from 'next/server';
import { generateGmailsExportBuffer } from '@/services/export-rollback.service';
import { UI_CONFIG } from '@/config/ui-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const format = sp.get('format') === 'xlsx' ? 'xlsx' : 'csv';
    const regionName = sp.get('regionName') || 'ALL';
    const categoryName = sp.get('categoryName') || 'ALL';
    const statusMode = (sp.get('statusMode') || 'ALL_VALID') as
      | 'LIVE'
      | 'ALL_VALID'
      | 'UNVERIFIED'
      | 'DEAD';
    const origin = (sp.get('origin') || 'ALL') as
      | 'ALL'
      | 'COMPANY_WEBSITE'
      | 'TV247_DIRECT';
    const q = sp.get('q') || '';

    const out = await generateGmailsExportBuffer(
      { regionName, categoryName, statusMode, origin, q },
      format
    );

    return new NextResponse(new Uint8Array(out.buffer), {
      status: 200,
      headers: {
        'Content-Type': out.contentType,
        'Content-Disposition': `attachment; filename="${out.filename}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
