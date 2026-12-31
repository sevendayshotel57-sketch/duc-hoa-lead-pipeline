import { NextRequest, NextResponse } from 'next/server';
import {
  getMobileAiAuditStatus,
  pauseMobileAiAudit,
  restoreAiExcludedLead,
  startMobileAiAudit,
} from '@/services/mobile-ai-audit.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return NextResponse.json(getMobileAiAuditStatus(), {
    status: 200,
    headers: { 'Cache-Control': 'no-store' },
  });
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      action?: string;
      maxItems?: number;
      phone?: string;
    };
    const action = body.action || '';

    if (action === 'start') {
      await startMobileAiAudit(body.maxItems || 400);
    } else if (action === 'pause') {
      pauseMobileAiAudit();
    } else if (action === 'restore') {
      if (!body.phone) {
        return NextResponse.json({ error: 'Thiếu SĐT cần khôi phục.' }, { status: 400 });
      }
      await restoreAiExcludedLead(body.phone);
    } else {
      return NextResponse.json({ error: 'Hành động không hợp lệ.' }, { status: 400 });
    }

    return NextResponse.json(getMobileAiAuditStatus(), {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Lỗi kiểm toán AI.' },
      { status: 400 }
    );
  }
}
