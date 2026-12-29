'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { UI_CONFIG, UI_VISIBILITY_FLAGS } from '@/config/ui-config';
import { getSafeDisplayWebsite } from '@/lib/ui-formatters';
import type {
  AuditCleanupResult,
  BusinessGmailData,
  EmailOriginFilter,
  EmailProviderType,
  EmailStatusFilterMode,
  ImportCommitResult,
  ImportPreviewReport,
  PmsExportMode,
  PmsExportPreviewSummary,
  PmsRecipientNameMode,
  PmsSafetyTier,
  ScrapeBatchData,
} from '@/types/tv247';
import {
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  EyeIcon,
  RefreshIcon,
} from '@/components/Icons';

interface LiveGmailsExportTabProps {
  gmails: BusinessGmailData[];
  totalRawGmailsCount?: number;
  unverifiedGmailsCount: number;
  batches: ScrapeBatchData[];
  emailTypeFilter: 'ALL' | EmailProviderType;
  regionFilter: string;
  categoryFilter: string;
  statusMode: EmailStatusFilterMode;
  originFilter: EmailOriginFilter;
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
  onChangeSearch: (v: string) => void;
  onRefreshDashboard: () => Promise<void>;
  onNotify: (type: 'success' | 'error', message: string) => void;
  onSelectTab: (tab: 'harvest' | 'verify' | 'gmails' | 'companies') => void;
}

