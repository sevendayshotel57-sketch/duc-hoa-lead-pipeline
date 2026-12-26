import { NextResponse } from 'next/server';
import { commitPendingDryRunResults } from '@/services/ses-safe-pipeline.service';
import { UI_CONFIG } from '@/config/ui-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST() {
  try {
    const result = await commitPendingDryRunResults();
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 400 }
    );
  }
}
