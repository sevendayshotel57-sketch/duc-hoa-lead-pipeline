import { NextResponse } from 'next/server';
import { retryDeadDnsWebsites } from '@/services/website-crawler.service';
import { UI_CONFIG } from '@/config/ui-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST() {
  try {
    const result = await retryDeadDnsWebsites();
    return NextResponse.json({
      ok: true,
      resetCount: result.resetCount,
      pendingTotal: result.pendingTotal,
      message: `Đã nạp lại ${result.resetCount} website từ trạng thái Lỗi DNS/Web sang Chờ cào (tổng PENDING: ${result.pendingTotal}).`,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
