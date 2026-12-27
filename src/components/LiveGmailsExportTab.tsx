'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { APP_FEATURES, UI_CONFIG } from '@/config/ui-config';
import { PMS_EXPORT_DEFAULTS, PMS_TEMPLATE_SPEC } from '@/config/pms-export-config';
import type {
  AuditCleanupResult,
  AuditMismatchItem,
  AuditScanReport,
  BusinessGmailData,
  EmailOriginFilter,
  EmailProviderType,
  EmailStatusFilterMode,
  GeminiConfigStatus,
  GoogleVerifyBatchResult,
  ImportCommitResult,
  ImportPreviewReport,
  PmsExportMode,
  PmsExportPreviewSummary,
  PmsRecipientNameMode,
  PmsSafetyTier,
  ScrapeBatchData,
  SesTierFilterMode,
} from '@/types/tv247';
import { SesSafeModePanel } from '@/components/SesSafeModePanel';
import {
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  EyeIcon,
  PlayIcon,
  RefreshIcon,
} from '@/components/Icons';

interface LiveGmailsExportTabProps {
  gmails: BusinessGmailData[];
  totalRawGmailsCount?: number;
  batches: ScrapeBatchData[];
  emailTypeFilter: 'ALL' | EmailProviderType;
  regionFilter: string;
  categoryFilter: string;
  statusMode: EmailStatusFilterMode;
  originFilter: EmailOriginFilter;
  sesTierFilter: SesTierFilterMode;
  sesSafeTier1Count: number;
  sesRiskyTier2Count: number;
  sesDeadRejectedCount: number;
  sesUnscannedCount: number;
  searchQuery: string;
  regionOptions: string[];
  categoryOptions: string[];
  exportCsvHref: string;
  exportXlsxHref: string;
  onChangeEmailType: (v: 'ALL' | EmailProviderType) => void;
  onChangeRegion: (v: string) => void;
  onChangeCategory: (v: string) => void;
  onChangeStatusMode: (v: EmailStatusFilterMode) => void;
  onChangeOrigin: (v: EmailOriginFilter) => void;
  onChangeSesTier: (v: SesTierFilterMode) => void;
  onChangeSearch: (v: string) => void;
  onRefreshDashboard: () => Promise<void>;
  onNotify: (type: 'success' | 'error', message: string) => void;
}

