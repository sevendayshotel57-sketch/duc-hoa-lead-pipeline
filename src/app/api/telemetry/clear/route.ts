import { NextRequest, NextResponse } from 'next/server';
import { diagnosticLogger } from '@/lib/diagnostic-logger';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      action?: 'CLEAR_ALL' | 'RESOLVE_ISSUES';
    };

    if (body.action === 'RESOLVE_ISSUES') {
      diagnosticLogger.resolveAllIssues();
    } else {
      diagnosticLogger.clearLogs();
    }

    return NextResponse.json({
      ok: true,
      snapshot: diagnosticLogger.getSnapshot(10),
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Lỗi xóa nhật ký chẩn đoán.' },
      { status: 500 }
    );
  }
}
