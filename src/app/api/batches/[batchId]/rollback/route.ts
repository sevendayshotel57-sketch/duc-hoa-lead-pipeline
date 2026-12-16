import { NextRequest, NextResponse } from 'next/server';
import {
  executeBatchRollback,
  previewBatchRollback,
} from '@/services/export-rollback.service';
import { UI_CONFIG } from '@/config/ui-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ batchId: string }> }
) {
  try {
    const { batchId } = await context.params;
    const body = (await request.json().catch(() => ({}))) as { dryRun?: boolean };

    if (body.dryRun) {
      const preview = await previewBatchRollback(batchId);
      return NextResponse.json({ dryRun: true, ...preview });
    }

    const res = await executeBatchRollback(batchId);
    return NextResponse.json({ dryRun: false, ...res });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
