'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { UI_CONFIG } from '@/config/ui-config';
import type {
  AuditCleanupResult,
  AuditMismatchItem,
  AuditScanReport,
  FunnelStatsData,
  GeminiConfigStatus,
  GoogleVerifyBatchResult,
  ScrapeBatchData,
  VerifierEngineStatus,
} from '@/types/tv247';
import {
  DownloadIcon,
  PauseIcon,
  PlayIcon,
  RefreshIcon,
  StopIcon,
} from '@/components/Icons';

interface EmailVerifyAuditTabProps {
  funnel: FunnelStatsData;
  batches: ScrapeBatchData[];
  regionOptions: string[];
  onRefreshDashboard: () => Promise<void>;
  onNotify: (type: 'success' | 'error', message: string) => void;
  onSelectTab: (tab: 'harvest' | 'verify' | 'gmails' | 'companies') => void;
}

function formatDuration(sec: number): string {
  if (sec >= 3600) {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    return `${h}h ${m}m`;
  }
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function EmailVerifyAuditTab({
  funnel,
  batches,
  regionOptions,
  onRefreshDashboard,
  onNotify,
  onSelectTab,
}: EmailVerifyAuditTabProps) {
  const copy = UI_CONFIG.verifyTab;

  // Background SMTP / DNS MX Verifier Engine state
  const [verifierStatus, setVerifierStatus] = useState<VerifierEngineStatus | null>(null);
  const [filterEmailType, setFilterEmailType] = useState<
    'ALL' | 'CORPORATE' | 'GMAIL' | 'OTHER_PROVIDER'
  >('ALL');
  const [filterRegion, setFilterRegion] = useState('ALL');
  const [filterBatchId, setFilterBatchId] = useState('ALL');
  const [reverifyAll, setReverifyAll] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const pollTickRef = useRef(0);
  const prevStateRef = useRef<string>('IDLE');

  // Data Audit & Quarantine state
  const [scanningAudit, setScanningAudit] = useState(false);
  const [cleaningAudit, setCleaningAudit] = useState(false);
  const [auditReport, setAuditReport] = useState<AuditScanReport | null>(null);
  const [auditViewBucket, setAuditViewBucket] = useState<
    'NEEDS_GOOGLE_CHECK' | 'CONFIRMED_JUNK' | 'GOOGLE_SUGGEST_RENAME' | 'GOOGLE_VERIFIED_OK'
  >('NEEDS_GOOGLE_CHECK');
  const [selectedAuditIds, setSelectedAuditIds] = useState<string[]>([]);
  const [auditResultNote, setAuditResultNote] = useState<string | null>(null);

  // Google Gemini API Audit Pool state
  const [geminiConfig, setGeminiConfig] = useState<GeminiConfigStatus | null>(null);
  const [geminiKeyInput, setGeminiKeyInput] = useState('');
  const [selectedGeminiModel, setSelectedGeminiModel] = useState('AUTO');
  const [availableGeminiModels, setAvailableGeminiModels] = useState<string[]>([]);
  const [testingGemini, setTestingGemini] = useState(false);
  const [geminiTestFeedback, setGeminiTestFeedback] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [enableGoogleWebSearch, setEnableGoogleWebSearch] = useState(true);
  const [verifyingWithGoogle, setVerifyingWithGoogle] = useState(false);
  const [googleVerifyError, setGoogleVerifyError] = useState<string | null>(null);
  const [googleAuditLogs, setGoogleAuditLogs] = useState<string[]>([]);
  const [googleVerifyProgress, setGoogleVerifyProgress] = useState({
    done: 0,
    total: 0,
    pct: 0,
    okCount: 0,
    renameCount: 0,
    junkCount: 0,
    lastModel: '',
  });
  const googleVerifyStopRef = useRef(false);

  const pollVerifierStatus = useCallback(async (): Promise<VerifierEngineStatus | null> => {
    try {
      const res = await fetch('/api/scraper/stage3-verify', { cache: 'no-store' });
      if (!res.ok) return null;
      const st = (await res.json()) as VerifierEngineStatus;
      setVerifierStatus(st);
      return st;
    } catch {
      return null;
    }
  }, []);

  const loadGeminiConfig = useCallback(async () => {
    try {
      const res = await fetch('/api/audit/google-verify', { cache: 'no-store' });
      if (!res.ok) return;
      const cfg = (await res.json()) as GeminiConfigStatus;
      setGeminiConfig(cfg);
      setAvailableGeminiModels(cfg.availableModels || []);
    } catch {
      // Ignore transient config load errors
    }
  }, []);

  useEffect(() => {
    void pollVerifierStatus();
    void loadGeminiConfig();
  }, [pollVerifierStatus, loadGeminiConfig]);

  const verifierState = verifierStatus?.state ?? 'IDLE';
  const isVerifierActive =
    verifierState === 'RUNNING' || verifierState === 'PAUSED' || verifierState === 'STOPPING';

  useEffect(() => {
    if (!isVerifierActive) {
      prevStateRef.current = verifierState;
      return;
    }
    prevStateRef.current = verifierState;

    const timer = window.setInterval(() => {
      void (async () => {
        const st = await pollVerifierStatus();
        pollTickRef.current += 1;
        if (!st) return;

        if (st.state === 'RUNNING' && pollTickRef.current % 5 === 0) {
          await onRefreshDashboard();
        }

        if (
          st.state === 'COMPLETED' ||
          st.state === 'STOPPED' ||
          st.state === 'ERROR'
        ) {
          await onRefreshDashboard();
          if (st.state === 'COMPLETED') {
            onNotify('success', UI_CONFIG.messages.verifyDone);
          } else if (st.state === 'ERROR' && st.errorMessage) {
            onNotify('error', st.errorMessage);
          }
        }
      })();
    }, 1000);

    return () => window.clearInterval(timer);
  }, [isVerifierActive, verifierState, pollVerifierStatus, onRefreshDashboard, onNotify]);

  const handleStartVerifier = async () => {
    setBusyAction(true);
    pollTickRef.current = 0;
    try {
      const res = await fetch('/api/scraper/stage3-verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'START',
          emailType: filterEmailType,
          regionName: filterRegion === 'ALL' ? undefined : filterRegion,
          batchId: filterBatchId === 'ALL' ? undefined : filterBatchId,
          reverifyAll,
        }),
      });
      const data = (await res.json()) as {
        started?: boolean;
        alreadyRunning?: boolean;
        status?: VerifierEngineStatus;
        error?: string;
      };
      if (!res.ok && !data.alreadyRunning) {
        throw new Error(data.error || UI_CONFIG.errors.genericError);
      }
      if (data.status) {
        setVerifierStatus(data.status);
        if (!data.started && data.status.totalTargets === 0) {
          onNotify('success', 'Không có Email nào cần kiểm tra trong bộ lọc hiện tại.');
        }
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setBusyAction(false);
    }
  };

  const handleControlVerifier = async (action: 'PAUSE' | 'RESUME' | 'STOP') => {
    setBusyAction(true);
    try {
      const res = await fetch('/api/scraper/stage3-verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = (await res.json()) as { status?: VerifierEngineStatus; error?: string };
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      if (data.status) setVerifierStatus(data.status);
      if (action === 'STOP') {
        await onRefreshDashboard();
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setBusyAction(false);
    }
  };

  const handleScanAudit = async () => {
    setScanningAudit(true);
    setAuditResultNote(null);
    try {
      const [auditRes, cfgRes] = await Promise.all([
        fetch('/api/audit/mismatches', { cache: 'no-store' }),
        fetch('/api/audit/google-verify', { cache: 'no-store' }),
      ]);
      const data = (await auditRes.json()) as AuditScanReport & { error?: string };
      if (!auditRes.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      setAuditReport(data);
      setSelectedAuditIds([]);
      if (cfgRes.ok) {
        const cfg = (await cfgRes.json()) as GeminiConfigStatus;
        setGeminiConfig(cfg);
        setAvailableGeminiModels(cfg.availableModels || []);
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setScanningAudit(false);
    }
  };

  const appendGoogleLogs = (lines: string[]) => {
    if (!lines || lines.length === 0) return;
    setGoogleAuditLogs((prev) => [...lines, ...prev].slice(0, 120));
  };

  const handleManageGeminiKeyPool = async (
    action: 'ADD_KEYS' | 'REPLACE_KEYS' | 'TEST_ALL_KEYS'
  ) => {
    setTestingGemini(true);
    setGeminiTestFeedback(null);
    setGoogleVerifyError(null);
    try {
      const candidate = geminiKeyInput.trim();
      if ((action === 'ADD_KEYS' || action === 'REPLACE_KEYS') && !candidate) {
        throw new Error(UI_CONFIG.dataAudit.googleApi.keyPlaceholder);
      }
      const res = await fetch('/api/audit/google-verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          apiKeys: candidate || undefined,
          preferredModel:
            selectedGeminiModel && selectedGeminiModel !== 'AUTO'
              ? selectedGeminiModel
              : undefined,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        readyCount?: number;
        totalCount?: number;
        keyPreview?: string;
        maskedKey?: string;
        activeModel?: string;
        selectedModel?: string;
        availableModels?: string[];
        slots?: GeminiConfigStatus['poolSlots'];
        message?: string;
        error?: string;
        detail?: string;
      };
      if (!res.ok) {
        const errMsg = data.detail || data.error || UI_CONFIG.errors.genericError;
        setGeminiTestFeedback({ ok: false, message: errMsg });
        throw new Error(errMsg);
      }
      if (action === 'ADD_KEYS' || action === 'REPLACE_KEYS') {
        setGeminiKeyInput('');
      }
      const nextAvailable = data.availableModels || availableGeminiModels;
      setAvailableGeminiModels(nextAvailable);
      const nextSlots = data.slots || [];
      const nextConfig: GeminiConfigStatus = {
        hasSavedKey: (data.totalCount ?? nextSlots.length) > 0,
        hasKey: (data.totalCount ?? nextSlots.length) > 0,
        keyPreview: data.keyPreview || data.maskedKey || null,
        maskedKey: data.maskedKey || data.keyPreview || null,
        source: 'DB',
        preferredModel: data.activeModel || data.selectedModel || 'gemini-3.5-flash-lite',
        availableModels: nextAvailable,
        totalKeys: data.totalCount ?? nextSlots.length,
        readyKeys: data.readyCount ?? nextSlots.filter((s) => s.status === 'READY').length,
        poolSlots: nextSlots,
      };
      setGeminiConfig(nextConfig);
      const summaryMsg = data.message || 'Đã kiểm tra sức khỏe bể khóa Google API.';
      setGeminiTestFeedback({ ok: Boolean(data.ok), message: summaryMsg });
      appendGoogleLogs([`[BỂ KHÓA] ${summaryMsg}`]);
      onNotify(data.ok ? 'success' : 'error', summaryMsg);
    } catch (err) {
      const msg = err instanceof Error ? err.message : UI_CONFIG.errors.networkError;
      setGeminiTestFeedback({ ok: false, message: msg });
      appendGoogleLogs([`[LỖI BỂ KHÓA] ${msg}`]);
      onNotify('error', msg);
    } finally {
      setTestingGemini(false);
    }
  };

  const handleRunGoogleVerifyBatch = async (onlySelectedIds?: string[]) => {
    if (!auditReport) return;
    const queueIds =
      onlySelectedIds && onlySelectedIds.length > 0 ? [...onlySelectedIds] : null;
    const totalToCheck = queueIds ? queueIds.length : auditReport.needsGoogleCheckCount;
    if (totalToCheck === 0) return;

    googleVerifyStopRef.current = false;
    setVerifyingWithGoogle(true);
    setGoogleVerifyError(null);
    setGoogleAuditLogs([]);

    let doneTotal = 0;
    let okCount = 0;
    let renameCount = 0;
    let junkCount = 0;
    let consecutiveRateLimits = 0;
    let useNoSearchFallback = false;

    setGoogleVerifyProgress({
      done: 0,
      total: totalToCheck,
      pct: 4,
      okCount: 0,
      renameCount: 0,
      junkCount: 0,
      lastModel: '',
    });

    const candidateKey = geminiKeyInput.trim();
    const batchLimitPerTick = (geminiConfig?.readyKeys ?? 0) >= 2 ? 36 : 20;
    const interBatchDelayMs = (geminiConfig?.readyKeys ?? 0) >= 2 ? 300 : 1200;
    appendGoogleLogs([
      `[BẮT ĐẦU] Kiểm chứng ${totalToCheck} dòng (Web Search Grounding: ${
        enableGoogleWebSearch ? 'BẬT' : 'TẮT'
      } | Cỡ lô song song: ${batchLimitPerTick} dòng/nhịp).`,
    ]);

    try {
      while (!googleVerifyStopRef.current) {
        const nextSliceIds = queueIds ? queueIds.splice(0, batchLimitPerTick) : undefined;
        if (queueIds && (!nextSliceIds || nextSliceIds.length === 0)) {
          break;
        }

        const res = await fetch('/api/audit/google-verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'VERIFY_BATCH',
            apiKey: candidateKey || undefined,
            preferredModel:
              selectedGeminiModel && selectedGeminiModel !== 'AUTO'
                ? selectedGeminiModel
                : undefined,
            ids: nextSliceIds,
            limit: batchLimitPerTick,
            enableWebSearch: enableGoogleWebSearch,
            fallbackNoSearch: useNoSearchFallback,
          }),
        });
        const data = (await res.json()) as GoogleVerifyBatchResult & {
          error?: string;
          detail?: string;
        };
        if (!res.ok) {
          throw new Error(data.detail || data.error || `HTTP ${res.status}`);
        }

        if (data.poolSlots && data.poolSlots.length > 0) {
          setGeminiConfig((prev) =>
            prev
              ? {
                  ...prev,
                  poolSlots: data.poolSlots || prev.poolSlots,
                  readyKeys: data.readyKeysCount ?? prev.readyKeys,
                  totalKeys: data.totalKeysCount ?? prev.totalKeys,
                }
              : prev
          );
        }

        if (data.logs && data.logs.length > 0) {
          appendGoogleLogs(data.logs);
        }

        if (data.processedCount > 0) {
          doneTotal += data.processedCount;
          okCount += data.verifiedOkCount;
          renameCount += data.suggestRenameCount;
          junkCount += data.confirmedJunkCount;
          appendGoogleLogs([
            `[LÔ] Model: ${data.usedModel} | Đã xử lý +${data.processedCount} (Khớp +${data.verifiedOkCount}, Đổi tên +${data.suggestRenameCount}, Rác +${data.confirmedJunkCount}) | Còn chờ: ${data.remainingNeedsCheck}`,
          ]);
          const pct = Math.min(100, Math.round((doneTotal / Math.max(1, totalToCheck)) * 100));
          setGoogleVerifyProgress({
            done: doneTotal,
            total: totalToCheck,
            pct,
            okCount,
            renameCount,
            junkCount,
            lastModel: data.usedModel,
          });
          await handleScanAudit();
        }

        if (data.rateLimited) {
          consecutiveRateLimits += 1;
          if (consecutiveRateLimits >= 4) {
            appendGoogleLogs([
              '[DỪNG AN TOÀN] Đã chạm giới hạn hạn mức 4 lần liên tiếp (có thể hết quota ngày trên khóa API). Dừng vòng lặp tại đây, bạn có thể chạy tiếp sau hoặc đổi khóa API khác.',
            ]);
            break;
          }
          const waitSec = data.retryAfterSeconds || 15;
          appendGoogleLogs([
            `[HẠN MỨC 429] Đếm ngược ${waitSec} giây trước khi tự động chạy tiếp (lần ${consecutiveRateLimits}/4)...`,
          ]);
          if (consecutiveRateLimits >= 2) {
            useNoSearchFallback = true;
            appendGoogleLogs([
              '[TỰ ĐỘNG HẠ BẬC] Chuyển sang Phân tích Ngữ nghĩa Gemini 3.x thuần cho lô kế tiếp để không bị nghẽn quota Search.',
            ]);
          }
          if (queueIds && nextSliceIds && data.processedCount < nextSliceIds.length) {
            const doneSet = new Set(
              (data as unknown as { results?: Array<{ id: string }> }).results?.map(
                (r) => r.id
              ) || []
            );
            const remainingSlice = nextSliceIds.filter((id) => !doneSet.has(id));
            queueIds.unshift(...remainingSlice);
          }

          for (let s = waitSec; s > 0; s -= 1) {
            if (googleVerifyStopRef.current) break;
            setGoogleVerifyProgress((prev) => ({
              ...prev,
              lastModel: `Chờ ${s}s (429)`,
            }));
            await new Promise((r) => setTimeout(r, 1000));
          }
          continue;
        }

        consecutiveRateLimits = 0;

        if (!queueIds && (data.processedCount === 0 || data.remainingNeedsCheck === 0)) {
          break;
        }
        if (queueIds && queueIds.length === 0) {
          break;
        }

        await new Promise((r) => setTimeout(r, interBatchDelayMs));
      }

      if (candidateKey && (candidateKey.startsWith('AIza') || candidateKey.startsWith('AQ.'))) {
        setGeminiKeyInput('');
      }
      const finishMsg = googleVerifyStopRef.current
        ? `Đã tạm dừng kiểm chứng Google API (${doneTotal}/${totalToCheck} dòng).`
        : `Hoàn tất kiểm chứng Google API (${doneTotal} dòng: Khớp ${okCount}, Đổi tên ${renameCount}, Rác ${junkCount}).`;
      appendGoogleLogs([`[KẾT THÚC] ${finishMsg}`]);
      onNotify('success', finishMsg);
      await onRefreshDashboard();
    } catch (err) {
      const msg = err instanceof Error ? err.message : UI_CONFIG.errors.genericError;
      setGoogleVerifyError(msg);
      appendGoogleLogs([`[LỖI GOOGLE API] ${msg}`]);
      onNotify('error', msg);
    } finally {
      setVerifyingWithGoogle(false);
    }
  };

  const toggleAuditId = (id: string) => {
    setSelectedAuditIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleAuditAction = async (
    action:
      | 'PURGE_HARD_MISMATCHES'
      | 'PURGE_CONFIRMED_JUNK'
      | 'PURGE_SELECTED_IDS'
      | 'UNLINK_WRONG_COMPANY_NAME'
      | 'APPLY_GOOGLE_RENAMES'
      | 'RESTORE_LAST_QUARANTINE',
    overrideIds?: string[]
  ) => {
    setCleaningAudit(true);
    try {
      const idsToSend =
        overrideIds ??
        (action === 'PURGE_SELECTED_IDS' || action === 'UNLINK_WRONG_COMPANY_NAME'
          ? selectedAuditIds
          : undefined);
      const res = await fetch('/api/audit/mismatches', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          ids: idsToSend,
        }),
      });
      const data = (await res.json()) as AuditCleanupResult & { error?: string };
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      setAuditResultNote(data.message);
      onNotify('success', data.message);
      await handleScanAudit();
      await onRefreshDashboard();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setCleaningAudit(false);
    }
  };

  const progressPct =
    verifierStatus && verifierStatus.totalTargets > 0
      ? Math.min(100, Math.round((verifierStatus.checkedCount / verifierStatus.totalTargets) * 100))
      : 0;

  return (
    <div className="space-y-4">
      {/* Header Row */}
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-sm font-semibold text-[#0F172A] sm:text-base">{copy.title}</h2>
            <p className="mt-0.5 text-xs text-[#64748B]">{copy.subtitle}</p>
          </div>
          <button
            type="button"
            onClick={() => onSelectTab('gmails')}
            className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-blue-800"
          >
            <DownloadIcon className="h-3.5 w-3.5 shrink-0" />
            <span>{copy.goToExportTabBtn}</span>
          </button>
        </div>
      </section>

      {/* SECTION A: Background SMTP / DNS MX / SPF Verifier Engine */}
      <section className="space-y-3 rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold text-[#0F172A] sm:text-sm">
              {copy.smtpSectionTitle}
            </h3>
            <p className="mt-0.5 text-[11px] text-[#64748B]">{copy.smtpSectionSubtitle}</p>
          </div>
          <span
            className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
              verifierState === 'RUNNING'
                ? 'border-blue-200 bg-blue-50 text-blue-800'
                : verifierState === 'PAUSED'
                  ? 'border-amber-200 bg-amber-50 text-amber-800'
                  : verifierState === 'COMPLETED'
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                    : verifierState === 'ERROR'
                      ? 'border-rose-200 bg-rose-50 text-rose-800'
                      : 'border-[#E2E8F0] bg-[#F8FAFC] text-slate-700'
            }`}
          >
            {copy.stateLabels[verifierState] || verifierState}
          </span>
        </div>

        {/* 4 Real-time Stat Cards */}
        <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
          <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3">
            <div className="text-[11px] font-medium text-[#64748B]">{copy.statPendingLabel}</div>
            <div className="mt-1 text-xl font-bold text-[#0F172A]">
              {funnel.unverifiedGmailsCount.toLocaleString('vi-VN')}
            </div>
          </div>
          <div className="rounded-lg border border-emerald-200 bg-emerald-50/50 p-3">
            <div className="text-[11px] font-medium text-emerald-800">{copy.statLiveLabel}</div>
            <div className="mt-1 text-xl font-bold text-emerald-700">
              {funnel.liveGmailsCount.toLocaleString('vi-VN')}
            </div>
          </div>
          <div className="rounded-lg border border-blue-200 bg-blue-50/50 p-3">
            <div className="text-[11px] font-medium text-blue-800">{copy.statMxCatchAllLabel}</div>
            <div className="mt-1 text-xl font-bold text-blue-700">
              {(funnel.catchAllEmailsCount + funnel.syntaxMxOkCount).toLocaleString('vi-VN')}
            </div>
          </div>
          <div className="rounded-lg border border-rose-200 bg-rose-50/50 p-3">
            <div className="text-[11px] font-medium text-rose-800">{copy.statDeadLabel}</div>
            <div className="mt-1 text-xl font-bold text-rose-700">
              {funnel.deadGmailsCount.toLocaleString('vi-VN')}
            </div>
          </div>
        </div>

        {/* Scope Filters */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-[#64748B]">
              {copy.filterEmailTypeLabel}
            </label>
            <select
              value={filterEmailType}
              disabled={isVerifierActive}
              onChange={(e) =>
                setFilterEmailType(
                  e.target.value as 'ALL' | 'CORPORATE' | 'GMAIL' | 'OTHER_PROVIDER'
                )
              }
              className="min-h-[38px] w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 text-base text-[#0F172A] sm:text-xs"
            >
              {UI_CONFIG.gmails.emailTypeOptions.map((opt) => (
                <option key={opt.code} value={opt.code}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-[#64748B]">
              {copy.filterRegionLabel}
            </label>
            <select
              value={filterRegion}
              disabled={isVerifierActive}
              onChange={(e) => setFilterRegion(e.target.value)}
              className="min-h-[38px] w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 text-base text-[#0F172A] sm:text-xs"
            >
              <option value="ALL">
                {copy.filterRegionLabel}: {UI_CONFIG.gmails.allOption}
              </option>
              {regionOptions.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-[#64748B]">
              {copy.filterBatchLabel}
            </label>
            <select
              value={filterBatchId}
              disabled={isVerifierActive}
              onChange={(e) => setFilterBatchId(e.target.value)}
              className="min-h-[38px] w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 text-base text-[#0F172A] sm:text-xs"
            >
              <option value="ALL">
                {copy.filterBatchLabel}: {UI_CONFIG.gmails.allOption}
              </option>
              {batches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.id.slice(0, 8)} - {b.regionLabel} ({b.gmailsFound})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-[#64748B]">
              {copy.filterModeLabel}
            </label>
            <select
              value={reverifyAll ? 'REVERIFY_ALL' : 'UNVERIFIED_ONLY'}
              disabled={isVerifierActive}
              onChange={(e) => setReverifyAll(e.target.value === 'REVERIFY_ALL')}
              className="min-h-[38px] w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 text-base text-[#0F172A] sm:text-xs"
            >
              <option value="UNVERIFIED_ONLY">{copy.modeUnverifiedOnly}</option>
              <option value="REVERIFY_ALL">{copy.modeReverifyAll}</option>
            </select>
          </div>
        </div>

        {/* Controls */}
        <div className="flex flex-wrap items-center gap-2">
          {!isVerifierActive ? (
            <button
              type="button"
              disabled={busyAction}
              onClick={() => void handleStartVerifier()}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#0F172A] px-4 py-2 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:opacity-50"
            >
              <PlayIcon className="h-3.5 w-3.5 shrink-0" />
              <span>{copy.startBtn}</span>
            </button>
          ) : (
            <>
              {verifierState === 'PAUSED' ? (
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => void handleControlVerifier('RESUME')}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-blue-800 disabled:opacity-50"
                >
                  <PlayIcon className="h-3.5 w-3.5 shrink-0" />
                  <span>{copy.resumeBtn}</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busyAction || verifierState === 'STOPPING'}
                  onClick={() => void handleControlVerifier('PAUSE')}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
                >
                  <PauseIcon className="h-3.5 w-3.5 shrink-0" />
                  <span>{copy.pauseBtn}</span>
                </button>
              )}
              <button
                type="button"
                disabled={busyAction || verifierState === 'STOPPING'}
                onClick={() => void handleControlVerifier('STOP')}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-700 transition hover:bg-rose-100 disabled:opacity-50"
              >
                <StopIcon className="h-3.5 w-3.5 shrink-0" />
                <span>{copy.stopBtn}</span>
              </button>
            </>
          )}
        </div>

        {/* ISP Port 25 Blocked Warning */}
        {verifierStatus?.ispPort25Blocked && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900">
            {copy.ispBlockedWarning}
          </div>
        )}

        {/* Progress & Speed */}
        {verifierStatus && verifierStatus.state !== 'IDLE' && (
          <div className="space-y-2.5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-[#0F172A]">
              <span>
                Đã kiểm tra:{' '}
                <strong>
                  {verifierStatus.checkedCount.toLocaleString('vi-VN')} /{' '}
                  {verifierStatus.totalTargets.toLocaleString('vi-VN')}
                </strong>{' '}
                (250 OK: {verifierStatus.liveCount} | Catch-All: {verifierStatus.catchAllCount} |
                MX sống: {verifierStatus.syntaxMxCount} | Chết: {verifierStatus.deadCount} | Hoãn:{' '}
                {verifierStatus.deferredCount})
              </span>
              <span className="font-semibold text-blue-700">{progressPct}%</span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
              <div
                className="h-full rounded-full bg-blue-700 transition-all duration-300"
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <div className="grid grid-cols-3 gap-2 text-xs">
              <div className="rounded-md border border-[#E2E8F0] bg-white px-2.5 py-2">
                <div className="text-[11px] text-[#64748B]">{copy.speedLabel}</div>
                <div className="font-bold text-[#0F172A]">{verifierStatus.emailsPerMin}</div>
              </div>
              <div className="rounded-md border border-[#E2E8F0] bg-white px-2.5 py-2">
                <div className="text-[11px] text-[#64748B]">{copy.elapsedLabel}</div>
                <div className="font-bold text-[#0F172A]">
                  {formatDuration(verifierStatus.elapsedSec)}
                </div>
              </div>
              <div className="rounded-md border border-[#E2E8F0] bg-white px-2.5 py-2">
                <div className="text-[11px] text-[#64748B]">{copy.etaLabel}</div>
                <div className="font-bold text-blue-700">
                  {typeof verifierStatus.etaSeconds === 'number'
                    ? formatDuration(verifierStatus.etaSeconds)
                    : copy.etaComputingText}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Live Verification Logs */}
        <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3">
          <div className="mb-1.5 text-[11px] font-semibold text-[#0F172A]">{copy.logsTitle}</div>
          {verifierStatus && verifierStatus.logs.length > 0 ? (
            <ul className="max-h-40 space-y-0.5 overflow-y-auto font-mono text-[11px] text-slate-700">
              {verifierStatus.logs
                .slice()
                .reverse()
                .map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
            </ul>
          ) : (
            <p className="text-xs text-[#64748B]">{copy.logsEmpty}</p>
          )}
        </div>
      </section>

      {/* SECTION B: Data Audit & Google Gemini API Multi-Key Pool */}
      <section className="space-y-3 rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold text-[#0F172A] sm:text-sm">
              {copy.auditSectionTitle}
            </h3>
            <p className="mt-0.5 text-[11px] text-[#64748B]">{copy.auditSectionSubtitle}</p>
          </div>
          <button
            type="button"
            disabled={scanningAudit || cleaningAudit || verifyingWithGoogle}
            onClick={() => void handleScanAudit()}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-semibold text-[#0F172A] transition hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshIcon className={`h-3.5 w-3.5 ${scanningAudit ? 'animate-spin' : ''}`} />
            <span>
              {scanningAudit ? UI_CONFIG.dataAudit.scanningBtn : UI_CONFIG.dataAudit.scanBtn}
            </span>
          </button>
        </div>

        {/* Gemini Multi-Key Pool Management */}
        <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[#0F172A]">
              {UI_CONFIG.dataAudit.googleApi.sectionTitle}
            </span>
            <span className="rounded border border-[#E2E8F0] bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700">
              {geminiConfig?.totalKeys
                ? `${geminiConfig.readyKeys}/${geminiConfig.totalKeys} ${UI_CONFIG.dataAudit.googleApi.poolStatusReady} | ${geminiConfig.preferredModel}`
                : UI_CONFIG.dataAudit.googleApi.notConfiguredBadge}
            </span>
          </div>

          <textarea
            rows={2}
            autoComplete="off"
            value={geminiKeyInput}
            onChange={(e) => setGeminiKeyInput(e.target.value)}
            placeholder={
              (geminiConfig?.totalKeys ?? 0) > 0
                ? `${UI_CONFIG.dataAudit.googleApi.poolLoadedPlaceholderPrefix}${geminiConfig?.totalKeys}${UI_CONFIG.dataAudit.googleApi.poolLoadedPlaceholderSuffix}`
                : UI_CONFIG.dataAudit.googleApi.keyPlaceholder
            }
            className="mt-2 w-full rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 font-mono text-base text-[#0F172A] sm:text-xs"
          />

          <div className="mt-2 flex flex-wrap items-center gap-2">
            <select
              aria-label={UI_CONFIG.dataAudit.googleApi.modelSelectLabel}
              value={selectedGeminiModel}
              disabled={testingGemini || verifyingWithGoogle}
              onChange={(e) => setSelectedGeminiModel(e.target.value)}
              className="min-h-[38px] max-w-full rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-base text-[#0F172A] sm:max-w-[280px] sm:text-xs"
            >
              <option value="AUTO">{UI_CONFIG.dataAudit.googleApi.autoModelOption}</option>
              {availableGeminiModels.map((modelName) => (
                <option key={modelName} value={modelName}>
                  {modelName}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={testingGemini || verifyingWithGoogle || !geminiKeyInput.trim()}
              onClick={() => void handleManageGeminiKeyPool('ADD_KEYS')}
              className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              {UI_CONFIG.dataAudit.googleApi.addKeysBtn}
            </button>
            <button
              type="button"
              disabled={testingGemini || verifyingWithGoogle || !geminiKeyInput.trim()}
              onClick={() => void handleManageGeminiKeyPool('REPLACE_KEYS')}
              className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              {UI_CONFIG.dataAudit.googleApi.replaceKeysBtn}
            </button>
            <button
              type="button"
              disabled={testingGemini || verifyingWithGoogle}
              onClick={() => void handleManageGeminiKeyPool('TEST_ALL_KEYS')}
              className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              {testingGemini
                ? UI_CONFIG.dataAudit.googleApi.testingBtn
                : `${UI_CONFIG.dataAudit.googleApi.testAllKeysBtn} (${geminiConfig?.totalKeys ?? 0})`}
            </button>
          </div>

          {(geminiConfig?.poolSlots?.length ?? 0) > 0 && (
            <div className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
              {geminiConfig?.poolSlots.map((slot) => (
                <div
                  key={`${slot.index}-${slot.maskedKey}`}
                  className="rounded-md border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-[11px] text-[#0F172A]"
                >
                  <div className="font-semibold">
                    Key #{slot.index} ({slot.maskedKey}):{' '}
                    <span
                      className={
                        slot.status === 'READY'
                          ? 'text-emerald-700'
                          : slot.status === 'COOLDOWN_429'
                            ? 'text-amber-700'
                            : 'text-rose-700'
                      }
                    >
                      {slot.status === 'READY'
                        ? UI_CONFIG.dataAudit.googleApi.poolStatusReady
                        : slot.status === 'COOLDOWN_429'
                          ? `${UI_CONFIG.dataAudit.googleApi.poolStatusCooldown} ${slot.cooldownRemainingSec}s`
                          : UI_CONFIG.dataAudit.googleApi.poolStatusInvalid}
                    </span>
                  </div>
                  <div className="text-[10px] text-[#64748B]">
                    {slot.transport} | {slot.activeModel || 'AUTO'} | {slot.totalRequests} req
                  </div>
                </div>
              ))}
            </div>
          )}

          {geminiTestFeedback && (
            <div
              className={`mt-2 rounded-md border px-2.5 py-1.5 text-xs ${
                geminiTestFeedback.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  : 'border-rose-200 bg-rose-50 text-rose-800'
              }`}
            >
              {geminiTestFeedback.message}
            </div>
          )}

          <label className="mt-2 flex cursor-pointer items-center gap-2 text-xs text-[#64748B]">
            <input
              type="checkbox"
              checked={enableGoogleWebSearch}
              disabled={verifyingWithGoogle}
              onChange={(e) => setEnableGoogleWebSearch(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300"
            />
            <span>{UI_CONFIG.dataAudit.googleApi.webSearchToggleLabel}</span>
          </label>
        </div>

        {auditResultNote && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
            {auditResultNote}
          </div>
        )}

        {auditReport && (
          <div className="space-y-2.5">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2.5">
                <div className="text-[11px] text-[#64748B]">
                  {UI_CONFIG.dataAudit.statTotalScanned}
                </div>
                <div className="text-lg font-bold text-[#0F172A]">
                  {auditReport.totalScanned.toLocaleString('vi-VN')}
                </div>
              </div>
              <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2.5">
                <div className="text-[11px] text-[#64748B]">
                  {UI_CONFIG.dataAudit.statHardMismatch}
                </div>
                <div className="text-lg font-bold text-rose-700">
                  {auditReport.confirmedJunkCount.toLocaleString('vi-VN')}
                </div>
              </div>
              <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2.5">
                <div className="text-[11px] text-[#64748B]">
                  {UI_CONFIG.dataAudit.statCrossDup}
                </div>
                <div className="text-lg font-bold text-[#0F172A]">
                  {auditReport.needsGoogleCheckCount.toLocaleString('vi-VN')}
                </div>
              </div>
              <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2.5">
                <div className="text-[11px] text-[#64748B]">
                  {UI_CONFIG.dataAudit.statSuspectCluster}
                </div>
                <div className="text-lg font-bold text-emerald-700">
                  {auditReport.googleVerifiedCount.toLocaleString('vi-VN')} /{' '}
                  {auditReport.googleRenameCount.toLocaleString('vi-VN')}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {auditReport.needsGoogleCheckCount > 0 && !verifyingWithGoogle && (
                <button
                  type="button"
                  disabled={cleaningAudit}
                  onClick={() => void handleRunGoogleVerifyBatch()}
                  className="min-h-[36px] rounded-lg border border-[#E2E8F0] bg-[#0F172A] px-3 py-1 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {UI_CONFIG.dataAudit.googleApi.verifyBatchBtn} (
                  {auditReport.needsGoogleCheckCount})
                </button>
              )}
              {verifyingWithGoogle && (
                <button
                  type="button"
                  onClick={() => {
                    googleVerifyStopRef.current = true;
                  }}
                  className="min-h-[36px] rounded-lg border border-rose-200 bg-rose-50 px-3 py-1 text-xs font-medium text-rose-700"
                >
                  {UI_CONFIG.dataAudit.googleApi.pauseBtn}
                </button>
              )}
              {auditReport.confirmedJunkCount > 0 && (
                <button
                  type="button"
                  disabled={cleaningAudit || verifyingWithGoogle}
                  onClick={() => void handleAuditAction('PURGE_CONFIRMED_JUNK')}
                  className="min-h-[36px] rounded-lg border border-rose-200 bg-rose-50 px-3 py-1 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                >
                  {cleaningAudit
                    ? UI_CONFIG.dataAudit.workingBtn
                    : `${UI_CONFIG.dataAudit.purgeHardBtn} (${auditReport.confirmedJunkCount})`}
                </button>
              )}
              {auditReport.googleRenameCount > 0 && (
                <button
                  type="button"
                  disabled={cleaningAudit || verifyingWithGoogle}
                  onClick={() => void handleAuditAction('APPLY_GOOGLE_RENAMES')}
                  className="min-h-[36px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  {UI_CONFIG.dataAudit.googleApi.applyAllRenamesBtn} (
                  {auditReport.googleRenameCount})
                </button>
              )}
              {selectedAuditIds.length > 0 && (
                <>
                  <button
                    type="button"
                    disabled={cleaningAudit}
                    onClick={() => void handleRunGoogleVerifyBatch(selectedAuditIds)}
                    className="min-h-[36px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-1 text-xs font-medium text-slate-700"
                  >
                    {UI_CONFIG.dataAudit.googleApi.verifySelectedBtn} ({selectedAuditIds.length})
                  </button>
                  <button
                    type="button"
                    disabled={cleaningAudit}
                    onClick={() => void handleAuditAction('PURGE_SELECTED_IDS')}
                    className="min-h-[36px] rounded-lg border border-rose-200 bg-rose-50 px-3 py-1 text-xs font-medium text-rose-700"
                  >
                    {UI_CONFIG.dataAudit.purgeSelectedBtn} ({selectedAuditIds.length})
                  </button>
                  <button
                    type="button"
                    disabled={cleaningAudit}
                    onClick={() => void handleAuditAction('UNLINK_WRONG_COMPANY_NAME')}
                    className="min-h-[36px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-1 text-xs font-medium text-slate-700"
                  >
                    {UI_CONFIG.dataAudit.unlinkSelectedBtn} ({selectedAuditIds.length})
                  </button>
                </>
              )}
              {auditReport.quarantineFiles.length > 0 && (
                <button
                  type="button"
                  disabled={cleaningAudit}
                  onClick={() => void handleAuditAction('RESTORE_LAST_QUARANTINE')}
                  className="min-h-[36px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-1 text-xs font-medium text-slate-700"
                >
                  {UI_CONFIG.dataAudit.restoreLastBtn} (
                  {auditReport.quarantineFiles[0].recordCount})
                </button>
              )}
            </div>

            {googleVerifyError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-800">
                {googleVerifyError}
              </div>
            )}

            {(verifyingWithGoogle || googleVerifyProgress.done > 0) && (
              <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2.5 text-xs">
                <div className="flex justify-between font-medium text-[#0F172A]">
                  <span>
                    {googleVerifyProgress.done}/{googleVerifyProgress.total} | Khớp:{' '}
                    {googleVerifyProgress.okCount} | Đổi tên:{' '}
                    {googleVerifyProgress.renameCount} | Rác: {googleVerifyProgress.junkCount}
                  </span>
                  <span>{googleVerifyProgress.pct}%</span>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                  <div
                    className="h-full rounded-full bg-blue-700"
                    style={{ width: `${googleVerifyProgress.pct}%` }}
                  />
                </div>
              </div>
            )}

            {googleAuditLogs.length > 0 && (
              <ul className="max-h-32 space-y-0.5 overflow-y-auto rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2 font-mono text-[11px] text-[#64748B]">
                {googleAuditLogs.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            )}

            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  {
                    key: 'NEEDS_GOOGLE_CHECK' as const,
                    label: `${UI_CONFIG.dataAudit.googleApi.filterTabs.NEEDS_GOOGLE_CHECK} (${auditReport.needsGoogleCheckCount})`,
                  },
                  {
                    key: 'CONFIRMED_JUNK' as const,
                    label: `${UI_CONFIG.dataAudit.googleApi.filterTabs.CONFIRMED_JUNK} (${auditReport.confirmedJunkCount})`,
                  },
                  {
                    key: 'GOOGLE_SUGGEST_RENAME' as const,
                    label: `${UI_CONFIG.dataAudit.googleApi.filterTabs.GOOGLE_SUGGEST_RENAME} (${auditReport.googleRenameCount})`,
                  },
                  {
                    key: 'GOOGLE_VERIFIED_OK' as const,
                    label: `${UI_CONFIG.dataAudit.googleApi.filterTabs.GOOGLE_VERIFIED_OK} (${auditReport.googleVerifiedCount})`,
                  },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => {
                    setAuditViewBucket(tab.key);
                    setSelectedAuditIds([]);
                  }}
                  className={`min-h-[32px] rounded-md border px-2.5 py-1 text-xs font-medium ${
                    auditViewBucket === tab.key
                      ? 'border-[#0F172A] bg-[#0F172A] text-white'
                      : 'border-[#E2E8F0] bg-white text-slate-700'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {(() => {
              const visibleAuditItems: AuditMismatchItem[] =
                auditViewBucket === 'CONFIRMED_JUNK'
                  ? auditReport.confirmedJunkItems
                  : auditViewBucket === 'GOOGLE_SUGGEST_RENAME'
                    ? auditReport.googleRenameItems
                    : auditViewBucket === 'GOOGLE_VERIFIED_OK'
                      ? auditReport.googleVerifiedItems
                      : auditReport.needsGoogleCheckItems;
              if (visibleAuditItems.length === 0) {
                return (
                  <p className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3 text-center text-xs text-[#64748B]">
                    {UI_CONFIG.dataAudit.cleanDbMessage}
                  </p>
                );
              }
              return (
                <div className="touch-scroll-x max-h-80 overflow-auto rounded-lg border border-[#E2E8F0] bg-white">
                  <table className="w-full min-w-[720px] border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[#64748B]">
                        <th className="w-8 px-2 py-2">
                          <input
                            type="checkbox"
                            checked={
                              visibleAuditItems.length > 0 &&
                              visibleAuditItems.every((it) => selectedAuditIds.includes(it.id))
                            }
                            onChange={() =>
                              setSelectedAuditIds(
                                visibleAuditItems.every((it) => selectedAuditIds.includes(it.id))
                                  ? []
                                  : visibleAuditItems.map((it) => it.id)
                              )
                            }
                            className="h-4 w-4 rounded border-slate-300"
                          />
                        </th>
                        <th className="px-2 py-2 font-semibold">
                          {UI_CONFIG.dataAudit.cols.email}
                        </th>
                        <th className="px-2 py-2 font-semibold">
                          {UI_CONFIG.dataAudit.cols.company}
                        </th>
                        <th className="px-2 py-2 font-semibold">
                          {UI_CONFIG.dataAudit.cols.reason}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E2E8F0]">
                      {visibleAuditItems.map((it) => (
                        <tr key={it.id} className="align-top hover:bg-slate-50/70">
                          <td className="px-2 py-2">
                            <input
                              type="checkbox"
                              checked={selectedAuditIds.includes(it.id)}
                              onChange={() => toggleAuditId(it.id)}
                              className="h-4 w-4 rounded border-slate-300"
                            />
                          </td>
                          <td className="px-2 py-2 font-medium text-[#0F172A]">{it.email}</td>
                          <td className="px-2 py-2 text-slate-700">
                            <div>{it.companyName}</div>
                            {it.suggestedCompany && (
                              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                                <span className="text-[11px] font-medium text-blue-700">
                                  -&gt; {it.suggestedCompany}
                                </span>
                                <button
                                  type="button"
                                  disabled={cleaningAudit}
                                  onClick={() =>
                                    void handleAuditAction('APPLY_GOOGLE_RENAMES', [it.id])
                                  }
                                  className="text-[11px] font-medium text-emerald-700 hover:underline"
                                >
                                  {UI_CONFIG.dataAudit.googleApi.applySingleRenameBtn}
                                </button>
                              </div>
                            )}
                          </td>
                          <td className="px-2 py-2 text-[11px] text-[#64748B]">{it.reason}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              );
            })()}
          </div>
        )}
      </section>
    </div>
  );
}
