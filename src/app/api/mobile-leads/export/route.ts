import { NextRequest, NextResponse } from 'next/server';
import * as XLSX from 'xlsx';
import { getAllFilteredMobileLeads } from '@/services/mobile-filter.service';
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

const TIER_LABEL: Record<MobileConfidenceTier, string> = {
  TIER_1: 'Tier 1 - Chuẩn Đức Hòa',
  TIER_2: 'Tier 2 - Tây Ninh mở rộng',
  TIER_3: 'Tier 3 - Cần duyệt',
};

export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const format = (sp.get('format') || 'xlsx').toLowerCase();
    const tier = parseTier(sp.get('tier'));
    const aiFilter = parseAiFilter(sp.get('aiFilter'));
    const hideAgency = sp.get('hideAgency') !== 'false';

    const { items } = await getAllFilteredMobileLeads({
      tier,
      aiFilter,
      newCommune: sp.get('newCommune') || 'ALL',
      carrier: sp.get('carrier') || 'ALL',
      q: sp.get('q') || '',
      hideAgency,
      refresh: sp.get('refresh') === '1',
    });

    if (format === 'copy') {
      return NextResponse.json(
        {
          count: items.length,
          phones: items.map((i) => i.phone),
        },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const dateSlug = new Date().toISOString().slice(0, 10);

    if (format === 'json') {
      const payload = {
        exportedAt: new Date().toISOString(),
        tier,
        aiFilter,
        count: items.length,
        items: items.map((item) => ({
          phone: item.phone,
          phoneE164:
            item.phoneE164 ||
            (item.phone.startsWith('0') ? `+84${item.phone.slice(1)}` : item.phone),
          carrier: item.carrier,
          companyName: item.companyName,
          newCommune: item.newCommune,
          address: item.address,
          kcn: item.kcn,
          linkedEmails: item.linkedEmails,
          confidenceTier: item.confidenceTier,
          tierReason: item.tierReason,
          sources: item.sources,
          companyCount: item.companyCount,
          isAgencySuspect: item.isAgencySuspect,
          aiVerified: Boolean(item.aiVerified),
          aiInDucHoa: item.aiInDucHoa ?? null,
          aiNewCommune: item.aiNewCommune ?? null,
          aiReason: item.aiReason ?? null,
          aiExcluded: Boolean(item.aiExcluded),
        })),
      };
      const jsonBuffer = Buffer.from(JSON.stringify(payload, null, 2), 'utf8');
      const filename = `sdt-di-dong-${tier.toLowerCase()}-${dateSlug}.json`;
      return new NextResponse(new Uint8Array(jsonBuffer), {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="${filename}"`,
          'X-Export-Row-Count': String(items.length),
          'Cache-Control': 'no-store',
        },
      });
    }

    const rows = items.map((item, idx) => ({
      STT: idx + 1,
      'SĐT Di Động': item.phone,
      'SĐT (+84)':
        item.phoneE164 ||
        (item.phone.startsWith('0') ? `+84${item.phone.slice(1)}` : item.phone),
      'Link Zalo': `https://zalo.me/${item.phone}`,
      'Nhà mạng': item.carrier,
      'Tên Doanh Nghiệp': item.companyName,
      'Xã mới (2025)': item.newCommune,
      'Địa chỉ gốc': item.address,
      KCN: item.kcn || '',
      'Email liên kết': item.linkedEmails.join('; '),
      Tầng: TIER_LABEL[item.confidenceTier] || item.confidenceTier,
      'AI Xác thực': item.aiVerified
        ? item.aiInDucHoa
          ? 'Xác nhận Đức Hòa'
          : 'Ngoài Đức Hòa (AI loại)'
        : 'Chưa kiểm AI',
      'Lý do loại': item.aiExcluded ? item.aiReason || '' : item.isAgencySuspect ? item.tierReason : '',
      'Số DN dùng chung': item.companyCount,
      Nguồn: item.sources.join(', '),
    }));

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [
      { wch: 6 },
      { wch: 14 },
      { wch: 15 },
      { wch: 28 },
      { wch: 14 },
      { wch: 36 },
      { wch: 16 },
      { wch: 48 },
      { wch: 22 },
      { wch: 34 },
      { wch: 24 },
      { wch: 22 },
      { wch: 30 },
      { wch: 14 },
      { wch: 22 },
    ];
    XLSX.utils.book_append_sheet(wb, ws, 'SDT_Di_Dong');

    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    const filename = `sdt-di-dong-${tier.toLowerCase()}-${dateSlug}.xlsx`;

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type':
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'X-Export-Row-Count': String(items.length),
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    console.error('[api/mobile-leads/export] error:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Lỗi khi xuất file.' },
      { status: 500 }
    );
  }
}
