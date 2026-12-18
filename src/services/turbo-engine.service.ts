import { ensureSqliteWalMode, prisma } from '@/lib/prisma';
import {
  DynamicWorkerQueue,
  cddnAuthOriginGate,
  clearDnsAliveCache,
  formatTimeLog,
  requestGlobalStop,
  resetGlobalStop,
  sleep,
  tv247OriginGate,
  tvvnOriginGate,
  type Tv247PaceMode,
} from '@/lib/async-queue';
import {
  streamHarvestTrangVang247ForTurbo,
  type TurboDiscoveredDirectEmail,
  type TurboDiscoveredWebsiteItem,
} from '@/services/trangvang247.service';
import {
  TVVN_CAT_PREFIX,
  TVVN_REGION_PREFIX,
  streamHarvestTrangVangVietNamForTurbo,
} from '@/services/trangvangvietnam.service';
import {
  CDDN_CAT_PREFIX,
  CDDN_REGION_PREFIX,
  streamHarvestCddnForTurbo,
} from '@/services/congdongdoanhnghiep.service';
import { closeTempChrome9222IfRunning } from '@/lib/chrome-temp-9222';
import {
  BufferedCrawlWriter,
  crawlSiteWithEarlyExit,
} from '@/services/website-crawler.service';
import { DualLaneVerifierPool } from '@/services/gmail-verifier.service';
import { TURBO_SPEED_PROFILES, type TurboSpeedProfileId } from '@/config/ui-config';
import type { DirectorySourceId, TurboEngineRunState, TurboEngineStatus } from '@/types/tv247';

export interface TurboStartInput {
  mode?: 'FULL_PIPELINE' | 'PENDING_ONLY';
  sources?: DirectorySourceId[];
  speedProfile?: TurboSpeedProfileId;
  tv247PaceMode?: Tv247PaceMode;
  useChrome9222?: boolean;
  earlyExitOnEmail?: boolean;
  contactFirstCrawl?: boolean;
  skipVerification?: boolean;
  deepFetchTvvnDetail?: boolean;
  cddnScanSitemap?: boolean;
  cddnGmailOnlyUnlock?: boolean;
  regionCodes?: string[];
  categoryCodes?: string[];
  regionLabel?: string;
  categoryLabel?: string;
  keyword?: string;
  directUrls?: string[];
  maxPages?: number;
}

export interface TurboComboTask {
  source: DirectorySourceId;
  provinceSlug?: string;
  categorySlug?: string;
  directUrl?: string;
  label: string;
}

export function detectDirectUrlSource(rawUrl: string): DirectorySourceId {
  const lower = rawUrl.toLowerCase();
  if (lower.includes('trangvangvietnam.com')) return 'TRANGVANGVIETNAM';
  if (lower.includes('congdongdoanhnghiep.vn')) return 'CONGDONGDOANHNGHIEP';
  return 'TRANGVANG247';
}

const TVVN_GLOBAL_CATEGORIES = new Set<string>([`${TVVN_CAT_PREFIX}psearch-email`]);
const CDDN_GLOBAL_CATEGORIES = new Set<string>([`${CDDN_CAT_PREFIX}CDDN_FULL_SITEMAP`]);

/**
 * Strictly builds Lane-1 tasks ONLY for explicitly selected sources.
 * Never falls back to TRANGVANG247 when TRANGVANG247 is unchecked,
 * and deduplicates nationwide global categories so they run once instead of N provinces.
 */
