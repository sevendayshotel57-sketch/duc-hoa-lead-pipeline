'use client';

import React, { useRef, useState } from 'react';
import {
  ArrowRight,
  Lock,
  MapPin,
  Pause,
  Play,
  Square,
  Terminal,
  Trash2,
} from 'lucide-react';
import {
  ALL_ZONES,
  INDUSTRIAL_CLUSTERS,
  getZoneByCode,
} from '@/config/duc-hoa-zones';
import { UI_CONFIG } from '@/config/ui-config';
import type { HarvesterEngine } from '@/services/multi-source-harvester.service';

interface AutopilotTabProps {
  linkedinEnabled: boolean;
  selectedZones: string[];
  onChangeSelectedZones: (zones: string[]) => void;
  onActionComplete: () => Promise<void>;
  onOpenGmailVault: () => void;
  onNotify: (type: 'success' | 'error', message: string) => void;
}

const DEFAULT_NON_LINKEDIN_ENGINES: HarvesterEngine[] = [
  'MAPS_DEEP_GRID',
  'YELLOW_PAGES_B2B',
  'JOB_PORTAL_HR',
  'FDI_CHINESE_GA',
  'DIRECT_GMAIL_OSINT',
];

export function AutopilotTab({
  linkedinEnabled,
  selectedZones,
  onChangeSelectedZones,
  onActionComplete,
  onOpenGmailVault,
  onNotify,
}: AutopilotTabProps) {
  const [selectedEngines, setSelectedEngines] = useState<HarvesterEngine[]>(
    DEFAULT_NON_LINKEDIN_ENGINES
  );
  const [skipCached, setSkipCached] = useState(true);
  const [deepPagination, setDeepPagination] = useState(false);

  const [running, setRunning] = useState(false);
  const [paused, setPaused] = useState(false);
  const [completed, setCompleted] = useState(false);
  const [cleaningDb, setCleaningDb] = useState(false);

  const [progressDone, setProgressDone] = useState(0);
  const [progressTotal, setProgressTotal] = useState(0);
  const [currentLabel, setCurrentLabel] = useState('');
  const [sessionNewGmails, setSessionNewGmails] = useState(0);
  const [logs, setLogs] = useState<string[]>([]);

  const pauseRef = useRef(false);
  const stopRef = useRef(false);

  const appendLogs = (entries: string[]) => {
    const stamped = entries.map((line) =>
      /^\[\d{2}:\d{2}:\d{2}\]/.test(line)
        ? line
        : `[${new Date().toLocaleTimeString('vi-VN', { hour12: false })}] ${line}`
    );
    setLogs((prev) => [...stamped, ...prev].slice(0, 300));
  };

  const toggleZone = (zoneCode: string) => {
    if (selectedZones.includes(zoneCode)) {
      onChangeSelectedZones(selectedZones.filter((z) => z !== zoneCode));
    } else {
      onChangeSelectedZones([...selectedZones, zoneCode]);
    }
  };

  const toggleCluster = (clusterCodes: string[]) => {
    const allChecked = clusterCodes.every((c) => selectedZones.includes(c));
    if (allChecked) {
      onChangeSelectedZones(selectedZones.filter((z) => !clusterCodes.includes(z)));
    } else {
      onChangeSelectedZones(Array.from(new Set([...selectedZones, ...clusterCodes])));
    }
  };

  const toggleEngine = (code: HarvesterEngine, requiresLinkedin: boolean) => {
    if (requiresLinkedin && !linkedinEnabled) return;
    if (selectedEngines.includes(code)) {
      setSelectedEngines(selectedEngines.filter((e) => e !== code));
    } else {
      setSelectedEngines([...selectedEngines, code]);
    }
  };

  const waitWhilePaused = async (): Promise<boolean> => {
    while (pauseRef.current) {
      if (stopRef.current) return false;
      await new Promise((r) => setTimeout(r, 350));
    }
    return !stopRef.current;
  };

  const handleStartAutopilot = async () => {
    if (selectedZones.length === 0) {
      onNotify('error', UI_CONFIG.errors.selectAtLeastOneZone);
      return;
    }

    const activeEngines = selectedEngines.filter(
      (e) => e !== 'LINKEDIN_SIGNALHIRE' || linkedinEnabled
    );
    if (activeEngines.length === 0) {
      onNotify('error', UI_CONFIG.errors.selectAtLeastOneEngine);
      return;
    }

    const tasks: Array<{ zoneCode: string; engine: HarvesterEngine }> = [];
    for (const engine of activeEngines) {
      for (const zoneCode of selectedZones) {
        tasks.push({ zoneCode, engine });
      }
    }

    stopRef.current = false;
    pauseRef.current = false;
    setRunning(true);
    setPaused(false);
    setCompleted(false);
    setProgressDone(0);
    setProgressTotal(tasks.length + 1);
    setSessionNewGmails(0);

    let totalAdded = 0;

    try {
      for (let i = 0; i < tasks.length; i += 1) {
        const canContinue = await waitWhilePaused();
        if (!canContinue) {
          appendLogs(['Đã dừng Autopilot theo yêu cầu.']);
          break;
        }

        const task = tasks[i];
        const zoneName = getZoneByCode(task.zoneCode)?.shortQueryName || task.zoneCode;
        const engineInfo = UI_CONFIG.engines.find((e) => e.code === task.engine);
        setCurrentLabel(`${zoneName} - ${engineInfo?.title || task.engine}`);

        const res = await fetch('/api/autopilot/run-batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            zoneCode: task.zoneCode,
            engine: task.engine,
            pageBatch: 1,
            forceRefresh: !skipCached,
            deepPagination,
          }),
        });
        const data = (await res.json()) as {
          newGmails?: number;
          logs?: string[];
          error?: string;
        };

        if (!res.ok) {
          appendLogs([`[CẢNH BÁO] ${zoneName} (${task.engine}): ${data.error || UI_CONFIG.errors.genericError}`]);
        } else {
          if (typeof data.newGmails === 'number') {
            totalAdded += data.newGmails;
            setSessionNewGmails(totalAdded);
          }
          if (Array.isArray(data.logs)) {
            appendLogs(data.logs);
          }
        }

        setProgressDone(i + 1);
        await onActionComplete();
      }

      if (!stopRef.current) {
        // Verify unverified Gmails in 25-email micro-batches
        setCurrentLabel(UI_CONFIG.autopilot.verifyingPhaseText);
        let loopGuard = 0;
        while (loopGuard < 20) {
          const canContinue = await waitWhilePaused();
          if (!canContinue) break;
          loopGuard += 1;
          const vRes = await fetch('/api/pipeline/stage4-verify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ limit: 25 }),
          });
          const vData = (await vRes.json()) as {
            checkedCount?: number;
            remainingUnverified?: number;
            logs?: string[];
            error?: string;
          };
          if (!vRes.ok) {
            appendLogs([`[LỖI XÁC THỰC] ${vData.error || UI_CONFIG.errors.genericError}`]);
            break;
          }
          if (Array.isArray(vData.logs) && vData.logs.length > 0) {
            appendLogs(vData.logs);
          }
          await onActionComplete();
          if (!vData.checkedCount || !vData.remainingUnverified || vData.remainingUnverified <= 0) {
            break;
          }
        }

        if (!stopRef.current) {
          setProgressDone(tasks.length + 1);
          setCompleted(true);
          onNotify('success', UI_CONFIG.messages.autopilotFinished);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : UI_CONFIG.errors.networkError;
      appendLogs([`[LỖI] ${msg}`]);
      onNotify('error', msg);
    } finally {
      setRunning(false);
      setPaused(false);
      setCurrentLabel('');
    }
  };

  const handleCleanDb = async () => {
    setCleaningDb(true);
    try {
      const res = await fetch('/api/pipeline/clean-companies', { method: 'POST' });
      const data = (await res.json()) as { logs?: string[]; error?: string };
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      if (Array.isArray(data.logs)) appendLogs(data.logs);
      onNotify('success', UI_CONFIG.messages.cleanCompaniesSuccess);
      await onActionComplete();
    } catch (err) {
      const msg = err instanceof Error ? err.message : UI_CONFIG.errors.networkError;
      appendLogs([`[LỖI] ${msg}`]);
      onNotify('error', msg);
    } finally {
      setCleaningDb(false);
    }
  };

  const progressPct =
    progressTotal > 0 ? Math.min(100, Math.round((progressDone / progressTotal) * 100)) : 0;

  return (
    <div className="space-y-5">
      {/* 22 Zones Selector */}
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2">
            <MapPin className="h-5 w-5 shrink-0 text-[#1D4ED8]" />
            <h2 className="text-base font-semibold text-[#0F172A]">
              {UI_CONFIG.autopilot.selectZonesTitle}
            </h2>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={running}
              onClick={() => onChangeSelectedZones(ALL_ZONES.map((z) => z.code))}
              className="min-h-[44px] rounded-lg bg-[#0F172A] px-3 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {UI_CONFIG.autopilot.selectAll22Btn}
            </button>
            <button
              type="button"
              disabled={running}
              onClick={() =>
                onChangeSelectedZones(['KCN_TAN_DUC', 'KCN_HAI_SON', 'KCN_XUYEN_A'])
              }
              className="min-h-[44px] rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-medium text-[#1D4ED8] hover:bg-blue-100 disabled:opacity-50"
            >
              {UI_CONFIG.autopilot.selectPilotBtn}
            </button>
            <button
              type="button"
              disabled={running}
              onClick={() => onChangeSelectedZones([])}
              className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
            >
              {UI_CONFIG.autopilot.clearZonesBtn}
            </button>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          {INDUSTRIAL_CLUSTERS.map((cluster) => {
            const clusterCodes = cluster.zones.map((z) => z.code);
            return (
              <div
                key={cluster.code}
                className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5"
              >
                <div className="flex items-start justify-between gap-2 border-b border-[#E2E8F0] pb-2">
                  <h3 className="text-sm font-semibold text-[#0F172A]">{cluster.name}</h3>
                  <button
                    type="button"
                    disabled={running}
                    onClick={() => toggleCluster(clusterCodes)}
                    className="shrink-0 rounded-md border border-[#E2E8F0] bg-[#FFFFFF] px-2.5 py-1 text-xs font-medium text-[#1D4ED8] hover:bg-slate-50 disabled:opacity-50"
                  >
                    {UI_CONFIG.autopilot.toggleClusterLabel}
                  </button>
                </div>

                <div className="mt-2.5 grid grid-cols-1 gap-2">
                  {cluster.zones.map((zone) => {
                    const checked = selectedZones.includes(zone.code);
                    return (
                      <label
                        key={zone.code}
                        className={`flex min-h-[42px] cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 text-sm transition ${
                          checked
                            ? 'border-[#1D4ED8] bg-[#FFFFFF]'
                            : 'border-[#E2E8F0] bg-[#FFFFFF] hover:border-slate-300'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={running}
                          onChange={() => toggleZone(zone.code)}
                          className="mt-0.5 h-5 w-5 shrink-0 rounded border-slate-300 text-[#1D4ED8]"
                        />
                        <div className="min-w-0">
                          <span className="block font-medium text-[#0F172A]">{zone.name}</span>
                          {zone.subZones && zone.subZones.length > 0 && (
                            <span className="mt-0.5 block text-xs text-slate-500">
                              {UI_CONFIG.autopilot.subZonesLabel} {zone.subZones.join(', ')}
                            </span>
                          )}
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* 6 Engines Selector & Micro-Batch Controls */}
      <section className="rounded-xl border border-blue-200 bg-[#FFFFFF] p-4 sm:p-5">
        <h2 className="text-base font-semibold text-[#0F172A]">
          {UI_CONFIG.autopilot.selectEnginesTitle}
        </h2>

        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {UI_CONFIG.engines.map((engine) => {
            const isLocked = engine.requiresLinkedin && !linkedinEnabled;
            const checked = !isLocked && selectedEngines.includes(engine.code as HarvesterEngine);
            return (
              <label
                key={engine.code}
                className={`flex items-start gap-2.5 rounded-xl border p-3 text-sm transition ${
                  isLocked
                    ? 'cursor-not-allowed border-slate-200 bg-slate-100 opacity-75'
                    : checked
                      ? 'cursor-pointer border-[#1D4ED8] bg-blue-50/30'
                      : 'cursor-pointer border-[#E2E8F0] bg-[#FFFFFF] hover:border-slate-300'
                }`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={isLocked || running}
                  onChange={() =>
                    toggleEngine(engine.code as HarvesterEngine, engine.requiresLinkedin)
                  }
                  className="mt-0.5 h-5 w-5 shrink-0 rounded border-slate-300"
                />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold text-[#0F172A]">{engine.title}</span>
                    {isLocked && (
                      <span className="inline-flex items-center gap-1 rounded bg-slate-200 px-1.5 py-0.5 text-[11px] font-semibold text-slate-700">
                        <Lock className="h-3 w-3" />
                        {UI_CONFIG.autopilot.lockedBySafetyTag}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-slate-600">{engine.desc}</p>
                </div>
              </label>
            );
          })}
        </div>

        {/* Cache & Deep Pagination Toggles */}
        <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-col gap-2">
            <label className="flex min-h-[38px] cursor-pointer items-center gap-2 text-sm text-[#0F172A]">
              <input
                type="checkbox"
                checked={skipCached}
                disabled={running}
                onChange={(e) => setSkipCached(e.target.checked)}
                className="h-5 w-5 rounded border-slate-300"
              />
              <span>{UI_CONFIG.autopilot.cacheSkipLabel}</span>
            </label>

            <label className="flex min-h-[38px] cursor-pointer items-center gap-2 text-sm text-[#0F172A]">
              <input
                type="checkbox"
                checked={deepPagination}
                disabled={running}
                onChange={(e) => setDeepPagination(e.target.checked)}
                className="h-5 w-5 rounded border-slate-300"
              />
              <span>{UI_CONFIG.autopilot.deepPaginationLabel}</span>
            </label>
          </div>

          <button
            type="button"
            disabled={running || cleaningDb}
            onClick={() => void handleCleanDb()}
            className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50"
          >
            <Trash2 className="h-4 w-4 shrink-0" />
            <span>
              {cleaningDb
                ? UI_CONFIG.autopilot.cleaningDbBtn
                : UI_CONFIG.autopilot.cleanDbBtn}
            </span>
          </button>
        </div>

        {/* Main Autopilot Action Buttons */}
        <div className="mt-4 flex flex-col gap-2.5 sm:flex-row">
          {!running ? (
            <button
              type="button"
              onClick={() => void handleStartAutopilot()}
              className="inline-flex min-h-[50px] flex-1 items-center justify-center gap-2 rounded-xl bg-[#1D4ED8] px-5 py-3 text-sm font-semibold text-white hover:bg-blue-700 sm:text-base"
            >
              <Play className="h-5 w-5 shrink-0" />
              <span>{UI_CONFIG.autopilot.startBtn}</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  const nextPaused = !paused;
                  pauseRef.current = nextPaused;
                  setPaused(nextPaused);
                }}
                className="inline-flex min-h-[50px] flex-1 items-center justify-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900 hover:bg-amber-100"
              >
                {paused ? <Play className="h-5 w-5" /> : <Pause className="h-5 w-5" />}
                <span>
                  {paused ? UI_CONFIG.autopilot.resumeBtn : UI_CONFIG.autopilot.pauseBtn}
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  stopRef.current = true;
                  pauseRef.current = false;
                }}
                className="inline-flex min-h-[50px] items-center justify-center gap-2 rounded-xl border border-rose-300 bg-rose-50 px-5 py-3 text-sm font-semibold text-rose-800 hover:bg-rose-100"
              >
                <Square className="h-4 w-4 shrink-0" />
                <span>{UI_CONFIG.autopilot.stopBtn}</span>
              </button>
            </>
          )}
        </div>

        {/* Live Progress Bar */}
        {(running || completed || progressTotal > 0) && (
          <div className="mt-4 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-[#0F172A]">
              <span>
                {paused
                  ? UI_CONFIG.autopilot.pausedStatusText
                  : currentLabel
                    ? `${UI_CONFIG.autopilot.runningStatusPrefix} ${currentLabel}`
                    : completed
                      ? UI_CONFIG.autopilot.completedText
                      : ''}
              </span>
              <span>
                {progressDone}/{progressTotal} ({progressPct}%) | +{sessionNewGmails} Gmail mới
              </span>
            </div>
            <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-slate-200">
              <div
                className="h-full rounded-full bg-[#1D4ED8] transition-all duration-300"
                style={{ width: `${progressPct}%` }}
              />
            </div>

            {completed && (
              <div className="mt-3 flex justify-end">
                <button
                  type="button"
                  onClick={onOpenGmailVault}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-800"
                >
                  <span>{UI_CONFIG.autopilot.openVaultBtn}</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Execution Console */}
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
        <div className="flex items-center gap-2">
          <Terminal className="h-4 w-4 text-slate-600" />
          <h2 className="text-sm font-semibold text-[#0F172A]">
            {UI_CONFIG.autopilot.logsTitle}
          </h2>
        </div>
        <div className="mt-3 max-h-72 overflow-y-auto rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3 font-mono text-xs text-slate-700">
          {logs.length === 0 ? (
            <p className="text-slate-500">{UI_CONFIG.autopilot.logsEmpty}</p>
          ) : (
            <ul className="space-y-1">
              {logs.map((line, index) => (
                <li key={`${index}-${line.slice(0, 14)}`}>{line}</li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
