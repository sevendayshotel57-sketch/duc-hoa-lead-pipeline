import { prisma } from '@/lib/prisma';
import { formatTimeLog, sleep } from '@/lib/async-queue';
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
} from '@/types/tv247';

const CHECKPOINT_SETTING_KEY = 'duc_hoa_mobile_harvester_checkpoint';
const MAX_LOGS = 200;

interface RunnerMemoryState {
  state: MobileHarvesterRunState;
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
};

function getRunnerState(): RunnerMemoryState {
  if (!globalRunner.__ducHoaMobileHarvester) {
    globalRunner.__ducHoaMobileHarvester = {
      state: 'IDLE',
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

export async function resetHarvesterCheckpoint(): Promise<void> {
  const st = getRunnerState();
  if (st.state === 'RUNNING' || st.state === 'PAUSED') {
    throw new Error('Hãy dừng tiến trình trước khi xóa checkpoint.');
  }
  await prisma.appSetting
    .delete({ where: { key: CHECKPOINT_SETTING_KEY } })
    .catch(() => {});
  for (const s of ALL_SOURCES) {
    st.progressBySource[s] = createEmptyProgress(s);
  }
  st.logs = [];
  st.state = 'IDLE';
  st.activeLabel = 'Đã xóa checkpoint — sẵn sàng chạy mới';
  st.errorMessage = null;
}

export async function getHarvesterStatus(): Promise<MobileHarvesterStatus> {
  const st = getRunnerState();
  const [cp, summary] = await Promise.all([
    loadCheckpoint(),
    getMobileHarvesterSummary(),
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
    hasCheckpoint: Boolean(cp),
    checkpointUpdatedAt: cp?.updatedAt || null,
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
    pushLog('Đã tạm dừng tiến trình (checkpoint được lưu tự động).');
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
    pushLog('Tiếp tục chạy từ vị trí tạm dừng...');
  }
}

export function stopHarvester(): void {
  const st = getRunnerState();
  if (st.state === 'RUNNING' || st.state === 'PAUSED' || st.state === 'WAITING_CAPTCHA') {
    st.stopRequested = true;
    st.pauseRequested = false;
    st.state = 'STOPPING';
    pushLog('Đang gửi tín hiệu dừng an toàn & lưu checkpoint...');
  }
}

export async function startHarvester(
  config: MobileHarvesterConfig,
  resumeFromCheckpoint = true
): Promise<void> {
  const st = getRunnerState();
  if (st.state === 'RUNNING' || st.state === 'PAUSED') {
    throw new Error('Tiến trình cào SĐT Đức Hòa đang chạy.');
  }

  const selectedSources = ALL_SOURCES.filter((s) => Boolean(config.enabledSources?.[s]));
  if (selectedSources.length === 0) {
    throw new Error('Vui lòng bật ít nhất 1 trong 4 nguồn thu thập.');
  }

  const checkpoint =
    (resumeFromCheckpoint ? await loadCheckpoint() : null) || createEmptyCheckpoint();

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

  pushLog(
    `Bắt đầu chạy ${selectedSources.length} nguồn: ${selectedSources.join(', ')} (${resumeFromCheckpoint ? 'tiếp tục checkpoint' : 'chạy mới'}).`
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
        let dirtyCount = 0;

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
            } else if (!st.stopRequested && !st.pauseRequested) {
              st.state = 'RUNNING';
              st.progressBySource[source].state = 'RUNNING';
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
          markUnitDone: async (unitKey: string) => {
            if (!doneSet.has(unitKey)) {
              doneSet.add(unitKey);
              doneArr.push(unitKey);
              dirtyCount += 1;
              if (dirtyCount >= 5) {
                dirtyCount = 0;
                await saveCheckpoint(checkpoint);
              }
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
        st.activeLabel = 'Đã dừng an toàn (checkpoint đã lưu)';
        pushLog('Đã dừng an toàn. Có thể bấm "Chạy tiếp" bất cứ lúc nào.');
      } else {
        st.state = 'COMPLETED';
        st.activeLabel = 'Hoàn tất tất cả nguồn đã bật';
        pushLog('Hoàn tất tất cả các nguồn cào SĐT Đức Hòa đã bật!');
      }
    } catch (err) {
      st.state = 'ERROR';
      st.errorMessage = err instanceof Error ? err.message : String(err);
      pushLog(`[LỖI HỆ THỐNG] ${st.errorMessage}`);
    } finally {
      st.pauseRequested = false;
      st.stopRequested = false;
      st.runPromise = null;
    }
  })();
}