export function LiveGmailsExportTab({
  gmails,
  totalRawGmailsCount,
  unverifiedGmailsCount,
  batches,
  emailTypeFilter,
  regionFilter,
  categoryFilter,
  statusMode,
  originFilter,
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
  onChangeSearch,
  onRefreshDashboard,
  onNotify,
  onSelectTab,
}: LiveGmailsExportTabProps) {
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

  // Import / Merge & Batch History Drawer state
  const [showToolsDrawer, setShowToolsDrawer] = useState<boolean>(
    UI_VISIBILITY_FLAGS.defaultExpandEmailToolsDrawer
  );

  // Multi-machine Excel/CSV Import state
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [sourceMachineName, setSourceMachineName] = useState('');
  const [markWebsitesCrawled, setMarkWebsitesCrawled] = useState(true);
  const [isDragging, setIsDragging] = useState(false);
  const [previewingImport, setPreviewingImport] = useState(false);
  const [committingImport, setCommittingImport] = useState(false);
  const [previewReport, setPreviewReport] = useState<ImportPreviewReport | null>(null);
  const [commitResult, setCommitResult] = useState<ImportCommitResult | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Maileroo / SES Suppressed Exclusion state
  const [suppressedCount, setSuppressedCount] = useState(0);
  const [suppressedInputText, setSuppressedInputText] = useState('');
  const [suppressedBusy, setSuppressedBusy] = useState(false);
  const suppressedFileRef = useRef<HTMLInputElement | null>(null);

  // Inline quick row edit/delete on Tab 3 Email Table
  const [editingRowId, setEditingRowId] = useState<string | null>(null);
  const [editingCompanyName, setEditingCompanyName] = useState('');
  const [busyRowId, setBusyRowId] = useState<string | null>(null);

  // PMS 7Days Marketing Excel Export state (V3.0.0: safe <= 7,000 rows compressed < 750 KB)
  const [showPmsExportPanel, setShowPmsExportPanel] = useState<boolean>(
    UI_VISIBILITY_FLAGS.defaultExpandPmsExportDrawer
  );
  const [pmsMode, setPmsMode] = useState<PmsExportMode>('ALL_RAW_NO_CHECK');
  const [pmsIgnoreUiFilters, setPmsIgnoreUiFilters] = useState(true);
  const [pmsNameMode, setPmsNameMode] = useState<PmsRecipientNameMode>('COMPANY_FULL');
  const [pmsSafetyTier, setPmsSafetyTier] = useState<PmsSafetyTier>('LIVE_AND_VALID_MX');
  const [pmsChunkSize, setPmsChunkSize] = useState<number>(7000);
  const [pmsChunkPage, setPmsChunkPage] = useState<number>(1);
  const [pmsOnlySelected, setPmsOnlySelected] = useState(false);
  const [selectedEmailIds, setSelectedEmailIds] = useState<string[]>([]);
  const [pmsPreview, setPmsPreview] = useState<PmsExportPreviewSummary | null>(null);
  const [pmsPreviewLoading, setPmsPreviewLoading] = useState(false);
  const [pmsExporting, setPmsExporting] = useState(false);
  const [pmsAllRawExporting, setPmsAllRawExporting] = useState(false);
  const [pmsResettingWatermark, setPmsResettingWatermark] = useState(false);

  const fetchPmsPreview = useCallback(async () => {
    setPmsPreviewLoading(true);
    try {
      const res = await fetch('/api/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          format: 'pms_xlsx',
          preview: true,
          pmsMode,
          ignoreUiFilters: pmsMode === 'ALL_RAW_NO_CHECK' ? pmsIgnoreUiFilters : false,
          emailType: emailTypeFilter,
          regionName: regionFilter,
          categoryName: categoryFilter,
          statusMode,
          origin: originFilter,
          q: searchQuery,
          recipientNameMode: pmsNameMode,
          pmsSafetyTier,
          chunkSize: pmsChunkSize,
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
    pmsChunkSize,
    pmsIgnoreUiFilters,
    pmsMode,
    pmsNameMode,
    pmsOnlySelected,
    pmsSafetyTier,
    regionFilter,
    searchQuery,
    selectedEmailIds,
    statusMode,
  ]);

  useEffect(() => {
    if (!showPmsExportPanel) return;
    void fetchPmsPreview();
  }, [showPmsExportPanel, fetchPmsPreview]);

  const loadSuppressedStats = useCallback(async () => {
    try {
      const res = await fetch('/api/export/suppressed', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as { totalCount?: number };
      if (typeof data.totalCount === 'number') setSuppressedCount(data.totalCount);
    } catch {
      // Ignore transient load errors
    }
  }, []);

  useEffect(() => {
    void loadSuppressedStats();
  }, [loadSuppressedStats]);

  const handleAddSuppressedText = async () => {
    if (!suppressedInputText.trim()) return;
    setSuppressedBusy(true);
    try {
      const res = await fetch('/api/export/suppressed', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'ADD',
          rawText: suppressedInputText,
          sourceNote: 'Maileroo / SES Paste',
        }),
      });
      const data = (await res.json()) as {
        addedCount?: number;
        totalCount?: number;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      setSuppressedInputText('');
      setSuppressedCount(data.totalCount ?? 0);
      if (showPmsExportPanel) void fetchPmsPreview();
      onNotify(
        'success',
        `Đã thêm +${data.addedCount ?? 0} email vào danh sách loại trừ (Tổng: ${data.totalCount ?? 0}).`
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setSuppressedBusy(false);
    }
  };

  const handleUploadSuppressedFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setSuppressedBusy(true);
    try {
      const fd = new FormData();
      for (const f of Array.from(files)) fd.append('files', f);
      fd.append('sourceNote', `Maileroo / SES (${files[0].name})`);
      const res = await fetch('/api/export/suppressed', { method: 'POST', body: fd });
      const data = (await res.json()) as {
        addedCount?: number;
        totalCount?: number;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      setSuppressedCount(data.totalCount ?? 0);
      if (showPmsExportPanel) void fetchPmsPreview();
      onNotify(
        'success',
        `Đã nạp file Suppressed: +${data.addedCount ?? 0} email mới (Tổng loại trừ: ${data.totalCount ?? 0}).`
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setSuppressedBusy(false);
      if (suppressedFileRef.current) suppressedFileRef.current.value = '';
    }
  };

  const handleClearSuppressed = async () => {
    setSuppressedBusy(true);
    try {
      const res = await fetch('/api/export/suppressed', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'CLEAR' }),
      });
      if (!res.ok) throw new Error(UI_CONFIG.errors.genericError);
      setSuppressedCount(0);
      if (showPmsExportPanel) void fetchPmsPreview();
      onNotify('success', 'Đã xóa danh sách loại trừ Suppressed.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setSuppressedBusy(false);
    }
  };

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
      onlyNewSinceLastExport?: boolean;
      markExportedWatermark?: boolean;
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
      const pageToUse = targetPage ?? (isQuickAllRaw ? 1 : pmsChunkPage);
      const res = await fetch('/api/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          format: 'pms_xlsx',
          preview: false,
          pmsMode: effectiveMode,
          ignoreUiFilters: effectiveIgnore,
          emailType: emailTypeFilter,
          regionName: regionFilter,
          categoryName: categoryFilter,
          statusMode,
          origin: originFilter,
          q: searchQuery,
          recipientNameMode: pmsNameMode,
          pmsSafetyTier,
          chunkSize: effectiveChunkSize,
          chunkPage: pageToUse,
          onlyNewSinceLastExport: Boolean(override?.onlyNewSinceLastExport),
          markExportedWatermark: Boolean(override?.markExportedWatermark),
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
      const filename = fnMatch ? fnMatch[1] : `pms-7days-emails-lo${pageToUse}.xlsx`;

      const blob = await res.blob();
      const sizeKb = Math.max(1, Math.round(blob.size / 1024));
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      onNotify(
        'success',
        `${UI_CONFIG.pmsExport.downloadDoneMessage} (${filename} | ${rowCount} dòng | ${sizeKb} KB)`
      );
      if (override?.markExportedWatermark) {
        await fetchPmsPreview();
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      if (isQuickAllRaw) setPmsAllRawExporting(false);
      else setPmsExporting(false);
    }
  };

  const handleDownloadAllPmsChunksSequentially = async (totalChunks: number) => {
    const safeChunks = Math.max(1, totalChunks);
    for (let c = 1; c <= safeChunks; c += 1) {
      await handleDownloadPmsExcel(c, {
        mode: 'ALL_RAW_NO_CHECK',
        ignoreUiFilters: true,
        chunkSize: 7000,
      });
      if (c < safeChunks) {
        await new Promise((r) => setTimeout(r, 450));
      }
    }
  };

  const handleResetPmsWatermark = async () => {
    setPmsResettingWatermark(true);
    try {
      const res = await fetch('/api/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'RESET_PMS_WATERMARK' }),
      });
      if (!res.ok) throw new Error(UI_CONFIG.errors.genericError);
      await fetchPmsPreview();
      onNotify('success', 'Đã đặt lại mốc xuất email mới PMS 7Days.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setPmsResettingWatermark(false);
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

  const handleToggleToolsDrawer = () => {
    setShowToolsDrawer((prev) => !prev);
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
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.genericError);
    } finally {
      setBusyRowId(null);
    }
  };

  const totalRawForChunk = totalRawGmailsCount ?? gmails.length;
  const safeAllChunks = Math.max(1, Math.ceil(totalRawForChunk / 7000));

  return (
    <div className="space-y-3">
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
        {/* Clean 1-Row Primary Toolbar (3 Action Groups, Zero Rainbow Buttons) */}
        <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-[#0F172A] sm:text-base">
              {UI_CONFIG.gmails.title}{' '}
              <span className="font-normal text-[#64748B]">
                (Đang xem: {gmails.length.toLocaleString('vi-VN')} | Toàn kho:{' '}
                {totalRawForChunk.toLocaleString('vi-VN')})
              </span>
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Single Primary CTA */}
            <button
              type="button"
              onClick={() => setShowPmsExportPanel((v) => !v)}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-blue-800"
            >
              <DownloadIcon className="h-3.5 w-3.5 shrink-0" />
              <span>{UI_CONFIG.pmsExport.primaryBtn}</span>
            </button>

            {/* Secondary Neutral 1 */}
            <button
              type="button"
              disabled={gmails.length === 0}
              onClick={() => void handleCopyAll()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
            >
              <CopyIcon className="h-3.5 w-3.5 shrink-0" />
              <span>{UI_CONFIG.gmails.copyShortBtn}</span>
            </button>

            {/* Secondary Neutral 2 — Tools Drawer (Import / Merge & Batch History) */}
            <button
              type="button"
              onClick={handleToggleToolsDrawer}
              className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                showToolsDrawer
                  ? 'border-[#0F172A] bg-[#0F172A] text-white'
                  : 'border-[#E2E8F0] bg-[#FFFFFF] text-slate-700 hover:bg-slate-50'
              }`}
            >
              <span>{UI_CONFIG.gmails.toolsToggleBtn}</span>
            </button>

            {unverifiedGmailsCount > 0 && (
              <button
                type="button"
                onClick={() => onSelectTab('verify')}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-800 transition hover:bg-blue-100"
              >
                <span>
                  {UI_CONFIG.gmails.goToVerifyTabBtn} (
                  {unverifiedGmailsCount.toLocaleString('vi-VN')})
                </span>
              </button>
            )}
          </div>
        </div>

        {/* QUICK PMS 7DAYS EXPORT PANEL (3 Clear Compressed < 750 KB Cards) */}
        {showPmsExportPanel && (
          <div className="mt-3 space-y-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 sm:p-4">
            <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
              <h3 className="text-xs font-semibold text-[#0F172A] sm:text-sm">
                {UI_CONFIG.pmsExport.panelTitle}
              </h3>
              <div className="flex flex-wrap items-center gap-2">
                {suppressedCount > 0 && (
                  <span className="rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
                    {UI_CONFIG.pmsExport.suppressedBadgePrefix}{' '}
                    {suppressedCount.toLocaleString('vi-VN')} email
                  </span>
                )}
                <span className="text-[11px] text-[#64748B]">{UI_CONFIG.pmsExport.summaryLine}</span>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
              {/* Card A: Incremental New Emails Only */}
              <div className="flex flex-col justify-between rounded-xl border border-[#E2E8F0] bg-white p-3.5">
                <div>
                  <div className="text-xs font-semibold text-[#0F172A]">
                    {UI_CONFIG.pmsExport.optionNewOnlyTitle}
                  </div>
                  <p className="mt-1 text-[11px] text-[#64748B]">
                    {UI_CONFIG.pmsExport.optionNewOnlyDesc}
                  </p>
                  <div className="mt-2 text-[11px] text-slate-700">
                    Chưa xuất:{' '}
                    <strong className="text-[#0F172A]">
                      {pmsPreviewLoading
                        ? '...'
                        : (pmsPreview?.newSinceLastExportCount ?? totalRawForChunk).toLocaleString(
                            'vi-VN'
                          )}
                    </strong>
                    {pmsPreview?.lastExportedAt && (
                      <span className="ml-1 text-[#64748B]">
                        (Mốc: {new Date(pmsPreview.lastExportedAt).toLocaleString('vi-VN')})
                      </span>
                    )}
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={
                      pmsAllRawExporting ||
                      (pmsPreview !== null && (pmsPreview.newSinceLastExportCount ?? 0) === 0)
                    }
                    onClick={() =>
                      void handleDownloadPmsExcel(1, {
                        mode: 'ALL_RAW_NO_CHECK',
                        ignoreUiFilters: true,
                        chunkSize: 7000,
                        onlyNewSinceLastExport: true,
                        markExportedWatermark: true,
                      })
                    }
                    className="inline-flex min-h-[38px] flex-1 items-center justify-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                  >
                    <DownloadIcon className="h-3.5 w-3.5 shrink-0" />
                    <span>{UI_CONFIG.pmsExport.optionNewOnlyBtn}</span>
                  </button>
                  {pmsPreview?.lastExportedAt && (
                    <button
                      type="button"
                      disabled={pmsResettingWatermark}
                      onClick={() => void handleResetPmsWatermark()}
                      className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] font-medium text-[#64748B] hover:bg-slate-50"
                    >
                      {UI_CONFIG.pmsExport.resetWatermarkBtn}
                    </button>
                  )}
                </div>
              </div>

              {/* Card B: All Emails (No Check, Auto-Chunked <= 7,000 rows < 750 KB) */}
              <div className="flex flex-col justify-between rounded-xl border border-[#E2E8F0] bg-white p-3.5">
                <div>
                  <div className="text-xs font-semibold text-[#0F172A]">
                    {UI_CONFIG.pmsExport.optionAllSafeTitle}
                  </div>
                  <p className="mt-1 text-[11px] text-[#64748B]">
                    {UI_CONFIG.pmsExport.optionAllSafeDesc}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {Array.from({ length: safeAllChunks }, (_, idx) => {
                      const chunkNum = idx + 1;
                      const startRow = idx * 7000 + 1;
                      const endRow = Math.min(totalRawForChunk, chunkNum * 7000);
                      return (
                        <button
                          key={chunkNum}
                          type="button"
                          disabled={pmsAllRawExporting || totalRawForChunk === 0}
                          onClick={() =>
                            void handleDownloadPmsExcel(chunkNum, {
                              mode: 'ALL_RAW_NO_CHECK',
                              ignoreUiFilters: true,
                              chunkSize: 7000,
                            })
                          }
                          className="rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-1 text-[11px] font-medium text-[#0F172A] hover:bg-slate-100 disabled:opacity-50"
                        >
                          Lô {chunkNum} ({startRow.toLocaleString('vi-VN')}-
                          {endRow.toLocaleString('vi-VN')})
                        </button>
                      );
                    })}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={pmsAllRawExporting || totalRawForChunk === 0}
                  onClick={() => void handleDownloadAllPmsChunksSequentially(safeAllChunks)}
                  className="mt-3 inline-flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-semibold text-[#0F172A] hover:bg-slate-50 disabled:opacity-50"
                >
                  <DownloadIcon className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    {pmsAllRawExporting
                      ? UI_CONFIG.pmsExport.allRawDownloadingBtn
                      : `${UI_CONFIG.pmsExport.downloadAllChunksBtn} (${safeAllChunks} file)`}
                  </span>
                </button>
              </div>

              {/* Card C: Filtered Safe Only */}
              <div className="flex flex-col justify-between rounded-xl border border-[#E2E8F0] bg-white p-3.5">
                <div>
                  <div className="text-xs font-semibold text-[#0F172A]">
                    {UI_CONFIG.pmsExport.optionCleanOnlyTitle}
                  </div>
                  <p className="mt-1 text-[11px] text-[#64748B]">
                    {UI_CONFIG.pmsExport.optionCleanOnlyDesc}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={pmsExporting}
                  onClick={() =>
                    void handleDownloadPmsExcel(1, {
                      mode: 'FILTERED_SAFE',
                      ignoreUiFilters: false,
                      chunkSize: 7000,
                    })
                  }
                  className="mt-3 inline-flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-semibold text-[#0F172A] hover:bg-slate-50 disabled:opacity-50"
                >
                  <DownloadIcon className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    {pmsExporting
                      ? UI_CONFIG.pmsExport.downloadingBtn
                      : UI_CONFIG.pmsExport.optionCleanOnlyBtn}
                  </span>
                </button>
              </div>
            </div>

            {/* Custom PMS Options (Collapsed by default) */}
            <details className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-2">
              <summary className="cursor-pointer text-xs font-medium text-[#64748B] hover:text-[#0F172A]">
                {UI_CONFIG.pmsExport.customOptionsSummary}
              </summary>
              <div className="mt-3 space-y-3 border-t border-[#E2E8F0] pt-3">
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[#64748B]">
                      {UI_CONFIG.pmsExport.exportModeLabel}
                    </label>
                    <select
                      value={pmsMode}
                      onChange={(e) => setPmsMode(e.target.value as PmsExportMode)}
                      className="min-h-[38px] w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1 text-base text-[#0F172A] sm:text-xs"
                    >
                      {UI_CONFIG.pmsExport.exportModeOptions.map((opt) => (
                        <option key={opt.code} value={opt.code}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[#64748B]">
                      {UI_CONFIG.pmsExport.nameModeLabel}
                    </label>
                    <select
                      value={pmsNameMode}
                      onChange={(e) => setPmsNameMode(e.target.value as PmsRecipientNameMode)}
                      className="min-h-[38px] w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1 text-base text-[#0F172A] sm:text-xs"
                    >
                      {UI_CONFIG.pmsExport.nameModeOptions.map((opt) => (
                        <option key={opt.code} value={opt.code}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[#64748B]">
                      {UI_CONFIG.pmsExport.safetyTierLabel}
                    </label>
                    <select
                      value={pmsSafetyTier}
                      disabled={pmsMode === 'ALL_RAW_NO_CHECK'}
                      onChange={(e) => setPmsSafetyTier(e.target.value as PmsSafetyTier)}
                      className="min-h-[38px] w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1 text-base text-[#0F172A] disabled:opacity-50 sm:text-xs"
                    >
                      {UI_CONFIG.pmsExport.safetyTierOptions.map((opt) => (
                        <option key={opt.code} value={opt.code}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[#64748B]">
                      {UI_CONFIG.pmsExport.chunkSizeLabel}
                    </label>
                    <select
                      value={pmsChunkSize}
                      onChange={(e) => {
                        setPmsChunkSize(Number(e.target.value));
                        setPmsChunkPage(1);
                      }}
                      className="min-h-[38px] w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1 text-base text-[#0F172A] sm:text-xs"
                    >
                      {UI_CONFIG.pmsExport.chunkSizeOptions.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-3">
                    {pmsMode === 'ALL_RAW_NO_CHECK' && (
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-[#0F172A]">
                        <input
                          type="checkbox"
                          checked={pmsIgnoreUiFilters}
                          onChange={(e) => setPmsIgnoreUiFilters(e.target.checked)}
                          className="h-4 w-4 rounded border-slate-300"
                        />
                        <span>
                          {pmsIgnoreUiFilters
                            ? UI_CONFIG.pmsExport.scopeAllDbLabel
                            : UI_CONFIG.pmsExport.scopeCurrentFilterLabel}
                        </span>
                      </label>
                    )}
                    {selectedEmailIds.length > 0 && (
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-[#0F172A]">
                        <input
                          type="checkbox"
                          checked={pmsOnlySelected}
                          onChange={(e) => setPmsOnlySelected(e.target.checked)}
                          className="h-4 w-4 rounded border-slate-300"
                        />
                        <span>
                          {UI_CONFIG.pmsExport.onlySelectedLabel} ({selectedEmailIds.length})
                        </span>
                      </label>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {pmsChunkSize > 0 && (pmsPreview?.totalChunks ?? 1) > 1 && (
                      <select
                        value={pmsChunkPage}
                        onChange={(e) => setPmsChunkPage(Number(e.target.value))}
                        className="min-h-[36px] rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2 text-xs text-[#0F172A]"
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
                    )}
                    <button
                      type="button"
                      disabled={pmsExporting}
                      onClick={() => void handleDownloadPmsExcel()}
                      className="min-h-[36px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-1 text-xs font-semibold text-[#0F172A] hover:bg-slate-50 disabled:opacity-50"
                    >
                      {pmsExporting
                        ? UI_CONFIG.pmsExport.downloadingBtn
                        : UI_CONFIG.pmsExport.downloadBtn}
                    </button>
                  </div>
                </div>
              </div>
            </details>
          </div>
        )}

        {/* COLLAPSIBLE IMPORT / MERGE & BATCH HISTORY DRAWER */}
        {showToolsDrawer && (
          <div className="mt-3 space-y-4 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 sm:p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={backfilling}
                    onClick={() => void handleBackfillWorkEmails()}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    <RefreshIcon className={`h-3.5 w-3.5 ${backfilling ? 'animate-spin' : ''}`} />
                    <span>
                      {backfilling ? UI_CONFIG.gmails.backfillingBtn : UI_CONFIG.gmails.backfillBtn}
                    </span>
                  </button>
                  <a
                    href={exportCsvHref}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <DownloadIcon className="h-3.5 w-3.5" />
                    <span>{UI_CONFIG.gmails.exportCsvBtn}</span>
                  </a>
                  <a
                    href={exportXlsxHref}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <DownloadIcon className="h-3.5 w-3.5" />
                    <span>{UI_CONFIG.gmails.exportXlsxBtn}</span>
                  </a>
                </div>

                {/* Multi-Machine Excel/CSV Smart Merge */}
                <div className="space-y-3 rounded-lg border border-[#E2E8F0] bg-white p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-[#0F172A]">
                      {UI_CONFIG.importMerge.panelTitle}
                    </h3>
                    {selectedFiles.length > 0 && (
                      <button
                        type="button"
                        onClick={handleResetImportPanel}
                        className="text-xs font-medium text-[#64748B] hover:text-[#0F172A]"
                      >
                        {UI_CONFIG.importMerge.clearFilesBtn}
                      </button>
                    )}
                  </div>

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
                    className={`cursor-pointer rounded-lg border border-dashed p-4 text-center transition ${
                      isDragging
                        ? 'border-blue-700 bg-blue-50'
                        : 'border-slate-300 bg-[#F8FAFC] hover:border-blue-700'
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
                    <div className="text-xs font-medium text-[#0F172A]">
                      {UI_CONFIG.importMerge.dropzoneTitle}
                    </div>
                    <p className="mt-0.5 text-[11px] text-[#64748B]">
                      {UI_CONFIG.importMerge.dropzoneHint}
                    </p>
                    {selectedFiles.length > 0 && (
                      <div className="mt-2 flex flex-wrap justify-center gap-1.5">
                        {selectedFiles.map((f, idx) => (
                          <span
                            key={`${f.name}-${idx}`}
                            className="rounded border border-[#E2E8F0] bg-white px-2 py-0.5 text-[11px] text-[#0F172A]"
                          >
                            {f.name} ({Math.max(1, Math.round(f.size / 1024))} KB)
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <input
                      type="text"
                      value={sourceMachineName}
                      onChange={(e) => setSourceMachineName(e.target.value)}
                      placeholder={UI_CONFIG.importMerge.sourceMachinePlaceholder}
                      className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-base text-[#0F172A] sm:text-xs"
                    />
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-[#0F172A]">
                      <input
                        type="checkbox"
                        checked={markWebsitesCrawled}
                        onChange={(e) => setMarkWebsitesCrawled(e.target.checked)}
                        className="h-4 w-4 shrink-0 rounded border-slate-300"
                      />
                      <span>{UI_CONFIG.importMerge.markWebsitesLabel}</span>
                    </label>
                  </div>

                  <button
                    type="button"
                    disabled={selectedFiles.length === 0 || previewingImport || committingImport}
                    onClick={() => void handlePreviewImport()}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    <EyeIcon className="h-3.5 w-3.5" />
                    <span>
                      {previewingImport
                        ? UI_CONFIG.importMerge.previewingBtn
                        : UI_CONFIG.importMerge.previewBtn}
                    </span>
                  </button>

                  {previewReport && (
                    <div className="space-y-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3 text-xs">
                      <div>
                        Đọc {previewReport.totalRowsRead.toLocaleString('vi-VN')} dòng | Mới:{' '}
                        <strong>+{previewReport.newTotal.toLocaleString('vi-VN')}</strong> | Nâng cấp:{' '}
                        <strong>{previewReport.duplicateUpgradeCount.toLocaleString('vi-VN')}</strong>{' '}
                        | Trùng giữ nguyên: {previewReport.duplicateSkipCount.toLocaleString('vi-VN')}{' '}
                        | Chặn lệch: <strong>{previewReport.blockedMismatchCount}</strong>
                      </div>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={committingImport}
                          onClick={() => void handleCommitImport()}
                          className="min-h-[36px] rounded-lg bg-[#0F172A] px-3 py-1 text-xs font-semibold text-white disabled:opacity-50"
                        >
                          {committingImport
                            ? UI_CONFIG.importMerge.committingBtn
                            : UI_CONFIG.importMerge.commitBtn}
                        </button>
                        <button
                          type="button"
                          onClick={() => setPreviewReport(null)}
                          className="min-h-[36px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-1 text-xs text-slate-700"
                        >
                          {UI_CONFIG.importMerge.cancelBtn}
                        </button>
                      </div>
                    </div>
                  )}

                  {commitResult && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
                      <span>
                        Đã gộp +{commitResult.createdCount} mới, nâng cấp {commitResult.upgradedCount},
                        chặn {commitResult.blockedMismatchCount} sai lệch.
                      </span>
                      {commitResult.newUnverifiedCount > 0 && (
                        <button
                          type="button"
                          onClick={() => onSelectTab('verify')}
                          className="rounded-lg border border-emerald-300 bg-white px-2.5 py-1 text-[11px] font-medium text-emerald-800 hover:bg-emerald-100/50"
                        >
                          {UI_CONFIG.gmails.goToVerifyTabBtn} ({commitResult.newUnverifiedCount})
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Maileroo / SES Suppressed & Hard Bounce Exclusion */}
                <div className="space-y-2.5 rounded-lg border border-[#E2E8F0] bg-white p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-xs font-semibold text-[#0F172A]">
                        {UI_CONFIG.pmsExport.suppressedTitle}
                      </h3>
                      <p className="mt-0.5 text-[11px] text-[#64748B]">
                        {UI_CONFIG.pmsExport.suppressedDesc}
                      </p>
                    </div>
                    <span className="rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1 text-[11px] font-semibold text-[#0F172A]">
                      {UI_CONFIG.pmsExport.suppressedBadgePrefix}{' '}
                      {suppressedCount.toLocaleString('vi-VN')}
                    </span>
                  </div>
                  <textarea
                    rows={2}
                    value={suppressedInputText}
                    disabled={suppressedBusy}
                    onChange={(e) => setSuppressedInputText(e.target.value)}
                    placeholder={UI_CONFIG.pmsExport.suppressedPastePlaceholder}
                    className="w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 font-mono text-base text-[#0F172A] sm:text-xs"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={suppressedBusy || !suppressedInputText.trim()}
                      onClick={() => void handleAddSuppressedText()}
                      className="min-h-[36px] rounded-lg bg-[#0F172A] px-3 py-1 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                    >
                      {UI_CONFIG.pmsExport.suppressedSaveTextBtn}
                    </button>
                    <input
                      ref={suppressedFileRef}
                      type="file"
                      accept=".csv,.xlsx,.xls,.txt,.tsv"
                      multiple
                      onChange={(e) => void handleUploadSuppressedFiles(e.target.files)}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={suppressedBusy}
                      onClick={() => suppressedFileRef.current?.click()}
                      className="min-h-[36px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                      {UI_CONFIG.pmsExport.suppressedUploadBtn}
                    </button>
                    {suppressedCount > 0 && (
                      <button
                        type="button"
                        disabled={suppressedBusy}
                        onClick={() => void handleClearSuppressed()}
                        className="min-h-[36px] rounded-lg border border-rose-200 bg-rose-50 px-3 py-1 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                      >
                        {UI_CONFIG.pmsExport.suppressedClearBtn}
                      </button>
                    )}
                  </div>
                </div>

                {/* Batch History & Safe Rollback */}
                <div className="rounded-lg border border-[#E2E8F0] bg-white p-3.5">
                  <h3 className="text-xs font-semibold text-[#0F172A]">
                    {UI_CONFIG.gmails.batchesTitle}
                  </h3>
                  {rollbackPreview && (
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-900">
                      <span>
                        Xóa <strong>{rollbackPreview.sitesToDelete}</strong> DN &amp;{' '}
                        <strong>{rollbackPreview.gmailsToDelete}</strong> Email của đợt{' '}
                        {rollbackPreview.regionLabel} x {rollbackPreview.categoryLabel}?
                      </span>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          disabled={rollingBack}
                          onClick={() => void handleConfirmRollback()}
                          className="rounded-md bg-rose-700 px-2.5 py-1 text-[11px] font-semibold text-white"
                        >
                          {UI_CONFIG.gmails.confirmRollbackBtn}
                        </button>
                        <button
                          type="button"
                          onClick={() => setRollbackPreview(null)}
                          className="rounded-md border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] text-slate-700"
                        >
                          {UI_CONFIG.gmails.cancelRollbackBtn}
                        </button>
                      </div>
                    </div>
                  )}
                  <div className="touch-scroll-x mt-2 max-h-60 overflow-auto">
                    {batches.length === 0 ? (
                      <p className="text-xs text-[#64748B]">{UI_CONFIG.gmails.batchesEmpty}</p>
                    ) : (
                      <table className="w-full min-w-[640px] border-collapse text-left text-xs">
                        <thead>
                          <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[#64748B]">
                            <th className="px-2.5 py-1.5 font-semibold">
                              {UI_CONFIG.gmails.batchCols.id}
                            </th>
                            <th className="px-2.5 py-1.5 font-semibold">
                              {UI_CONFIG.gmails.batchCols.scope}
                            </th>
                            <th className="px-2.5 py-1.5 font-semibold">
                              {UI_CONFIG.gmails.batchCols.counts}
                            </th>
                            <th className="px-2.5 py-1.5 font-semibold">
                              {UI_CONFIG.gmails.batchCols.status}
                            </th>
                            <th className="px-2.5 py-1.5 font-semibold">
                              {UI_CONFIG.gmails.batchCols.action}
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#E2E8F0]">
                          {batches.map((b) => (
                            <tr key={b.id}>
                              <td className="px-2.5 py-1.5 font-mono text-[11px] text-[#64748B]">
                                {b.id.slice(0, 8)}
                              </td>
                              <td className="px-2.5 py-1.5 text-[#0F172A]">
                                {b.regionLabel} x {b.categoryLabel}
                              </td>
                              <td className="px-2.5 py-1.5 text-[#64748B]">
                                {b.companiesFound} / {b.websitesFound} / {b.gmailsFound}
                              </td>
                              <td className="px-2.5 py-1.5 text-[#64748B]">
                                {UI_CONFIG.statusLabels.batchStatus[b.status] || b.status}
                              </td>
                              <td className="px-2.5 py-1.5">
                                {b.status !== 'ROLLED_BACK' && (
                                  <button
                                    type="button"
                                    onClick={() => void handleDryRunRollback(b.id)}
                                    className="text-[11px] font-medium text-rose-700 hover:underline"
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
                </div>
          </div>
        )}

        {/* Compact 1-Row Filter Bar */}
        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onChangeSearch(e.target.value)}
            placeholder={UI_CONFIG.gmails.searchPlaceholder}
            className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-base text-[#0F172A] sm:text-sm"
          />

          <select
            value={emailTypeFilter}
            onChange={(e) => onChangeEmailType(e.target.value as 'ALL' | EmailProviderType)}
            className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-base text-[#0F172A] sm:text-sm"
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
            className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-base text-[#0F172A] sm:text-sm"
          >
            {UI_CONFIG.gmails.statusOptions.map((opt) => (
              <option key={opt.code} value={opt.code}>
                {opt.label}
              </option>
            ))}
          </select>

          <select
            value={originFilter}
            onChange={(e) => onChangeOrigin(e.target.value as EmailOriginFilter)}
            className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-base text-[#0F172A] sm:text-sm"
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
            className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-base text-[#0F172A] sm:text-sm"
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
        </div>

        {/* High-Density Compact Email Table (60% Shorter Row Height) */}
        <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            disabled={gmails.length === 0}
            onClick={handleToggleSelectAllVisible}
            className="text-[11px] font-medium text-[#64748B] hover:text-[#0F172A] disabled:opacity-50"
          >
            {UI_CONFIG.pmsExport.selectAllVisibleBtn} ({gmails.length})
          </button>
          {selectedEmailIds.length > 0 && (
            <>
              <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[11px] font-medium text-blue-700">
                {UI_CONFIG.pmsExport.selectedBadgePrefix} {selectedEmailIds.length}
              </span>
              <button
                type="button"
                onClick={() => {
                  setSelectedEmailIds([]);
                  setPmsOnlySelected(false);
                }}
                className="text-[11px] font-medium text-[#64748B] hover:text-[#0F172A]"
              >
                {UI_CONFIG.pmsExport.clearSelectedBtn}
              </button>
            </>
          )}
        </div>

        <div className="touch-scroll-x mt-2 overflow-x-auto">
          {gmails.length === 0 ? (
            <p className="rounded-lg border border-dashed border-[#E2E8F0] p-6 text-center text-sm text-[#64748B]">
              {UI_CONFIG.gmails.empty}
            </p>
          ) : (
            <table className="w-full min-w-[820px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[#64748B]">
                  <th className="w-9 px-2 py-2">
                    <input
                      type="checkbox"
                      aria-label={UI_CONFIG.pmsExport.selectColLabel}
                      checked={
                        gmails.length > 0 &&
                        gmails.every((g) => selectedEmailIds.includes(g.id))
                      }
                      onChange={handleToggleSelectAllVisible}
                      className="h-4 w-4 rounded border-slate-300"
                    />
                  </th>
                  <th className="px-3 py-2 font-semibold">{UI_CONFIG.gmails.cols.gmail}</th>
                  <th className="px-3 py-2 font-semibold">{UI_CONFIG.gmails.cols.verify}</th>
                  <th className="px-3 py-2 font-semibold">{UI_CONFIG.gmails.cols.company}</th>
                  <th className="px-3 py-2 font-semibold">{UI_CONFIG.gmails.cols.contact}</th>
                  <th className="px-3 py-2 font-semibold">{UI_CONFIG.gmails.cols.source}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
                {gmails.map((g) => {
                  const isMxActive =
                    g.verifyStatus === 'CATCH_ALL' || g.verifyStatus === 'SYNTAX_MX_OK';
                  const verifyClass =
                    g.verifyStatus === 'LIVE'
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                      : isMxActive
                        ? 'border-blue-200 bg-blue-50 text-blue-700'
                        : g.verifyStatus === 'DEAD'
                          ? 'border-rose-200 bg-rose-50 text-rose-700'
                          : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#64748B]';
                  const statusLabel =
                    UI_CONFIG.gmails.compactVerifyStatus[g.verifyStatus] ||
                    UI_CONFIG.gmails.compactVerifyStatus.UNVERIFIED;
                  const statusTooltip = isMxActive
                    ? g.verifyNote
                      ? `${UI_CONFIG.gmails.mxActiveTooltip} - ${g.verifyNote}`
                      : UI_CONFIG.gmails.mxActiveTooltip
                    : g.verifyNote || statusLabel;

                  const safeSource = getSafeDisplayWebsite(g.foundOnUrl);

                  return (
                    <tr key={g.id} className="align-middle hover:bg-slate-50/70">
                      <td className="px-2 py-2">
                        <input
                          type="checkbox"
                          checked={selectedEmailIds.includes(g.id)}
                          onChange={() => toggleEmailSelection(g.id)}
                          className="h-4 w-4 rounded border-slate-300"
                        />
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                              g.emailType === 'CORPORATE'
                                ? 'border-blue-200 bg-blue-50 text-blue-700'
                                : g.emailType === 'GMAIL'
                                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                  : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#64748B]'
                            }`}
                          >
                            {g.emailType === 'CORPORATE'
                              ? 'Cty'
                              : g.emailType === 'GMAIL'
                                ? 'Gmail'
                                : 'Khác'}
                          </span>
                          <span className="font-medium text-[#0F172A]">{g.email}</span>
                          <button
                            type="button"
                            onClick={() => void handleCopyOne(g.id, g.email)}
                            className="shrink-0 text-[10px] font-medium text-[#64748B] hover:text-blue-700"
                          >
                            {copiedId === g.id ? 'Đã copy' : 'Copy'}
                          </button>
                        </div>
                      </td>
                      <td className="px-3 py-2">
                        <span
                          title={statusTooltip}
                          className={`inline-block whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] font-medium ${verifyClass}`}
                        >
                          {statusLabel}
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        {editingRowId === g.id ? (
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              value={editingCompanyName}
                              onChange={(e) => setEditingCompanyName(e.target.value)}
                              className="min-h-[32px] w-full rounded border border-blue-700 bg-white px-2 py-0.5 text-base text-[#0F172A] sm:text-xs"
                            />
                            <button
                              type="button"
                              disabled={busyRowId === g.id}
                              onClick={() => void handleSaveRowCompany(g.id)}
                              className="shrink-0 text-[11px] font-semibold text-blue-700"
                            >
                              {UI_CONFIG.dataAudit.rowSaveBtn}
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingRowId(null)}
                              className="shrink-0 text-[11px] text-[#64748B]"
                            >
                              {UI_CONFIG.dataAudit.rowCancelBtn}
                            </button>
                          </div>
                        ) : (
                          <div className="flex flex-col gap-0.5">
                            <div className="max-w-[240px] truncate font-medium text-[#0F172A]" title={g.companyName}>
                              {g.companyName}
                            </div>
                            <div className="flex items-center gap-2 text-[11px] text-[#64748B]">
                              <span className="truncate max-w-[140px]">
                                {g.regionName} | {g.categoryName}
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingRowId(g.id);
                                  setEditingCompanyName(g.companyName);
                                }}
                                className="shrink-0 text-[11px] text-[#64748B] hover:text-blue-700"
                              >
                                Sửa tên
                              </button>
                              <button
                                type="button"
                                disabled={busyRowId === g.id}
                                onClick={() => void handleDeleteSingleRow(g.id)}
                                className="shrink-0 text-[11px] text-[#64748B] hover:text-rose-700 disabled:opacity-50"
                              >
                                Xóa
                              </button>
                            </div>
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 text-[#64748B] whitespace-nowrap">
                        {g.phone || '-'}
                      </td>
                      <td className="px-3 py-2">
                        {safeSource ? (
                          <a
                            href={safeSource.href}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex max-w-[160px] items-center gap-1 truncate text-[#64748B] hover:text-blue-700"
                          >
                            <span className="truncate">{safeSource.label}</span>
                            <ExternalLinkIcon />
                          </a>
                        ) : (
                          <span className="text-[#64748B]">-</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  );
}
