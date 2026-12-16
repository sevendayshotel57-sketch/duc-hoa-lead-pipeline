'use client';

import React, { useRef, useState } from 'react';
import { APP_FEATURES, UI_CONFIG } from '@/config/ui-config';
import type {
  BusinessGmailData,
  EmailOriginFilter,
  EmailProviderType,
  EmailStatusFilterMode,
  ImportCommitResult,
  ImportPreviewReport,
  ScrapeBatchData,
} from '@/types/tv247';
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
}

export function LiveGmailsExportTab({
  gmails,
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

  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <h2 className="text-base font-semibold text-[#0F172A]">
            {UI_CONFIG.gmails.title} ({gmails.length})
          </h2>

          <div className="flex flex-wrap items-center gap-2">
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
          </div>
        </div>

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
                    Giữ nguyên trùng: {commitResult.skippedCount} | Đánh dấu Website đã quét:{' '}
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

        {/* Filters (Email Type first) */}
        <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-6">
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
        <div className="touch-scroll-x mt-4 overflow-x-auto">
          {gmails.length === 0 ? (
            <p className="rounded-lg border border-dashed border-[#E2E8F0] p-6 text-center text-sm text-slate-500">
              {UI_CONFIG.gmails.empty}
            </p>
          ) : (
            <table className="w-full min-w-[860px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-slate-600">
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
                        {g.verifyNote && (
                          <div className="mt-1 max-w-[220px] text-[11px] text-slate-500">
                            {g.verifyNote}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-3">
                        <div className="font-semibold text-[#0F172A]">{g.companyName}</div>
                        <div className="mt-0.5 text-[11px] text-slate-600">
                          {g.regionName} | {g.categoryName}
                        </div>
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