export function LiveGmailsExportTab({
  gmails,
  totalRawGmailsCount,
  batches,
  emailTypeFilter,
  regionFilter,
  categoryFilter,
  statusMode,
  originFilter,
  sesTierFilter,
  sesSafeTier1Count,
  sesRiskyTier2Count,
  sesDeadRejectedCount,
  sesUnscannedCount,
  searchQuery,
  regionOptions,
  categoryOptions,
  exportCsvHref,
  exportXlsxHref,
  onChangeEmailType,
  onChangeRegion,
  onChangeCategory,
  onChangeStatusMode,
  onChangeOrigin,
  onChangeSesTier,
  onChangeSearch,
  onRefreshDashboard,
  onNotify,
}: LiveGmailsExportTabProps) {
  const [verifying, setVerifying] = useState(false);
  const [backfilling, setBackfilling] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [rollbackPreview, setRollbackPreview] = useState<{
    batchId: string;
    regionLabel: string;
    categoryLabel: string;
    sitesToDelete: number;
    gmailsToDelete: number;
  } | null>(null);
  const [rollingBack, setRollingBack] = useState(false);

  // Multi-machine Excel/CSV Import state
  const [showImportPanel, setShowImportPanel] = useState(false);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [sourceMachineName, setSourceMachineName] = useState('');
  const [markWebsitesCrawled, setMarkWebsitesCrawled] = useState(true);
  const [isDragging, setIsDragging] = useState(false);
  const [previewingImport, setPreviewingImport] = useState(false);
  const [committingImport, setCommittingImport] = useState(false);
  const [verifyingImported, setVerifyingImported] = useState(false);
  const [previewReport, setPreviewReport] = useState<ImportPreviewReport | null>(null);
  const [commitResult, setCommitResult] = useState<ImportCommitResult | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Data Audit & Quarantine state
  const [showAuditPanel, setShowAuditPanel] = useState(false);
  const [scanningAudit, setScanningAudit] = useState(false);
  const [cleaningAudit, setCleaningAudit] = useState(false);
  const [auditReport, setAuditReport] = useState<AuditScanReport | null>(null);
  const [auditViewBucket, setAuditViewBucket] = useState<
    'NEEDS_GOOGLE_CHECK' | 'CONFIRMED_JUNK' | 'GOOGLE_SUGGEST_RENAME' | 'GOOGLE_VERIFIED_OK'
  >('NEEDS_GOOGLE_CHECK');
  const [selectedAuditIds, setSelectedAuditIds] = useState<string[]>([]);
  const [auditResultNote, setAuditResultNote] = useState<string | null>(null);

  // Google Gemini API Audit state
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

  // Inline quick row edit/delete on Tab 3 Email Table
  const [editingRowId, setEditingRowId] = useState<string | null>(null);
  const [editingCompanyName, setEditingCompanyName] = useState('');
  const [busyRowId, setBusyRowId] = useState<string | null>(null);

  // PMS 7Days Marketing Export state (Default: SES Safe Mode / SAFE_TIER_1 / ExcelJS .xlsx)
  const [showPmsExportPanel, setShowPmsExportPanel] = useState(false);
  const [showRawExportWarning, setShowRawExportWarning] = useState(false);
  const [showAllPmsChunks, setShowAllPmsChunks] = useState(false);
  const [showPmsSamplePreview, setShowPmsSamplePreview] = useState(false);
  const [pmsMode, setPmsMode] = useState<PmsExportMode>(PMS_EXPORT_DEFAULTS.defaultMode);
  const [pmsIgnoreUiFilters, setPmsIgnoreUiFilters] = useState(true);
  const [pmsNameMode, setPmsNameMode] = useState<PmsRecipientNameMode>('COMPANY_FULL');
  const [pmsSafetyTier, setPmsSafetyTier] = useState<PmsSafetyTier>(
    PMS_EXPORT_DEFAULTS.defaultSafetyTier
  );
  const [pmsFileFormat, setPmsFileFormat] = useState<'pms_csv' | 'pms_xlsx'>(
    PMS_EXPORT_DEFAULTS.defaultFormat
  );
  const [pmsChunkSize, setPmsChunkSize] = useState<number>(PMS_EXPORT_DEFAULTS.defaultChunkSize);
  const [pmsChunkPage, setPmsChunkPage] = useState<number>(1);
  const [pmsOnlySelected, setPmsOnlySelected] = useState(false);
  const [selectedEmailIds, setSelectedEmailIds] = useState<string[]>([]);
  const [pmsPreview, setPmsPreview] = useState<PmsExportPreviewSummary | null>(null);
  const [pmsPreviewLoading, setPmsPreviewLoading] = useState(false);
  const [pmsExporting, setPmsExporting] = useState(false);
  const [pmsAllRawExporting, setPmsAllRawExporting] = useState(false);

  const fetchPmsPreview = useCallback(async () => {
    setPmsPreviewLoading(true);
    try {
      const res = await fetch('/api/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          format: pmsFileFormat,
          preview: true,
          pmsMode,
          ignoreUiFilters: pmsMode === 'ALL_RAW_NO_CHECK' ? pmsIgnoreUiFilters : false,
          emailType: emailTypeFilter,
          regionName: regionFilter,
          categoryName: categoryFilter,
          statusMode,
          origin: originFilter,
          sesTier: sesTierFilter,
          q: searchQuery,
          recipientNameMode: pmsNameMode,
          pmsSafetyTier,
          chunkSize: pmsChunkSize,
          chunkPage: pmsChunkPage,
          selectedIds:
            pmsOnlySelected && selectedEmailIds.length > 0 ? selectedEmailIds : undefined,
        }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as PmsExportPreviewSummary;
      setPmsPreview(data);
      setPmsChunkPage((prev) => Math.min(Math.max(1, prev), Math.max(1, data.totalChunks)));
    } catch {
      // Ignore transient preview error
    } finally {
      setPmsPreviewLoading(false);
    }
  }, [
    categoryFilter,
    emailTypeFilter,
    originFilter,
    pmsChunkPage,
    pmsChunkSize,
    pmsFileFormat,
    pmsIgnoreUiFilters,
    pmsMode,
    pmsNameMode,
    pmsOnlySelected,
    pmsSafetyTier,
    regionFilter,
    searchQuery,
    selectedEmailIds,
    sesTierFilter,
    statusMode,
  ]);

  useEffect(() => {
    if (!showPmsExportPanel) return;
    void fetchPmsPreview();
  }, [showPmsExportPanel, fetchPmsPreview]);

  const toggleEmailSelection = (id: string) => {
    setSelectedEmailIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleToggleSelectAllVisible = () => {
    const visibleIds = gmails.map((g) => g.id);
    if (visibleIds.length === 0) return;
    const allSelected = visibleIds.every((id) => selectedEmailIds.includes(id));
    if (allSelected) {
      setSelectedEmailIds((prev) => prev.filter((id) => !visibleIds.includes(id)));
    } else {
      setSelectedEmailIds((prev) => Array.from(new Set([...prev, ...visibleIds])));
    }
  };

  const handleDownloadPmsExcel = async (
    targetPage?: number,
    override?: {
      mode: PmsExportMode;
      ignoreUiFilters: boolean;
      chunkSize: number;
      format?: 'pms_csv' | 'pms_xlsx' | 'pms_csv_zip' | 'pms_xlsx_zip';
    }
  ) => {
    const isQuickAllRaw = override?.mode === 'ALL_RAW_NO_CHECK';
    if (isQuickAllRaw) setPmsAllRawExporting(true);
    else setPmsExporting(true);
    try {
      const effectiveMode = override?.mode ?? pmsMode;
      const effectiveIgnore =
        override?.ignoreUiFilters ??
        (effectiveMode === 'ALL_RAW_NO_CHECK' ? pmsIgnoreUiFilters : false);
      const effectiveChunkSize = override?.chunkSize ?? pmsChunkSize;
      const effectiveFormat = override?.format ?? pmsFileFormat;
      const pageToUse = targetPage ?? (isQuickAllRaw ? 1 : pmsChunkPage);
      const res = await fetch('/api/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          format: effectiveFormat,
          preview: false,
          pmsMode: effectiveMode,
          ignoreUiFilters: effectiveIgnore,
          emailType: emailTypeFilter,
          regionName: regionFilter,
          categoryName: categoryFilter,
          statusMode,
          origin: originFilter,
          sesTier: sesTierFilter,
          q: searchQuery,
          recipientNameMode: pmsNameMode,
          pmsSafetyTier,
          chunkSize: effectiveChunkSize,
          chunkPage: pageToUse,
          selectedIds:
            !effectiveIgnore && pmsOnlySelected && selectedEmailIds.length > 0
              ? selectedEmailIds
              : undefined,
        }),
      });
      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || UI_CONFIG.errors.genericError);
      }
      const rowCount = Number(res.headers.get('X-Export-Row-Count') || '0');
      const disp = res.headers.get('Content-Disposition') || '';
      const fnMatch = disp.match(/filename="([^"]+)"/i);
      const fallbackExt = effectiveFormat.includes('zip')
        ? 'zip'
        : effectiveFormat === 'pms_csv'
          ? 'csv'
          : 'xlsx';
      const totalChunksFallback = Math.max(1, pmsPreview?.totalChunks ?? 1);
      const padW = Math.max(2, String(totalChunksFallback).length);
      const fallbackName = effectiveFormat.includes('zip')
        ? `pms-7days-email-batches.zip`
        : `pms-7days-email-lo-${String(pageToUse).padStart(padW, '0')}-of-${String(totalChunksFallback).padStart(padW, '0')}.${fallbackExt}`;
      const filename = fnMatch ? fnMatch[1] : fallbackName;

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      onNotify('success', `${UI_CONFIG.pmsExport.downloadDoneMessage} (${filename} | ${rowCount} dòng)`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      if (isQuickAllRaw) setPmsAllRawExporting(false);
      else setPmsExporting(false);
    }
  };

  const handleCopyAll = async () => {
    const list = gmails.map((g) => g.email).join('\n');
    if (!list) return;
    await navigator.clipboard.writeText(list);
    onNotify('success', `${UI_CONFIG.messages.copiedGmails} (${gmails.length})`);
  };

  const handleCopyOne = async (id: string, email: string) => {
    await navigator.clipboard.writeText(email);
    setCopiedId(id);
    setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
  };

  const handleBackfillWorkEmails = async () => {
    setBackfilling(true);
    try {
      const res = await fetch('/api/scraper/backfill-work-emails', { method: 'POST' });
      const data = (await res.json()) as {
        createdCount?: number;
        totalsByType?: { total: number; CORPORATE: number; GMAIL: number };
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      await onRefreshDashboard();
      onNotify(
        'success',
        `${UI_CONFIG.messages.backfillDone} (+${data.createdCount ?? 0} mới | Tổng ${data.totalsByType?.total ?? 0})`
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setBackfilling(false);
    }
  };

  const handleVerifyLoop = async (reverifyAll: boolean, targetBatchId?: string) => {
    if (targetBatchId) setVerifyingImported(true);
    else setVerifying(true);
    try {
      let rounds = 0;
      while (rounds < 30) {
        rounds += 1;
        const res = await fetch('/api/scraper/stage3-verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            batchId: targetBatchId || undefined,
            emailType: targetBatchId ? 'ALL' : emailTypeFilter,
            reverifyAll: reverifyAll && rounds === 1,
            limit: APP_FEATURES.verifyBatchSize,
          }),
        });
        const data = (await res.json()) as {
          checkedCount?: number;
          remainingUnverified?: number;
          error?: string;
        };
        if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
        await onRefreshDashboard();
        if (!data.checkedCount || !data.remainingUnverified) break;
      }
      if (targetBatchId) {
        setCommitResult((prev) => (prev ? { ...prev, newUnverifiedCount: 0 } : null));
      }
      onNotify('success', UI_CONFIG.messages.verifyDone);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setVerifying(false);
      setVerifyingImported(false);
    }
  };

  const handleAddFiles = (filesList: FileList | null) => {
    if (!filesList || filesList.length === 0) return;
    const accepted = Array.from(filesList).filter((f) =>
      /\.(?:xlsx|xls|csv|tsv|txt)$/i.test(f.name)
    );
    if (accepted.length === 0) {
      onNotify('error', UI_CONFIG.errors.noImportFilesSelected);
      return;
    }
    setSelectedFiles(accepted);
    setPreviewReport(null);
    setCommitResult(null);
  };

  const buildImportFormData = () => {
    const fd = new FormData();
    for (const file of selectedFiles) {
      fd.append('files', file);
    }
    fd.append('sourceMachineName', sourceMachineName.trim());
    fd.append('markWebsitesCrawled', markWebsitesCrawled ? 'true' : 'false');
    return fd;
  };

  const handlePreviewImport = async () => {
    if (selectedFiles.length === 0) {
      onNotify('error', UI_CONFIG.errors.noImportFilesSelected);
      return;
    }
    setPreviewingImport(true);
    setCommitResult(null);
    try {
      const res = await fetch('/api/import/preview', {
        method: 'POST',
        body: buildImportFormData(),
      });
      const data = (await res.json()) as ImportPreviewReport & { error?: string };
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      setPreviewReport(data);
      onNotify('success', UI_CONFIG.messages.importPreviewDone);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setPreviewingImport(false);
    }
  };

  const handleCommitImport = async () => {
    if (selectedFiles.length === 0) {
      onNotify('error', UI_CONFIG.errors.noImportFilesSelected);
      return;
    }
    setCommittingImport(true);
    try {
      const res = await fetch('/api/import/commit', {
        method: 'POST',
        body: buildImportFormData(),
      });
      const data = (await res.json()) as ImportCommitResult & { error?: string };
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      setCommitResult(data);
      setPreviewReport(null);
      await onRefreshDashboard();
      onNotify(
        'success',
        `${UI_CONFIG.messages.importCommitDone} (+${data.createdCount} mới, ${data.upgradedCount} nâng cấp/bù)`
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setCommittingImport(false);
    }
  };

  const handleResetImportPanel = () => {
    setSelectedFiles([]);
    setPreviewReport(null);
    setCommitResult(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleDryRunRollback = async (batchId: string) => {
    try {
      const res = await fetch(`/api/batches/${batchId}/rollback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dryRun: true }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      setRollbackPreview(data);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    }
  };

  const handleConfirmRollback = async () => {
    if (!rollbackPreview) return;
    setRollingBack(true);
    try {
      const res = await fetch(`/api/batches/${rollbackPreview.batchId}/rollback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dryRun: false }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      setRollbackPreview(null);
      await onRefreshDashboard();
      onNotify('success', UI_CONFIG.messages.rollbackDone);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setRollingBack(false);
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
            selectedGeminiModel && selectedGeminiModel !== 'AUTO' ? selectedGeminiModel : undefined,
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
          // Re-queue slice IDs if queueIds mode had uncompleted rows
          if (queueIds && nextSliceIds && data.processedCount < nextSliceIds.length) {
            const doneSet = new Set(
              (data as unknown as { results?: Array<{ id: string }> }).results?.map((r) => r.id) ||
                []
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

        // Adaptive pacing based on healthy key count in pool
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

  const handleToggleAuditPanel = async () => {
    const next = !showAuditPanel;
    setShowAuditPanel(next);
    if (next && !auditReport && !scanningAudit) {
      await handleScanAudit();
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
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.genericError);
    } finally {
      setCleaningAudit(false);
    }
  };

  const handleSaveRowCompany = async (id: string) => {
    if (!editingCompanyName.trim()) return;
    setBusyRowId(id);
    try {
      const res = await fetch('/api/audit/mismatches', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'UPDATE_SINGLE_ROW',
          id,
          companyName: editingCompanyName.trim(),
        }),
      });
      const data = (await res.json()) as AuditCleanupResult & { error?: string };
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      setEditingRowId(null);
      onNotify('success', data.message);
      await onRefreshDashboard();
      if (auditReport) await handleScanAudit();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.genericError);
    } finally {
      setBusyRowId(null);
    }
  };

  const handleDeleteSingleRow = async (id: string) => {
    setBusyRowId(id);
    try {
      const res = await fetch('/api/audit/mismatches', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'PURGE_SELECTED_IDS',
          ids: [id],
        }),
      });
      const data = (await res.json()) as AuditCleanupResult & { error?: string };
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      onNotify('success', data.message);
      await onRefreshDashboard();
      if (auditReport) await handleScanAudit();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.genericError);
    } finally {
      setBusyRowId(null);
    }
  };

  return (
    <div className="space-y-4">
      <SesSafeModePanel
        sesSafeTier1Count={sesSafeTier1Count}
        sesRiskyTier2Count={sesRiskyTier2Count}
        sesDeadRejectedCount={sesDeadRejectedCount}
        sesUnscannedCount={sesUnscannedCount}
        onRefreshDashboard={onRefreshDashboard}
        onNotify={onNotify}
      />

      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <h2 className="text-base font-semibold text-[#0F172A]">
            {UI_CONFIG.gmails.title} ({gmails.length})
          </h2>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleToggleAuditPanel()}
              className={`inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition ${
                showAuditPanel
                  ? 'border-rose-700 bg-rose-700 text-white'
                  : 'border-rose-200 bg-rose-50 text-rose-900 hover:bg-rose-100'
              }`}
            >
              <span>{UI_CONFIG.dataAudit.toggleBtn}</span>
              {auditReport && auditReport.totalFlagged > 0 && (
                <span className="rounded-full bg-white px-1.5 py-0.5 text-[10px] font-bold text-rose-700">
                  {auditReport.totalFlagged}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setShowImportPanel((v) => !v)}
              className={`inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition ${
                showImportPanel
                  ? 'border-[#1D4ED8] bg-[#1D4ED8] text-white'
                  : 'border-[#0F172A] bg-white text-[#0F172A] hover:bg-slate-50'
              }`}
            >
              <span>{UI_CONFIG.importMerge.toggleBtn}</span>
            </button>

            <button
              type="button"
              disabled={backfilling || verifying}
              onClick={() => void handleBackfillWorkEmails()}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-[#1D4ED8] hover:bg-blue-100 disabled:opacity-50"
            >
              <RefreshIcon className={`h-4 w-4 ${backfilling ? 'animate-spin' : ''}`} />
              <span>
                {backfilling ? UI_CONFIG.gmails.backfillingBtn : UI_CONFIG.gmails.backfillBtn}
              </span>
            </button>

            <button
              type="button"
              disabled={verifying}
              onClick={() => void handleVerifyLoop(false)}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg bg-[#1D4ED8] px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              <PlayIcon className="h-4 w-4" />
              <span>
                {verifying ? UI_CONFIG.gmails.verifyingBtn : UI_CONFIG.gmails.verifyPendingBtn}
              </span>
            </button>

            <button
              type="button"
              disabled={verifying || gmails.length === 0}
              onClick={() => void handleVerifyLoop(true)}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs font-semibold text-[#0F172A] hover:bg-slate-100 disabled:opacity-50"
            >
              <span>{UI_CONFIG.gmails.reverifyAllBtn}</span>
            </button>

            <button
              type="button"
              disabled={gmails.length === 0}
              onClick={() => void handleCopyAll()}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-semibold text-[#0F172A] hover:bg-slate-50 disabled:opacity-50"
            >
              <CopyIcon className="h-4 w-4" />
              <span>{UI_CONFIG.gmails.copyBtn}</span>
            </button>

            <a
              href={exportCsvHref}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-semibold text-[#0F172A] hover:bg-slate-50"
            >
              <DownloadIcon className="h-4 w-4" />
              <span>{UI_CONFIG.gmails.exportCsvBtn}</span>
            </a>

            <a
              href={exportXlsxHref}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-emerald-700 bg-emerald-700 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-800"
            >
              <DownloadIcon className="h-4 w-4" />
              <span>{UI_CONFIG.gmails.exportXlsxBtn}</span>
            </a>

            <button
              type="button"
              onClick={() => setShowPmsExportPanel((v) => !v)}
              className={`inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-bold transition ${
                showPmsExportPanel
                  ? 'border-emerald-800 bg-emerald-800 text-white'
                  : 'border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-700'
              }`}
            >
              <DownloadIcon className="h-4 w-4 shrink-0" />
              <span>
                {UI_CONFIG.pmsExport.toggleBtn} ({sesSafeTier1Count.toLocaleString('vi-VN')})
              </span>
            </button>

            <button
              type="button"
              disabled={pmsAllRawExporting || (totalRawGmailsCount ?? gmails.length) === 0}
              onClick={() => setShowRawExportWarning(true)}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800 hover:bg-rose-100 disabled:opacity-50"
            >
              <DownloadIcon className="h-4 w-4 shrink-0" />
              <span>
                {pmsAllRawExporting
                  ? UI_CONFIG.pmsExport.allRawDownloadingBtn
                  : `${UI_CONFIG.pmsExport.allRawBtn} (${(totalRawGmailsCount ?? gmails.length).toLocaleString('vi-VN')})`}
              </span>
            </button>
          </div>
        </div>

        {/* Collapsible PMS 7Days Marketing Excel Export Panel */}
        {showPmsExportPanel && (
          <div className="mt-4 space-y-3 rounded-xl border border-amber-300 bg-amber-50/40 p-4">
            <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
              <h3 className="text-sm font-bold text-[#0F172A]">
                {UI_CONFIG.pmsExport.panelTitle}
              </h3>
              <span className="rounded-md border border-amber-300 bg-[#FDE68A]/70 px-2.5 py-1 text-[11px] font-semibold text-[#0F172A]">
                {UI_CONFIG.pmsExport.summaryLine}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  {UI_CONFIG.pmsExport.exportModeLabel}
                </label>
                <select
                  value={pmsMode}
                  onChange={(e) => setPmsMode(e.target.value as PmsExportMode)}
                  className="min-h-[44px] w-full rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-base text-[#0F172A] sm:text-sm"
                >
                  {UI_CONFIG.pmsExport.exportModeOptions.map((opt) => (
                    <option key={opt.code} value={opt.code}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              {pmsMode === 'ALL_RAW_NO_CHECK' && (
                <div className="flex flex-col justify-end gap-1.5 text-xs">
                  <span className="font-semibold text-slate-700">
                    {UI_CONFIG.pmsExport.scopeModeLabel}
                  </span>
                  <label className="flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-[#0F172A]">
                    <input
                      type="checkbox"
                      checked={pmsIgnoreUiFilters}
                      onChange={(e) => setPmsIgnoreUiFilters(e.target.checked)}
                      className="h-4 w-4 shrink-0 rounded border-slate-300"
                    />
                    <span>
                      {pmsIgnoreUiFilters
                        ? UI_CONFIG.pmsExport.scopeAllDbLabel
                        : UI_CONFIG.pmsExport.scopeCurrentFilterLabel}
                    </span>
                  </label>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  {UI_CONFIG.pmsExport.fileFormatLabel}
                </label>
                <select
                  value={pmsFileFormat}
                  onChange={(e) => setPmsFileFormat(e.target.value as 'pms_csv' | 'pms_xlsx')}
                  className="min-h-[44px] w-full rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-base text-[#0F172A] sm:text-sm"
                >
                  {UI_CONFIG.pmsExport.fileFormatOptions.map((opt) => (
                    <option key={opt.code} value={opt.code}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  {UI_CONFIG.pmsExport.nameModeLabel}
                </label>
                <select
                  value={pmsNameMode}
                  onChange={(e) => setPmsNameMode(e.target.value as PmsRecipientNameMode)}
                  className="min-h-[44px] w-full rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-base text-[#0F172A] sm:text-sm"
                >
                  {UI_CONFIG.pmsExport.nameModeOptions.map((opt) => (
                    <option key={opt.code} value={opt.code}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className={pmsMode === 'ALL_RAW_NO_CHECK' ? 'opacity-50' : ''}>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  {UI_CONFIG.pmsExport.safetyTierLabel}
                </label>
                <select
                  value={pmsSafetyTier}
                  disabled={pmsMode === 'ALL_RAW_NO_CHECK'}
                  onChange={(e) => setPmsSafetyTier(e.target.value as PmsSafetyTier)}
                  className="min-h-[44px] w-full rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-base text-[#0F172A] disabled:cursor-not-allowed sm:text-sm"
                >
                  {UI_CONFIG.pmsExport.safetyTierOptions.map((opt) => (
                    <option key={opt.code} value={opt.code}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  {UI_CONFIG.pmsExport.chunkSizeLabel}
                </label>
                <select
                  value={pmsChunkSize}
                  onChange={(e) => {
                    setPmsChunkSize(Number(e.target.value));
                    setPmsChunkPage(1);
                  }}
                  className="min-h-[44px] w-full rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-base text-[#0F172A] sm:text-sm"
                >
                  {UI_CONFIG.pmsExport.chunkSizeOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-col gap-3 border-t border-amber-200 pt-3 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex flex-wrap items-center gap-3 text-xs text-slate-700">
                <span>
                  {UI_CONFIG.pmsExport.eligibleCountLabel}{' '}
                  <strong className="text-[#0F172A]">
                    {pmsPreviewLoading
                      ? UI_CONFIG.pmsExport.calculatingLabel
                      : pmsPreview?.totalEligible ?? 0}
                  </strong>
                </span>

                {pmsChunkSize > 0 && (
                  <span>
                    {UI_CONFIG.pmsExport.totalChunksLabel}{' '}
                    <strong className="text-[#1D4ED8]">{pmsPreview?.totalChunks ?? 1}</strong>
                  </span>
                )}

                {pmsChunkSize > 0 && pmsPreview && (
                  <span>
                    {UI_CONFIG.pmsExport.currentBatchInfoPrefix}{' '}
                    <strong className="text-emerald-700">
                      {(pmsPreview.currentChunkRowCount ?? 0).toLocaleString('vi-VN')} email
                    </strong>
                  </span>
                )}

                {selectedEmailIds.length > 0 && (
                  <label className="inline-flex cursor-pointer items-center gap-1.5 font-semibold text-[#0F172A]">
                    <input
                      type="checkbox"
                      checked={pmsOnlySelected}
                      onChange={(e) => setPmsOnlySelected(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-[#1D4ED8]"
                    />
                    <span>
                      {UI_CONFIG.pmsExport.onlySelectedLabel} ({selectedEmailIds.length})
                    </span>
                  </label>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {pmsChunkSize > 0 && (pmsPreview?.totalChunks ?? 1) > 1 && (
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-semibold text-slate-700">
                      {UI_CONFIG.pmsExport.chunkPageLabel}
                    </span>
                    <select
                      value={pmsChunkPage}
                      onChange={(e) => setPmsChunkPage(Number(e.target.value))}
                      className="min-h-[42px] rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-base font-semibold text-[#0F172A] sm:text-xs"
                    >
                      {Array.from(
                        { length: pmsPreview?.totalChunks ?? 1 },
                        (_, idx) => idx + 1
                      ).map((pageNum) => (
                        <option key={pageNum} value={pageNum}>
                          Lô {pageNum} / {pmsPreview?.totalChunks ?? 1}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <button
                  type="button"
                  disabled={
                    pmsExporting ||
                    pmsPreviewLoading ||
                    (pmsPreview !== null && pmsPreview.totalEligible === 0)
                  }
                  onClick={() => void handleDownloadPmsExcel()}
                  className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg bg-[#0F172A] px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  <DownloadIcon className="h-4 w-4" />
                  <span>
                    {pmsExporting
                      ? UI_CONFIG.pmsExport.downloadingBtn
                      : pmsChunkSize > 0
                        ? `${UI_CONFIG.pmsExport.quickChunkPrefix} ${pmsChunkPage} (.${pmsFileFormat === 'pms_csv' ? 'csv' : 'xlsx'})`
                        : `Tải file chuẩn PMS (.${pmsFileFormat === 'pms_csv' ? 'csv BOM' : 'xlsx'})`}
                  </span>
                </button>

                {pmsChunkSize > 0 && (pmsPreview?.totalChunks ?? 1) > 1 && (
                  <button
                    type="button"
                    disabled={
                      pmsExporting ||
                      pmsPreviewLoading ||
                      (pmsPreview !== null && pmsPreview.totalEligible === 0)
                    }
                    onClick={() =>
                      void handleDownloadPmsExcel(1, {
                        mode: pmsMode,
                        ignoreUiFilters: pmsMode === 'ALL_RAW_NO_CHECK' ? pmsIgnoreUiFilters : false,
                        chunkSize: pmsChunkSize,
                        format: pmsFileFormat === 'pms_csv' ? 'pms_csv_zip' : 'pms_xlsx_zip',
                      })
                    }
                    className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                  >
                    <DownloadIcon className="h-4 w-4" />
                    <span>{UI_CONFIG.pmsExport.downloadAllZipBtn}</span>
                  </button>
                )}
              </div>
            </div>

            {pmsPreview !== null && pmsPreview.totalEligible === 0 && (
              <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800">
                {UI_CONFIG.pmsExport.noEligibleWarning}
              </p>
            )}

            {pmsChunkSize > 0 && (pmsPreview?.totalChunks ?? 1) > 1 && (() => {
              const totalChunks = pmsPreview?.totalChunks ?? 1;
              const totalEligible = pmsPreview?.totalEligible ?? 0;
              const limit = PMS_EXPORT_DEFAULTS.collapsedBatchButtonLimit;
              const visibleCount = showAllPmsChunks ? totalChunks : Math.min(limit, totalChunks);
              const padW = Math.max(2, String(totalChunks).length);

              return (
                <div className="space-y-2 pt-1">
                  <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto pr-1">
                    {Array.from({ length: visibleCount }, (_, idx) => idx + 1).map((chunkNum) => {
                      const rowsInChunk =
                        chunkNum < totalChunks
                          ? pmsChunkSize
                          : Math.max(0, totalEligible - (totalChunks - 1) * pmsChunkSize);
                      const labelNum = String(chunkNum).padStart(padW, '0');
                      return (
                        <button
                          key={chunkNum}
                          type="button"
                          disabled={pmsExporting}
                          onClick={() => {
                            setPmsChunkPage(chunkNum);
                            void handleDownloadPmsExcel(chunkNum);
                          }}
                          className={`rounded-md border px-2.5 py-1 text-[11px] font-semibold transition disabled:opacity-50 ${
                            chunkNum === pmsChunkPage
                              ? 'border-[#1D4ED8] bg-[#1D4ED8] text-white'
                              : 'border-[#E2E8F0] bg-white text-[#0F172A] hover:bg-slate-50'
                          }`}
                        >
                          {`${UI_CONFIG.pmsExport.quickChunkPrefix} ${labelNum} (${rowsInChunk})`}
                        </button>
                      );
                    })}
                  </div>
                  {totalChunks > limit && (
                    <button
                      type="button"
                      onClick={() => setShowAllPmsChunks((v) => !v)}
                      className="text-[11px] font-semibold text-[#1D4ED8] hover:underline"
                    >
                      {showAllPmsChunks
                        ? UI_CONFIG.pmsExport.collapseBatchesLabel
                        : `${UI_CONFIG.pmsExport.expandAllBatchesPrefix} ${totalChunks} lô`}
                    </button>
                  )}
                </div>
              );
            })()}

            {/* Collapsible 3-row OpenXML template preview */}
            <div className="border-t border-amber-200 pt-2.5">
              <button
                type="button"
                onClick={() => setShowPmsSamplePreview((v) => !v)}
                className="inline-flex min-h-[34px] items-center gap-1.5 text-xs font-semibold text-[#0F172A] hover:text-[#1D4ED8]"
              >
                <EyeIcon className="h-3.5 w-3.5" />
                <span>{UI_CONFIG.pmsExport.previewToggleLabel}</span>
                <span className="text-[10px] text-slate-500">
                  {showPmsSamplePreview ? '(Đóng)' : '(Mở)'}
                </span>
              </button>

              {showPmsSamplePreview && (
                <div className="touch-scroll-x mt-2 overflow-x-auto rounded-lg border border-amber-300 bg-white">
                  <table className="w-full min-w-[640px] border-collapse text-left text-xs">
                    <thead>
                      <tr className="bg-[#FDE68A] text-[#0F172A]">
                        {PMS_TEMPLATE_SPEC.headers.map((header) => (
                          <th
                            key={header}
                            className="border-b border-amber-300 px-3 py-2 font-bold"
                          >
                            {header}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E2E8F0]">
                      {pmsPreview && pmsPreview.sampleRows && pmsPreview.sampleRows.length > 0 ? (
                        pmsPreview.sampleRows.map((row, idx) => (
                          <tr key={`${row.email}-${idx}`} className="text-[#0F172A]">
                            <td className="px-3 py-1.5 font-mono text-[11px]">{row.email}</td>
                            <td className="px-3 py-1.5 text-[11px]">{row.name}</td>
                            <td className="px-3 py-1.5 font-mono text-[11px]">{row.phone}</td>
                            <td className="px-3 py-1.5 font-mono text-[11px] text-slate-700">
                              {row.excluded}
                            </td>
                          </tr>
                        ))
                      ) : (
                        <tr>
                          <td
                            colSpan={4}
                            className="px-3 py-3 text-center text-[11px] text-slate-500"
                          >
                            {UI_CONFIG.pmsExport.previewEmptyText}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Collapsible Multi-Machine Excel / CSV Smart Merge Panel */}
        {showImportPanel && (
          <div className="mt-4 space-y-4 rounded-xl border border-blue-200 bg-[#F8FAFC] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-[#0F172A]">
                {UI_CONFIG.importMerge.panelTitle}
              </h3>
              {selectedFiles.length > 0 && (
                <button
                  type="button"
                  onClick={handleResetImportPanel}
                  className="text-xs font-semibold text-slate-600 hover:text-[#0F172A]"
                >
                  {UI_CONFIG.importMerge.clearFilesBtn}
                </button>
              )}
            </div>

            {/* Step 1: Multi-File Drag-Drop & Machine Name */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                handleAddFiles(e.dataTransfer.files);
              }}
              onClick={() => fileInputRef.current?.click()}
              className={`cursor-pointer rounded-xl border-2 border-dashed p-5 text-center transition ${
                isDragging
                  ? 'border-[#1D4ED8] bg-blue-50'
                  : 'border-slate-300 bg-white hover:border-[#1D4ED8]'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.xls,.csv,.tsv"
                multiple
                onChange={(e) => handleAddFiles(e.target.files)}
                className="hidden"
              />
              <div className="text-xs font-semibold text-[#0F172A] sm:text-sm">
                {UI_CONFIG.importMerge.dropzoneTitle}
              </div>
              <p className="mt-1 text-xs text-slate-500">
                {UI_CONFIG.importMerge.dropzoneHint}
              </p>

              {selectedFiles.length > 0 && (
                <div className="mt-3 flex flex-wrap justify-center gap-1.5">
                  <span className="text-xs font-semibold text-slate-700">
                    {UI_CONFIG.importMerge.selectedFilesLabel}
                  </span>
                  {selectedFiles.map((f, idx) => (
                    <span
                      key={`${f.name}-${idx}`}
                      className="rounded-md border border-blue-200 bg-blue-50 px-2 py-0.5 text-xs font-medium text-[#1D4ED8]"
                    >
                      {f.name} ({Math.max(1, Math.round(f.size / 1024))} KB)
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              <div>
                <label className="block text-xs font-semibold text-[#0F172A]">
                  {UI_CONFIG.importMerge.sourceMachineLabel}
                </label>
                <input
                  type="text"
                  value={sourceMachineName}
                  onChange={(e) => setSourceMachineName(e.target.value)}
                  placeholder={UI_CONFIG.importMerge.sourceMachinePlaceholder}
                  className="mt-1.5 min-h-[44px] w-full rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-base text-[#0F172A] sm:text-sm"
                />
              </div>

              <div className="flex items-end">
                <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-medium text-[#0F172A]">
                  <input
                    type="checkbox"
                    checked={markWebsitesCrawled}
                    onChange={(e) => setMarkWebsitesCrawled(e.target.checked)}
                    className="h-5 w-5 shrink-0 rounded border-slate-300"
                  />
                  <span>{UI_CONFIG.importMerge.markWebsitesLabel}</span>
                </label>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={selectedFiles.length === 0 || previewingImport || committingImport}
                onClick={() => void handlePreviewImport()}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-[#1D4ED8] px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                <EyeIcon className="h-4 w-4" />
                <span>
                  {previewingImport
                    ? UI_CONFIG.importMerge.previewingBtn
                    : UI_CONFIG.importMerge.previewBtn}
                </span>
              </button>
            </div>

            {/* Step 2: Dry-run Preview Report */}
            {previewReport && (
              <div className="space-y-3 rounded-xl border border-[#E2E8F0] bg-white p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-sm font-bold text-[#0F172A]">
                    {UI_CONFIG.importMerge.reportTitle}
                  </h4>
                  <span className="text-xs text-slate-500">
                    {previewReport.filesCount} file | {previewReport.sheetsRead} sheet hợp lệ | Bỏ{' '}
                    {previewReport.invalidRowsSkipped} dòng không hợp lệ | Trùng nội bộ:{' '}
                    {previewReport.intraFileMerged}
                  </span>
                </div>

                {/* 5 KPI Summary Cards */}
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
                  <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                    <div className="text-[11px] font-medium text-slate-600">
                      {UI_CONFIG.importMerge.statRowsRead}
                    </div>
                    <div className="mt-1 text-xl font-bold text-[#0F172A]">
                      {previewReport.totalRowsRead.toLocaleString('vi-VN')}
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-500">
                      Duy nhất: {previewReport.uniqueEmailsInUpload}
                    </div>
                  </div>

                  <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-3">
                    <div className="text-[11px] font-medium text-emerald-900">
                      {UI_CONFIG.importMerge.statNewEmails}
                    </div>
                    <div className="mt-1 text-xl font-bold text-emerald-700">
                      +{previewReport.newTotal.toLocaleString('vi-VN')}
                    </div>
                    <div className="mt-0.5 text-[11px] text-emerald-800">
                      {previewReport.newCorporate} Công ty | {previewReport.newGmail} Gmail
                    </div>
                  </div>

                  <div className="rounded-lg border border-blue-200 bg-blue-50/60 p-3">
                    <div className="text-[11px] font-medium text-[#1D4ED8]">
                      {UI_CONFIG.importMerge.statUpgrade}
                    </div>
                    <div className="mt-1 text-xl font-bold text-[#1D4ED8]">
                      {previewReport.duplicateUpgradeCount.toLocaleString('vi-VN')}
                    </div>
                  </div>

                  <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                    <div className="text-[11px] font-medium text-slate-600">
                      {UI_CONFIG.importMerge.statSkip}
                    </div>
                    <div className="mt-1 text-xl font-bold text-slate-700">
                      {previewReport.duplicateSkipCount.toLocaleString('vi-VN')}
                    </div>
                  </div>

                  <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                    <div className="text-[11px] font-medium text-slate-600">
                      {UI_CONFIG.importMerge.statWebsites}
                    </div>
                    <div className="mt-1 text-xl font-bold text-[#0F172A]">
                      {previewReport.newWebsitesToMarkCrawled.toLocaleString('vi-VN')}
                    </div>
                  </div>
                </div>

                {(previewReport.blockedMismatchCount > 0 ||
                  previewReport.suspectMismatchCount > 0) && (
                  <div className="space-y-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-950">
                    <div className="flex flex-wrap items-center justify-between gap-2 font-semibold">
                      <span>
                        {UI_CONFIG.importMerge.statBlockedMismatch}:{' '}
                        {previewReport.blockedMismatchCount}
                      </span>
                      {previewReport.suspectMismatchCount > 0 && (
                        <span className="text-amber-900">
                          {UI_CONFIG.importMerge.suspectClusterWarningPrefix}{' '}
                          {previewReport.suspectMismatchCount}
                        </span>
                      )}
                    </div>
                    {previewReport.blockedMismatchSamples.length > 0 && (
                      <div>
                        <div className="text-[11px] font-semibold text-rose-900">
                          {UI_CONFIG.importMerge.blockedListTitle}
                        </div>
                        <ul className="mt-1 space-y-0.5 text-[11px] text-rose-800">
                          {previewReport.blockedMismatchSamples.map((b, i) => (
                            <li key={`${b.email}-${i}`}>
                              {b.email} | {b.companyName} -&gt; {b.reason}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )}

                {previewReport.detectedColumns.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="font-semibold text-slate-600">
                      {UI_CONFIG.importMerge.detectedColsLabel}
                    </span>
                    {previewReport.detectedColumns.map((col) => (
                      <span
                        key={col}
                        className="rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-0.5 text-[11px] text-slate-700"
                      >
                        {col}
                      </span>
                    ))}
                  </div>
                )}

                {previewReport.sampleRows.length > 0 && (
                  <div>
                    <div className="mb-1.5 text-xs font-semibold text-[#0F172A]">
                      {UI_CONFIG.importMerge.sampleTableTitle}
                    </div>
                    <div className="touch-scroll-x overflow-x-auto">
                      <table className="w-full min-w-[740px] border-collapse text-left text-xs">
                        <thead>
                          <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-slate-600">
                            <th className="px-2.5 py-2 font-semibold">Email</th>
                            <th className="px-2.5 py-2 font-semibold">Loại</th>
                            <th className="px-2.5 py-2 font-semibold">Doanh nghiệp</th>
                            <th className="px-2.5 py-2 font-semibold">Khu vực</th>
                            <th className="px-2.5 py-2 font-semibold">Trạng thái</th>
                            <th className="px-2.5 py-2 font-semibold">Xử lý gộp</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#E2E8F0]">
                          {previewReport.sampleRows.map((row) => (
                            <tr key={row.canonicalGmail}>
                              <td className="px-2.5 py-2 font-semibold text-[#0F172A]">
                                {row.email}
                              </td>
                              <td className="px-2.5 py-2 text-slate-700">
                                {UI_CONFIG.statusLabels.emailType[row.emailType] || row.emailType}
                              </td>
                              <td className="px-2.5 py-2 text-slate-700">{row.companyName}</td>
                              <td className="px-2.5 py-2 text-slate-600">{row.regionName}</td>
                              <td className="px-2.5 py-2 text-slate-600">
                                {UI_CONFIG.statusLabels.verifyStatus[row.verifyStatus] ||
                                  row.verifyStatus}
                              </td>
                              <td className="px-2.5 py-2">
                                <span
                                  className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                    row.mergeAction === 'NEW'
                                      ? 'bg-emerald-50 text-emerald-800'
                                      : row.mergeAction === 'UPGRADE'
                                        ? 'bg-blue-50 text-[#1D4ED8]'
                                        : 'bg-slate-100 text-slate-600'
                                  }`}
                                >
                                  {UI_CONFIG.importMerge.actionBadges[row.mergeAction] ||
                                    row.mergeAction}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={committingImport}
                    onClick={() => void handleCommitImport()}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                  >
                    <PlayIcon className="h-4 w-4" />
                    <span>
                      {committingImport
                        ? UI_CONFIG.importMerge.committingBtn
                        : UI_CONFIG.importMerge.commitBtn}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={committingImport}
                    onClick={() => setPreviewReport(null)}
                    className="min-h-[44px] rounded-xl border border-[#E2E8F0] bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    {UI_CONFIG.importMerge.cancelBtn}
                  </button>
                </div>
              </div>
            )}

            {/* Step 3: Commit Summary & Verify Imported Suggestion */}
            {commitResult && (
              <div className="flex flex-col gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-xs sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1 text-emerald-950">
                  <div className="font-bold">
                    Đã gộp xong lô [{commitResult.sourceMachineName}] từ {commitResult.filesCount}{' '}
                    file!
                  </div>
                  <div>
                    Thêm mới: <strong>+{commitResult.createdCount}</strong> (
                    {commitResult.createdCorporate} Email công ty, {commitResult.createdGmail}{' '}
                    Gmail) | Nâng cấp/Bù thông tin: <strong>{commitResult.upgradedCount}</strong> |{' '}
                    Giữ nguyên trùng: {commitResult.skippedCount} | Đã chặn sai lệch:{' '}
                    <strong>{commitResult.blockedMismatchCount}</strong> | Đánh dấu Website đã quét:{' '}
                    {commitResult.websitesMarkedCount}
                  </div>
                </div>

                {commitResult.newUnverifiedCount > 0 && (
                  <button
                    type="button"
                    disabled={verifyingImported}
                    onClick={() => void handleVerifyLoop(false, commitResult.batchId)}
                    className="inline-flex min-h-[42px] shrink-0 items-center gap-1.5 rounded-lg bg-[#1D4ED8] px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    <PlayIcon className="h-4 w-4" />
                    <span>
                      {verifyingImported
                        ? UI_CONFIG.importMerge.verifyingImportedBtn
                        : `${UI_CONFIG.importMerge.verifyImportedBtn} (${commitResult.newUnverifiedCount})`}
                    </span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Collapsible DB Mismatch Audit & Google Search Verification Panel */}
        {showAuditPanel && (
          <div className="mt-4 space-y-3 rounded-xl border border-rose-200 bg-[#F8FAFC] p-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <h3 className="text-sm font-bold text-[#0F172A]">
                {UI_CONFIG.dataAudit.panelTitle}
              </h3>
              <button
                type="button"
                disabled={scanningAudit || cleaningAudit || verifyingWithGoogle}
                onClick={() => void handleScanAudit()}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#0F172A] bg-white px-3 py-1.5 text-xs font-semibold text-[#0F172A] hover:bg-slate-50 disabled:opacity-50"
              >
                <RefreshIcon className={`h-4 w-4 ${scanningAudit ? 'animate-spin' : ''}`} />
                <span>
                  {scanningAudit
                    ? UI_CONFIG.dataAudit.scanningBtn
                    : UI_CONFIG.dataAudit.scanBtn}
                </span>
              </button>
            </div>

            {/* Google Gemini API Multi-Key Pool Configuration Bar */}
            <div className="rounded-lg border border-blue-200 bg-white p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#0F172A]">
                  {UI_CONFIG.dataAudit.googleApi.sectionTitle}
                </span>
                <span
                  className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold ${
                    (geminiConfig?.readyKeys ?? 0) > 0
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : geminiConfig?.hasSavedKey || geminiConfig?.hasKey
                        ? 'border-amber-200 bg-amber-50 text-amber-900'
                        : 'border-rose-200 bg-rose-50 text-rose-800'
                  }`}
                >
                  {geminiConfig?.totalKeys
                    ? `${UI_CONFIG.dataAudit.googleApi.connectedBadge}: ${geminiConfig.readyKeys}/${geminiConfig.totalKeys} ${UI_CONFIG.dataAudit.googleApi.poolStatusReady} | ${UI_CONFIG.dataAudit.googleApi.parallelSpeedPrefix} ${Math.min(3, Math.max(1, geminiConfig.readyKeys))}x (${geminiConfig.preferredModel})`
                    : UI_CONFIG.dataAudit.googleApi.notConfiguredBadge}
                </span>
              </div>

              <div className="mt-2.5 flex flex-col gap-2">
                <textarea
                  rows={3}
                  autoComplete="off"
                  value={geminiKeyInput}
                  onChange={(e) => setGeminiKeyInput(e.target.value)}
                  placeholder={
                    (geminiConfig?.totalKeys ?? 0) > 0
                      ? `${UI_CONFIG.dataAudit.googleApi.poolLoadedPlaceholderPrefix}${geminiConfig?.totalKeys}${UI_CONFIG.dataAudit.googleApi.poolLoadedPlaceholderSuffix}`
                      : UI_CONFIG.dataAudit.googleApi.keyPlaceholder
                  }
                  className="w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 font-mono text-xs text-[#0F172A]"
                />
                <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
                  <select
                    aria-label={UI_CONFIG.dataAudit.googleApi.modelSelectLabel}
                    value={selectedGeminiModel}
                    disabled={testingGemini || verifyingWithGoogle}
                    onChange={(e) => setSelectedGeminiModel(e.target.value)}
                    className="min-h-[40px] max-w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-xs text-[#0F172A] disabled:opacity-50 sm:max-w-[300px]"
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
                    className="min-h-[40px] shrink-0 rounded-lg border border-[#1D4ED8] bg-[#1D4ED8] px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    {UI_CONFIG.dataAudit.googleApi.addKeysBtn}
                  </button>
                  <button
                    type="button"
                    disabled={testingGemini || verifyingWithGoogle || !geminiKeyInput.trim()}
                    onClick={() => void handleManageGeminiKeyPool('REPLACE_KEYS')}
                    className="min-h-[40px] shrink-0 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                  >
                    {UI_CONFIG.dataAudit.googleApi.replaceKeysBtn}
                  </button>
                  <button
                    type="button"
                    disabled={testingGemini || verifyingWithGoogle}
                    onClick={() => void handleManageGeminiKeyPool('TEST_ALL_KEYS')}
                    className="min-h-[40px] shrink-0 rounded-lg border border-[#0F172A] bg-white px-3 py-1.5 text-xs font-semibold text-[#0F172A] hover:bg-slate-50 disabled:opacity-50"
                  >
                    {testingGemini
                      ? UI_CONFIG.dataAudit.googleApi.testingBtn
                      : `${UI_CONFIG.dataAudit.googleApi.testAllKeysBtn} (${geminiConfig?.totalKeys ?? 0})`}
                  </button>
                </div>
              </div>

              {(geminiConfig?.poolSlots?.length ?? 0) > 0 && (
                <div className="mt-2.5 grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                  {geminiConfig?.poolSlots.map((slot) => {
                    const slotCls =
                      slot.status === 'READY'
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                        : slot.status === 'COOLDOWN_429'
                          ? 'border-amber-200 bg-amber-50 text-amber-900'
                          : 'border-rose-200 bg-rose-50 text-rose-900';
                    const slotStatusText =
                      slot.status === 'READY'
                        ? UI_CONFIG.dataAudit.googleApi.poolStatusReady
                        : slot.status === 'COOLDOWN_429'
                          ? `${UI_CONFIG.dataAudit.googleApi.poolStatusCooldown} ${slot.cooldownRemainingSec}s`
                          : UI_CONFIG.dataAudit.googleApi.poolStatusInvalid;
                    return (
                      <div key={`${slot.index}-${slot.maskedKey}`} className={`rounded-md border px-2.5 py-1.5 text-[11px] ${slotCls}`}>
                        <div className="font-semibold">
                          Key #{slot.index} ({slot.maskedKey}): {slotStatusText}
                        </div>
                        <div className="mt-0.5 text-[10px] opacity-90">
                          {slot.transport} | Model: {slot.activeModel || 'AUTO'} | Đã xử lý: {slot.totalRequests} req
                        </div>
                        {slot.status === 'INVALID_AUTH' && slot.lastError && (
                          <div className="mt-0.5 text-[10px] font-medium">{slot.lastError}</div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {geminiTestFeedback && (
                <div
                  className={`mt-2 rounded-md border px-2.5 py-1.5 text-xs font-medium ${
                    geminiTestFeedback.ok
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                      : 'border-rose-200 bg-rose-50 text-rose-800'
                  }`}
                >
                  {geminiTestFeedback.message}
                </div>
              )}

              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-700">
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={enableGoogleWebSearch}
                    disabled={verifyingWithGoogle}
                    onChange={(e) => setEnableGoogleWebSearch(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300"
                  />
                  <span>{UI_CONFIG.dataAudit.googleApi.webSearchToggleLabel}</span>
                </label>
                <span className="text-[11px] text-slate-500">
                  {UI_CONFIG.dataAudit.googleApi.autoAuditHint}
                </span>
              </div>
            </div>

            {auditResultNote && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-900">
                {auditResultNote}
              </div>
            )}

            {auditReport && (
              <>
                {/* 4 KPI Summary Cards */}
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  <div className="rounded-lg border border-[#E2E8F0] bg-white p-3">
                    <div className="text-[11px] text-slate-600">
                      {UI_CONFIG.dataAudit.statTotalScanned}
                    </div>
                    <div className="mt-1 text-xl font-bold text-[#0F172A]">
                      {auditReport.totalScanned.toLocaleString('vi-VN')}
                    </div>
                  </div>
                  <div className="rounded-lg border border-rose-200 bg-white p-3">
                    <div className="text-[11px] text-rose-800">
                      {UI_CONFIG.dataAudit.statHardMismatch}
                    </div>
                    <div className="mt-1 text-xl font-bold text-rose-700">
                      {auditReport.confirmedJunkCount.toLocaleString('vi-VN')}
                    </div>
                  </div>
                  <div className="rounded-lg border border-amber-200 bg-white p-3">
                    <div className="text-[11px] text-amber-900">
                      {UI_CONFIG.dataAudit.statCrossDup}
                    </div>
                    <div className="mt-1 text-xl font-bold text-amber-800">
                      {auditReport.needsGoogleCheckCount.toLocaleString('vi-VN')}
                    </div>
                  </div>
                  <div className="rounded-lg border border-emerald-200 bg-white p-3">
                    <div className="text-[11px] text-emerald-800">
                      {UI_CONFIG.dataAudit.statSuspectCluster}
                    </div>
                    <div className="mt-1 text-xl font-bold text-emerald-700">
                      {auditReport.googleVerifiedCount.toLocaleString('vi-VN')} /{' '}
                      <span className="text-[#1D4ED8]">
                        {auditReport.googleRenameCount.toLocaleString('vi-VN')}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Action Bar Separated by Safe Responsibility (Pure text buttons) */}
                <div className="flex flex-wrap items-center gap-2">
                  {auditViewBucket === 'NEEDS_GOOGLE_CHECK' &&
                    selectedAuditIds.length > 0 &&
                    !verifyingWithGoogle && (
                      <button
                        type="button"
                        disabled={cleaningAudit}
                        onClick={() => void handleRunGoogleVerifyBatch(selectedAuditIds)}
                        className="min-h-[42px] rounded-lg border border-[#1D4ED8] bg-blue-50 px-3.5 py-2 text-xs font-semibold text-[#1D4ED8] hover:bg-blue-100 disabled:opacity-50"
                      >
                        {UI_CONFIG.dataAudit.googleApi.verifySelectedBtn} ({selectedAuditIds.length}){' '}
                        {UI_CONFIG.dataAudit.googleApi.verifySelectedSuffix}
                      </button>
                    )}

                  {auditReport.needsGoogleCheckCount > 0 && !verifyingWithGoogle && (
                    <button
                      type="button"
                      disabled={cleaningAudit}
                      onClick={() => void handleRunGoogleVerifyBatch()}
                      className="min-h-[42px] rounded-lg bg-[#1D4ED8] px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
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
                      className="min-h-[42px] rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-semibold text-amber-900"
                    >
                      {UI_CONFIG.dataAudit.googleApi.pauseBtn}
                    </button>
                  )}

                  {auditReport.confirmedJunkCount > 0 && (
                    <button
                      type="button"
                      disabled={cleaningAudit || verifyingWithGoogle}
                      onClick={() => void handleAuditAction('PURGE_CONFIRMED_JUNK')}
                      className="min-h-[40px] rounded-lg bg-rose-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-800 disabled:opacity-50"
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
                      className="min-h-[40px] rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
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
                        onClick={() => void handleAuditAction('PURGE_SELECTED_IDS')}
                        className="min-h-[40px] rounded-lg border border-rose-300 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-50"
                      >
                        {UI_CONFIG.dataAudit.purgeSelectedBtn} ({selectedAuditIds.length})
                      </button>

                      <button
                        type="button"
                        disabled={cleaningAudit}
                        onClick={() => void handleAuditAction('UNLINK_WRONG_COMPANY_NAME')}
                        className="min-h-[40px] rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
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
                      className="min-h-[40px] rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-900 hover:bg-emerald-100 disabled:opacity-50"
                    >
                      {UI_CONFIG.dataAudit.restoreLastBtn} (
                      {auditReport.quarantineFiles[0].recordCount})
                    </button>
                  )}
                </div>

                {/* Google Verify Diagnostic Error Alert */}
                {googleVerifyError && (
                  <div className="rounded-lg border border-rose-300 bg-rose-50 p-3 text-xs text-rose-900">
                    <div className="font-bold">{UI_CONFIG.dataAudit.googleApi.errorBoxTitle}</div>
                    <div className="mt-1 font-mono text-[11px] break-all">{googleVerifyError}</div>
                  </div>
                )}

                {/* Google Verify Batch Progress Bar & Counts */}
                {(verifyingWithGoogle || googleVerifyProgress.done > 0) && (
                  <div className="rounded-lg border border-blue-200 bg-white p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-[#0F172A]">
                      <span>
                        Đã kiểm tra {googleVerifyProgress.done} / {googleVerifyProgress.total} dòng
                        {' | '}Khớp: {googleVerifyProgress.okCount}
                        {' | '}Đề xuất đổi tên: {googleVerifyProgress.renameCount}
                        {' | '}Rác: {googleVerifyProgress.junkCount}
                        {googleVerifyProgress.lastModel
                          ? ` | ${googleVerifyProgress.lastModel}`
                          : ''}
                      </span>
                      <span>{googleVerifyProgress.pct}%</span>
                    </div>
                    <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-200">
                      <div
                        className="h-full rounded-full bg-[#1D4ED8] transition-all duration-300"
                        style={{ width: `${googleVerifyProgress.pct}%` }}
                      />
                    </div>
                  </div>
                )}

                {/* Live Google Audit Execution Log */}
                {googleAuditLogs.length > 0 && (
                  <div className="rounded-lg border border-[#E2E8F0] bg-white p-3">
                    <div className="text-[11px] font-semibold text-[#0F172A]">
                      {UI_CONFIG.dataAudit.googleApi.liveLogTitle}
                    </div>
                    <ul className="mt-1.5 max-h-32 space-y-0.5 overflow-y-auto font-mono text-[11px] text-slate-700">
                      {googleAuditLogs.map((line, i) => (
                        <li key={i}>{line}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Sub-bucket View Switcher */}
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
                      className={`min-h-[36px] rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
                        auditViewBucket === tab.key
                          ? 'border-[#0F172A] bg-[#0F172A] text-white'
                          : 'border-[#E2E8F0] bg-white text-[#0F172A] hover:bg-slate-50'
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
                      <p className="rounded-lg border border-emerald-200 bg-white p-4 text-center text-xs font-medium text-emerald-800">
                        {UI_CONFIG.dataAudit.cleanDbMessage}
                      </p>
                    );
                  }

                  return (
                    <div className="space-y-2 rounded-lg border border-[#E2E8F0] bg-white p-3">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedAuditIds(visibleAuditItems.map((it) => it.id))
                          }
                          className="rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-1 font-medium text-[#1D4ED8]"
                        >
                          {UI_CONFIG.dataAudit.selectAllBtn} ({visibleAuditItems.length})
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedAuditIds([])}
                          className="rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-1 font-medium text-slate-600"
                        >
                          {UI_CONFIG.dataAudit.clearSelectBtn}
                        </button>
                      </div>
                      <div className="touch-scroll-x max-h-80 overflow-auto">
                        <table className="w-full min-w-[780px] border-collapse text-left text-xs">
                          <thead>
                            <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-slate-600">
                              <th className="px-2 py-2 font-semibold">
                                {UI_CONFIG.dataAudit.cols.select}
                              </th>
                              <th className="px-2 py-2 font-semibold">
                                {UI_CONFIG.dataAudit.cols.category}
                              </th>
                              <th className="px-2 py-2 font-semibold">
                                {UI_CONFIG.dataAudit.cols.email}
                              </th>
                              <th className="px-2 py-2 font-semibold">
                                {UI_CONFIG.dataAudit.cols.company}
                              </th>
                              <th className="px-2 py-2 font-semibold">
                                {UI_CONFIG.dataAudit.cols.origin}
                              </th>
                              <th className="px-2 py-2 font-semibold">
                                {UI_CONFIG.dataAudit.cols.reason}
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#E2E8F0]">
                            {visibleAuditItems.map((it) => {
                              const checked = selectedAuditIds.includes(it.id);
                              const catBadge =
                                it.category === 'CONFIRMED_JUNK'
                                  ? 'border-rose-200 bg-rose-50 text-rose-800'
                                  : it.category === 'GOOGLE_VERIFIED_OK'
                                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                    : it.category === 'GOOGLE_SUGGEST_RENAME'
                                      ? 'border-blue-200 bg-blue-50 text-[#1D4ED8]'
                                      : 'border-amber-200 bg-amber-50 text-amber-900';
                              return (
                                <tr key={it.id} className="align-top hover:bg-slate-50">
                                  <td className="px-2 py-2">
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={() => toggleAuditId(it.id)}
                                      className="h-4 w-4 rounded border-slate-300"
                                    />
                                  </td>
                                  <td className="px-2 py-2">
                                    <span
                                      className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-semibold ${catBadge}`}
                                    >
                                      {UI_CONFIG.dataAudit.categoryLabels[it.category] ||
                                        it.category}
                                    </span>
                                  </td>
                                  <td className="px-2 py-2 font-semibold text-[#0F172A]">
                                    {it.email}
                                  </td>
                                  <td className="px-2 py-2 text-slate-700">
                                    <div>{it.companyName}</div>
                                    {it.suggestedCompany && (
                                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                                        <span className="rounded border border-blue-200 bg-blue-50 px-1.5 py-0.5 text-[11px] font-semibold text-[#1D4ED8]">
                                          -&gt; {it.suggestedCompany}
                                        </span>
                                        <button
                                          type="button"
                                          disabled={cleaningAudit}
                                          onClick={() =>
                                            void handleAuditAction('APPLY_GOOGLE_RENAMES', [it.id])
                                          }
                                          className="rounded bg-emerald-700 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                                        >
                                          {UI_CONFIG.dataAudit.googleApi.applySingleRenameBtn}
                                        </button>
                                      </div>
                                    )}
                                  </td>
                                  <td className="px-2 py-2 text-[11px] text-slate-600">
                                    {UI_CONFIG.statusLabels.foundOrigin[it.foundOrigin] ||
                                      it.foundOrigin}
                                  </td>
                                  <td className="px-2 py-2 text-[11px] text-slate-700">
                                    {it.reason}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  );
                })()}
              </>
            )}
          </div>
        )}

        {/* Filters (Email Type + SES Safe Tier first) */}
        <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-7">
          <select
            value={sesTierFilter}
            onChange={(e) => onChangeSesTier(e.target.value as SesTierFilterMode)}
            className="min-h-[44px] rounded-lg border border-emerald-500 bg-emerald-50/50 px-3 py-2 text-base font-semibold text-emerald-950 sm:text-sm"
          >
            {UI_CONFIG.gmails.sesTierOptions.map((opt) => (
              <option key={opt.code} value={opt.code}>
                {opt.label}
              </option>
            ))}
          </select>

          <select
            value={emailTypeFilter}
            onChange={(e) => onChangeEmailType(e.target.value as 'ALL' | EmailProviderType)}
            className="min-h-[44px] rounded-lg border border-[#1D4ED8] bg-blue-50/40 px-3 py-2 text-base font-semibold text-[#0F172A] sm:text-sm"
          >
            {UI_CONFIG.gmails.emailTypeOptions.map((opt) => (
              <option key={opt.code} value={opt.code}>
                {opt.label}
              </option>
            ))}
          </select>

          <select
            value={statusMode}
            onChange={(e) => onChangeStatusMode(e.target.value as EmailStatusFilterMode)}
            className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-base text-[#0F172A] sm:text-sm"
          >
            {UI_CONFIG.gmails.statusOptions.map((opt) => (
              <option key={opt.code} value={opt.code}>
                {opt.label}
              </option>
            ))}
          </select>

          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onChangeSearch(e.target.value)}
            placeholder={UI_CONFIG.gmails.searchPlaceholder}
            className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-base text-[#0F172A] sm:text-sm"
          />

          <select
            value={originFilter}
            onChange={(e) => onChangeOrigin(e.target.value as EmailOriginFilter)}
            className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-base text-[#0F172A] sm:text-sm"
          >
            {UI_CONFIG.gmails.originOptions.map((opt) => (
              <option key={opt.code} value={opt.code}>
                {opt.label}
              </option>
            ))}
          </select>

          <select
            value={regionFilter}
            onChange={(e) => onChangeRegion(e.target.value)}
            className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-base text-[#0F172A] sm:text-sm"
          >
            <option value="ALL">
              {UI_CONFIG.gmails.filterRegion}: {UI_CONFIG.gmails.allOption}
            </option>
            {regionOptions.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>

          <select
            value={categoryFilter}
            onChange={(e) => onChangeCategory(e.target.value)}
            className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-base text-[#0F172A] sm:text-sm"
          >
            <option value="ALL">
              {UI_CONFIG.gmails.filterCategory}: {UI_CONFIG.gmails.allOption}
            </option>
            {categoryOptions.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>

        {/* Unified Email Table */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={gmails.length === 0}
              onClick={handleToggleSelectAllVisible}
              className="rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1 font-medium text-[#1D4ED8] hover:bg-slate-100 disabled:opacity-50"
            >
              {UI_CONFIG.pmsExport.selectAllVisibleBtn} ({gmails.length})
            </button>
            {selectedEmailIds.length > 0 && (
              <>
                <span className="rounded-md border border-blue-200 bg-blue-50 px-2 py-1 font-semibold text-[#1D4ED8]">
                  {UI_CONFIG.pmsExport.selectedBadgePrefix} {selectedEmailIds.length}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedEmailIds([]);
                    setPmsOnlySelected(false);
                  }}
                  className="rounded-md border border-[#E2E8F0] bg-white px-2.5 py-1 font-medium text-slate-600 hover:bg-slate-50"
                >
                  {UI_CONFIG.pmsExport.clearSelectedBtn}
                </button>
              </>
            )}
          </div>
        </div>

        <div className="touch-scroll-x mt-2 overflow-x-auto">
          {gmails.length === 0 ? (
            <p className="rounded-lg border border-dashed border-[#E2E8F0] p-6 text-center text-sm text-slate-500">
              {UI_CONFIG.gmails.empty}
            </p>
          ) : (
            <table className="w-full min-w-[900px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-slate-600">
                  <th className="w-10 px-2 py-2.5 font-semibold">
                    <input
                      type="checkbox"
                      aria-label={UI_CONFIG.pmsExport.selectColLabel}
                      checked={
                        gmails.length > 0 &&
                        gmails.every((g) => selectedEmailIds.includes(g.id))
                      }
                      onChange={handleToggleSelectAllVisible}
                      className="h-4 w-4 rounded border-slate-300 text-[#1D4ED8]"
                    />
                  </th>
                  <th className="px-3 py-2.5 font-semibold">{UI_CONFIG.gmails.cols.gmail}</th>
                  <th className="px-3 py-2.5 font-semibold">{UI_CONFIG.gmails.cols.verify}</th>
                  <th className="px-3 py-2.5 font-semibold">{UI_CONFIG.gmails.cols.company}</th>
                  <th className="px-3 py-2.5 font-semibold">{UI_CONFIG.gmails.cols.contact}</th>
                  <th className="px-3 py-2.5 font-semibold">{UI_CONFIG.gmails.cols.source}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
                {gmails.map((g) => {
                  const verifyClass =
                    g.verifyStatus === 'LIVE'
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : g.verifyStatus === 'CATCH_ALL'
                        ? 'border-amber-200 bg-amber-50 text-amber-900'
                        : g.verifyStatus === 'SYNTAX_MX_OK'
                          ? 'border-blue-200 bg-blue-50 text-[#1D4ED8]'
                          : g.verifyStatus === 'DEAD'
                            ? 'border-rose-200 bg-rose-50 text-rose-800'
                            : 'border-slate-200 bg-slate-100 text-slate-700';

                  const typeBadgeClass =
                    g.emailType === 'CORPORATE'
                      ? 'border-blue-200 bg-[#1D4ED8] text-white'
                      : g.emailType === 'GMAIL'
                        ? 'border-emerald-200 bg-emerald-700 text-white'
                        : 'border-slate-300 bg-slate-600 text-white';

                  return (
                    <tr key={g.id} className="align-top hover:bg-slate-50">
                      <td className="px-2 py-3">
                        <input
                          type="checkbox"
                          checked={selectedEmailIds.includes(g.id)}
                          onChange={() => toggleEmailSelection(g.id)}
                          className="h-4 w-4 rounded border-slate-300 text-[#1D4ED8]"
                        />
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${typeBadgeClass}`}
                          >
                            {UI_CONFIG.statusLabels.emailType[g.emailType] || g.emailType}
                          </span>
                          <span className="font-semibold text-[#0F172A]">{g.email}</span>
                          <button
                            type="button"
                            onClick={() => void handleCopyOne(g.id, g.email)}
                            className="rounded border border-[#E2E8F0] bg-white px-1.5 py-0.5 text-[11px] text-slate-600 hover:bg-slate-50"
                          >
                            {copiedId === g.id ? UI_CONFIG.gmails.copiedBtn : 'Copy'}
                          </button>
                        </div>
                        <div className="mt-1 text-[11px] text-slate-500">
                          {g.emailDomain} |{' '}
                          {UI_CONFIG.statusLabels.foundOrigin[g.foundOrigin] || g.foundOrigin}
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex flex-wrap items-center gap-1">
                          {g.sesTier && g.sesTier !== 'UNSCANNED' && (
                            <span
                              className={`inline-block rounded-md border px-2 py-0.5 text-[10px] font-bold ${
                                g.sesTier === 'SAFE_TIER_1'
                                  ? 'border-emerald-300 bg-emerald-100 text-emerald-900'
                                  : g.sesTier === 'RISKY_TIER_2'
                                    ? 'border-amber-300 bg-amber-100 text-amber-950'
                                    : 'border-rose-300 bg-rose-100 text-rose-900'
                              }`}
                            >
                              {UI_CONFIG.statusLabels.sesTier[g.sesTier] || g.sesTier}
                            </span>
                          )}
                          <span
                            className={`inline-block rounded-md border px-2 py-0.5 text-[11px] font-semibold ${verifyClass}`}
                          >
                            {UI_CONFIG.statusLabels.verifyStatus[g.verifyStatus] || g.verifyStatus}
                          </span>
                          {g.isCatchAll && (
                            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                              Catch-All
                            </span>
                          )}
                        </div>
                        {g.sesReasonNote ? (
                          <div className="mt-1 max-w-[240px] text-[11px] text-slate-600">
                            {g.sesReasonNote}
                          </div>
                        ) : g.verifyNote ? (
                          <div className="mt-1 max-w-[220px] text-[11px] text-slate-500">
                            {g.verifyNote}
                          </div>
                        ) : null}
                      </td>
                      <td className="px-3 py-3">
                        {editingRowId === g.id ? (
                          <div className="flex flex-col gap-1.5">
                            <input
                              type="text"
                              value={editingCompanyName}
                              onChange={(e) => setEditingCompanyName(e.target.value)}
                              className="min-h-[38px] w-full rounded border border-[#1D4ED8] bg-white px-2 py-1 text-base text-[#0F172A] sm:text-xs"
                            />
                            <div className="flex gap-1.5">
                              <button
                                type="button"
                                disabled={busyRowId === g.id}
                                onClick={() => void handleSaveRowCompany(g.id)}
                                className="rounded bg-[#1D4ED8] px-2 py-1 text-[11px] font-semibold text-white"
                              >
                                {UI_CONFIG.dataAudit.rowSaveBtn}
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingRowId(null)}
                                className="rounded border border-[#E2E8F0] bg-white px-2 py-1 text-[11px] text-slate-600"
                              >
                                {UI_CONFIG.dataAudit.rowCancelBtn}
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <div className="font-semibold text-[#0F172A]">{g.companyName}</div>
                            <div className="mt-0.5 text-[11px] text-slate-600">
                              {g.regionName} | {g.categoryName}
                            </div>
                            <div className="mt-1 flex flex-wrap gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingRowId(g.id);
                                  setEditingCompanyName(g.companyName);
                                }}
                                className="rounded border border-[#E2E8F0] bg-white px-1.5 py-0.5 text-[10px] font-medium text-slate-700 hover:bg-slate-50"
                              >
                                {UI_CONFIG.dataAudit.rowEditBtn}
                              </button>
                              <button
                                type="button"
                                disabled={busyRowId === g.id}
                                onClick={() => void handleDeleteSingleRow(g.id)}
                                className="rounded border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] font-medium text-rose-800 hover:bg-rose-100 disabled:opacity-50"
                              >
                                {UI_CONFIG.dataAudit.rowDeleteBtn}
                              </button>
                            </div>
                          </>
                        )}
                      </td>
                      <td className="px-3 py-3 text-slate-700">
                        <div>{g.phone || '-'}</div>
                        {g.address && (
                          <div className="mt-0.5 max-w-[200px] text-[11px] text-slate-500">
                            {g.address}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-3">
                        <a
                          href={g.foundOnUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex max-w-[220px] items-center gap-1 truncate text-[#1D4ED8] hover:underline"
                        >
                          <span className="truncate">{g.foundOnUrl}</span>
                          <ExternalLinkIcon />
                        </a>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {/* Raw Export High-Risk (>5% Bounce) Confirmation Modal */}
      {showRawExportWarning && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-2xl border border-rose-200 bg-white p-5 shadow-xl">
            <h3 className="text-base font-bold text-rose-800">
              {UI_CONFIG.pmsExport.rawWarningTitle}
            </h3>
            <p className="mt-2 text-xs leading-relaxed text-slate-700 sm:text-sm">
              {UI_CONFIG.pmsExport.rawWarningBody}
            </p>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowRawExportWarning(false)}
                className="min-h-[42px] rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800"
              >
                {UI_CONFIG.pmsExport.rawWarningCancelBtn}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowRawExportWarning(false);
                  void handleDownloadPmsExcel(1, {
                    mode: 'ALL_RAW_NO_CHECK',
                    ignoreUiFilters: true,
                    chunkSize: 0,
                    format: 'pms_xlsx',
                  });
                }}
                className="min-h-[42px] rounded-lg border border-rose-300 bg-rose-50 px-4 py-2 text-xs font-semibold text-rose-800 hover:bg-rose-100"
              >
                {UI_CONFIG.pmsExport.rawWarningConfirmBtn}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Batch History & Safe Rollback */}
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
        <h3 className="text-sm font-semibold text-[#0F172A]">{UI_CONFIG.gmails.batchesTitle}</h3>

        {rollbackPreview && (
          <div className="mt-3 flex flex-col gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs sm:flex-row sm:items-center sm:justify-between">
            <div className="text-amber-950">
              Sẽ xóa <strong>{rollbackPreview.sitesToDelete}</strong> doanh nghiệp và{' '}
              <strong>{rollbackPreview.gmailsToDelete}</strong> Email của đợt{' '}
              <strong>
                {rollbackPreview.regionLabel} x {rollbackPreview.categoryLabel}
              </strong>
              .
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={rollingBack}
                onClick={() => void handleConfirmRollback()}
                className="min-h-[38px] rounded-lg bg-rose-700 px-3 py-1.5 font-semibold text-white hover:bg-rose-800 disabled:opacity-50"
              >
                {UI_CONFIG.gmails.confirmRollbackBtn}
              </button>
              <button
                type="button"
                onClick={() => setRollbackPreview(null)}
                className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 font-semibold text-slate-700"
              >
                {UI_CONFIG.gmails.cancelRollbackBtn}
              </button>
            </div>
          </div>
        )}

        <div className="touch-scroll-x mt-3 overflow-x-auto">
          {batches.length === 0 ? (
            <p className="text-xs text-slate-500">{UI_CONFIG.gmails.batchesEmpty}</p>
          ) : (
            <table className="w-full min-w-[700px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-slate-600">
                  <th className="px-3 py-2 font-semibold">{UI_CONFIG.gmails.batchCols.id}</th>
                  <th className="px-3 py-2 font-semibold">{UI_CONFIG.gmails.batchCols.scope}</th>
                  <th className="px-3 py-2 font-semibold">{UI_CONFIG.gmails.batchCols.counts}</th>
                  <th className="px-3 py-2 font-semibold">{UI_CONFIG.gmails.batchCols.status}</th>
                  <th className="px-3 py-2 font-semibold">
                    {UI_CONFIG.gmails.batchCols.createdAt}
                  </th>
                  <th className="px-3 py-2 font-semibold">{UI_CONFIG.gmails.batchCols.action}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
                {batches.map((b) => (
                  <tr key={b.id}>
                    <td className="px-3 py-2 font-mono text-[11px] text-slate-600">
                      {b.id.slice(0, 8)}
                    </td>
                    <td className="px-3 py-2 font-medium text-[#0F172A]">
                      {b.regionLabel} x {b.categoryLabel}
                    </td>
                    <td className="px-3 py-2 text-slate-700">
                      {b.companiesFound} / {b.websitesFound} / {b.gmailsFound}
                    </td>
                    <td className="px-3 py-2 text-slate-700">
                      {UI_CONFIG.statusLabels.batchStatus[b.status] || b.status}
                    </td>
                    <td className="px-3 py-2 text-slate-500">
                      {new Date(b.createdAt).toLocaleString('vi-VN')}
                    </td>
                    <td className="px-3 py-2">
                      {b.status !== 'ROLLED_BACK' && (
                        <button
                          type="button"
                          onClick={() => void handleDryRunRollback(b.id)}
                          className="rounded border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-semibold text-rose-800 hover:bg-rose-100"
                        >
                          {UI_CONFIG.gmails.dryRunBtn}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  );
}