export function buildIsolatedTurboCombos(input: TurboStartInput): {
  selectedSources: DirectorySourceId[];
  combos: TurboComboTask[];
} {
  const mode = input.mode === 'PENDING_ONLY' ? 'PENDING_ONLY' : 'FULL_PIPELINE';
  const directUrls = (input.directUrls || []).map((u) => u.trim()).filter(Boolean);
  const regions = input.regionCodes || [];
  const categories = input.categoryCodes || [];

  if (mode === 'PENDING_ONLY') {
    return { selectedSources: [], combos: [] };
  }

  const explicitSources =
    Array.isArray(input.sources) && input.sources.length > 0
      ? Array.from(new Set(input.sources))
      : [];

  if (directUrls.length > 0) {
    const allowedSet = explicitSources.length > 0 ? new Set(explicitSources) : null;
    const combos: TurboComboTask[] = [];
    for (const u of directUrls) {
      const detected = detectDirectUrlSource(u);
      if (allowedSet && !allowedSet.has(detected)) {
        continue;
      }
      combos.push({ source: detected, directUrl: u, label: u });
    }
    if (combos.length === 0) {
      throw new Error(
        'Các URL đã dán không thuộc nguồn danh bạ đang tích chọn. Vui lòng tích chọn đúng nguồn tương ứng.'
      );
    }
    return {
      selectedSources: Array.from(new Set(combos.map((c) => c.source))),
      combos,
    };
  }

  if (explicitSources.length === 0) {
    throw new Error('Vui lòng tích chọn ít nhất 1 nguồn danh bạ để bắt đầu.');
  }

  const combos: TurboComboTask[] = [];
  for (const src of explicitSources) {
    let srcRegions: string[] = [];
    let srcCats: string[] = [];

    if (src === 'TRANGVANG247') {
      srcRegions = regions.filter(
        (r) => !r.startsWith(TVVN_REGION_PREFIX) && !r.startsWith(CDDN_REGION_PREFIX)
      );
      srcCats = categories.filter(
        (c) => !c.startsWith(TVVN_CAT_PREFIX) && !c.startsWith(CDDN_CAT_PREFIX)
      );
      const regList = srcRegions.length > 0 ? srcRegions : [undefined];
      const catList = srcCats.length > 0 ? srcCats : [undefined];
      for (const r of regList) {
        for (const c of catList) {
          if (!r && !c && !input.keyword?.trim()) continue;
          combos.push({
            source: src,
            provinceSlug: r,
            categorySlug: c,
            label: `[${src}] ${r || 'Toàn quốc'} x ${c || 'Tất cả'}`,
          });
        }
      }
      continue;
    }

    if (src === 'TRANGVANGVIETNAM') {
      srcRegions = regions.filter((r) => r.startsWith(TVVN_REGION_PREFIX));
      srcCats = categories.filter((c) => c.startsWith(TVVN_CAT_PREFIX));
      if (srcCats.length === 0 && !input.keyword?.trim()) {
        srcCats = [`${TVVN_CAT_PREFIX}psearch-email`];
      }

      const globalCats = srcCats.filter((c) => TVVN_GLOBAL_CATEGORIES.has(c));
      const localCats = srcCats.filter((c) => !TVVN_GLOBAL_CATEGORIES.has(c));

      for (const gc of globalCats) {
        combos.push({
          source: src,
          provinceSlug: undefined,
          categorySlug: gc,
          label: `[${src}] Toàn quốc x ${gc}`,
        });
      }

      if (localCats.length > 0 || input.keyword?.trim()) {
        const effRegions =
          srcRegions.length > 0 ? srcRegions : [`${TVVN_REGION_PREFIX}tp-ho-chi-minh`];
        const effCats = localCats.length > 0 ? localCats : [undefined];
        for (const r of effRegions) {
          for (const c of effCats) {
            combos.push({
              source: src,
              provinceSlug: r,
              categorySlug: c,
              label: `[${src}] ${r || 'Toàn quốc'} x ${c || 'Tìm từ khóa'}`,
            });
          }
        }
      }
      continue;
    }

    if (src === 'CONGDONGDOANHNGHIEP') {
      srcRegions = regions.filter((r) => r.startsWith(CDDN_REGION_PREFIX));
      srcCats = categories.filter((c) => c.startsWith(CDDN_CAT_PREFIX));
      if (input.cddnScanSitemap && !srcCats.includes(`${CDDN_CAT_PREFIX}CDDN_FULL_SITEMAP`)) {
        srcCats = [`${CDDN_CAT_PREFIX}CDDN_FULL_SITEMAP`, ...srcCats];
      }

      const globalCats = srcCats.filter((c) => CDDN_GLOBAL_CATEGORIES.has(c));
      const localCats = srcCats.filter((c) => !CDDN_GLOBAL_CATEGORIES.has(c));

      for (const gc of globalCats) {
        combos.push({
          source: src,
          provinceSlug: undefined,
          categorySlug: gc,
          label: `[${src}] Toàn quốc x ${gc}`,
        });
      }

      if (
        srcRegions.length > 0 ||
        localCats.length > 0 ||
        Boolean(input.keyword?.trim()) ||
        globalCats.length === 0
      ) {
        const effRegions =
          srcRegions.length > 0
            ? srcRegions
            : localCats.length === 0
              ? [`${CDDN_REGION_PREFIX}ho-chi-minh`]
              : [undefined];
        const effCats = localCats.length > 0 ? localCats : [undefined];
        for (const r of effRegions) {
          for (const c of effCats) {
            combos.push({
              source: src,
              provinceSlug: r,
              categorySlug: c,
              label: `[${src}] ${r || 'Toàn quốc'} x ${c || 'Tất cả'}`,
            });
          }
        }
      }
    }
  }

  if (combos.length === 0) {
    throw new Error('Vui lòng chọn ít nhất 1 Khu vực hoặc Danh mục cho nguồn đang bật.');
  }

  return { selectedSources: explicitSources, combos };
}

