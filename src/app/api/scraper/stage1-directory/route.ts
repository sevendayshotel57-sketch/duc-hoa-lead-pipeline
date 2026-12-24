import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import {
  dcdnOriginGate,
  onlineGovOriginGate,
  resetGlobalStop,
  tv247OriginGate,
  type Tv247PaceMode,
} from '@/lib/async-queue';
import {
  closeTempChrome9222IfRunning,
  isTvvnChromeBridgeReady,
} from '@/lib/chrome-temp-9222';
import { harvestDirectoryPage } from '@/services/trangvang247.service';
import { UI_CONFIG } from '@/config/ui-config';
import type { DirectorySourceId } from '@/types/tv247';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      action?: 'START_BATCH' | 'HARVEST_PAGE' | 'FINISH_BATCH';
      sourceDirectory?: DirectorySourceId | 'MULTI_SOURCE';
      batchId?: string;
      regionLabel?: string;
      categoryLabel?: string;
      sourceEntryUrl?: string;
      provinceSlug?: string;
      categorySlug?: string;
      keyword?: string;
      directUrl?: string;
      page?: number;
      useChrome9222?: boolean;
      tv247PaceMode?: Tv247PaceMode;
      finalStatus?: 'COMPLETED' | 'STOPPED';
    };

    if (body.tv247PaceMode === 'MULTI_MACHINE_SAFE' || body.tv247PaceMode === 'SINGLE_MACHINE') {
      tv247OriginGate.setMode(body.tv247PaceMode);
      onlineGovOriginGate.setMode(body.tv247PaceMode);
      dcdnOriginGate.setMode(body.tv247PaceMode);
    }

    if (body.useChrome9222 !== true) {
      const bridgeState = await isTvvnChromeBridgeReady().catch(() => ({
        open: false,
        hasTvvnTab: false,
      }));
      if (!bridgeState.hasTvvnTab) {
        await closeTempChrome9222IfRunning().catch(() => {});
      }
    }

    if (body.sourceDirectory && body.sourceDirectory !== 'TRANGVANG247') {
      return NextResponse.json(
        { error: 'Endpoint stage1-directory chỉ phục vụ TrangVang247. Vui lòng dùng /api/scraper/turbo-start.' },
        { status: 400 }
      );
    }

    if (body.action === 'START_BATCH') {
      resetGlobalStop();
      const batch = await prisma.scrapeBatch.create({
        data: {
          sourceDirectory: body.sourceDirectory || 'TRANGVANG247',
          regionLabel: body.regionLabel || 'Tùy chọn',
          categoryLabel: body.categoryLabel || 'Tất cả',
          sourceEntryUrl: body.sourceEntryUrl || null,
          status: 'RUNNING',
        },
      });
      return NextResponse.json({ batchId: batch.id });
    }

    if (body.action === 'FINISH_BATCH') {
      if (!body.batchId) {
        return NextResponse.json({ error: 'Thiếu batchId' }, { status: 400 });
      }
      const [companiesFound, websitesFound, gmailsFound] = await Promise.all([
        prisma.businessSite.count({ where: { batchId: body.batchId } }),
        prisma.businessSite.count({
          where: { batchId: body.batchId, websiteUrl: { not: null } },
        }),
        prisma.businessGmail.count({ where: { batchId: body.batchId } }),
      ]);

      const batch = await prisma.scrapeBatch.update({
        where: { id: body.batchId },
        data: {
          status: body.finalStatus === 'STOPPED' ? 'STOPPED' : 'COMPLETED',
          companiesFound,
          websitesFound,
          gmailsFound,
        },
      });
      return NextResponse.json({ batch });
    }

    let batchId = body.batchId;
    if (!batchId) {
      resetGlobalStop();
      const batch = await prisma.scrapeBatch.create({
        data: {
          regionLabel: body.regionLabel || body.provinceSlug || 'Toàn quốc',
          categoryLabel: body.categoryLabel || body.categorySlug || 'Tất cả',
          sourceEntryUrl: body.directUrl || null,
          status: 'RUNNING',
        },
      });
      batchId = batch.id;
    }

    const result = await harvestDirectoryPage({
      batchId,
      provinceSlug: body.provinceSlug?.trim() || undefined,
      categorySlug: body.categorySlug?.trim() || undefined,
      keyword: body.keyword?.trim() || undefined,
      directUrl: body.directUrl?.trim() || undefined,
      page: Math.max(1, body.page ?? 1),
      useChrome9222: Boolean(body.useChrome9222),
    });

    return NextResponse.json({
      batchId,
      ...result,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
