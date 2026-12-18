import { ensureSqliteWalMode, prisma } from '@/lib/prisma';
import {
  DynamicWorkerQueue,
  clearDnsAliveCache,
  formatTimeLog,
  requestGlobalStop,
  resetGlobalStop,
  sleep,
  tv247OriginGate,
  type Tv247PaceMode,
} from '@/lib/async-queue';
import {
  streamHarvestTrangVang247ForTurbo,
  type TurboDiscoveredWebsiteItem,
} from '@/services/trangvang247.service';
import {
  BufferedCrawlWriter,
  crawlSiteWithEarlyExit,
} from '@/services/website-crawler.service';
import { DualLaneVerifierPool } from '@/services/gmail-verifier.service';
import { TURBO_SPEED_PROFILES, type TurboSpeedProfileId } from '@/config/ui-config';
import type { TurboEngineRunState, TurboEngineStatus } from '@/types/tv247';

export interface TurboStartInput {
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
}

interface TurboRuntimeState {
  state: TurboEngineRunState;
  mode: 'FULL_PIPELINE' | 'PENDING_ONLY';
  batchId: string | null;
  speedProfile: TurboSpeedProfileId;
  tv247PaceMode: Tv247PaceMode;
  tv247CooldownActive: boolean;
  tv247CooldownMessage: string | null;
  earlyExitOnEmail: boolean;
  skipVerification: boolean;
  currentScopeLabel: string;
  totalCombinations: number;
  completedCombinations: number;
  startedAtMs: number;
  finishedAtMs: number | null;
  pausedAccumulatedMs: number;
  lastPauseStartedMs: number | null;
  errorMessage: string | null;
  logs: string[];

  controller: AbortController | null;
  lane1: {
    active: boolean;
    pagesScanned: number;
    companiesSaved: number;
    websitesQueued: number;
    directEmailsSaved: number;
  };
  lane2Counters: {
    hasGmailCount: number;
    workEmailOnlyCount: number;
    noEmailCount: number;
    deadCount: number;
  };

  lane2Queue: DynamicWorkerQueue<TurboDiscoveredWebsiteItem> | null;
  crawlWriter: BufferedCrawlWriter | null;
  verifierPool: DualLaneVerifierPool | null;
  runPromise: Promise<void> | null;
}

const globalForTurbo = globalThis as unknown as {
  __tv247TurboEngine?: TurboRuntimeState;
};

function createEmptyState(): TurboRuntimeState {
  return {
    state: 'IDLE',
    mode: 'FULL_PIPELINE',
    batchId: null,
    speedProfile: 'TURBO',
    tv247PaceMode: 'SINGLE_MACHINE',
    tv247CooldownActive: false,
    tv247CooldownMessage: null,
    earlyExitOnEmail: true,
    skipVerification: false,
    currentScopeLabel: 'Sẵn sàng',
    totalCombinations: 0,
    completedCombinations: 0,
    startedAtMs: 0,
    finishedAtMs: null,
    pausedAccumulatedMs: 0,
    lastPauseStartedMs: null,
    errorMessage: null,
    logs: [],
    controller: null,
    lane1: {
      active: false,
      pagesScanned: 0,
      companiesSaved: 0,
      websitesQueued: 0,
      directEmailsSaved: 0,
    },
    lane2Counters: {
      hasGmailCount: 0,
      workEmailOnlyCount: 0,
      noEmailCount: 0,
      deadCount: 0,
    },
    lane2Queue: null,
    crawlWriter: null,
    verifierPool: null,
    runPromise: null,
  };
}

function getRuntime(): TurboRuntimeState {
  if (!globalForTurbo.__tv247TurboEngine) {
    globalForTurbo.__tv247TurboEngine = createEmptyState();
  }
  return globalForTurbo.__tv247TurboEngine;
}

function appendTurboLog(runtime: TurboRuntimeState, line: string): void {
  runtime.logs.push(line);
  if (runtime.logs.length > 220) {
    runtime.logs.splice(0, runtime.logs.length - 220);
  }
}

