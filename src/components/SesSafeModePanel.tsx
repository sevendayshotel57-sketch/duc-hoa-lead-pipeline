'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { UI_CONFIG } from '@/config/ui-config';
import type {
  ExclusionSourceType,
  ExclusionStatsSummary,
  Port25ProbeResult,
  SesSafeJobStatus,
  SesSnapshotInfo,
} from '@/types/tv247';
import { EyeIcon, PlayIcon, RefreshIcon } from '@/components/Icons';

interface SesSafeModePanelProps {
  sesSafeTier1Count: number;
  sesRiskyTier2Count: number;
  sesDeadRejectedCount: number;
  sesUnscannedCount: number;
  onRefreshDashboard: () => Promise<void>;
  onNotify: (type: 'success' | 'error', message: string) => void;
}

export function SesSafeModePanel({
  sesSafeTier1Count,
  sesRiskyTier2Count,
  sesDeadRejectedCount,
  sesUnscannedCount,
  onRefreshDashboard,
  onNotify,
}: SesSafeModePanelProps) {
  const [expanded, setExpanded] = useState(true);
  const [port25, setPort25] = useState<Port25ProbeResult | null>(null);
  const [probingPort25, setProbingPort25] = useState(false);

  const [exclusions, setExclusions] = useState<ExclusionStatsSummary>({
    totalSentHistory: 0,
    totalHardBounce: 0,
    totalExcluded: 0,
    penalizedCorporateDomains: [],
  });
  const [exclusionSourceType, setExclusionSourceType] =
    useState<ExclusionSourceType>('SENT_HISTORY');
  const [exclusionPaste, setExclusionPaste] = useState('');
  const [exclusionFiles, setExclusionFiles] = useState<File[]>([]);
  const [importingExclusions, setImportingExclusions] = useState(false);
  const exclusionFileRef = useRef<HTMLInputElement | null>(null);

  const [jobStatus, setJobStatus] = useState<SesSafeJobStatus | null>(null);
  const [startingJob, setStartingJob] = useState(false);
  const [committingDryRun, setCommittingDryRun] = useState(false);

  const [snapshots, setSnapshots] = useState<SesSnapshotInfo[]>([]);
  const [selectedSnapshot, setSelectedSnapshot] = useState('');
  const [creatingSnapshot, setCreatingSnapshot] = useState(false);
  const [confirmingRollback, setConfirmingRollback] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);
  const [showLogs, setShowLogs] = useState(false);

  const fetchPort25 = useCallback(async (fresh = false) => {
    setProbingPort25(true);
    try {
      const res = await fetch(`/api/ses-safe/port25-probe${fresh ? '?fresh=1' : ''}`, {
        cache: 'no-store',
      });
      if (res.ok) {
        const data = (await res.json()) as Port25ProbeResult;
        setPort25(data);
      }
    } finally {
      setProbingPort25(false);
    }
  }, []);

  const fetchExclusions = useCallback(async () => {
    const res = await fetch('/api/ses-safe/exclusions', { cache: 'no-store' });
    if (res.ok) {
      const data = (await res.json()) as ExclusionStatsSummary;
      setExclusions(data);
    }
  }, []);

  const fetchSnapshots = useCallback(async () => {
    const res = await fetch('/api/ses-safe/snapshots', { cache: 'no-store' });
    if (res.ok) {
      const data = (await res.json()) as { snapshots?: SesSnapshotInfo[] };
      const list = data.snapshots || [];
      setSnapshots(list);
      if (list.length > 0) {
        setSelectedSnapshot((prev) => prev || list[0].fileName);
      }
    }
  }, []);

  const fetchStatus = useCallback(async () => {
    const res = await fetch('/api/ses-safe/status', { cache: 'no-store' });
    if (res.ok) {
      const data = (await res.json()) as SesSafeJobStatus;
      setJobStatus(data);
      return data;
    }
    return null;
  }, []);

  useEffect(() => {
    void fetchPort25(false);
    void fetchExclusions();
    void fetchSnapshots();
    void fetchStatus();
  }, [fetchPort25, fetchExclusions, fetchSnapshots, fetchStatus]);

  // Real-time polling while a full 6-tier job is running
  useEffect(() => {
    if (jobStatus?.state !== 'RUNNING') return;
    const timer = setInterval(() => {
      void (async () => {
        const next = await fetchStatus();
        if (next && next.state !== 'RUNNING') {
          await Promise.all([onRefreshDashboard(), fetchSnapshots()]);
          if (next.state === 'COMPLETED') {
            onNotify(
              'success',
              `SES Safe Mode hoàn tất: SAFE_TIER_1=${next.safeTier1Count}, RISKY_TIER_2=${next.riskyTier2Count}, DEAD_REJECTED=${next.deadRejectedCount}`
            );
          } else if (next.state === 'ERROR') {
            onNotify('error', next.errorMessage || UI_CONFIG.errors.genericError);
          }
        }
      })();
    }, 1000);
    return () => clearInterval(timer);
  }, [fetchSnapshots, fetchStatus, jobStatus?.state, onNotify, onRefreshDashboard]);

  const handleImportExclusions = async () => {
    if (exclusionFiles.length === 0 && !exclusionPaste.trim()) {
      onNotify('error', 'Vui lòng chọn file CSV/TXT/XLSX hoặc dán danh sách email trước khi nạp.');
      return;
    }
    setImportingExclusions(true);
    try {
      const fd = new FormData();
      fd.append('sourceType', exclusionSourceType);
      fd.append('rawText', exclusionPaste);
      for (const f of exclusionFiles) {
        fd.append('files', f);
      }
      const res = await fetch('/api/ses-safe/exclusions', {
        method: 'POST',
        body: fd,
      });
      const data = (await res.json()) as {
        importedCount?: number;
        updatedCount?: number;
        uniqueParsed?: number;
        stats?: ExclusionStatsSummary;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      if (data.stats) setExclusions(data.stats);
      setExclusionPaste('');
      setExclusionFiles([]);
      if (exclusionFileRef.current) exclusionFileRef.current.value = '';
      onNotify(
        'success',
        `Đã nạp danh sách loại trừ: +${data.importedCount ?? 0} mới, ${data.updatedCount ?? 0} nâng cấp Hard Bounce (đọc ${data.uniqueParsed ?? 0} email duy nhất).`
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setImportingExclusions(false);
    }
  };

  const handleClearExclusions = async (target: ExclusionSourceType | 'ALL') => {
    try {
      const res = await fetch(`/api/ses-safe/exclusions?sourceType=${target}`, {
        method: 'DELETE',
      });
      const data = (await res.json()) as {
        deletedCount?: number;
        stats?: ExclusionStatsSummary;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      if (data.stats) setExclusions(data.stats);
      onNotify('success', `Đã xóa ${data.deletedCount ?? 0} email khỏi danh sách loại trừ.`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    }
  };

  const handleRunJob = async (mode: 'DRY_RUN_LOCAL' | 'DRY_RUN_FULL' | 'APPLY_FULL') => {
    setStartingJob(true);
    try {
      const res = await fetch('/api/ses-safe/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode }),
      });
      const data = (await res.json()) as SesSafeJobStatus & { error?: string };
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      setJobStatus(data);
      if (mode === 'DRY_RUN_LOCAL') {
        onNotify(
          'success',
          `Dry-Run Nhanh (Tầng 1-3): SAFE=${data.safeTier1Count}, RISKY=${data.riskyTier2Count}, DEAD=${data.deadRejectedCount}`
        );
      } else {
        setShowLogs(true);
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setStartingJob(false);
    }
  };

  const handleStopJob = async () => {
    const res = await fetch('/api/ses-safe/stop', { method: 'POST' });
    if (res.ok) {
      const data = (await res.json()) as SesSafeJobStatus;
      setJobStatus(data);
    }
  };

  const handleCommitDryRun = async () => {
    setCommittingDryRun(true);
    try {
      const res = await fetch('/api/ses-safe/commit-preview', { method: 'POST' });
      const data = (await res.json()) as {
        savedCount?: number;
        snapshotFile?: string;
        status?: SesSafeJobStatus;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      if (data.status) setJobStatus(data.status);
      await Promise.all([onRefreshDashboard(), fetchSnapshots()]);
      onNotify(
        'success',
        `Đã lưu ${(data.savedCount ?? 0).toLocaleString('vi-VN')} kết quả Dry-Run vào DB (Snapshot: ${data.snapshotFile}).`
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setCommittingDryRun(false);
    }
  };

  const handleCreateSnapshot = async () => {
    setCreatingSnapshot(true);
    try {
      const res = await fetch('/api/ses-safe/snapshots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'manual-tab3-backup' }),
      });
      const data = (await res.json()) as {
        created?: SesSnapshotInfo;
        snapshots?: SesSnapshotInfo[];
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      if (data.snapshots) setSnapshots(data.snapshots);
      if (data.created) setSelectedSnapshot(data.created.fileName);
      onNotify('success', `Đã tạo snapshot: ${data.created?.fileName}`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setCreatingSnapshot(false);
    }
  };

  const handleRollback = async () => {
    setRollingBack(true);
    try {
      const res = await fetch('/api/ses-safe/rollback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName: selectedSnapshot || undefined }),
      });
      const data = (await res.json()) as {
        restoredFile?: string;
        restoredEmailsCount?: number;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      setConfirmingRollback(false);
      await onRefreshDashboard();
      onNotify(
        'success',
        `Đã khôi phục ${(data.restoredEmailsCount ?? 0).toLocaleString('vi-VN')} email từ ${data.restoredFile}.`
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setRollingBack(false);
    }
  };

  const isRunning = jobStatus?.state === 'RUNNING';
  const progressPct = (() => {
    if (!jobStatus || jobStatus.state !== 'RUNNING') return 0;
    if (jobStatus.phase === 'TIER_4_DOMAINS' && jobStatus.totalUniqueDomains > 0) {
      return Math.min(
        95,
        Math.round((jobStatus.processedDomains / jobStatus.totalUniqueDomains) * 100)
      );
    }
    if (jobStatus.phase === 'TIER_5_ESMTP' && jobStatus.esmtpTotal > 0) {
      return Math.min(95, Math.round((jobStatus.esmtpProcessed / jobStatus.esmtpTotal) * 100));
    }
    if (jobStatus.totalEmails > 0) {
      return Math.min(99, Math.round((jobStatus.processedEmails / jobStatus.totalEmails) * 100));
    }
    return 5;
  })();

  const displaySafe =
    jobStatus && jobStatus.state !== 'IDLE' ? jobStatus.safeTier1Count : sesSafeTier1Count;
  const displayRisky =
    jobStatus && jobStatus.state !== 'IDLE' ? jobStatus.riskyTier2Count : sesRiskyTier2Count;
  const displayDead =
    jobStatus && jobStatus.state !== 'IDLE' ? jobStatus.deadRejectedCount : sesDeadRejectedCount;

  return (
    <section className="rounded-xl border border-emerald-200 bg-[#FFFFFF] p-4 sm:p-5">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-bold text-[#0F172A]">
              {UI_CONFIG.sesSafe.panelTitle}
            </h2>
            <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800">
              SAFE_TIER_1: {sesSafeTier1Count.toLocaleString('vi-VN')}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-slate-600">{UI_CONFIG.sesSafe.panelSubtitle}</p>
        </div>

        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="min-h-[40px] shrink-0 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-xs font-semibold text-[#0F172A] hover:bg-slate-100"
        >
          {expanded ? 'Thu gọn bảng SES Safe' : 'Mở bảng SES Safe'}
        </button>
      </div>

      {expanded && (
        <div className="mt-4 space-y-4">
          {/* 1. Port 25 Connectivity Probe Banner */}
          <div
            className={`flex flex-col gap-2 rounded-xl border px-3.5 py-3 text-xs sm:flex-row sm:items-center sm:justify-between ${
              probingPort25 && !port25
                ? 'border-[#E2E8F0] bg-[#F8FAFC] text-slate-700'
                : port25?.open
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-950'
                  : 'border-amber-300 bg-amber-50 text-amber-950'
            }`}
          >
            <div className="space-y-0.5">
              <div className="font-bold">
                {probingPort25 && !port25
                  ? UI_CONFIG.sesSafe.port25Checking
                  : port25?.open
                    ? UI_CONFIG.sesSafe.port25OpenLabel
                    : UI_CONFIG.sesSafe.port25BlockedLabel}
              </div>
              {port25 && (
                <div className="text-[11px] opacity-85">
                  Host kiểm tra: <code>{port25.host}:25</code> | Độ trễ: {port25.latencyMs}ms
                  {port25.banner ? ` | Banner: ${port25.banner}` : ''}
                  {port25.reason ? ` | Lý do: ${port25.reason}` : ''}
                </div>
              )}
            </div>

            <button
              type="button"
              disabled={probingPort25}
              onClick={() => void fetchPort25(true)}
              className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-lg border border-current/20 bg-white px-3 py-1.5 text-xs font-semibold text-[#0F172A] hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshIcon className={`h-3.5 w-3.5 ${probingPort25 ? 'animate-spin' : ''}`} />
              <span>{UI_CONFIG.sesSafe.port25RecheckBtn}</span>
            </button>
          </div>

          {/* 2. Tier 1 Exclusion Sync Box */}
          <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 space-y-3">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <h3 className="text-xs font-bold text-[#0F172A] sm:text-sm">
                {UI_CONFIG.sesSafe.exclusionsTitle}
              </h3>
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
                <span className="rounded border border-blue-200 bg-blue-50 px-2 py-0.5 text-[#1D4ED8]">
                  Đã gửi PMS: {exclusions.totalSentHistory.toLocaleString('vi-VN')}
                </span>
                <span className="rounded border border-rose-200 bg-rose-50 px-2 py-0.5 text-rose-800">
                  Hard Bounce SES: {exclusions.totalHardBounce.toLocaleString('vi-VN')}
                </span>
                <span className="rounded border border-amber-200 bg-amber-50 px-2 py-0.5 text-amber-900">
                  Domain DN bị hạ bậc (&gt;=2 bounce):{' '}
                  {exclusions.penalizedCorporateDomains.length}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <label
                className={`flex min-h-[40px] cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-semibold ${
                  exclusionSourceType === 'SENT_HISTORY'
                    ? 'border-[#1D4ED8] bg-blue-50 text-[#1D4ED8]'
                    : 'border-[#E2E8F0] bg-white text-slate-700'
                }`}
              >
                <input
                  type="radio"
                  name="exclusionSourceType"
                  checked={exclusionSourceType === 'SENT_HISTORY'}
                  onChange={() => setExclusionSourceType('SENT_HISTORY')}
                />
                <span>{UI_CONFIG.sesSafe.exclusionSourceSentLabel}</span>
              </label>

              <label
                className={`flex min-h-[40px] cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-semibold ${
                  exclusionSourceType === 'HARD_BOUNCE_SUPPRESSION'
                    ? 'border-rose-700 bg-rose-50 text-rose-800'
                    : 'border-[#E2E8F0] bg-white text-slate-700'
                }`}
              >
                <input
                  type="radio"
                  name="exclusionSourceType"
                  checked={exclusionSourceType === 'HARD_BOUNCE_SUPPRESSION'}
                  onChange={() => setExclusionSourceType('HARD_BOUNCE_SUPPRESSION')}
                />
                <span>{UI_CONFIG.sesSafe.exclusionSourceBounceLabel}</span>
              </label>
            </div>

            <textarea
              rows={2}
              value={exclusionPaste}
              onChange={(e) => setExclusionPaste(e.target.value)}
              placeholder={UI_CONFIG.sesSafe.exclusionPastePlaceholder}
              className="w-full rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 font-mono text-xs text-[#0F172A]"
            />

            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={exclusionFileRef}
                type="file"
                accept=".csv,.txt,.tsv,.xlsx,.xls"
                multiple
                onChange={(e) => setExclusionFiles(Array.from(e.target.files || []))}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => exclusionFileRef.current?.click()}
                className="min-h-[40px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-semibold text-[#0F172A] hover:bg-slate-50"
              >
                {UI_CONFIG.sesSafe.exclusionUploadBtn}
                {exclusionFiles.length > 0 ? ` (${exclusionFiles.length} file)` : ''}
              </button>

              <button
                type="button"
                disabled={importingExclusions}
                onClick={() => void handleImportExclusions()}
                className="min-h-[40px] rounded-lg bg-[#0F172A] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {importingExclusions
                  ? UI_CONFIG.sesSafe.exclusionImportingBtn
                  : UI_CONFIG.sesSafe.exclusionImportBtn}
              </button>

              {exclusions.totalSentHistory > 0 && (
                <button
                  type="button"
                  onClick={() => void handleClearExclusions('SENT_HISTORY')}
                  className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
                >
                  {UI_CONFIG.sesSafe.exclusionClearSentBtn}
                </button>
              )}
              {exclusions.totalHardBounce > 0 && (
                <button
                  type="button"
                  onClick={() => void handleClearExclusions('HARD_BOUNCE_SUPPRESSION')}
                  className="min-h-[38px] rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-medium text-rose-800 hover:bg-rose-100"
                >
                  {UI_CONFIG.sesSafe.exclusionClearBounceBtn}
                </button>
              )}
            </div>

            {exclusions.penalizedCorporateDomains.length > 0 && (
              <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-2.5 text-[11px] text-amber-950">
                <div className="font-semibold">{UI_CONFIG.sesSafe.penalizedDomainsTitle}</div>
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {exclusions.penalizedCorporateDomains.slice(0, 20).map((d) => (
                    <span
                      key={d.domain}
                      className="rounded border border-amber-300 bg-white px-2 py-0.5 font-mono text-[10px]"
                    >
                      {d.domain} ({d.bounceCount})
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* 3. Action Buttons for Dry-Run & Full 6-Tier Scan */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isRunning || startingJob}
              onClick={() => void handleRunJob('DRY_RUN_LOCAL')}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-[#1D4ED8] bg-blue-50 px-3 py-2 text-xs font-semibold text-[#1D4ED8] hover:bg-blue-100 disabled:opacity-50"
            >
              <EyeIcon className="h-4 w-4" />
              <span>{UI_CONFIG.sesSafe.dryRunLocalBtn}</span>
            </button>

            <button
              type="button"
              disabled={isRunning || startingJob}
              onClick={() => void handleRunJob('DRY_RUN_FULL')}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-[#0F172A] bg-white px-3 py-2 text-xs font-semibold text-[#0F172A] hover:bg-slate-50 disabled:opacity-50"
            >
              <EyeIcon className="h-4 w-4" />
              <span>{UI_CONFIG.sesSafe.dryRunFullBtn}</span>
            </button>

            {jobStatus?.hasPendingDryRunToCommit && !isRunning && (
              <button
                type="button"
                disabled={committingDryRun}
                onClick={() => void handleCommitDryRun()}
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg bg-[#1D4ED8] px-3.5 py-2 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                <PlayIcon className="h-4 w-4" />
                <span>
                  {committingDryRun ? 'Đang lưu...' : UI_CONFIG.sesSafe.commitDryRunBtn}
                </span>
              </button>
            )}

            <button
              type="button"
              disabled={isRunning || startingJob}
              onClick={() => void handleRunJob('APPLY_FULL')}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-50"
            >
              <PlayIcon className="h-4 w-4" />
              <span>{UI_CONFIG.sesSafe.applyFullBtn}</span>
            </button>

            {isRunning && (
              <button
                type="button"
                onClick={() => void handleStopJob()}
                className="min-h-[42px] rounded-lg border border-rose-300 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-800 hover:bg-rose-100"
              >
                {UI_CONFIG.sesSafe.stopBtn}
              </button>
            )}
          </div>

          {/* Live Progress Bar */}
          {isRunning && jobStatus && (
            <div className="rounded-xl border border-blue-200 bg-blue-50/50 p-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 font-semibold text-[#0F172A]">
                <span>
                  Pha: {jobStatus.phase} | Email: {jobStatus.processedEmails.toLocaleString('vi-VN')}{' '}
                  / {jobStatus.totalEmails.toLocaleString('vi-VN')}
                  {jobStatus.totalUniqueDomains > 0
                    ? ` | Domain: ${jobStatus.processedDomains.toLocaleString('vi-VN')} / ${jobStatus.totalUniqueDomains.toLocaleString('vi-VN')}`
                    : ''}
                  {jobStatus.esmtpTotal > 0
                    ? ` | ESMTP: ${jobStatus.esmtpProcessed} / ${jobStatus.esmtpTotal}`
                    : ''}
                </span>
                <span>
                  {progressPct}% | {jobStatus.elapsedSec}s
                </span>
              </div>
              <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-blue-200">
                <div
                  className="h-full rounded-full bg-[#1D4ED8] transition-all duration-300"
                  style={{ width: `${Math.max(4, progressPct)}%` }}
                />
              </div>
            </div>
          )}

          {/* 4. 3-Tier Classification Summary Cards */}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3">
              <div className="text-xs font-bold text-emerald-900">
                {UI_CONFIG.sesSafe.tier1Title}
              </div>
              <div className="mt-1 text-2xl font-bold text-emerald-700">
                {displaySafe.toLocaleString('vi-VN')}
              </div>
              <div className="mt-0.5 text-[11px] text-emerald-800">
                {UI_CONFIG.sesSafe.tier1Desc}
              </div>
            </div>

            <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3">
              <div className="text-xs font-bold text-amber-900">
                {UI_CONFIG.sesSafe.tier2Title}
              </div>
              <div className="mt-1 text-2xl font-bold text-amber-700">
                {displayRisky.toLocaleString('vi-VN')}
              </div>
              <div className="mt-0.5 text-[11px] text-amber-800">
                {UI_CONFIG.sesSafe.tier2Desc}
              </div>
            </div>

            <div className="rounded-xl border border-rose-200 bg-rose-50/60 p-3">
              <div className="text-xs font-bold text-rose-900">
                {UI_CONFIG.sesSafe.tier3Title}
              </div>
              <div className="mt-1 text-2xl font-bold text-rose-700">
                {displayDead.toLocaleString('vi-VN')}
              </div>
              <div className="mt-0.5 text-[11px] text-rose-800">
                {UI_CONFIG.sesSafe.tier3Desc}
                {sesUnscannedCount > 0 && jobStatus?.state === 'IDLE'
                  ? ` (Chưa quét: ${sesUnscannedCount.toLocaleString('vi-VN')})`
                  : ''}
              </div>
            </div>
          </div>

          {/* 5. Reason Breakdown Table */}
          {jobStatus && jobStatus.reasonsBreakdown.length > 0 && (
            <div className="rounded-xl border border-[#E2E8F0] bg-white p-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-xs font-bold text-[#0F172A]">
                  {UI_CONFIG.sesSafe.reasonTableTitle} ({jobStatus.mode})
                </h4>
                <button
                  type="button"
                  onClick={() => setShowLogs((v) => !v)}
                  className="text-[11px] font-semibold text-[#1D4ED8] hover:underline"
                >
                  {showLogs ? 'Ẩn nhật ký' : `Xem nhật ký (${jobStatus.logs.length})`}
                </button>
              </div>
              <div className="touch-scroll-x max-h-64 overflow-auto">
                <table className="w-full min-w-[600px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-slate-600">
                      <th className="px-2.5 py-2 font-semibold">Hạng</th>
                      <th className="px-2.5 py-2 font-semibold">Mã lý do</th>
                      <th className="px-2.5 py-2 font-semibold">Mô tả</th>
                      <th className="px-2.5 py-2 text-right font-semibold">Số lượng</th>
                      <th className="px-2.5 py-2 text-right font-semibold">Tỷ lệ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0]">
                    {jobStatus.reasonsBreakdown.map((r) => {
                      const badgeCls =
                        r.tier === 'SAFE_TIER_1'
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                          : r.tier === 'RISKY_TIER_2'
                            ? 'bg-amber-50 text-amber-900 border-amber-200'
                            : 'bg-rose-50 text-rose-800 border-rose-200';
                      return (
                        <tr key={r.code}>
                          <td className="px-2.5 py-1.5">
                            <span
                              className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-bold ${badgeCls}`}
                            >
                              {r.tier}
                            </span>
                          </td>
                          <td className="px-2.5 py-1.5 font-mono text-[11px] text-slate-700">
                            {r.code}
                          </td>
                          <td className="px-2.5 py-1.5 text-slate-700">{r.label}</td>
                          <td className="px-2.5 py-1.5 text-right font-semibold text-[#0F172A]">
                            {r.count.toLocaleString('vi-VN')}
                          </td>
                          <td className="px-2.5 py-1.5 text-right text-slate-600">
                            {r.percentage.toFixed(1)}%
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Execution Log */}
          {showLogs && jobStatus && jobStatus.logs.length > 0 && (
            <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
              <div className="text-[11px] font-bold text-[#0F172A]">
                {UI_CONFIG.sesSafe.logsTitle}
              </div>
              <ul className="mt-1.5 max-h-36 space-y-0.5 overflow-y-auto font-mono text-[11px] text-slate-700">
                {jobStatus.logs.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            </div>
          )}

          {/* 6. Snapshot & Rollback Bar */}
          <div className="flex flex-col gap-2.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center">
              <span className="text-xs font-bold text-[#0F172A]">
                {UI_CONFIG.sesSafe.snapshotTitle}:
              </span>
              <select
                value={selectedSnapshot}
                onChange={(e) => setSelectedSnapshot(e.target.value)}
                className="min-h-[38px] max-w-full rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-xs text-[#0F172A] sm:max-w-[340px]"
              >
                {snapshots.length === 0 ? (
                  <option value="">Chưa có snapshot nào</option>
                ) : (
                  snapshots.map((s) => (
                    <option key={s.fileName} value={s.fileName}>
                      {s.fileName} ({s.emailCount.toLocaleString('vi-VN')} email)
                    </option>
                  ))
                )}
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={creatingSnapshot || isRunning}
                onClick={() => void handleCreateSnapshot()}
                className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-semibold text-[#0F172A] hover:bg-slate-100 disabled:opacity-50"
              >
                {creatingSnapshot ? 'Đang sao lưu...' : UI_CONFIG.sesSafe.createSnapshotBtn}
              </button>

              {!confirmingRollback ? (
                <button
                  type="button"
                  disabled={snapshots.length === 0 || rollingBack || isRunning}
                  onClick={() => setConfirmingRollback(true)}
                  className="min-h-[38px] rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                >
                  {UI_CONFIG.sesSafe.rollbackLatestBtn}
                </button>
              ) : (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={rollingBack}
                    onClick={() => void handleRollback()}
                    className="min-h-[38px] rounded-lg bg-rose-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-800 disabled:opacity-50"
                  >
                    {rollingBack ? 'Đang khôi phục...' : 'Xác nhận Rollback'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmingRollback(false)}
                    className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-xs text-slate-600"
                  >
                    Hủy
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
