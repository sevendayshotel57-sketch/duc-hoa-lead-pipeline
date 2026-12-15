'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Eye,
  Lock,
  MapPin,
  Monitor,
  Pause,
  Play,
  RotateCcw,
  SkipForward,
  Square,
  Terminal,
  Trash2,
} from 'lucide-react';
import {
  ALL_ZONES,
  INDUSTRIAL_CLUSTERS,
  getZoneByCode,
} from '@/config/duc-hoa-zones';
import {
  buildVisualTaskQueue,
  type VisualSourceGroupCode,
} from '@/config/recruitment-sources';
import { UI_CONFIG } from '@/config/ui-config';
import type { ChromeObserverStatusData } from '@/types/dashboard';
import type { HarvesterEngine } from '@/services/multi-source-harvester.service';

interface AutopilotTabProps {
  linkedinEnabled: boolean;
  selectedZones: string[];
  onChangeSelectedZones: (zones: string[]) => void;
  onActionComplete: () => Promise<void>;
  onOpenGmailVault: () => void;
  onNotify: (type: 'success' | 'error', message: string) => void;
}

const DEFAULT_VISUAL_GROUPS: VisualSourceGroupCode[] = [
  'GOOGLE_LINKEDIN_SAFE',
  'RECRUITMENT_PORTALS_DEEP',
  'PUBLIC_SOCIAL_CLASSIFIEDS',
  'OPEN_WEB_ALL_GMAILS',
  'MAPS_AND_COMPANY_WEBSITES',
];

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
  const [chromeStatus, setChromeStatus] = useState<ChromeObserverStatusData | null>(null);
  const [chromeActionLoading, setChromeActionLoading] = useState(false);
  const [resettingProfile, setResettingProfile] = useState(false);
  const [parallelTabs, setParallelTabs] = useState<1 | 3 | 5>(3);
  const [searchMode, setSearchMode] = useState<'ANTI_403_AUTO' | 'GOOGLE_FIRST_FALLBACK'>(
    'ANTI_403_AUTO'
  );

  const [selectedVisualGroups, setSelectedVisualGroups] =
    useState<VisualSourceGroupCode[]>(DEFAULT_VISUAL_GROUPS);
  const [visualRunning, setVisualRunning] = useState(false);
  const [visualPaused, setVisualPaused] = useState(false);
  const [visualCompleted, setVisualCompleted] = useState(false);
  const [visualDone, setVisualDone] = useState(0);
  const [visualTotal, setVisualTotal] = useState(0);
  const [visualNewGmails, setVisualNewGmails] = useState(0);
  const [visualLabel, setVisualLabel] = useState('');

  const [skipCached, setSkipCached] = useState(true);
  const [deepMode, setDeepMode] = useState(false);

  const [showBgSerper, setShowBgSerper] = useState(false);
  const [selectedEngines, setSelectedEngines] = useState<HarvesterEngine[]>(
    DEFAULT_NON_LINKEDIN_ENGINES
  );
  const [bgRunning, setBgRunning] = useState(false);
  const [bgDone, setBgDone] = useState(0);
  const [bgTotal, setBgTotal] = useState(0);

  const [cleaningDb, setCleaningDb] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);

  const visualPauseRef = useRef(false);
  const visualStopRef = useRef(false);
  const bgStopRef = useRef(false);
  const parallelTabsRef = useRef<1 | 3 | 5>(3);

  const appendLogs = (entries: string[]) => {
    const stamped = entries.map((line) =>
      /^\[\d{2}:\d{2}:\d{2}\]/.test(line)
        ? line
        : `[${new Date().toLocaleTimeString('vi-VN', { hour12: false })}] ${line}`
    );
    setLogs((prev) => [...stamped, ...prev].slice(0, 350));
  };

  const fetchChromeStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/chrome/status', { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as ChromeObserverStatusData;
        setChromeStatus(data);
      }
    } catch {
      // Keep last status on transient poll error
    }
  }, []);

  useEffect(() => {
    void fetchChromeStatus();
  }, [fetchChromeStatus]);

  useEffect(() => {
    if (!chromeStatus?.isOpen && !visualRunning) return;
    const id = setInterval(() => {
      void fetchChromeStatus();
    }, 1500);
    return () => clearInterval(id);
  }, [chromeStatus?.isOpen, visualRunning, fetchChromeStatus]);

  const sendChromeControl = async (
    action:
      | 'LAUNCH'
      | 'STOP'
      | 'PAUSE'
      | 'RESUME'
      | 'SKIP_CURRENT_PAGE'
      | 'SET_SPEED'
      | 'SET_PARALLEL_TABS'
      | 'RESET_PROFILE'
      | 'SET_SEARCH_MODE',
    payload?: {
      speedMode?: 'TURBO' | 'FAST' | 'OBSERVE';
      parallelTabs?: 1 | 3 | 5;
      searchMode?: 'ANTI_403_AUTO' | 'GOOGLE_FIRST_FALLBACK';
    }
  ) => {
    setChromeActionLoading(true);
    if (action === 'RESET_PROFILE') setResettingProfile(true);
    try {
      const res = await fetch('/api/chrome/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          speedMode: payload?.speedMode,
          parallelTabs: payload?.parallelTabs,
          searchMode: payload?.searchMode,
        }),
      });
      const data = (await res.json()) as ChromeObserverStatusData & { error?: string };
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      setChromeStatus(data);

      if (action === 'LAUNCH') {
        onNotify('success', UI_CONFIG.messages.chromeLaunched);
        appendLogs([UI_CONFIG.messages.chromeLaunched]);
      } else if (action === 'RESET_PROFILE') {
        onNotify('success', UI_CONFIG.messages.chromeProfileReset);
        appendLogs([UI_CONFIG.messages.chromeProfileReset]);
      } else if (action === 'STOP') {
        visualStopRef.current = true;
        visualPauseRef.current = false;
        setVisualPaused(false);
        onNotify('success', UI_CONFIG.messages.chromeClosed);
        appendLogs([UI_CONFIG.messages.chromeClosed]);
      } else if (action === 'PAUSE') {
        visualPauseRef.current = true;
        setVisualPaused(true);
      } else if (action === 'RESUME') {
        visualPauseRef.current = false;
        setVisualPaused(false);
      } else if (action === 'SKIP_CURRENT_PAGE') {
        appendLogs(['Yêu cầu bỏ qua trang/nguồn hiện tại...']);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : UI_CONFIG.errors.networkError;
      onNotify('error', msg);
      appendLogs([`[LỖI CHROME] ${msg}`]);
    } finally {
      setChromeActionLoading(false);
      if (action === 'RESET_PROFILE') setResettingProfile(false);
    }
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

  const toggleVisualGroup = (code: VisualSourceGroupCode) => {
    if (selectedVisualGroups.includes(code)) {
      setSelectedVisualGroups(selectedVisualGroups.filter((g) => g !== code));
    } else {
      setSelectedVisualGroups([...selectedVisualGroups, code]);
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

  const runLiveVerificationBatches = async () => {
    setVisualLabel(UI_CONFIG.autopilot.verifyingPhaseText);
    let guard = 0;
    while (guard < 25 && !visualStopRef.current && !bgStopRef.current) {
      guard += 1;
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
  };

  const handleStartVisualHarvester = async () => {
    if (selectedZones.length === 0) {
      onNotify('error', UI_CONFIG.errors.selectAtLeastOneZone);
      return;
    }
    if (selectedVisualGroups.length === 0) {
      onNotify('error', UI_CONFIG.errors.selectAtLeastOneEngine);
      return;
    }

    const tasks = buildVisualTaskQueue(selectedVisualGroups, selectedZones, deepMode);
    if (tasks.length === 0) {
      onNotify('error', UI_CONFIG.errors.selectAtLeastOneEngine);
      return;
    }

    visualStopRef.current = false;
    visualPauseRef.current = false;
    setVisualRunning(true);
    setVisualPaused(false);
    setVisualCompleted(false);
    setVisualDone(0);
    setVisualTotal(tasks.length + 1);
    setVisualNewGmails(0);

    let sessionAdded = 0;

    try {
      // Ensure Chrome 9222 is launched first
      if (!chromeStatus?.isOpen) {
        await sendChromeControl('LAUNCH');
      }

      let cursor = 0;
      while (cursor < tasks.length) {
        while (visualPauseRef.current) {
          if (visualStopRef.current) break;
          await new Promise((r) => setTimeout(r, 250));
        }
        if (visualStopRef.current) {
          appendLogs(['Đã dừng quét trực quan trên Chrome 9222.']);
          break;
        }

        const batchSize = parallelTabsRef.current;
        const batch = tasks.slice(cursor, cursor + batchSize);
        cursor += batch.length;
        setVisualLabel(
          batch.length > 1
            ? `Song song ${batch.length} Tab: ${batch[0].label} ...`
            : batch[0].label
        );

        const res = await fetch('/api/chrome/run-visual-batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tasks: batch,
            forceRefresh: !skipCached,
            searchMode,
            parallelTabs: batchSize,
          }),
        });
        const data = (await res.json()) as {
          newGmails?: number;
          logs?: string[];
          chromeStatus?: ChromeObserverStatusData;
          error?: string;
        };

        if (!res.ok) {
          appendLogs([
            `[CẢNH BÁO] ${batch[0].label}: ${data.error || UI_CONFIG.errors.genericError}`,
          ]);
        } else {
          if (typeof data.newGmails === 'number') {
            sessionAdded += data.newGmails;
            setVisualNewGmails(sessionAdded);
          }
          if (Array.isArray(data.logs)) appendLogs(data.logs);
          if (data.chromeStatus) setChromeStatus(data.chromeStatus);
        }

        setVisualDone(cursor);
        await onActionComplete();
      }

      if (!visualStopRef.current) {
        await runLiveVerificationBatches();
        setVisualDone(tasks.length + 1);
        setVisualCompleted(true);
        onNotify('success', UI_CONFIG.messages.visualScanFinished);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : UI_CONFIG.errors.networkError;
      appendLogs([`[LỖI] ${msg}`]);
      onNotify('error', msg);
    } finally {
      setVisualRunning(false);
      setVisualPaused(false);
      setVisualLabel('');
      void fetchChromeStatus();
    }
  };

  const handleStartBgSerper = async () => {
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

    bgStopRef.current = false;
    setBgRunning(true);
    setBgDone(0);
    setBgTotal(tasks.length + 1);

    try {
      for (let i = 0; i < tasks.length; i += 1) {
        if (bgStopRef.current) break;
        const t = tasks[i];
        const zoneName = getZoneByCode(t.zoneCode)?.shortQueryName || t.zoneCode;
        setVisualLabel(`API nền: ${zoneName} - ${t.engine}`);
        const res = await fetch('/api/autopilot/run-batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            zoneCode: t.zoneCode,
            engine: t.engine,
            pageBatch: 1,
            forceRefresh: !skipCached,
            deepPagination: deepMode,
          }),
        });
        const data = (await res.json()) as { logs?: string[]; error?: string };
        if (!res.ok) {
          appendLogs([`[API NỀN] ${zoneName}: ${data.error || UI_CONFIG.errors.genericError}`]);
        } else if (Array.isArray(data.logs)) {
          appendLogs(data.logs);
        }
        setBgDone(i + 1);
        await onActionComplete();
      }

      if (!bgStopRef.current) {
        await runLiveVerificationBatches();
        setBgDone(tasks.length + 1);
        onNotify('success', UI_CONFIG.messages.autopilotFinished);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : UI_CONFIG.errors.networkError;
      appendLogs([`[LỖI] ${msg}`]);
      onNotify('error', msg);
    } finally {
      setBgRunning(false);
      setVisualLabel('');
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

  const isAnyRunning = visualRunning || bgRunning;
  const visualPct =
    visualTotal > 0 ? Math.min(100, Math.round((visualDone / visualTotal) * 100)) : 0;

  return (
    <div className="space-y-5">
      {/* Live Chrome 9222 Observer Control Card */}
      <section className="rounded-xl border border-blue-300 bg-[#FFFFFF] p-4 sm:p-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-start gap-2.5">
            <Monitor className="mt-0.5 h-5 w-5 shrink-0 text-[#1D4ED8]" />
            <div>
              <h2 className="text-base font-semibold text-[#0F172A]">
                {UI_CONFIG.chromeObserver.title}
              </h2>
              <p
                className={`mt-1 inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                  chromeStatus?.isOpen
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                    : 'border-slate-200 bg-slate-100 text-slate-700'
                }`}
              >
                {chromeStatus?.isOpen
                  ? UI_CONFIG.chromeObserver.statusOpenText
                  : UI_CONFIG.chromeObserver.statusClosedText}
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-slate-600">
                {UI_CONFIG.chromeObserver.speedLabel}
              </span>
              {UI_CONFIG.chromeObserver.speeds.map((sp) => {
                const active = (chromeStatus?.speedMode || 'TURBO') === sp.code;
                return (
                  <button
                    key={sp.code}
                    type="button"
                    onClick={() =>
                      void sendChromeControl('SET_SPEED', {
                        speedMode: sp.code as 'TURBO' | 'FAST' | 'OBSERVE',
                      })
                    }
                    className={`min-h-[38px] rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                      active
                        ? 'border-[#1D4ED8] bg-[#1D4ED8] text-white'
                        : 'border-[#E2E8F0] bg-[#F8FAFC] text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {sp.label}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-slate-600">
                {UI_CONFIG.chromeObserver.parallelTabsLabel}
              </span>
              {UI_CONFIG.chromeObserver.parallelTabOptions.map((opt) => {
                const count = opt.count as 1 | 3 | 5;
                const active = (chromeStatus?.parallelTabs ?? parallelTabs) === count;
                return (
                  <button
                    key={opt.count}
                    type="button"
                    onClick={() => {
                      setParallelTabs(count);
                      parallelTabsRef.current = count;
                      void sendChromeControl('SET_PARALLEL_TABS', { parallelTabs: count });
                    }}
                    className={`min-h-[36px] rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                      active
                        ? 'border-[#0F172A] bg-[#0F172A] text-white'
                        : 'border-[#E2E8F0] bg-[#F8FAFC] text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* CAPTCHA Alert Box */}
        {chromeStatus?.waitingForCaptcha && (
          <div className="mt-3 flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-sm text-amber-950">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
            <div>
              <p className="font-semibold">{UI_CONFIG.chromeObserver.captchaTitle}</p>
              <p className="mt-0.5 text-xs">{chromeStatus.captchaMessage}</p>
            </div>
          </div>
        )}

        {/* Search Engine Anti-403 Mode Selector */}
        <div className="mt-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
          <label className="block text-xs font-semibold text-[#0F172A]">
            {UI_CONFIG.chromeObserver.searchModeLabel}
          </label>
          <select
            value={searchMode}
            disabled={isAnyRunning}
            onChange={(e) => {
              const nextMode = e.target.value as 'ANTI_403_AUTO' | 'GOOGLE_FIRST_FALLBACK';
              setSearchMode(nextMode);
              void sendChromeControl('SET_SEARCH_MODE', { searchMode: nextMode });
            }}
            className="mt-1.5 min-h-[44px] w-full rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-base text-[#0F172A] sm:text-sm"
          >
            {UI_CONFIG.chromeObserver.searchModes.map((m) => (
              <option key={m.code} value={m.code}>
                {m.label}
              </option>
            ))}
          </select>
          {Boolean(
            chromeStatus?.googleWebCooldownUntil &&
              chromeStatus.googleWebCooldownUntil > Date.now()
          ) && (
            <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs font-medium text-amber-900">
              {UI_CONFIG.chromeObserver.googleCooldownActiveText}
            </p>
          )}
        </div>

        {/* Transparent Live Telemetry Strip */}
        <div className="mt-3 grid grid-cols-2 gap-2 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3 text-xs sm:grid-cols-3 lg:grid-cols-6">
          <div>
            <span className="text-slate-500">{UI_CONFIG.chromeObserver.sessionGmailsLabel} </span>
            <span className="block text-sm font-bold text-[#1D4ED8]">
              {chromeStatus?.sessionGmailsFound ?? 0}
            </span>
          </div>
          <div>
            <span className="text-slate-500">{UI_CONFIG.chromeObserver.validPagesLabel} </span>
            <span className="block text-sm font-bold text-emerald-700">
              {chromeStatus?.sessionValidPagesScanned ?? 0}
            </span>
          </div>
          <div>
            <span className="text-slate-500">{UI_CONFIG.chromeObserver.junkBailedLabel} </span>
            <span className="block text-sm font-bold text-amber-700">
              {chromeStatus?.sessionJunkPagesBailed ?? 0}
            </span>
          </div>
          <div>
            <span className="text-slate-500">{UI_CONFIG.chromeObserver.activeTabsLabel} </span>
            <span className="block text-sm font-bold text-[#0F172A]">
              {chromeStatus?.parallelTabs ?? parallelTabs}
            </span>
          </div>
          <div className="min-w-0">
            <span className="text-slate-500">{UI_CONFIG.chromeObserver.activeEngineLabel} </span>
            <span className="block truncate font-semibold text-[#1D4ED8]">
              {chromeStatus?.activeEngineBadge || 'TURBO'}
            </span>
          </div>
          <div className="min-w-0">
            <span className="text-slate-500">{UI_CONFIG.chromeObserver.blockedCountLabel} </span>
            <span className="block truncate font-semibold text-emerald-800">
              {chromeStatus?.linkedinBlockedRequestsCount ?? 0} | {(chromeStatus?.currentUrl || '-').slice(0, 32)}
            </span>
          </div>
        </div>

        {/* Instant Control Buttons */}
        <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
          <button
            type="button"
            disabled={chromeActionLoading}
            onClick={() => void sendChromeControl('LAUNCH')}
            className="inline-flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl border border-[#0F172A] bg-[#0F172A] px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            <Eye className="h-4 w-4 shrink-0" />
            <span>{UI_CONFIG.chromeObserver.openChromeBtn}</span>
          </button>

          <button
            type="button"
            disabled={isAnyRunning || chromeActionLoading}
            onClick={() => void handleStartVisualHarvester()}
            className="inline-flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl bg-[#1D4ED8] px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
          >
            <Play className="h-4 w-4 shrink-0" />
            <span>{UI_CONFIG.chromeObserver.startVisualBtn}</span>
          </button>

          <button
            type="button"
            disabled={!visualRunning}
            onClick={() =>
              void sendChromeControl(visualPaused ? 'RESUME' : 'PAUSE')
            }
            className="inline-flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
          >
            {visualPaused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
            <span>
              {visualPaused
                ? UI_CONFIG.chromeObserver.resumeVisualBtn
                : UI_CONFIG.chromeObserver.pauseVisualBtn}
            </span>
          </button>

          <button
            type="button"
            disabled={!visualRunning}
            onClick={() => void sendChromeControl('SKIP_CURRENT_PAGE')}
            className="inline-flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-xs font-semibold text-[#0F172A] hover:bg-slate-50 disabled:opacity-50"
          >
            <SkipForward className="h-4 w-4 shrink-0" />
            <span>{UI_CONFIG.chromeObserver.skipPageBtn}</span>
          </button>

          <button
            type="button"
            disabled={isAnyRunning || chromeActionLoading}
            onClick={() => void sendChromeControl('RESET_PROFILE')}
            className="inline-flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-[#1D4ED8] hover:bg-blue-100 disabled:opacity-50"
          >
            <RotateCcw className="h-4 w-4 shrink-0" />
            <span>
              {resettingProfile
                ? UI_CONFIG.chromeObserver.resettingProfileBtn
                : UI_CONFIG.chromeObserver.resetProfileBtn}
            </span>
          </button>

          <button
            type="button"
            disabled={!chromeStatus?.isOpen && !visualRunning}
            onClick={() => void sendChromeControl('STOP')}
            className="inline-flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-50"
          >
            <Square className="h-4 w-4 shrink-0" />
            <span>{UI_CONFIG.chromeObserver.closeChromeBtn}</span>
          </button>
        </div>

        {/* Visual Progress Strip */}
        {(visualRunning || visualCompleted || visualTotal > 0) && (
          <div className="mt-4 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-[#0F172A]">
              <span>
                {visualPaused
                  ? UI_CONFIG.autopilot.pausedStatusText
                  : visualLabel || (visualCompleted ? UI_CONFIG.autopilot.completedText : '')}
              </span>
              <span>
                {visualDone}/{visualTotal} ({visualPct}%) | +{visualNewGmails} Gmail mới
              </span>
            </div>
            <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-slate-200">
              <div
                className="h-full rounded-full bg-[#1D4ED8] transition-all duration-300"
                style={{ width: `${visualPct}%` }}
              />
            </div>

            {visualCompleted && (
              <div className="mt-3 flex justify-end">
                <button
                  type="button"
                  onClick={onOpenGmailVault}
                  className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800"
                >
                  <span>{UI_CONFIG.autopilot.openVaultBtn}</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            )}
          </div>
        )}
      </section>

      {/* 5 Visual Chrome Source Groups */}
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
        <h2 className="text-base font-semibold text-[#0F172A]">
          {UI_CONFIG.chromeObserver.visualGroupsTitle}
        </h2>

        <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {UI_CONFIG.chromeObserver.visualGroups.map((vg) => {
            const checked = selectedVisualGroups.includes(vg.code as VisualSourceGroupCode);
            return (
              <label
                key={vg.code}
                className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-sm transition ${
                  checked
                    ? 'border-[#1D4ED8] bg-blue-50/30'
                    : 'border-[#E2E8F0] bg-[#FFFFFF] hover:border-slate-300'
                }`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={isAnyRunning}
                  onChange={() => toggleVisualGroup(vg.code as VisualSourceGroupCode)}
                  className="mt-0.5 h-5 w-5 shrink-0 rounded border-slate-300"
                />
                <div className="min-w-0">
                  <div className="font-semibold text-[#0F172A]">{vg.title}</div>
                  <p className="mt-1 text-xs text-slate-600">{vg.desc}</p>
                </div>
              </label>
            );
          })}
        </div>

        <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-col gap-2">
            <label className="flex min-h-[38px] cursor-pointer items-center gap-2 text-sm text-[#0F172A]">
              <input
                type="checkbox"
                checked={skipCached}
                disabled={isAnyRunning}
                onChange={(e) => setSkipCached(e.target.checked)}
                className="h-5 w-5 rounded border-slate-300"
              />
              <span>{UI_CONFIG.autopilot.cacheSkipLabel}</span>
            </label>

            <label className="flex min-h-[38px] cursor-pointer items-center gap-2 text-sm text-[#0F172A]">
              <input
                type="checkbox"
                checked={deepMode}
                disabled={isAnyRunning}
                onChange={(e) => setDeepMode(e.target.checked)}
                className="h-5 w-5 rounded border-slate-300"
              />
              <span>{UI_CONFIG.autopilot.deepPaginationLabel}</span>
            </label>
          </div>

          <button
            type="button"
            disabled={isAnyRunning || cleaningDb}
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
      </section>

      {/* 4 Clusters / 22 Duc Hoa Zones */}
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
              disabled={isAnyRunning}
              onClick={() => onChangeSelectedZones(ALL_ZONES.map((z) => z.code))}
              className="min-h-[44px] rounded-lg bg-[#0F172A] px-3 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {UI_CONFIG.autopilot.selectAll22Btn}
            </button>
            <button
              type="button"
              disabled={isAnyRunning}
              onClick={() =>
                onChangeSelectedZones(['KCN_TAN_DUC', 'KCN_HAI_SON', 'KCN_XUYEN_A'])
              }
              className="min-h-[44px] rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-medium text-[#1D4ED8] hover:bg-blue-100 disabled:opacity-50"
            >
              {UI_CONFIG.autopilot.selectPilotBtn}
            </button>
            <button
              type="button"
              disabled={isAnyRunning}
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
                    disabled={isAnyRunning}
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
                          disabled={isAnyRunning}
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

      {/* Collapsible Background Serper API Fallback */}
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF]">
        <button
          type="button"
          onClick={() => setShowBgSerper((v) => !v)}
          className="flex min-h-[48px] w-full items-center justify-between px-4 py-3 text-left text-sm font-semibold text-[#0F172A] sm:px-5"
        >
          <span>{UI_CONFIG.chromeObserver.backgroundSerperTitle}</span>
          {showBgSerper ? (
            <ChevronUp className="h-4 w-4 text-slate-600" />
          ) : (
            <ChevronDown className="h-4 w-4 text-slate-600" />
          )}
        </button>

        {showBgSerper && (
          <div className="space-y-4 border-t border-[#E2E8F0] p-4 sm:p-5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {UI_CONFIG.engines.map((engine) => {
                const isLocked = engine.requiresLinkedin && !linkedinEnabled;
                const checked =
                  !isLocked && selectedEngines.includes(engine.code as HarvesterEngine);
                return (
                  <label
                    key={engine.code}
                    className={`flex items-start gap-2.5 rounded-xl border p-3 text-sm ${
                      isLocked
                        ? 'cursor-not-allowed border-slate-200 bg-slate-100 opacity-75'
                        : 'cursor-pointer border-[#E2E8F0] bg-[#FFFFFF]'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={isLocked || isAnyRunning}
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

            <div className="flex flex-wrap items-center gap-2">
              {!bgRunning ? (
                <button
                  type="button"
                  disabled={isAnyRunning}
                  onClick={() => void handleStartBgSerper()}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#0F172A] px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  <Play className="h-4 w-4" />
                  <span>{UI_CONFIG.autopilot.startBtn}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    bgStopRef.current = true;
                  }}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-rose-300 bg-rose-50 px-4 py-2 text-sm font-medium text-rose-800"
                >
                  <Square className="h-4 w-4" />
                  <span>
                    {UI_CONFIG.autopilot.stopBtn} ({bgDone}/{bgTotal})
                  </span>
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Execution Logs */}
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
