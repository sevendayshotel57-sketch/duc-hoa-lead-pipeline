import { NextRequest, NextResponse } from 'next/server';
import { queryMobileLeads } from '@/services/mobile-filter.service';
import type { MobileAiFilterMode, MobileConfidenceTier } from '@/types/tv247';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function parseTier(raw: string | null): 'ALL' | MobileConfidenceTier {
  if (raw === 'TIER_1' || raw === 'TIER_2' || raw === 'TIER_3' || raw === 'ALL') {
    return raw;
  }
  return 'TIER_1';
}

function parseAiFilter(raw: string | null): MobileAiFilterMode {
  if (
    raw === 'UNVERIFIED' ||
    raw === 'AI_CONFIRMED' ||
    raw === 'AI_EXCLUDED' ||
    raw === 'ALL'
  ) {
    return raw;
  }
  return 'ALL';
}

export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const data = await queryMobileLeads({
      tier: parseTier(sp.get('tier')),
      aiFilter: parseAiFilter(sp.get('aiFilter')),
      newCommune: sp.get('newCommune') || 'ALL',
      carrier: sp.get('carrier') || 'ALL',
      q: sp.get('q') || '',
      hideAgency: sp.get('hideAgency') !== 'false',
      page: Number(sp.get('page') || '1'),
      pageSize: Number(sp.get('pageSize') || '50'),
      refresh: sp.get('refresh') === '1' || sp.get('refresh') === 'true',
    });

    return NextResponse.json(data, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    console.error('[api/mobile-leads] error:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Lỗi khi lọc SĐT di động.' },
      { status: 500 }
    );
  }
}