export function getTurboEngineStatus(): TurboEngineStatus {
  const rt = getRuntime();
  const now = Date.now();
  const endTs = rt.finishedAtMs ?? now;
  const activePauseExtra =
    rt.state === 'PAUSED' && rt.lastPauseStartedMs ? now - rt.lastPauseStartedMs : 0;
  const elapsedActiveMs =
    rt.startedAtMs > 0
      ? Math.max(0, endTs - rt.startedAtMs - rt.pausedAccumulatedMs - activePauseExtra)
      : 0;
  const elapsedSec = Math.round(elapsedActiveMs / 1000);
  const minutesForRate = Math.max(elapsedActiveMs / 60000, 1 / 60);

  const q2 = rt.lane2Queue?.getStats() ?? {
    pending: 0,
    active: 0,
    completed: 0,
    failed: 0,
  };
  const v3 = rt.verifierPool?.getStats() ?? {
    laneAPending: 0,
    laneAActive: 0,
    laneACompleted: 0,
    laneBPending: 0,
    laneBActive: 0,
    laneBCompleted: 0,
    checkedCount: 0,
    liveCount: 0,
    catchAllCount: 0,
    deadCount: 0,
    syntaxMxCount: 0,
    deferredCount: 0,
  };

  const newEmailsFromLane2 = rt.crawlWriter?.totalNewGmailsSaved ?? 0;
  const totalEmailsCollected = rt.lane1.directEmailsSaved + newEmailsFromLane2;

  const websitesPerMin =
    rt.startedAtMs > 0 && q2.completed > 0
      ? Math.round((q2.completed / minutesForRate) * 10) / 10
      : 0;
  const emailsPerMin =
    rt.startedAtMs > 0 && totalEmailsCollected > 0
      ? Math.round((totalEmailsCollected / minutesForRate) * 10) / 10
      : 0;
  const verifiedPerMin =
    rt.startedAtMs > 0 && v3.checkedCount > 0
      ? Math.round((v3.checkedCount / minutesForRate) * 10) / 10
      : 0;

  return {
    state: rt.state,
    mode: rt.mode,
    batchId: rt.batchId,
    speedProfile: rt.speedProfile,
    tv247PaceMode: rt.tv247PaceMode,
    tv247CooldownActive: rt.tv247CooldownActive,
    tv247CooldownMessage: rt.tv247CooldownMessage,
    earlyExitOnEmail: rt.earlyExitOnEmail,
    skipVerification: rt.skipVerification,
    currentScopeLabel: rt.currentScopeLabel,
    totalCombinations: rt.totalCombinations,
    completedCombinations: rt.completedCombinations,
    elapsedSec,
    websitesPerMin,
    emailsPerMin,
    verifiedPerMin,
    lane1: {
      active: rt.lane1.active,
      pagesScanned: rt.lane1.pagesScanned,
      companiesSaved: rt.lane1.companiesSaved,
      websitesQueued: rt.lane1.websitesQueued,
      directEmailsSaved: rt.lane1.directEmailsSaved,
    },
    lane2: {
      pending: q2.pending,
      active: q2.active,
      completed: q2.completed,
      failed: q2.failed,
      hasGmailCount: rt.lane2Counters.hasGmailCount,
      workEmailOnlyCount: rt.lane2Counters.workEmailOnlyCount,
      noEmailCount: rt.lane2Counters.noEmailCount,
      deadCount: rt.lane2Counters.deadCount,
      newEmailsSaved: newEmailsFromLane2,
      agencyFiltered: rt.crawlWriter?.totalAgencyFiltered ?? 0,
    },
    lane3: {
      enabled: !rt.skipVerification,
      corpPending: v3.laneAPending,
      corpActive: v3.laneAActive,
      corpCompleted: v3.laneACompleted,
      gmailPending: v3.laneBPending,
      gmailActive: v3.laneBActive,
      gmailCompleted: v3.laneBCompleted,
      checkedCount: v3.checkedCount,
      liveCount: v3.liveCount,
      catchAllCount: v3.catchAllCount,
      deadCount: v3.deadCount,
      syntaxMxCount: v3.syntaxMxCount,
      deferredCount: v3.deferredCount,
    },
    errorMessage: rt.errorMessage,
    logs: rt.logs.slice(-80),
  };
}

