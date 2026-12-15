import { NextRequest, NextResponse } from 'next/server';
import { generateExportBuffer, type VaultStatusMode } from '@/services/export.service';

export const dynamic = 'force-dynamic';

const VALID_MODES = new Set<VaultStatusMode>([
  'all_valid',
  'live_only',
  'syntax_mx',
  'invalid',
  'all',
]);

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const formatParam = (searchParams.get('format') || 'xlsx').toLowerCase();
    const format: 'csv' | 'xlsx' = formatParam === 'csv' ? 'csv' : 'xlsx';

    const rawMode = (searchParams.get('statusMode') || 'all_valid') as VaultStatusMode;
    const statusMode: VaultStatusMode = VALID_MODES.has(rawMode) ? rawMode : 'all_valid';

    const { buffer, contentType, filename } = await generateExportBuffer(
      {
        statusMode,
        clusterCode: searchParams.get('clusterCode') || undefined,
        zoneCode: searchParams.get('zoneCode') || undefined,
        department: searchParams.get('department') || undefined,
        sourceEngine: searchParams.get('sourceEngine') || undefined,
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
