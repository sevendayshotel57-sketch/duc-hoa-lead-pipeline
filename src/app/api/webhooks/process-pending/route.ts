import { NextRequest, NextResponse } from 'next/server';
import { processWebhookEvents } from '@/services/signalhire.service';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as { requestId?: string };
    const result = await processWebhookEvents(body.requestId);
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Lỗi xử lý Webhook tồn đọng' },
      { status: 500 }
    );
  }
}
