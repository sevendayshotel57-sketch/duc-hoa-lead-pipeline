import { NextRequest, NextResponse } from 'next/server';
import {
  getGeminiConfigStatus,
  saveAndTestGeminiKey,
  verifyAuditBatchWithGoogle,
} from '@/services/google-ai-audit.service';
import { UI_CONFIG } from '@/config/ui-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const config = await getGeminiConfigStatus();
    return NextResponse.json(config);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      action?: 'SAVE_AND_TEST_KEY' | 'TEST_CONNECTION' | 'VERIFY_BATCH';
      apiKey?: string;
      preferredModel?: string;
      ids?: string[];
      limit?: number;
      enableWebSearch?: boolean;
      fallbackNoSearch?: boolean;
    };

    if (body.action === 'SAVE_AND_TEST_KEY' || body.action === 'TEST_CONNECTION') {
      const testRes = await saveAndTestGeminiKey(body.apiKey, body.preferredModel);
      return NextResponse.json(testRes);
    }

    if (body.action === 'VERIFY_BATCH') {
      const verifyRes = await verifyAuditBatchWithGoogle({
        apiKey: body.apiKey,
        preferredModel: body.preferredModel,
        ids: body.ids,
        limit: body.limit,
        enableWebSearch: body.enableWebSearch,
        fallbackNoSearch: body.fallbackNoSearch,
      });
      return NextResponse.json(verifyRes);
    }

    return NextResponse.json({ error: 'Thiếu action xử lý Google API.' }, { status: 400 });
  } catch (err) {
    const detail = err instanceof Error ? err.message : UI_CONFIG.errors.genericError;
    return NextResponse.json(
      { error: detail, detail },
      { status: 500 }
    );
  }
}
