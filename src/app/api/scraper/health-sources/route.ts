import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { checkTv247Health } from '@/services/trangvang247.service';
import { checkTvvnHealth } from '@/services/trangvangvietnam.service';
import { checkCddnHealth, getCddnAuthStatus } from '@/services/congdongdoanhnghiep.service';
import { checkOnlineGovHealth } from '@/services/onlinegov.service';
import { checkDcdnHealth } from '@/services/diachidoanhnghiep.service';
import { isTvvnChromeBridgeReady } from '@/lib/chrome-temp-9222';
import { UI_CONFIG } from '@/config/ui-config';
import type { MultiSourceHealthStatus } from '@/types/tv247';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const [tv247, tvvn, cddn, onlineGov, dcdn, pendingWebsitesCount, cddnAuth, tvvnBridge] =
      await Promise.all([
        checkTv247Health(),
        checkTvvnHealth(),
        checkCddnHealth(),
        checkOnlineGovHealth(),
        checkDcdnHealth(),
        prisma.businessSite.count({
          where: { webCrawlStatus: 'PENDING', websiteUrl: { not: null } },
        }),
        getCddnAuthStatus(false),
        isTvvnChromeBridgeReady(),
      ]);

    const payload: MultiSourceHealthStatus = {
      sources: {
        TRANGVANG247: {
          source: 'TRANGVANG247',
          status: tv247.status,
          statusCode: tv247.statusCode,
          latencyMs: tv247.latencyMs,
          recommendation: tv247.recommendation,
        },
        TRANGVANGVIETNAM: tvvn,
        CONGDONGDOANHNGHIEP: cddn,
        ONLINEGOV: onlineGov,
        DIACHIDOANHNGHIEP: dcdn,
      },
      pendingWebsitesCount,
      cddnAuth,
      tvvnBridgeOpen: tvvnBridge.open && tvvnBridge.hasTvvnTab,
    };

    return NextResponse.json(payload);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
