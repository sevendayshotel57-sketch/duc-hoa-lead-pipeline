import crypto from 'node:crypto';
import { prisma } from '@/lib/prisma';
import { formatTimeLog, sleep } from '@/lib/async-queue';
import { ensureMobileHarvestTable } from '@/services/mobile-harvest-schema';
import { getMobileHarvesterSummary } from '@/services/duc-hoa-mobile-pipeline.service';
import { runSource1WarehouseAndWeb } from '@/services/mobile-harvesters/source1-warehouse-web';
import { runSource2GoogleMaps } from '@/services/mobile-harvesters/source2-google-maps';
import { runSource3PublicMst } from '@/services/mobile-harvesters/source3-public-mst';
import { runSource4RecruitmentKcn } from '@/services/mobile-harvesters/source4-recruitment-kcn';
import type {
  MobileHarvesterCheckpoint,
  MobileHarvesterConfig,
  MobileHarvesterRunState,
  MobileHarvesterSourceId,
  MobileHarvesterSourceProgress,
  MobileHarvesterStatus,
  PersistedScrapeJobInfo,
} from '@/types/tv247';

const CHECKPOINT_SETTING_KEY = 'duc_hoa_mobile_harvester_checkpoint';
const MAX_LOGS = 200;

interface RunnerMemoryState {
  state: MobileHarvesterRunState;
  currentJobId: string | null;
  currentConfig: MobileHarvesterConfig | null;
  currentCheckpoint: MobileHarvesterCheckpoint | null;
  currentSource: MobileHarvesterSourceId | null;
  activeLabel: string;
  startedAtMs: number | null;
  pauseRequested: boolean;
  stopRequested: boolean;
  progressBySource: Record<MobileHarvesterSourceId, MobileHarvesterSourceProgress>;
  logs: string[];
  errorMessage: string | null;
  runPromise: Promise<void> | null;
}

const ALL_SOURCES: MobileHarvesterSourceId[] = [
  'WAREHOUSE_WEB',
  'GOOGLE_MAPS',
  'PUBLIC_MST',
  'RECRUITMENT_KCN',
];

function createEmptyProgress(
  source: MobileHarvesterSourceId
): MobileHarvesterSourceProgress {
  return {
    source,
    state: 'IDLE',
    totalUnits: 0,
    completedUnits: 0,
    leadsFound: 0,
    tier1Saved: 0,
    currentLabel: 'Chưa chạy',
  };
}

function createEmptyCheckpoint(): MobileHarvesterCheckpoint {
  return {
    updatedAt: new Date().toISOString(),
    source1DoneIds: [],
    source2DoneQueries: [],
    source3DonePages: [],
    source4DonePages: [],
    stats: {
      WAREHOUSE_WEB: { leadsFound: 0, tier1Saved: 0 },
      GOOGLE_MAPS: { leadsFound: 0, tier1Saved: 0 },
      PUBLIC_MST: { leadsFound: 0, tier1Saved: 0 },
      RECRUITMENT_KCN: { leadsFound: 0, tier1Saved: 0 },
    },
  };
}

const globalRunner = globalThis as unknown as {
  __ducHoaMobileHarvester?: RunnerMemoryState;
  __ducHoaShutdownHookRegistered?: boolean;
};

function getRunnerState(): RunnerMemoryState {
  if (!globalRunner.__ducHoaMobileHarvester) {
    globalRunner.__ducHoaMobileHarvester = {
      state: 'IDLE',
      currentJobId: null,
      currentConfig: null,
      currentCheckpoint: null,
      currentSource: null,
      activeLabel: 'Sẵn sàng',
      startedAtMs: null,
      pauseRequested: false,
      stopRequested: false,
      progressBySource: {
        WAREHOUSE_WEB: createEmptyProgress('WAREHOUSE_WEB'),
        GOOGLE_MAPS: createEmptyProgress('GOOGLE_MAPS'),
        PUBLIC_MST: createEmptyProgress('PUBLIC_MST'),
        RECRUITMENT_KCN: createEmptyProgress('RECRUITMENT_KCN'),
      },
      logs: [],
      errorMessage: null,
      runPromise: null,
    };
  }
  return globalRunner.__ducHoaMobileHarvester;
}

