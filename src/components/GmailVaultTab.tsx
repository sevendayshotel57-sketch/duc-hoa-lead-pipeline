'use client';

import React, { useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  FilePlus2,
  ShieldCheck,
} from 'lucide-react';
import { ALL_ZONES, INDUSTRIAL_CLUSTERS, getZoneByCode } from '@/config/duc-hoa-zones';
import { UI_CONFIG } from '@/config/ui-config';
import type { GmailContactRow } from '@/types/dashboard';

type StatusFilterMode = 'live_only' | 'syntax_mx' | 'all_valid' | 'invalid';

interface GmailVaultTabProps {
  gmailContacts: GmailContactRow[];
  unverifiedCount: number;
  onActionComplete: () => Promise<void>;
  onNotify: (type: 'success' | 'error', message: string) => void;
}

export function GmailVaultTab({
  gmailContacts,
  unverifiedCount,
  onActionComplete,
  onNotify,
}: GmailVaultTabProps) {
  const [statusMode, setStatusMode] = useState<StatusFilterMode>('all_valid');
  const [clusterFilter, setClusterFilter] = useState('');
  const [zoneFilter, setZoneFilter] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [search, setSearch] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [verifying, setVerifying] = useState(false);
  const [verifyProgressText, setVerifyProgressText] = useState('');

  const [showBulkImport, setShowBulkImport] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [bulkZone, setBulkZone] = useState('KCN_TAN_DUC');
  const [bulkCompany, setBulkCompany] = useState('');
  const [importingBulk, setImportingBulk] = useState(false);

  const availableZones = useMemo(() => {
    if (!clusterFilter) return ALL_ZONES;
    return ALL_ZONES.filter((z) => z.clusterCode === clusterFilter);
  }, [clusterFilter]);

  const filteredContacts = useMemo(() => {
    const q = search.trim().toLowerCase();
    const clusterZoneSet = clusterFilter
      ? new Set(
          ALL_ZONES.filter((z) => z.clusterCode === clusterFilter).map((z) => z.code)
        )
      : null;

    return gmailContacts.filter((c) => {
      if (statusMode === 'live_only' && !c.isLive) return false;
      if (
        statusMode === 'syntax_mx' &&
        c.verifyStatus !== 'VALID' &&
        c.verifyStatus !== 'SYNTAX_MX_OK'
      ) {
        return false;
      }
      if (statusMode === 'all_valid' && c.verifyStatus === 'INVALID') return false;
      if (statusMode === 'invalid' && c.verifyStatus !== 'INVALID') return false;

      if (zoneFilter && c.zoneCode !== zoneFilter) return false;
      if (!zoneFilter && clusterZoneSet && !clusterZoneSet.has(c.zoneCode)) return false;

      const dept =
        c.categoryTag || c.department || c.roleOrDepartment || 'Kinh doanh / Dịch vụ';
      if (departmentFilter && dept !== departmentFilter) return false;
      if (sourceFilter && c.sourceEngine !== sourceFilter) return false;

      if (q) {
        const hay = [
          c.email,
          c.companyName || '',
          c.company?.rawName || '',
          c.addressSnippet || '',
          c.contactPerson || '',
          dept,
          c.phone || '',
          c.workEmailBackup || '',
          c.evidenceSnippet || '',
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    gmailContacts,
    statusMode,
    clusterFilter,
    zoneFilter,
    departmentFilter,
    sourceFilter,
    search,
  ]);

  const handleCopySingle = async (id: string, email: string) => {
    try {
      await navigator.clipboard.writeText(email);
      setCopiedId(id);
      onNotify('success', UI_CONFIG.messages.copiedSingle);
      setTimeout(() => setCopiedId(null), 1500);
    } catch {
      onNotify('error', UI_CONFIG.errors.genericError);
    }
  };

  const handleCopyFiltered = async () => {
    const emails = Array.from(new Set(filteredContacts.map((c) => c.email).filter(Boolean)));
    if (emails.length === 0) {
      onNotify('error', UI_CONFIG.gmailVault.empty);
      return;
    }
    try {
      await navigator.clipboard.writeText(emails.join('\n'));
      onNotify('success', `${UI_CONFIG.messages.copiedEmails} (${emails.length})`);
    } catch {
      onNotify('error', UI_CONFIG.errors.genericError);
    }
  };

  const handleVerifyBatches = async (reverifyAll: boolean) => {
    setVerifying(true);
    setVerifyProgressText(UI_CONFIG.gmailVault.verifyingBatchBtn);
    try {
      let loops = 0;
      const maxLoops = reverifyAll ? 1 : 20;
      while (loops < maxLoops) {
        loops += 1;
        const res = await fetch('/api/pipeline/stage4-verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            zoneCodes: zoneFilter ? [zoneFilter] : undefined,
            reverifyAll,
            limit: reverifyAll ? 150 : 25,
          }),
        });
        const data = (await res.json()) as {
          checkedCount?: number;
          remainingUnverified?: number;
          validCount?: number;
          error?: string;
        };
        if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
        setVerifyProgressText(
          `Đã kiểm tra ${data.checkedCount ?? 0} Gmail (${data.validCount ?? 0} SỐNG), còn ${data.remainingUnverified ?? 0} chưa kiểm tra`
        );
        await onActionComplete();
        if (reverifyAll || !data.checkedCount || !data.remainingUnverified || data.remainingUnverified <= 0) {
          break;
        }
      }
      onNotify('success', UI_CONFIG.messages.verifyBatchFinished);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setVerifying(false);
      setVerifyProgressText('');
    }
  };

  const handleBulkImport = async () => {
    if (!bulkText.trim()) {
      onNotify('error', UI_CONFIG.errors.emptyBulkText);
      return;
    }
    setImportingBulk(true);
    try {
      const res = await fetch('/api/gmails/import-bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rawText: bulkText,
          zoneCode: bulkZone,
          companyName: bulkCompany,
          verifyImmediately: true,
        }),
      });
      const data = (await res.json()) as {
        extractedTotal?: number;
        createdCount?: number;
        liveCount?: number;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      setBulkText('');
      setBulkCompany('');
      onNotify(
        'success',
        `${UI_CONFIG.messages.bulkImportSuccess} (+${data.createdCount ?? 0} mới, ${data.liveCount ?? 0} SỐNG)`
      );
      await onActionComplete();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setImportingBulk(false);
    }
  };

  const buildExportUrl = (format: 'csv' | 'xlsx') => {
    const qs = new URLSearchParams({ format, statusMode });
    if (clusterFilter) qs.set('clusterCode', clusterFilter);
    if (zoneFilter) qs.set('zoneCode', zoneFilter);
    if (departmentFilter) qs.set('department', departmentFilter);
    if (sourceFilter) qs.set('sourceEngine', sourceFilter);
    if (search.trim()) qs.set('search', search.trim());
    return `/api/export?${qs.toString()}`;
  };

  const statusButtons: Array<{ key: StatusFilterMode; label: string }> = [
    { key: 'live_only', label: UI_CONFIG.gmailVault.statusModes.live_only },
    { key: 'syntax_mx', label: UI_CONFIG.gmailVault.statusModes.syntax_mx },
    { key: 'all_valid', label: UI_CONFIG.gmailVault.statusModes.all_valid },
    { key: 'invalid', label: UI_CONFIG.gmailVault.statusModes.invalid },
  ];

  return (
    <div className="space-y-4">
      {/* Bulk Import Collapsible Card */}
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF]">
        <button
          type="button"
          onClick={() => setShowBulkImport((v) => !v)}
          className="flex min-h-[48px] w-full items-center justify-between px-4 py-3 text-left text-sm font-semibold text-[#0F172A] sm:px-5"
        >
          <span className="inline-flex items-center gap-2">
            <FilePlus2 className="h-4 w-4 text-[#1D4ED8]" />
            <span>{UI_CONFIG.gmailVault.bulkImportToggleBtn}</span>
          </span>
          {showBulkImport ? (
            <ChevronUp className="h-4 w-4 text-slate-600" />
          ) : (
            <ChevronDown className="h-4 w-4 text-slate-600" />
          )}
        </button>

        {showBulkImport && (
          <div className="space-y-3 border-t border-[#E2E8F0] p-4 sm:p-5">
            <textarea
              rows={4}
              value={bulkText}
              onChange={(e) => setBulkText(e.target.value)}
              placeholder={UI_CONFIG.gmailVault.bulkImportPlaceholder}
              className="w-full rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] p-3 text-base text-[#0F172A] focus:border-[#1D4ED8] focus:outline-none"
            />
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <select
                value={bulkZone}
                onChange={(e) => setBulkZone(e.target.value)}
                className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-base text-[#0F172A]"
              >
                {ALL_ZONES.map((z) => (
                  <option key={z.code} value={z.code}>
                    {z.name}
                  </option>
                ))}
              </select>

              <input
                type="text"
                value={bulkCompany}
                onChange={(e) => setBulkCompany(e.target.value)}
                placeholder={UI_CONFIG.gmailVault.bulkImportCompanyPlaceholder}
                className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-base text-[#0F172A]"
              />

              <button
                type="button"
                disabled={importingBulk}
                onClick={() => void handleBulkImport()}
                className="min-h-[44px] rounded-lg bg-[#1D4ED8] px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {importingBulk
                  ? UI_CONFIG.gmailVault.bulkImportingBtn
                  : UI_CONFIG.gmailVault.bulkImportSubmitBtn}
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Main Vault Card */}
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="text-base font-semibold text-[#0F172A]">
              {UI_CONFIG.gmailVault.title} ({filteredContacts.length})
            </h2>
            {verifyProgressText && (
              <p className="mt-0.5 text-xs font-medium text-[#1D4ED8]">{verifyProgressText}</p>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void handleVerifyBatches(false)}
              disabled={verifying}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-900 hover:bg-emerald-100 disabled:opacity-50"
            >
              <ShieldCheck className="h-4 w-4 shrink-0" />
              <span>
                {verifying
                  ? UI_CONFIG.gmailVault.verifyingBatchBtn
                  : `${UI_CONFIG.gmailVault.verifyBatchBtn} (${unverifiedCount})`}
              </span>
            </button>

            <button
              type="button"
              onClick={() => void handleVerifyBatches(true)}
              disabled={verifying}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-xs font-medium text-[#0F172A] hover:bg-slate-50 disabled:opacity-50"
            >
              <span>{UI_CONFIG.gmailVault.reverifyAllBtn}</span>
            </button>

            <button
              type="button"
              onClick={() => void handleCopyFiltered()}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-xs font-medium text-[#0F172A] hover:bg-slate-50"
            >
              <Copy className="h-4 w-4 shrink-0" />
              <span>{UI_CONFIG.gmailVault.copyFilteredBtn}</span>
            </button>

            <a
              href={buildExportUrl('xlsx')}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-[#0F172A] px-3 py-2 text-xs font-medium text-white hover:bg-slate-800"
            >
              <Download className="h-4 w-4 shrink-0" />
              <span>{UI_CONFIG.gmailVault.exportXlsxBtn}</span>
            </a>

            <a
              href={buildExportUrl('csv')}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-xs font-medium text-[#0F172A] hover:bg-slate-50"
            >
              <Download className="h-4 w-4 shrink-0" />
              <span>{UI_CONFIG.gmailVault.exportCsvBtn}</span>
            </a>
          </div>
        </div>

        {/* 1-Tap Status Filter Pills */}
        <div className="mt-4 flex flex-wrap gap-2">
          {statusButtons.map((btn) => {
            const active = statusMode === btn.key;
            return (
              <button
                key={btn.key}
                type="button"
                onClick={() => setStatusMode(btn.key)}
                className={`min-h-[40px] rounded-full border px-3.5 py-1.5 text-xs font-medium transition ${
                  active
                    ? 'border-[#1D4ED8] bg-[#1D4ED8] text-white'
                    : 'border-[#E2E8F0] bg-[#F8FAFC] text-slate-700 hover:bg-slate-100'
                }`}
              >
                {btn.label}
              </button>
            );
          })}
        </div>

        {/* Filters */}
        <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={UI_CONFIG.gmailVault.searchPlaceholder}
            className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-base text-[#0F172A] focus:border-[#1D4ED8] focus:outline-none"
          />

          <select
            value={clusterFilter}
            onChange={(e) => {
              setClusterFilter(e.target.value);
              setZoneFilter('');
            }}
            className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-base text-[#0F172A]"
          >
            <option value="">
              {UI_CONFIG.gmailVault.filterCluster}: {UI_CONFIG.gmailVault.allOption}
            </option>
            {INDUSTRIAL_CLUSTERS.map((cl) => (
              <option key={cl.code} value={cl.code}>
                {cl.shortName}
              </option>
            ))}
          </select>

          <select
            value={zoneFilter}
            onChange={(e) => setZoneFilter(e.target.value)}
            className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-base text-[#0F172A]"
          >
            <option value="">
              {UI_CONFIG.gmailVault.filterZone}: {UI_CONFIG.gmailVault.allOption}
            </option>
            {availableZones.map((z) => (
              <option key={z.code} value={z.code}>
                {z.name}
              </option>
            ))}
          </select>

          <select
            value={departmentFilter}
            onChange={(e) => setDepartmentFilter(e.target.value)}
            className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-base text-[#0F172A]"
          >
            <option value="">
              {UI_CONFIG.gmailVault.filterDepartment}: {UI_CONFIG.gmailVault.allOption}
            </option>
            {UI_CONFIG.gmailVault.departments.map((dept) => (
              <option key={dept} value={dept}>
                {dept}
              </option>
            ))}
          </select>

          <select
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value)}
            className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-base text-[#0F172A]"
          >
            <option value="">
              {UI_CONFIG.gmailVault.filterSource}: {UI_CONFIG.gmailVault.allOption}
            </option>
            {Object.entries(UI_CONFIG.statusLabels.sourceEngine).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </div>

        {/* Table */}
        <div className="touch-scroll-x mt-4 overflow-x-auto rounded-lg border border-[#E2E8F0]">
          <table className="min-w-full divide-y divide-[#E2E8F0] text-left text-sm">
            <thead className="bg-[#F8FAFC] text-xs font-semibold text-slate-600">
              <tr>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.gmailVault.cols.gmail}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.gmailVault.cols.verifyStatus}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.gmailVault.cols.company}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.gmailVault.cols.department}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.gmailVault.cols.backup}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.gmailVault.cols.evidence}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0] bg-[#FFFFFF]">
              {filteredContacts.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-3 py-6 text-center text-slate-500">
                    {UI_CONFIG.gmailVault.empty}
                  </td>
                </tr>
              ) : (
                filteredContacts.map((item) => {
                  const zoneName = getZoneByCode(item.zoneCode)?.name || item.zoneCode;
                  const dept =
                    item.categoryTag ||
                    item.department ||
                    item.roleOrDepartment ||
                    'Kinh doanh / Dịch vụ';
                  const isLinkedinSource = Boolean(
                    item.sourceUrl && /linkedin\.com/i.test(item.sourceUrl)
                  );
                  const canOpenSourceUrl = Boolean(item.sourceUrl && !isLinkedinSource);

                  const statusBadgeClass =
                    item.verifyStatus === 'VALID'
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                      : item.verifyStatus === 'SYNTAX_MX_OK'
                        ? 'bg-blue-50 text-[#1D4ED8] border-blue-200'
                        : item.verifyStatus === 'RISKY_TEMP'
                          ? 'bg-amber-50 text-amber-800 border-amber-200'
                          : item.verifyStatus === 'INVALID'
                            ? 'bg-rose-50 text-rose-800 border-rose-200'
                            : 'bg-slate-100 text-slate-700 border-slate-200';

                  return (
                    <tr key={item.id} className="hover:bg-slate-50 align-top">
                      <td className="whitespace-nowrap px-3 py-3">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-[#1D4ED8]">{item.email}</span>
                          <button
                            type="button"
                            onClick={() => void handleCopySingle(item.id, item.email)}
                            className="inline-flex min-h-[34px] items-center gap-1 rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                          >
                            {copiedId === item.id ? (
                              <>
                                <Check className="h-3.5 w-3.5 text-emerald-600" />
                                <span>{UI_CONFIG.gmailVault.copiedBtn}</span>
                              </>
                            ) : (
                              <>
                                <Copy className="h-3.5 w-3.5" />
                                <span>{UI_CONFIG.gmailVault.copyBtn}</span>
                              </>
                            )}
                          </button>
                        </div>
                      </td>

                      <td className="px-3 py-3">
                        <span
                          className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-medium ${statusBadgeClass}`}
                        >
                          {UI_CONFIG.statusLabels.verifyStatus[item.verifyStatus] ||
                            item.verifyStatus}
                        </span>
                        <div className="mt-1 text-xs font-medium text-slate-700">
                          {UI_CONFIG.statusLabels.verifyMethod[item.verifyMethod] ||
                            item.verifyMethod}
                        </div>
                        {item.verifyNote && (
                          <p className="mt-0.5 max-w-xs text-xs text-slate-500">
                            {item.verifyNote}
                          </p>
                        )}
                      </td>

                      <td className="px-3 py-3">
                        <div className="font-medium text-[#0F172A]">
                          {item.company?.rawName || item.companyName || '-'}
                        </div>
                        <div className="mt-0.5 text-xs text-slate-500">{zoneName}</div>
                        {item.addressSnippet && (
                          <div className="mt-0.5 max-w-xs text-xs text-slate-500">
                            {item.addressSnippet}
                          </div>
                        )}
                      </td>

                      <td className="px-3 py-3">
                        <span
                          className={`inline-flex rounded-md px-2 py-0.5 text-xs font-medium ${
                            dept === 'Tổng vụ / Tiếng Trung (FDI)'
                              ? 'bg-blue-50 text-[#1D4ED8]'
                              : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {dept}
                        </span>
                        {item.contactPerson && (
                          <div className="mt-1 text-xs font-medium text-[#0F172A]">
                            {item.contactPerson}
                          </div>
                        )}
                      </td>

                      <td className="whitespace-nowrap px-3 py-3 text-xs text-slate-700">
                        <div>{item.phone || '-'}</div>
                        {item.workEmailBackup && (
                          <div className="mt-0.5 text-slate-500">{item.workEmailBackup}</div>
                        )}
                      </td>

                      <td className="px-3 py-3">
                        <span className="inline-flex rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                          {UI_CONFIG.statusLabels.sourceEngine[item.sourceEngine] ||
                            item.sourceEngine}
                        </span>
                        {canOpenSourceUrl && item.sourceUrl ? (
                          <div className="mt-1">
                            <a
                              href={item.sourceUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-xs font-medium text-[#1D4ED8] hover:underline"
                            >
                              <span>
                                {item.sourceDomain || UI_CONFIG.gmailVault.viewSourceBtn}
                              </span>
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          </div>
                        ) : isLinkedinSource && item.sourceUrl ? (
                          <div className="mt-1 space-y-0.5">
                            <span className="inline-block rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-900">
                              {UI_CONFIG.gmailVault.linkedinSourceWarning}
                            </span>
                            <p className="max-w-xs truncate font-mono text-[11px] text-slate-500">
                              {item.sourceUrl}
                            </p>
                          </div>
                        ) : null}
                        {item.evidenceSnippet && (
                          <p
                            className="mt-1 max-w-xs truncate text-xs text-slate-500"
                            title={item.evidenceSnippet}
                          >
                            {item.evidenceSnippet}
                          </p>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