export function pauseTurboPipeline(): TurboEngineStatus {
  const rt = getRuntime();
  if (rt.state === 'RUNNING') {
    rt.state = 'PAUSED';
    rt.lastPauseStartedMs = Date.now();
    appendTurboLog(rt, formatTimeLog('[TURBO] Đã tạm dừng các làn xử lý.'));
  }
  return getTurboEngineStatus();
}

export function resumeTurboPipeline(): TurboEngineStatus {
  const rt = getRuntime();
  if (rt.state === 'PAUSED') {
    if (rt.lastPauseStartedMs) {
      rt.pausedAccumulatedMs += Date.now() - rt.lastPauseStartedMs;
      rt.lastPauseStartedMs = null;
    }
    rt.state = 'RUNNING';
    appendTurboLog(rt, formatTimeLog('[TURBO] Tiếp tục chạy Turbo Streaming.'));
  }
  return getTurboEngineStatus();
}

export async function stopTurboPipeline(): Promise<TurboEngineStatus> {
  const rt = getRuntime();
  requestGlobalStop();

  if (rt.state === 'RUNNING' || rt.state === 'PAUSED') {
    rt.state = 'STOPPING';
    if (rt.lastPauseStartedMs) {
      rt.pausedAccumulatedMs += Date.now() - rt.lastPauseStartedMs;
      rt.lastPauseStartedMs = null;
    }
    appendTurboLog(
      rt,
      formatTimeLog('[TURBO] Đang dừng an toàn và ghi hết dữ liệu trong bộ đệm SQLite...')
    );
    rt.controller?.abort();
  }

  if (rt.runPromise) {
    await Promise.race([rt.runPromise, sleep(4500)]);
  }

  return getTurboEngineStatus();
}

