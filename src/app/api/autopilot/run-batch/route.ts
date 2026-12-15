import { NextRequest, NextResponse } from 'next/server';
import {
  runAutopilotMicroBatch,
  type HarvesterEngine,
} from '@/services/multi-source-harvester.service';
import { LinkedinChannelLockedError } from '@/services/settings.service';
import { UI_CONFIG } from '@/config/ui-config';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const VALID_ENGINES = new Set<HarvesterEngine>([
  'MAPS_DEEP_GRID',
  'YELLOW_PAGES_B2B',
  'JOB_PORTAL_HR',
  'FDI_CHINESE_GA',
  'DIRECT_GMAIL_OSINT',
  'LINKEDIN_SIGNALHIRE',
]);

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      zoneCode?: string;
      engine?: string;
      pageBatch?: number;
      forceRefresh?: boolean;
      deepPagination?: boolean;
    };

    const zoneCode = (body.zoneCode || '').trim();
    const engine = (body.engine || '').trim() as HarvesterEngine;

    if (!zoneCode) {
      return NextResponse.json(
        { error: UI_CONFIG.errors.selectAtLeastOneZone },
        { status: 400 }
      );
    }
    if (!VALID_ENGINES.has(engine)) {
      return NextResponse.json(
        { error: UI_CONFIG.errors.selectAtLeastOneEngine },
        { status: 400 }
      );
    }

    const result = await runAutopilotMicroBatch({
      zoneCode,
      engine,
      pageBatch: typeof body.pageBatch === 'number' ? body.pageBatch : 1,
      forceRefresh: Boolean(body.forceRefresh),
      deepPagination: Boolean(body.deepPagination),
    });

    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof LinkedinChannelLockedError) {
      return NextResponse.json({ error: err.message, locked: true }, { status: 403 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