export function computeTurboRates(params: {
  elapsedActiveMs: number;
  startedAtMs: number;
  websitesCompleted: number;
  totalEmailsFoundInRun: number;
  verifiedCompletedInRun: number;
}): { websitesPerMin: number; emailsPerMin: number; verifiedPerMin: number } {
  if (params.startedAtMs <= 0) {
    return { websitesPerMin: 0, emailsPerMin: 0, verifiedPerMin: 0 };
  }
  const elapsedMinutes = Math.max(params.elapsedActiveMs / 60000, 0.05);
  return {
    websitesPerMin:
      params.websitesCompleted > 0
        ? Number((params.websitesCompleted / elapsedMinutes).toFixed(1))
        : 0,
    emailsPerMin:
      params.totalEmailsFoundInRun > 0
        ? Number((params.totalEmailsFoundInRun / elapsedMinutes).toFixed(1))
        : 0,
    verifiedPerMin:
      params.verifiedCompletedInRun > 0
        ? Number((params.verifiedCompletedInRun / elapsedMinutes).toFixed(1))
        : 0,
  };
}

interface TurboRuntimeState {
  state: TurboEngineRunState;
  mode: 'FULL_PIPELINE' | 'PENDING_ONLY';
  activeSources: DirectorySourceId[];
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
  lastActivityAtMs: number;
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
    activeSources: ['TRANGVANG247'],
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
    lastActivityAtMs: 0,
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

  const { websitesPerMin, emailsPerMin, verifiedPerMin } = computeTurboRates({
    elapsedActiveMs,
    startedAtMs: rt.startedAtMs,
    websitesCompleted: q2.completed,
    totalEmailsFoundInRun: totalEmailsCollected,
    verifiedCompletedInRun: v3.checkedCount,
  });

