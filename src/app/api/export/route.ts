import { NextRequest, NextResponse } from 'next/server';
import {
  exportPmsMarketingCsvBuffer,
  exportPmsMarketingExcelBuffer,
  exportPmsMarketingZipBuffer,
  generateGmailsExportBuffer,
  previewPmsMarketingExportStats,
  type GmailExportFilter,
} from '@/services/export-rollback.service';
import { UI_CONFIG } from '@/config/ui-config';
import type {
  GmailFoundOriginFilter,
  PmsExportMode,
  PmsExportOptions,
  PmsRecipientNameMode,
  PmsSafetyTier,
  SesTierFilterMode,
} from '@/types/tv247';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function parseEmailType(raw: unknown): GmailExportFilter['emailType'] {
  if (raw === 'CORPORATE' || raw === 'GMAIL' || raw === 'OTHER_PROVIDER') return raw;
  return 'ALL';
}

function parseStatusMode(raw: unknown): GmailExportFilter['statusMode'] {
  if (
    raw === 'ALL_VALID' ||
    raw === 'LIVE' ||
    raw === 'CATCH_ALL_OR_MX' ||
    raw === 'UNVERIFIED' ||
    raw === 'DEAD'
  ) {
    return raw;
  }
  return 'ALL_USABLE';
}

function parseOrigin(raw: unknown): GmailFoundOriginFilter {
  if (
    raw === 'COMPANY_WEBSITE' ||
    raw === 'TV247_DIRECT' ||
    raw === 'TVVN_DIRECT' ||
    raw === 'CDDN_AUTH_DIRECT' ||
    raw === 'ONLINEGOV_DIRECT' ||
    raw === 'MULTI_MACHINE_IMPORT'
  ) {
    return raw;
  }
  return 'ALL';
}

function parseNameMode(raw: unknown): PmsRecipientNameMode {
  if (raw === 'COMPANY_SHORT' || raw === 'BLANK') return raw;
  return 'COMPANY_FULL';
}

function parseSafetyTier(raw: unknown): PmsSafetyTier {
  if (raw === 'STRICT_LIVE_ONLY') return 'STRICT_LIVE_ONLY';
  if (raw === 'LIVE_AND_VALID_MX') return 'LIVE_AND_VALID_MX';
  return 'SES_SAFE_TIER_1';
}

function parseSesTier(raw: unknown): SesTierFilterMode {
  if (
    raw === 'SAFE_TIER_1' ||
    raw === 'RISKY_TIER_2' ||
    raw === 'DEAD_REJECTED' ||
    raw === 'UNSCANNED'
  ) {
    return raw;
  }
  return 'ALL';
}

function parsePmsMode(raw: unknown): PmsExportMode {
  if (raw === 'ALL_RAW_NO_CHECK') return 'ALL_RAW_NO_CHECK';
  return 'FILTERED_SAFE';
}

async function handleExport(params: {
  format: string;
  filter: GmailExportFilter;
  pmsOptions: PmsExportOptions;
  preview: boolean;
}) {
  if (
    params.format === 'pms_xlsx' ||
    params.format === 'pms_csv' ||
    params.format === 'pms_csv_zip' ||
    params.format === 'pms_xlsx_zip'
  ) {
    if (params.preview) {
      const summary = await previewPmsMarketingExportStats(params.filter, params.pmsOptions);
      return NextResponse.json(summary, {
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
      });
    }

    const out =
      params.format === 'pms_csv'
        ? await exportPmsMarketingCsvBuffer(params.filter, params.pmsOptions)
        : params.format === 'pms_csv_zip'
          ? await exportPmsMarketingZipBuffer(params.filter, params.pmsOptions, 'csv')
          : params.format === 'pms_xlsx_zip'
            ? await exportPmsMarketingZipBuffer(params.filter, params.pmsOptions, 'xlsx')
            : await exportPmsMarketingExcelBuffer(params.filter, params.pmsOptions);

    return new NextResponse(new Uint8Array(out.buffer), {
      status: 200,
      headers: {
        'Content-Type': out.contentType,
        'Content-Disposition': `attachment; filename="${out.filename}"`,
        'X-Export-Total-Eligible': String(out.totalEligible),
        'X-Export-Row-Count': String(out.totalRows),
        'X-Export-Total-Chunks': String(out.totalChunks),
        'X-Export-Chunk-Page': String(out.chunkPage),
        'Cache-Control': 'no-store',
      },
    });
  }

  const legacyFormat: 'csv' | 'xlsx' = params.format === 'xlsx' ? 'xlsx' : 'csv';
  const out = await generateGmailsExportBuffer(params.filter, legacyFormat);

  return new NextResponse(new Uint8Array(out.buffer), {
    status: 200,
    headers: {
      'Content-Type': out.contentType,
      'Content-Disposition': `attachment; filename="${out.filename}"`,
      'Cache-Control': 'no-store',
    },
  });
}

export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const format = sp.get('format') || 'csv';
    const selectedRaw = sp.get('selectedIds') || '';
    const selectedIds = selectedRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    return await handleExport({
      format,
      preview: sp.get('preview') === '1' || sp.get('preview') === 'true',
      filter: {
        emailType: parseEmailType(sp.get('emailType')),
        regionName: sp.get('regionName') || 'ALL',
        categoryName: sp.get('categoryName') || 'ALL',
        statusMode: parseStatusMode(sp.get('statusMode')),
        origin: parseOrigin(sp.get('origin')),
        sesTier: parseSesTier(sp.get('sesTier')),
        q: sp.get('q') || '',
      },
      pmsOptions: {
        pmsMode: parsePmsMode(sp.get('pmsMode')),
        ignoreUiFilters: sp.get('ignoreUiFilters') === '1' || sp.get('ignoreUiFilters') === 'true',
        recipientNameMode: parseNameMode(sp.get('recipientNameMode')),
        pmsSafetyTier: parseSafetyTier(sp.get('pmsSafetyTier')),
        chunkSize: Number(sp.get('chunkSize') || 0),
        chunkPage: Number(sp.get('chunkPage') || 1),
        selectedIds: selectedIds.length > 0 ? selectedIds : undefined,
        fallbackName: sp.get('fallbackName') || '',
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const format = typeof body.format === 'string' ? body.format : 'pms_xlsx';
    const selectedIds = Array.isArray(body.selectedIds)
      ? body.selectedIds.map((v) => String(v || '').trim()).filter(Boolean)
      : undefined;

    return await handleExport({
      format,
      preview: body.preview === true || body.preview === '1',
      filter: {
        emailType: parseEmailType(body.emailType),
        regionName: typeof body.regionName === 'string' ? body.regionName : 'ALL',
        categoryName: typeof body.categoryName === 'string' ? body.categoryName : 'ALL',
        statusMode: parseStatusMode(body.statusMode),
        origin: parseOrigin(body.origin),
        sesTier: parseSesTier(body.sesTier),
        q: typeof body.q === 'string' ? body.q : '',
      },
      pmsOptions: {
        pmsMode: parsePmsMode(body.pmsMode),
        ignoreUiFilters: body.ignoreUiFilters === true || body.ignoreUiFilters === '1',
        recipientNameMode: parseNameMode(body.recipientNameMode),
        pmsSafetyTier: parseSafetyTier(body.pmsSafetyTier),
        chunkSize: Number(body.chunkSize || 0),
        chunkPage: Number(body.chunkPage || 1),
        selectedIds: selectedIds && selectedIds.length > 0 ? selectedIds : undefined,
        fallbackName: typeof body.fallbackName === 'string' ? body.fallbackName : '',
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
