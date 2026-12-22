import { NextRequest, NextResponse } from 'next/server';
import {
  pauseTurboPipeline,
  resumeTurboPipeline,
  startTurboPipeline,
} from '@/services/turbo-engine.service';
import { closeTempChrome9222IfRunning } from '@/lib/chrome-temp-9222';
import { UI_CONFIG, type TurboSpeedProfileId } from '@/config/ui-config';
import type { Tv247PaceMode } from '@/lib/async-queue';
import type { DirectorySourceId } from '@/types/tv247';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      action?: 'START' | 'PAUSE' | 'RESUME';
      mode?: 'FULL_PIPELINE' | 'PENDING_ONLY';
      sources?: DirectorySourceId[];
      speedProfile?: TurboSpeedProfileId;
      tv247PaceMode?: Tv247PaceMode;
      useChrome9222?: boolean;
      earlyExitOnEmail?: boolean;
      contactFirstCrawl?: boolean;
      skipVerification?: boolean;
      autoGeminiAudit?: boolean;
      deepFetchTvvnDetail?: boolean;
      allowTvvnCfBridge?: boolean;
      cddnScanSitemap?: boolean;
      cddnGmailOnlyUnlock?: boolean;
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

    const allowTvvnCfBridge = body.allowTvvnCfBridge !== false;
    const usesTvvnBridge =
      allowTvvnCfBridge &&
      Array.isArray(body.sources) &&
      body.sources.includes('TRANGVANGVIETNAM');

    if (body.useChrome9222 !== true && !usesTvvnBridge) {
      await closeTempChrome9222IfRunning().catch(() => {});
    }

    const result = await startTurboPipeline({
      mode: body.mode,
      sources: body.sources,
      speedProfile: body.speedProfile,
      tv247PaceMode: body.tv247PaceMode,
      useChrome9222: body.useChrome9222 === true,
      earlyExitOnEmail: body.earlyExitOnEmail,
      contactFirstCrawl: body.contactFirstCrawl,
      skipVerification: body.skipVerification,
      autoGeminiAudit: Boolean(body.autoGeminiAudit),
      deepFetchTvvnDetail: body.deepFetchTvvnDetail,
      allowTvvnCfBridge,
      cddnScanSitemap: body.cddnScanSitemap,
      cddnGmailOnlyUnlock: body.cddnGmailOnlyUnlock,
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