  return {
    state: rt.state,
    mode: rt.mode,
    activeSources: rt.activeSources,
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

  if (input.useChrome9222 !== true) {
    await closeTempChrome9222IfRunning().catch(() => {});
  }

  const profileId: TurboSpeedProfileId =
    input.speedProfile && input.speedProfile in TURBO_SPEED_PROFILES
      ? input.speedProfile
      : 'TURBO';
  const profile = TURBO_SPEED_PROFILES[profileId];
  const tv247PaceMode: Tv247PaceMode =
    input.tv247PaceMode === 'MULTI_MACHINE_SAFE' ? 'MULTI_MACHINE_SAFE' : 'SINGLE_MACHINE';
  tv247OriginGate.setMode(tv247PaceMode);
  tvvnOriginGate.setMode(tv247PaceMode);
  cddnAuthOriginGate.setMode(tv247PaceMode);
  const mode = input.mode === 'PENDING_ONLY' ? 'PENDING_ONLY' : 'FULL_PIPELINE';
  const earlyExitOnEmail = input.earlyExitOnEmail !== false;
  const contactFirstCrawl = input.contactFirstCrawl !== false;
  const skipVerification = Boolean(input.skipVerification);
  const useChrome9222 = input.useChrome9222 === true;
  const maxPages = Math.max(1, Math.min(200, input.maxPages ?? 5));

  const directUrls = (input.directUrls || []).map((u) => u.trim()).filter(Boolean);
  const regions = input.regionCodes || [];
  const categories = input.categoryCodes || [];
  const { selectedSources, combos } = buildIsolatedTurboCombos(input);

  const batchSourceDirectory =
    selectedSources.length > 1 ? 'MULTI_SOURCE' : selectedSources[0] || 'TRANGVANG247';

  let batchId: string | null = null;
  if (mode === 'FULL_PIPELINE') {
    const batch = await prisma.scrapeBatch.create({
      data: {
        sourceDirectory: batchSourceDirectory,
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
    activeSources: selectedSources,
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
    lastActivityAtMs: Date.now(),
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
        onOutcome: () => {
          rt.lastActivityAtMs = Date.now();
        },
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
        contactFirstCrawl,
        useChrome9222,
        signal: controller.signal,
      });
      rt.lastActivityAtMs = Date.now();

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
      `[TURBO BẮT ĐẦU] ${profile.label} | Nguồn: ${selectedSources.join(' + ')} | Nhịp=${tv247PaceMode} | EarlyExit=${earlyExitOnEmail ? 'BẬT' : 'TẮT'} | Xác thực=${skipVerification ? 'BỎ QUA (Máy vệ tinh)' : 'SONG SONG 2 LÀN'}`
    )
  );

  const pushDirectEmailsToLane3 = (directEmails: TurboDiscoveredDirectEmail[]) => {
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
  };

  rt.runPromise = (async () => {
    let activeComboController: AbortController | null = null;
    let lane3SweepTimer: NodeJS.Timeout | null = null;
    let heartbeatTimer: NodeJS.Timeout | null = null;
    let sweepBusy = false;

    const runLane3UnverifiedSweep = async () => {
      if (!verifierPool || sweepBusy || controller.signal.aborted || rt.state !== 'RUNNING') {
        return;
      }
      sweepBusy = true;
      try {
        const unverifiedRows = await prisma.businessGmail.findMany({
          where: { verifyStatus: 'UNVERIFIED' },
          orderBy: { createdAt: 'desc' },
          take: 80,
          select: {
            id: true,
            email: true,
            emailType: true,
            emailDomain: true,
          },
        });
        const freshTargets = unverifiedRows
          .filter((r) => !verifierPool.isEnqueued(r.id))
          .slice(0, 30);
        if (freshTargets.length > 0) {
          verifierPool.pushMany(
            freshTargets.map((r) => ({
              id: r.id,
              email: r.email,
              emailType:
                r.emailType === 'CORPORATE' || r.emailType === 'OTHER_PROVIDER'
                  ? r.emailType
                  : 'GMAIL',
              emailDomain: r.emailDomain,
            }))
          );
        }
      } catch {
        // Ignore sweep read hiccups
      } finally {
        sweepBusy = false;
      }
    };

    if (verifierPool) {
      void runLane3UnverifiedSweep();
      lane3SweepTimer = setInterval(() => {
        void runLane3UnverifiedSweep();
      }, 4000);
    }

    heartbeatTimer = setInterval(() => {
      if (rt.state !== 'RUNNING' || !rt.lane1.active) return;
      if (Date.now() - rt.lastActivityAtMs > 40000) {
        appendTurboLog(
          rt,
          formatTimeLog(
            `[WATCHDOG] Chặng Làn 1 đứng yên quá 40s (${rt.currentScopeLabel}) -> Tự động bỏ qua chặng kẹt để tiếp tục tổ hợp kế tiếp.`
          )
        );
        rt.lastActivityAtMs = Date.now();
        activeComboController?.abort();
      }
    }, 10000);

    try {
      if (mode === 'FULL_PIPELINE' && batchId) {
        let tv247StoppedEarly = false;
        for (let idx = 0; idx < combos.length; idx += 1) {
          if (controller.signal.aborted) break;
          const combo = combos[idx];
          if (combo.source === 'TRANGVANG247' && tv247StoppedEarly) {
            rt.completedCombinations = idx + 1;
            continue;
          }

          const comboController = new AbortController();
          activeComboController = comboController;
          const onMasterAbort = () => comboController.abort();
          controller.signal.addEventListener('abort', onMasterAbort, { once: true });

          rt.lastActivityAtMs = Date.now();
          rt.currentScopeLabel = `${combo.label} (${idx + 1}/${combos.length})`;
          appendTurboLog(
            rt,
            formatTimeLog(`[LÀN 1] Bắt đầu tổ hợp ${idx + 1}/${combos.length}: ${combo.label}`)
          );

          try {
            if (combo.source === 'TRANGVANGVIETNAM') {
              const resTvvn = await streamHarvestTrangVangVietNamForTurbo({
                batchId,
                provinceSlug: combo.provinceSlug,
                categorySlug: combo.categorySlug,
                keyword: input.keyword?.trim() || undefined,
                directUrl: combo.directUrl,
                maxPages,
                deepFetchListingDetail: input.deepFetchTvvnDetail !== false,
                tv247PaceMode,
                useChrome9222: Boolean(input.useChrome9222),
                signal: comboController.signal,
                isPaused: isPausedFn,
                onLog: (line) => {
                  rt.lastActivityAtMs = Date.now();
                  appendTurboLog(rt, line);
                },
                onPageDone: ({ page, totalPages, pageCompaniesSaved }) => {
                  rt.lastActivityAtMs = Date.now();
                  rt.lane1.pagesScanned += 1;
                  rt.lane1.companiesSaved += pageCompaniesSaved ?? 0;
                  rt.currentScopeLabel = `${combo.label} (Trang ${page}/${totalPages})`;
                },
                onSitesDiscovered: (sites) => pushUniqueSitesToLane2(sites),
                onDirectEmailsSaved: pushDirectEmailsToLane3,
              });
              rt.completedCombinations = idx + 1;
              appendTurboLog(
                rt,
                formatTimeLog(
                  `[LÀN 1 XONG] ${combo.label}: ${resTvvn.pagesScanned} trang, +${resTvvn.companiesSaved} DN mới, +${resTvvn.websitesQueued} Web sang Làn 2, +${resTvvn.directGmailsSaved} Email trực tiếp.`
                )
              );
              continue;
            }

            if (combo.source === 'CONGDONGDOANHNGHIEP') {
              const resCddn = await streamHarvestCddnForTurbo({
                batchId,
                provinceSlug: combo.provinceSlug,
                categorySlug: combo.categorySlug,
                keyword: input.keyword?.trim() || undefined,
                directUrl: combo.directUrl,
                maxPages,
                scanSitemap: Boolean(input.cddnScanSitemap),
                gmailOnlyUnlock: Boolean(input.cddnGmailOnlyUnlock),
                tv247PaceMode,
                signal: comboController.signal,
                isPaused: isPausedFn,
                onLog: (line) => {
                  rt.lastActivityAtMs = Date.now();
                  appendTurboLog(rt, line);
                },
                onPageDone: ({ page, totalPages, pageCompaniesSaved }) => {
                  rt.lastActivityAtMs = Date.now();
                  rt.lane1.pagesScanned += 1;
                  rt.lane1.companiesSaved += pageCompaniesSaved ?? 0;
                  rt.currentScopeLabel = `${combo.label} (Trang ${page}/${totalPages})`;
                },
                onSitesDiscovered: (sites) => pushUniqueSitesToLane2(sites),
                onDirectEmailsSaved: pushDirectEmailsToLane3,
              });
              rt.completedCombinations = idx + 1;
              appendTurboLog(
                rt,
                formatTimeLog(
                  `[LÀN 1 XONG] ${combo.label}: ${resCddn.pagesScanned} trang, +${resCddn.companiesSaved} DN mới, +${resCddn.websitesQueued} Web sang Làn 2, +${resCddn.directGmailsSaved} Email mở khóa.`
                )
              );
              continue;
            }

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
              signal: comboController.signal,
              isPaused: isPausedFn,
              onLog: (line) => {
                rt.lastActivityAtMs = Date.now();
                appendTurboLog(rt, line);
              },
              onPageDone: ({ page, totalPages, pageCompaniesSaved }) => {
                rt.lastActivityAtMs = Date.now();
                rt.tv247CooldownActive = false;
                rt.tv247CooldownMessage = null;
                rt.lane1.pagesScanned += 1;
                rt.lane1.companiesSaved += pageCompaniesSaved ?? 0;
                rt.currentScopeLabel = `${combo.label} (Trang ${page}/${totalPages})`;
              },
              onSitesDiscovered: (sites) => {
                pushUniqueSitesToLane2(sites);
              },
              onUpstreamCooldown: ({ cycle, maxCycles, page, status }) => {
                rt.lastActivityAtMs = Date.now();
                rt.tv247CooldownActive = true;
                rt.tv247CooldownMessage = `TV247 trả HTTP ${status} ở trang ${page} - Đang nghỉ hồi phục (${cycle}/${maxCycles}). Làn 2 vẫn chạy ${profile.websiteConcurrency} luồng.`;
                void backfillPendingSitesIntoLane2();
              },
              onDirectEmailsSaved: pushDirectEmailsToLane3,
            });

            rt.completedCombinations = idx + 1;
            appendTurboLog(
              rt,
              formatTimeLog(
                `[LÀN 1 XONG] ${combo.label}: ${res1.pagesScanned} trang, +${res1.companiesSaved} DN mới, +${res1.websitesQueued} Web đẩy sang Làn 2.`
              )
            );
            if (res1.endedEarlyDueToUpstream502) {
              tv247StoppedEarly = true;
            }
          } finally {
            controller.signal.removeEventListener('abort', onMasterAbort);
            if (activeComboController === comboController) {
              activeComboController = null;
            }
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
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      lane2Queue.markProducerDone();
      await lane2Queue.waitIdle();
      await crawlWriter.flushAllAndUpdateBatches();

      if (verifierPool) {
        if (lane3SweepTimer) {
          clearInterval(lane3SweepTimer);
          lane3SweepTimer = null;
        }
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
      if (lane3SweepTimer) clearInterval(lane3SweepTimer);
      if (heartbeatTimer) clearInterval(heartbeatTimer);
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
