import { NextRequest, NextResponse } from 'next/server';
import { generateExportBuffer } from '@/services/export.service';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const formatParam = (searchParams.get('format') || 'xlsx').toLowerCase();
    const format: 'csv' | 'xlsx' = formatParam === 'csv' ? 'csv' : 'xlsx';

    const { buffer, contentType, filename } = await generateExportBuffer(
      {
        zoneCode: searchParams.get('zoneCode') || undefined,
        segment: searchParams.get('segment') || undefined,
        enrichStatus: searchParams.get('enrichStatus') || undefined,
        emailVerifyStatus: searchParams.get('emailVerifyStatus') || undefined,
        onlyReady: searchParams.get('onlyReady') === 'true',
        search: searchParams.get('search') || undefined,
      },
      format
    );

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Lỗi xuất file' },
      { status: 500 }
    );
  }
}
