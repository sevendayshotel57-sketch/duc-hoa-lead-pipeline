import { NextRequest, NextResponse } from 'next/server';
import { runStage4Verify } from '@/services/verifier.service';
import { UI_CONFIG } from '@/config/ui-config';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      contactIds?: string[];
      zoneCodes?: string[];
      reverifyAll?: boolean;
      limit?: number;
    };

    const result = await runStage4Verify({
      contactIds: Array.isArray(body.contactIds) ? body.contactIds : undefined,
      zoneCodes: Array.isArray(body.zoneCodes) ? body.zoneCodes : undefined,
      reverifyAll: Boolean(body.reverifyAll),
      limit: typeof body.limit === 'number' ? body.limit : undefined,
    });

    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
