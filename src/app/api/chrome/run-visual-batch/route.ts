import { NextRequest, NextResponse } from 'next/server';
import type { ParallelTabCount, SearchEngineMode } from '@/lib/chrome-observer';
import type { VisualChromeTask } from '@/config/recruitment-sources';
import {
  runVisualChromeTask,
  runVisualChromeTaskBatch,
} from '@/services/visual-harvester.service';
import { UI_CONFIG } from '@/config/ui-config';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      task?: VisualChromeTask;
      tasks?: VisualChromeTask[];
      forceRefresh?: boolean;
      searchMode?: SearchEngineMode;
      parallelTabs?: ParallelTabCount;
    };

    const searchMode: SearchEngineMode | undefined =
      body.searchMode === 'GOOGLE_FIRST_FALLBACK' || body.searchMode === 'ANTI_403_AUTO'
        ? body.searchMode
        : undefined;

    const parallelTabs: ParallelTabCount | undefined =
      body.parallelTabs === 1 || body.parallelTabs === 3 || body.parallelTabs === 5
        ? body.parallelTabs
        : undefined;

    if (Array.isArray(body.tasks) && body.tasks.length > 0) {
      const validTasks = body.tasks.filter(
        (t) => t && t.sourceGroup && t.mode && t.queryOrUrl
      );
      if (validTasks.length === 0) {
        return NextResponse.json({ error: 'Thiếu cấu hình tác vụ Chrome.' }, { status: 400 });
      }
      const result = await runVisualChromeTaskBatch(validTasks, {
        forceRefresh: Boolean(body.forceRefresh),
        searchMode,
        parallelTabs,
      });
      return NextResponse.json(result);
    }

    if (!body.task || !body.task.sourceGroup || !body.task.mode || !body.task.queryOrUrl) {
      return NextResponse.json({ error: 'Thiếu cấu hình tác vụ Chrome.' }, { status: 400 });
    }

    const result = await runVisualChromeTask(body.task, {
      forceRefresh: Boolean(body.forceRefresh),
      searchMode,
      parallelTabs,
    });

    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