export async function startTurboPipeline(input: TurboStartInput): Promise<{
  started: boolean;
  alreadyRunning?: boolean;
  status: TurboEngineStatus;
}> {
  const rt = getRuntime();
  if (rt.state === 'RUNNING' || rt.state === 'PAUSED' || rt.state === 'STOPPING') {
    return {
      started: false,
      alreadyRunning: true,
      status: getTurboEngineStatus(),
    };
  }

  await ensureSqliteWalMode();
  resetGlobalStop();
  clearDnsAliveCache();

  const profileId: TurboSpeedProfileId =
    input.speedProfile && input.speedProfile in TURBO_SPEED_PROFILES
      ? input.speedProfile
      : 'TURBO';
  const profile = TURBO_SPEED_PROFILES[profileId];
  const tv247PaceMode: Tv247PaceMode =
    input.tv247PaceMode === 'MULTI_MACHINE_SAFE' ? 'MULTI_MACHINE_SAFE' : 'SINGLE_MACHINE';
  tv247OriginGate.setMode(tv247PaceMode);
  const mode = input.mode === 'PENDING_ONLY' ? 'PENDING_ONLY' : 'FULL_PIPELINE';
  const earlyExitOnEmail = input.earlyExitOnEmail !== false;
  const skipVerification = Boolean(input.skipVerification);
  const maxPages = Math.max(1, Math.min(200, input.maxPages ?? 5));

  const directUrls = (input.directUrls || []).map((u) => u.trim()).filter(Boolean);
  const regions = input.regionCodes || [];
  const categories = input.categoryCodes || [];

  const combos: Array<{ provinceSlug?: string; categorySlug?: string; directUrl?: string; label: string }> = [];
  if (mode === 'FULL_PIPELINE') {
    if (directUrls.length > 0) {
      for (const u of directUrls) {
        combos.push({ directUrl: u, label: u });
      }
    } else {
      const regList = regions.length > 0 ? regions : [undefined];
      const catList = categories.length > 0 ? categories : [undefined];
      for (const r of regList) {
        for (const c of catList) {
          if (!r && !c && !input.keyword?.trim()) continue;
          combos.push({
            provinceSlug: r,
            categorySlug: c,
            label: `${r || 'Toàn quốc'} x ${c || 'Tất cả'}`,
          });
        }
      }
    }

    if (combos.length === 0) {
      throw new Error(
        'Vui lòng chọn ít nhất 1 Khu vực / Danh mục hoặc dán tối thiểu 1 URL trangvang247.com.'
      );
    }
  }

  let batchId: string | null = null;
  if (mode === 'FULL_PIPELINE') {
    const batch = await prisma.scrapeBatch.create({
      data: {
        regionLabel: input.regionLabel || (regions.length > 0 ? regions.join(', ') : 'Tùy chỉnh'),
        categoryLabel:
          input.categoryLabel || (categories.length > 0 ? categories.join(', ') : 'Tất cả'),
        sourceEntryUrl: directUrls[0] || null,
        status: 'RUNNING',
      },
    });
    batchId = batch.id;
  }

  const controller = new AbortController();

  Object.assign(rt, {
    state: 'RUNNING' as TurboEngineRunState,
    mode,
    batchId,
    speedProfile: profile.id,
    tv247PaceMode,
    tv247CooldownActive: false,
    tv247CooldownMessage: null,
    earlyExitOnEmail,
    skipVerification,
    currentScopeLabel:
      mode === 'PENDING_ONLY'
        ? 'Cào Website đang chờ (PENDING)'
        : combos[0]?.label || 'Đang khởi động',
    totalCombinations: mode === 'PENDING_ONLY' ? 1 : combos.length,
    completedCombinations: 0,
    startedAtMs: Date.now(),
    finishedAtMs: null,
    pausedAccumulatedMs: 0,
    lastPauseStartedMs: null,
    errorMessage: null,
    logs: [],
    controller,
    lane1: {
      active: mode === 'FULL_PIPELINE',
      pagesScanned: 0,
      companiesSaved: 0,
      websitesQueued: 0,
      directEmailsSaved: 0,
    },
    lane2Counters: {
      hasGmailCount: 0,
      workEmailOnlyCount: 0,
      noEmailCount: 0,
      deadCount: 0,
    },
  });

  const isPausedFn = () => rt.state === 'PAUSED';

  const verifierPool = skipVerification
    ? null
    : new DualLaneVerifierPool({
        corpConcurrency: profile.corpVerifyConcurrency,
        gmailConcurrency: profile.gmailVerifyConcurrency,
        signal: controller.signal,
        isPaused: isPausedFn,
      });

  const crawlWriter = new BufferedCrawlWriter({
    flushThreshold: 25,
    flushIntervalMs: 1500,
    onEmailsCommitted: (emails) => {
      if (!verifierPool || controller.signal.aborted) return;
      verifierPool.pushMany(
        emails.map((em) => ({
          id: em.id,
          email: em.email,
          emailType: em.emailType,
          emailDomain: em.emailDomain,
        }))
      );
    },
  });

  await crawlWriter.init();

  const lane2Queue = new DynamicWorkerQueue<TurboDiscoveredWebsiteItem>(
    async (site) => {
      if (controller.signal.aborted) return;

      const result = await crawlSiteWithEarlyExit(site.websiteUrl, {
        earlyExitOnEmail,
        signal: controller.signal,
      });

      if (controller.signal.aborted && !result.ok && result.errorNote === 'ABORTED') {
        return;
      }

      if (!result.ok) {
        rt.lane2Counters.deadCount += 1;
        crawlWriter.enqueueResult(
          {
            id: site.id,
            batchId: site.batchId,
            webCrawlStatus: 'WEB_DEAD',
            httpStatus: result.httpStatus || 0,
            subpagesScanned: 0,
            errorNote: result.errorNote || 'Không kết nối được website',
            crawledAt: new Date(),
          },
          []
        );
        return;
      }

      const validAllEmails = crawlWriter.filterAgencyAndDedupeEmails(
        result.allEmails,
        site.cleanDomain,
        site.companyName
      );
      const validGmails = validAllEmails.filter((e) => e.emailType === 'GMAIL');
      const validCorpOrOther = validAllEmails.filter((e) => e.emailType !== 'GMAIL');
      const workNote =
        result.workEmails.length > 0 ? result.workEmails.slice(0, 8).join(', ') : null;

      let finalStatus: string;
      if (validGmails.length > 0) {
        finalStatus = 'DONE_HAS_GMAIL';
        rt.lane2Counters.hasGmailCount += 1;
        appendTurboLog(
          rt,
          formatTimeLog(
            `[+GMAIL] ${site.companyName} (${site.cleanDomain}, ${result.subpagesScanned} trang con): ${validAllEmails.map((e) => e.email).join(', ')}`
          )
        );
      } else if (validCorpOrOther.length > 0 || result.workEmails.length > 0) {
        finalStatus = 'DONE_WORK_EMAIL_ONLY';
        rt.lane2Counters.workEmailOnlyCount += 1;
        appendTurboLog(
          rt,
          formatTimeLog(
            `[+EMAIL CTY] ${site.companyName} (${site.cleanDomain}): ${workNote || validCorpOrOther.map((e) => e.email).join(', ')}`
          )
        );
      } else {
        finalStatus = 'DONE_NO_EMAIL';
        rt.lane2Counters.noEmailCount += 1;
      }

      crawlWriter.enqueueResult(
        {
          id: site.id,
          batchId: site.batchId,
          webCrawlStatus: finalStatus,
          httpStatus: result.httpStatus,
          subpagesScanned: result.subpagesScanned,
          workEmailsNote: workNote ?? site.workEmailsNote,
          crawledAt: new Date(),
        },
        validAllEmails.map((em) => ({
          canonicalGmail: em.canonicalKey,
          email: em.email,
          emailType: em.emailType,
          emailDomain: em.emailDomain,
          businessId: site.id,
          batchId: site.batchId,
          companyName: site.companyName,
          regionName: site.regionName,
          categoryName: site.categoryName,
          phone: site.phone,
          address: site.address,
          websiteUrl: site.websiteUrl,
          foundOnUrl: em.foundOnUrl,
        }))
      );
    },
    {
      concurrency: profile.websiteConcurrency,
      signal: controller.signal,
      isPaused: isPausedFn,
    }
  );

  rt.lane2Queue = lane2Queue;
  rt.crawlWriter = crawlWriter;
  rt.verifierPool = verifierPool;

  const enqueuedSiteIds = new Set<string>();
  const pushUniqueSitesToLane2 = (sites: TurboDiscoveredWebsiteItem[]) => {
    const fresh: TurboDiscoveredWebsiteItem[] = [];
    for (const s of sites) {
      if (enqueuedSiteIds.has(s.id)) continue;
      enqueuedSiteIds.add(s.id);
      fresh.push(s);
    }
    if (fresh.length > 0) {
      rt.lane1.websitesQueued += fresh.length;
      lane2Queue.pushMany(fresh);
    }
  };

  let pendingBackfillDone = false;
  const backfillPendingSitesIntoLane2 = async () => {
    if (pendingBackfillDone || controller.signal.aborted) return;
    pendingBackfillDone = true;
    try {
      const existingPending = await prisma.businessSite.findMany({
        where: {
          webCrawlStatus: 'PENDING',
          websiteUrl: { not: null },
        },
        orderBy: { createdAt: 'asc' },
        take: 2000,
      });
      const items: TurboDiscoveredWebsiteItem[] = existingPending
        .filter((s): s is typeof s & { websiteUrl: string } => Boolean(s.websiteUrl))
        .map((s) => ({
          id: s.id,
          batchId: s.batchId,
          companyName: s.companyName,
          regionName: s.regionName,
          categoryName: s.categoryName,
          phone: s.phone,
          address: s.address,
          websiteUrl: s.websiteUrl,
          cleanDomain: s.cleanDomain,
          workEmailsNote: s.workEmailsNote,
        }));
      const before = enqueuedSiteIds.size;
      pushUniqueSitesToLane2(items);
      const added = enqueuedSiteIds.size - before;
      if (added > 0) {
        appendTurboLog(
          rt,
          formatTimeLog(
            `[LÀN 2 ĐỘC LẬP] Nạp bổ sung ${added} Website PENDING sẵn có vào ${profile.websiteConcurrency} luồng cào trong lúc chờ TrangVang247.`
          )
        );
      }
    } catch {
      // Ignore backfill probe errors
    }
  };

  appendTurboLog(
    rt,
    formatTimeLog(
      `[TURBO BẮT ĐẦU] ${profile.label} | Nhịp TV247=${tv247PaceMode} | EarlyExit=${earlyExitOnEmail ? 'BẬT' : 'TẮT'} | Xác thực=${skipVerification ? 'BỎ QUA (Máy vệ tinh)' : 'SONG SONG 2 LÀN'}`
    )
  );

  rt.runPromise = (async () => {
    try {
      if (mode === 'FULL_PIPELINE' && batchId) {
        for (let idx = 0; idx < combos.length; idx += 1) {
          if (controller.signal.aborted) break;
          const combo = combos[idx];
          rt.currentScopeLabel = `${combo.label} (${idx + 1}/${combos.length})`;
          appendTurboLog(
            rt,
            formatTimeLog(`[LÀN 1] Bắt đầu tổ hợp ${idx + 1}/${combos.length}: ${combo.label}`)
          );

          const res1 = await streamHarvestTrangVang247ForTurbo({
            batchId,
            provinceSlug: combo.provinceSlug,
            categorySlug: combo.categorySlug,
            keyword: input.keyword?.trim() || undefined,
            directUrl: combo.directUrl,
            startPage: 1,
            maxPages,
            tv247PaceMode,
            useChrome9222: Boolean(input.useChrome9222),
            signal: controller.signal,
            isPaused: isPausedFn,
            onLog: (line) => appendTurboLog(rt, line),
            onPageDone: ({ page, totalPages }) => {
              rt.tv247CooldownActive = false;
              rt.tv247CooldownMessage = null;
              rt.lane1.pagesScanned += 1;
              rt.currentScopeLabel = `${combo.label} (Trang ${page}/${totalPages})`;
            },
            onSitesDiscovered: (sites) => {
              pushUniqueSitesToLane2(sites);
            },
            onUpstreamCooldown: ({ cycle, maxCycles, page, status }) => {
              rt.tv247CooldownActive = true;
              rt.tv247CooldownMessage = `TV247 trả HTTP ${status} ở trang ${page} - Đang nghỉ hồi phục (${cycle}/${maxCycles}). Làn 2 vẫn chạy ${profile.websiteConcurrency} luồng.`;
              void backfillPendingSitesIntoLane2();
            },
            onDirectEmailsSaved: (directEmails) => {
              rt.lane1.directEmailsSaved += directEmails.length;
              if (verifierPool && !controller.signal.aborted) {
                verifierPool.pushMany(
                  directEmails.map((em) => ({
                    id: em.id,
                    email: em.email,
                    emailType: em.emailType,
                    emailDomain: em.emailDomain,
                  }))
                );
              }
            },
          });

          rt.lane1.companiesSaved += res1.companiesSaved;
          rt.completedCombinations = idx + 1;
          appendTurboLog(
            rt,
            formatTimeLog(
              `[LÀN 1 XONG] ${combo.label}: ${res1.pagesScanned} trang, +${res1.companiesSaved} DN mới, +${res1.websitesQueued} Web đẩy sang Làn 2.`
            )
          );
          if (res1.endedEarlyDueToUpstream502) {
            break;
          }
        }
      } else {
        // PENDING_ONLY mode
        const pendingSites = await prisma.businessSite.findMany({
          where: {
            webCrawlStatus: 'PENDING',
            websiteUrl: { not: null },
          },
          orderBy: { createdAt: 'asc' },
          take: 5000,
        });

        const queuedItems: TurboDiscoveredWebsiteItem[] = pendingSites
          .filter((s): s is typeof s & { websiteUrl: string } => Boolean(s.websiteUrl))
          .map((s) => ({
            id: s.id,
            batchId: s.batchId,
            companyName: s.companyName,
            regionName: s.regionName,
            categoryName: s.categoryName,
            phone: s.phone,
            address: s.address,
            websiteUrl: s.websiteUrl,
            cleanDomain: s.cleanDomain,
            workEmailsNote: s.workEmailsNote,
          }));

        rt.completedCombinations = 1;
        appendTurboLog(
          rt,
          formatTimeLog(
            `[CÀO PENDING] Nạp ${queuedItems.length} Website đang chờ vào Worker Pool (${profile.websiteConcurrency} luồng).`
          )
        );
        pushUniqueSitesToLane2(queuedItems);
      }

      rt.tv247CooldownActive = false;
      rt.tv247CooldownMessage = null;
      rt.lane1.active = false;
      lane2Queue.markProducerDone();
      await lane2Queue.waitIdle();
      await crawlWriter.flushAllAndUpdateBatches();

      if (verifierPool) {
        verifierPool.markProducerDone();
        await verifierPool.waitIdle();
      }

      const stoppedByUser = controller.signal.aborted;
      rt.state = stoppedByUser ? 'STOPPED' : 'COMPLETED';
      rt.finishedAtMs = Date.now();

      if (batchId) {
        const [companiesFound, websitesFound, gmailsFound] = await Promise.all([
          prisma.businessSite.count({ where: { batchId } }),
          prisma.businessSite.count({ where: { batchId, websiteUrl: { not: null } } }),
          prisma.businessGmail.count({ where: { batchId } }),
        ]);
        await prisma.scrapeBatch
          .update({
            where: { id: batchId },
            data: {
              status: stoppedByUser ? 'STOPPED' : 'COMPLETED',
              companiesFound,
              websitesFound,
              gmailsFound,
            },
          })
          .catch(() => {});
      }

      const finalStats = getTurboEngineStatus();
      appendTurboLog(
        rt,
        formatTimeLog(
          `[TURBO ${stoppedByUser ? 'ĐÃ DỪNG' : 'HOÀN TẤT'}] Quét ${finalStats.lane2.completed} Web (${finalStats.websitesPerMin} web/phút), bắt ${finalStats.lane1.directEmailsSaved + finalStats.lane2.newEmailsSaved} Email mới (${finalStats.emailsPerMin} email/phút), xác thực ${finalStats.lane3.checkedCount} Email.`
        )
      );
    } catch (err) {
      rt.state = 'ERROR';
      rt.finishedAtMs = Date.now();
      rt.errorMessage = err instanceof Error ? err.message : 'Lỗi không xác định khi chạy Turbo';
      appendTurboLog(rt, formatTimeLog(`[LỖI TURBO] ${rt.errorMessage}`));

      if (batchId) {
        await prisma.scrapeBatch
          .update({
            where: { id: batchId },
            data: { status: 'STOPPED' },
          })
          .catch(() => {});
      }
    } finally {
      rt.lane1.active = false;
      crawlWriter.dispose();
      verifierPool?.dispose();
    }
  })();

  return {
    started: true,
    status: getTurboEngineStatus(),
  };
}
