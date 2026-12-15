import { NextRequest, NextResponse } from 'next/server';
import { rollbackPipelineRun } from '@/services/rollback.service';
import { UI_CONFIG } from '@/config/ui-config';

export const dynamic = 'force-dynamic';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ runId: string }> }
) {
  try {
    const { runId } = await context.params;
    const body = (await request.json().catch(() => ({}))) as { dryRun?: boolean };
    const dryRun = body.dryRun !== false;

    const result = await rollbackPipelineRun(runId, dryRun);
    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : UI_CONFIG.errors.genericError;
    const status = message === UI_CONFIG.errors.runNotFound ? 404 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
