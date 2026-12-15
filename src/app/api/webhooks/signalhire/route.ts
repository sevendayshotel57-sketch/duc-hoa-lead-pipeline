import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { receiveSignalHireWebhook } from '@/services/signalhire.service';
import { UI_CONFIG } from '@/config/ui-config';

export const dynamic = 'force-dynamic';

export async function GET() {
  return NextResponse.json({
    ok: true,
    service: 'signalhire-webhook',
    timestamp: new Date().toISOString(),
  });
}

export async function POST(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const token = searchParams.get('token') || '';
    const expectedSecret = process.env.SIGNALHIRE_WEBHOOK_SECRET || 'change-me-strong-secret';

    if (!token || token !== expectedSecret) {
      return NextResponse.json(
        { ok: false, error: UI_CONFIG.errors.invalidWebhookSecret },
        { status: 401 }
      );
    }

    const rawPayload = await request.text();
    const headerReqId =
      request.headers.get('request-id') ||
      request.headers.get('Request-Id') ||
      request.headers.get('x-request-id');

    let bodyReqId: string | undefined;
    if (!headerReqId && rawPayload) {
      try {
        const parsed = JSON.parse(rawPayload) as { requestId?: string };
        if (typeof parsed?.requestId === 'string' && parsed.requestId.trim()) {
          bodyReqId = parsed.requestId.trim();
        }
      } catch {
        // Ignore JSON parse fallback
      }
    }

    const requestId =
      (headerReqId && headerReqId.trim()) ||
      bodyReqId ||
      `hash_${crypto.createHash('sha256').update(rawPayload || '{}').digest('hex').slice(0, 24)}`;

    const result = await receiveSignalHireWebhook({
      requestId,
      rawPayload: rawPayload || '[]',
    });

    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Webhook error' },
      { status: 500 }
    );
  }
}
