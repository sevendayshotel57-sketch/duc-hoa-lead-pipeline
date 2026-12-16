import { NextRequest, NextResponse } from 'next/server';
import {
  pauseTurboPipeline,
  resumeTurboPipeline,
  startTurboPipeline,
} from '@/services/turbo-engine.service';
import { UI_CONFIG, type TurboSpeedProfileId } from '@/config/ui-config';
import type { Tv247PaceMode } from '@/lib/async-queue';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      action?: 'START' | 'PAUSE' | 'RESUME';
      mode?: 'FULL_PIPELINE' | 'PENDING_ONLY';
      speedProfile?: TurboSpeedProfileId;
      tv247PaceMode?: Tv247PaceMode;
      useChrome9222?: boolean;
      earlyExitOnEmail?: boolean;
      skipVerification?: boolean;
      regionCodes?: string[];
      categoryCodes?: string[];
      regionLabel?: string;
      categoryLabel?: string;
      keyword?: string;
      directUrls?: string[];
      maxPages?: number;
    };

    if (body.action === 'PAUSE') {
      return NextResponse.json({ ok: true, status: pauseTurboPipeline() });
    }

    if (body.action === 'RESUME') {
      return NextResponse.json({ ok: true, status: resumeTurboPipeline() });
    }

    const result = await startTurboPipeline({
      mode: body.mode,
      speedProfile: body.speedProfile,
      tv247PaceMode: body.tv247PaceMode,
      useChrome9222: Boolean(body.useChrome9222),
      earlyExitOnEmail: body.earlyExitOnEmail,
      skipVerification: body.skipVerification,
      regionCodes: body.regionCodes,
      categoryCodes: body.categoryCodes,
      regionLabel: body.regionLabel,
      categoryLabel: body.categoryLabel,
      keyword: body.keyword,
      directUrls: body.directUrls,
      maxPages: body.maxPages,
    });

    if (result.alreadyRunning) {
      return NextResponse.json(
        {
          started: false,
          alreadyRunning: true,
          status: result.status,
        },
        { status: 409 }
      );
    }

    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