function pushLog(msg: string): void {
  const st = getRunnerState();
  st.logs.push(formatTimeLog(msg));
  if (st.logs.length > MAX_LOGS) {
    st.logs.splice(0, st.logs.length - MAX_LOGS);
  }
}

function computeTotalQueriesForConfig(cfg: MobileHarvesterConfig | null): number {
  if (!cfg) return 0;
  let total = 0;
  if (cfg.enabledSources?.GOOGLE_MAPS) {
    total += (cfg.mapsAreas?.length || 0) * (cfg.mapsCategories?.length || 0);
  }
  if (cfg.enabledSources?.PUBLIC_MST) {
    total += (cfg.mstUrls?.length || 0) * (cfg.mstMaxPagesPerUrl || 5);
  }
  if (cfg.enabledSources?.RECRUITMENT_KCN) {
    total += (cfg.recruitmentUrls?.length || 0) * (cfg.recruitmentMaxPagesPerUrl || 3);
  }
  return total;
}

function flattenCompletedQueries(cp: MobileHarvesterCheckpoint): string[] {
  return [
    ...cp.source1DoneIds.map((id) => `S1:${id}`),
    ...cp.source2DoneQueries.map((q) => `S2:${q}`),
    ...cp.source3DonePages.map((u) => `S3:${u}`),
    ...cp.source4DonePages.map((u) => `S4:${u}`),
  ];
}

async function persistScrapeJob(
  jobId: string,
  status: string,
  config: MobileHarvesterConfig | null,
  cp: MobileHarvesterCheckpoint
): Promise<void> {
  await ensureMobileHarvestTable();
  const completedAll = flattenCompletedQueries(cp);
  const totalQueries = Math.max(
    computeTotalQueriesForConfig(config),
    getRunnerState().progressBySource.GOOGLE_MAPS.totalUnits +
      getRunnerState().progressBySource.WAREHOUSE_WEB.totalUnits +
      getRunnerState().progressBySource.PUBLIC_MST.totalUnits +
      getRunnerState().progressBySource.RECRUITMENT_KCN.totalUnits
  );
  const nowIso = new Date().toISOString();

  await prisma.$executeRawUnsafe(
    `INSERT INTO "duc_hoa_scrape_jobs" (
      "id", "status", "config_json", "total_queries",
      "completed_queries_json", "current_index", "stats_json", "updated_at"
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT("id") DO UPDATE SET
      "status" = excluded."status",
      "config_json" = excluded."config_json",
      "total_queries" = excluded."total_queries",
      "completed_queries_json" = excluded."completed_queries_json",
      "current_index" = excluded."current_index",
      "stats_json" = excluded."stats_json",
      "updated_at" = excluded."updated_at"`,
    jobId,
    status,
    JSON.stringify(config || {}),
    totalQueries,
    JSON.stringify(completedAll),
    completedAll.length,
    JSON.stringify(cp.stats),
    nowIso
  );
}

function registerShutdownHooks(): void {
  if (globalRunner.__ducHoaShutdownHookRegistered) return;
  globalRunner.__ducHoaShutdownHookRegistered = true;

  const handleShutdown = () => {
    const st = getRunnerState();
    if (
      st.currentJobId &&
      st.currentCheckpoint &&
      (st.state === 'RUNNING' || st.state === 'WAITING_CAPTCHA' || st.state === 'PAUSED')
    ) {
      st.pauseRequested = true;
      st.state = 'PAUSED';
      void persistScrapeJob(
        st.currentJobId,
        'PAUSED',
        st.currentConfig,
        st.currentCheckpoint
      ).catch(() => {});
      void saveCheckpoint(st.currentCheckpoint).catch(() => {});
    }
  };

  process.once('SIGINT', handleShutdown);
  process.once('SIGTERM', handleShutdown);
}

registerShutdownHooks();

