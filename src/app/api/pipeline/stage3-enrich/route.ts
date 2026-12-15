import { NextRequest, NextResponse } from 'next/server';
import { submitStage3EnrichBatch } from '@/services/signalhire.service';
import { LinkedinChannelLockedError } from '@/services/settings.service';
import { UI_CONFIG } from '@/config/ui-config';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as {
      confirmed?: boolean;
      leadIds?: string[];
      zoneCodes?: string[];
      segments?: string[];
      maxBatchSize?: number;
    };

    const result = await submitStage3EnrichBatch({
      confirmed: Boolean(body.confirmed),
      leadIds: Array.isArray(body.leadIds) ? body.leadIds : undefined,
      zoneCodes: Array.isArray(body.zoneCodes) ? body.zoneCodes : undefined,
      segments: Array.isArray(body.segments) ? body.segments : undefined,
      maxBatchSize: body.maxBatchSize,
    });

    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof LinkedinChannelLockedError) {
      return NextResponse.json({ error: err.message, locked: true }, { status: 403 });
    }
    const message = err instanceof Error ? err.message : UI_CONFIG.errors.genericError;
    const isClientRule =
      message.includes(UI_CONFIG.errors.mustConfirmDryRun) ||
      message.includes(UI_CONFIG.errors.noLeadsSelected) ||
      message.includes(UI_CONFIG.errors.insufficientCredits);

    return NextResponse.json(
      { error: message },
      { status: isClientRule ? 400 : 500 }
    );
  }
}
