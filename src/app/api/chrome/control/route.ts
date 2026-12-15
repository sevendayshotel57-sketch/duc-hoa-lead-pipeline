import { NextRequest, NextResponse } from 'next/server';
import {
  closeChromeObserver,
  launchOrConnectChrome,
  requestSkipCurrentPage,
  resetChromeProfile,
  setChromeParallelTabs,
  setChromePaused,
  setChromeSearchMode,
  setChromeSpeed,
  type ObserverSpeed,
  type ParallelTabCount,
  type SearchEngineMode,
} from '@/lib/chrome-observer';
import { UI_CONFIG } from '@/config/ui-config';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type ChromeControlAction =
  | 'LAUNCH'
  | 'STOP'
  | 'PAUSE'
  | 'RESUME'
  | 'SKIP_CURRENT_PAGE'
  | 'SET_SPEED'
  | 'SET_PARALLEL_TABS'
  | 'RESET_PROFILE'
  | 'SET_SEARCH_MODE';

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      action?: ChromeControlAction;
      speedMode?: ObserverSpeed;
      parallelTabs?: ParallelTabCount;
      searchMode?: SearchEngineMode;
    };

    const action = body.action;
    if (action === 'LAUNCH') {
      const { status } = await launchOrConnectChrome();
      return NextResponse.json(status);
    }
    if (action === 'STOP') {
      const status = await closeChromeObserver();
      return NextResponse.json(status);
    }
    if (action === 'RESET_PROFILE') {
      const status = await resetChromeProfile();
      return NextResponse.json(status);
    }
    if (action === 'PAUSE') {
      return NextResponse.json(setChromePaused(true));
    }
    if (action === 'RESUME') {
      return NextResponse.json(setChromePaused(false));
    }
    if (action === 'SKIP_CURRENT_PAGE') {
      return NextResponse.json(requestSkipCurrentPage());
    }
    if (action === 'SET_SPEED') {
      const mode: ObserverSpeed =
        body.speedMode === 'TURBO' ||
        body.speedMode === 'FAST' ||
        body.speedMode === 'OBSERVE'
          ? body.speedMode
          : 'TURBO';
      return NextResponse.json(setChromeSpeed(mode));
    }
    if (action === 'SET_PARALLEL_TABS') {
      const count: ParallelTabCount =
        body.parallelTabs === 1 || body.parallelTabs === 3 || body.parallelTabs === 5
          ? body.parallelTabs
          : 3;
      return NextResponse.json(setChromeParallelTabs(count));
    }
    if (action === 'SET_SEARCH_MODE') {
      const searchMode: SearchEngineMode =
        body.searchMode === 'GOOGLE_FIRST_FALLBACK'
          ? 'GOOGLE_FIRST_FALLBACK'
          : 'ANTI_403_AUTO';
      return NextResponse.json(setChromeSearchMode(searchMode));
    }

    return NextResponse.json({ error: 'Hành động Chrome không hợp lệ.' }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