export async function loadCheckpoint(): Promise<MobileHarvesterCheckpoint | null> {
  try {
    const row = await prisma.appSetting.findUnique({
      where: { key: CHECKPOINT_SETTING_KEY },
    });
    if (!row?.value) return null;
    const parsed = JSON.parse(row.value) as MobileHarvesterCheckpoint;
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

async function saveCheckpoint(cp: MobileHarvesterCheckpoint): Promise<void> {
  cp.updatedAt = new Date().toISOString();
  const value = JSON.stringify(cp);
  await prisma.appSetting.upsert({
    where: { key: CHECKPOINT_SETTING_KEY },
    create: { key: CHECKPOINT_SETTING_KEY, value },
    update: { value },
  });
}

export async function loadLatestPersistedJob(): Promise<PersistedScrapeJobInfo | null> {
  try {
    await ensureMobileHarvestTable();
    const rows = (await prisma.$queryRawUnsafe(
      `SELECT "id", "status", "config_json", "total_queries", "completed_queries_json", "current_index", "updated_at"
       FROM "duc_hoa_scrape_jobs"
       WHERE "status" IN ('PAUSED', 'RUNNING', 'WAITING_CAPTCHA')
       ORDER BY "updated_at" DESC
       LIMIT 1`
    )) as Array<{
      id: string;
      status: string;
      config_json: string;
      total_queries: number;
      completed_queries_json: string;
      current_index: number;
      updated_at: string;
    }>;

    const r = rows[0];
    if (!r) return null;

    let config: MobileHarvesterConfig | null = null;
    try {
      config = JSON.parse(r.config_json) as MobileHarvesterConfig;
    } catch {
      config = null;
    }

    let completedCount = r.current_index || 0;
    try {
      const arr = JSON.parse(r.completed_queries_json) as unknown;
      if (Array.isArray(arr)) completedCount = arr.length;
    } catch {
      // keep current_index
    }

    return {
      id: r.id,
      status: r.status,
      config,
      totalQueries: r.total_queries || 0,
      completedCount,
      currentIndex: r.current_index || completedCount,
      updatedAt: r.updated_at,
    };
  } catch {
    return null;
  }
}

export async function resetHarvesterCheckpoint(): Promise<void> {
  const st = getRunnerState();
  if (st.state === 'RUNNING' || st.state === 'PAUSED' || st.state === 'WAITING_CAPTCHA') {
    throw new Error('Hãy dừng tiến trình trước khi xóa tiến trình cũ.');
  }
  await ensureMobileHarvestTable();
  await prisma.appSetting
    .delete({ where: { key: CHECKPOINT_SETTING_KEY } })
    .catch(() => {});
  await prisma.$executeRawUnsafe(`DELETE FROM "duc_hoa_scrape_jobs"`).catch(() => {});
  for (const s of ALL_SOURCES) {
    st.progressBySource[s] = createEmptyProgress(s);
  }
  st.currentJobId = null;
  st.currentConfig = null;
  st.currentCheckpoint = null;
  st.logs = [];
  st.state = 'IDLE';
  st.activeLabel = 'Đã xóa tiến trình cũ — sẵn sàng chạy mới';
  st.errorMessage = null;
}

export async function getHarvesterStatus(): Promise<MobileHarvesterStatus> {
  const st = getRunnerState();
  const [cp, summary, persistedJob] = await Promise.all([
    loadCheckpoint(),
    getMobileHarvesterSummary(),
    loadLatestPersistedJob(),
  ]);

  const elapsedSec = st.startedAtMs
    ? Math.max(0, Math.floor((Date.now() - st.startedAtMs) / 1000))
    : 0;

  return {
    state: st.state,
    currentSource: st.currentSource,
    activeLabel: st.activeLabel,
    startedAt: st.startedAtMs ? new Date(st.startedAtMs).toISOString() : null,
    elapsedSec,
    progressBySource: {
      WAREHOUSE_WEB: { ...st.progressBySource.WAREHOUSE_WEB },
      GOOGLE_MAPS: { ...st.progressBySource.GOOGLE_MAPS },
      PUBLIC_MST: { ...st.progressBySource.PUBLIC_MST },
      RECRUITMENT_KCN: { ...st.progressBySource.RECRUITMENT_KCN },
    },
    logs: [...st.logs],
    errorMessage: st.errorMessage,
    hasCheckpoint: Boolean(cp || persistedJob),
    checkpointUpdatedAt: persistedJob?.updatedAt || cp?.updatedAt || null,
    persistedJob,
    summary,
  };
}

export function pauseHarvester(): void {
  const st = getRunnerState();
  if (st.state === 'RUNNING' || st.state === 'WAITING_CAPTCHA') {
    st.pauseRequested = true;
    st.state = 'PAUSED';
    if (st.currentSource) {
      st.progressBySource[st.currentSource].state = 'PAUSED';
    }
    if (st.currentJobId && st.currentCheckpoint) {
      void persistScrapeJob(
        st.currentJobId,
        'PAUSED',
        st.currentConfig,
        st.currentCheckpoint
      ).catch(() => {});
      void saveCheckpoint(st.currentCheckpoint).catch(() => {});
    }
    pushLog('Đã tạm dừng tiến trình & lưu trạng thái PAUSED xuống SQLite.');
  }
}

export function resumeHarvester(): void {
  const st = getRunnerState();
  if (st.state === 'PAUSED') {
    st.pauseRequested = false;
    st.state = 'RUNNING';
    if (st.currentSource) {
      st.progressBySource[st.currentSource].state = 'RUNNING';
    }
    if (st.currentJobId && st.currentCheckpoint) {
      void persistScrapeJob(
        st.currentJobId,
        'RUNNING',
        st.currentConfig,
        st.currentCheckpoint
      ).catch(() => {});
    }
    pushLog('Tiếp tục chạy từ vị trí tạm dừng...');
  }
}

export function stopHarvester(): void {
  const st = getRunnerState();
  if (
    st.state === 'RUNNING' ||
    st.state === 'PAUSED' ||
    st.state === 'WAITING_CAPTCHA'
  ) {
    st.stopRequested = true;
    st.pauseRequested = false;
    st.state = 'STOPPING';
    pushLog('Đang gửi tín hiệu dừng an toàn & lưu tiến trình vào SQLite...');
  }
}

export async function startHarvester(
  config: MobileHarvesterConfig,
  resumeFromCheckpoint = true
): Promise<void> {
  const st = getRunnerState();
  if (st.state === 'RUNNING' || st.state === 'PAUSED' || st.state === 'WAITING_CAPTCHA') {
    throw new Error('Tiến trình cào SĐT Đức Hòa đang chạy.');
  }

  const selectedSources = ALL_SOURCES.filter((s) => Boolean(config.enabledSources?.[s]));
  if (selectedSources.length === 0) {
    throw new Error('Vui lòng bật ít nhất 1 trong 4 nguồn thu thập.');
  }

  const existingJob = resumeFromCheckpoint ? await loadLatestPersistedJob() : null;
  const checkpoint =
    (resumeFromCheckpoint ? await loadCheckpoint() : null) || createEmptyCheckpoint();
  const jobId = existingJob?.id || crypto.randomUUID();

  st.currentJobId = jobId;
  st.currentConfig = config;
  st.currentCheckpoint = checkpoint;
  st.state = 'RUNNING';
  st.pauseRequested = false;
  st.stopRequested = false;
  st.startedAtMs = Date.now();
  st.errorMessage = null;
  st.logs = [];

  for (const s of ALL_SOURCES) {
    st.progressBySource[s] = {
      ...createEmptyProgress(s),
      state: config.enabledSources?.[s] ? 'QUEUED' : 'IDLE',
      leadsFound: checkpoint.stats?.[s]?.leadsFound || 0,
      tier1Saved: checkpoint.stats?.[s]?.tier1Saved || 0,
      currentLabel: config.enabledSources?.[s] ? 'Đang chờ lượt...' : 'Đã tắt',
    };
  }

  await saveCheckpoint(checkpoint);
  await persistScrapeJob(jobId, 'RUNNING', config, checkpoint);

  pushLog(
    `Bắt đầu chạy ${selectedSources.length} nguồn: ${selectedSources.join(', ')} (${
      resumeFromCheckpoint ? 'tiếp tục từ mốc đã lưu' : 'chạy mới'
    }).`
  );

  st.runPromise = (async () => {
    try {
      for (const source of selectedSources) {
        if (st.stopRequested) break;

        st.currentSource = source;
        st.progressBySource[source].state = 'RUNNING';
        st.activeLabel = `Đang chạy nguồn: ${source}`;

        const doneArr =
          source === 'WAREHOUSE_WEB'
            ? checkpoint.source1DoneIds
            : source === 'GOOGLE_MAPS'
              ? checkpoint.source2DoneQueries
              : source === 'PUBLIC_MST'
                ? checkpoint.source3DonePages
                : checkpoint.source4DonePages;
        const doneSet = new Set(doneArr);

        const ctx = {
          shouldStop: () => st.stopRequested,
          waitIfPaused: async () => {
            while (st.pauseRequested && !st.stopRequested) {
              await sleep(400);
            }
            return !st.stopRequested;
          },
          setWaitingCaptcha: (waiting: boolean, message?: string) => {
            if (waiting) {
              st.state = 'WAITING_CAPTCHA';
              st.progressBySource[source].state = 'WAITING_CAPTCHA';
              const msg =
                message ||
                'Phát hiện CAPTCHA trên Chrome 9222 — hãy giải thủ công, hệ thống đang tạm chờ...';
              st.activeLabel = msg;
              st.progressBySource[source].currentLabel = msg;
              void persistScrapeJob(jobId, 'WAITING_CAPTCHA', config, checkpoint).catch(
                () => {}
              );
            } else if (!st.stopRequested && !st.pauseRequested) {
              st.state = 'RUNNING';
              st.progressBySource[source].state = 'RUNNING';
              void persistScrapeJob(jobId, 'RUNNING', config, checkpoint).catch(() => {});
            }
          },
          log: pushLog,
          doneKeys: doneSet,
          onProgress: (patch: {
            totalUnits?: number;
            completedUnits?: number;
            leadsFoundDelta?: number;
            tier1SavedDelta?: number;
            currentLabel?: string;
          }) => {
            const prog = st.progressBySource[source];
            if (patch.totalUnits !== undefined) prog.totalUnits = patch.totalUnits;
            if (patch.completedUnits !== undefined) prog.completedUnits = patch.completedUnits;
            if (patch.leadsFoundDelta) {
              prog.leadsFound += patch.leadsFoundDelta;
              checkpoint.stats[source].leadsFound = prog.leadsFound;
            }
            if (patch.tier1SavedDelta) {
              prog.tier1Saved += patch.tier1SavedDelta;
              checkpoint.stats[source].tier1Saved = prog.tier1Saved;
            }
            if (patch.currentLabel !== undefined) {
              prog.currentLabel = patch.currentLabel;
              st.activeLabel = patch.currentLabel;
            }
          },
          // Persist immediately after EVERY completed query so shutting down never loses progress
          markUnitDone: async (unitKey: string) => {
            if (!doneSet.has(unitKey)) {
              doneSet.add(unitKey);
              doneArr.push(unitKey);
              await saveCheckpoint(checkpoint);
              await persistScrapeJob(
                jobId,
                st.pauseRequested ? 'PAUSED' : st.state,
                config,
                checkpoint
              );
            }
          },
        };

        try {
          if (source === 'WAREHOUSE_WEB') {
            await runSource1WarehouseAndWeb(config, ctx);
          } else if (source === 'GOOGLE_MAPS') {
            await runSource2GoogleMaps(config, ctx);
          } else if (source === 'PUBLIC_MST') {
            await runSource3PublicMst(config, ctx);
          } else if (source === 'RECRUITMENT_KCN') {
            await runSource4RecruitmentKcn(config, ctx);
          }

          await saveCheckpoint(checkpoint);
          st.progressBySource[source].state = st.stopRequested ? 'STOPPED' : 'DONE';
        } catch (err) {
          st.progressBySource[source].state = 'ERROR';
          pushLog(
            `[LỖI ${source}] ${err instanceof Error ? err.message : String(err)}`
          );
          await saveCheckpoint(checkpoint);
        }
      }

      st.currentSource = null;
      if (st.stopRequested) {
        st.state = 'STOPPED';
        st.activeLabel = 'Đã dừng an toàn (tiến trình đã lưu vào SQLite)';
        await persistScrapeJob(jobId, 'PAUSED', config, checkpoint);
        pushLog('Đã dừng an toàn. Có thể tắt máy & bấm "Chạy tiếp từ mốc đã lưu" hôm sau.');
      } else {
        st.state = 'COMPLETED';
        st.activeLabel = 'Hoàn tất tất cả nguồn đã bật';
        await persistScrapeJob(jobId, 'DONE', config, checkpoint);
        pushLog('Hoàn tất tất cả các nguồn cào SĐT Đức Hòa đã bật!');
      }
    } catch (err) {
      st.state = 'ERROR';
      st.errorMessage = err instanceof Error ? err.message : String(err);
      await persistScrapeJob(jobId, 'PAUSED', config, checkpoint).catch(() => {});
      pushLog(`[LỖI HỆ THỐNG] ${st.errorMessage}`);
    } finally {
      st.pauseRequested = false;
      st.stopRequested = false;
      st.runPromise = null;
    }
  })();
}
