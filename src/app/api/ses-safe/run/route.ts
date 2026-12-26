import { NextRequest, NextResponse } from 'next/server';
import {
  runLocalDryRunPreview,
  startFullSesSafeJob,
} from '@/services/ses-safe-pipeline.service';
import { UI_CONFIG } from '@/config/ui-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      mode?: 'DRY_RUN_LOCAL' | 'DRY_RUN_FULL' | 'APPLY_FULL';
    };
    const mode = body.mode || 'DRY_RUN_LOCAL';

    if (mode === 'DRY_RUN_LOCAL') {
      const status = await runLocalDryRunPreview();
      return NextResponse.json(status);
    }

    const status = startFullSesSafeJob(mode === 'APPLY_FULL' ? 'APPLY_FULL' : 'DRY_RUN_FULL');
    return NextResponse.json(status);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 400 }
    );
  }
}
