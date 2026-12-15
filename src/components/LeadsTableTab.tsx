'use client';

import React, { useMemo, useState } from 'react';
import { Copy, Check, Download, ShieldCheck, ExternalLink } from 'lucide-react';
import { ALL_ZONES, getZoneByCode } from '@/config/duc-hoa-zones';
import { UI_CONFIG } from '@/config/ui-config';

export interface LeadRow {
  id: string;
  linkedinUrl: string;
  companyNameRef: string;
  zoneCode: string;
  fullName: string;
  jobTitle: string | null;
  segment: string;
  personalGmail: string | null;
  workEmail: string | null;
  personalPhone: string | null;
  emailVerifyStatus: string;
  enrichStatus: string;
  source: string;
  readyForOutreach: boolean;
  company?: {
    rawName: string;
    website: string | null;
    publicGmail: string | null;
  } | null;
}

interface LeadsTableTabProps {
  leads: LeadRow[];
  onActionComplete: () => Promise<void>;
  onNotify: (type: 'success' | 'error', message: string) => void;
}

export function LeadsTableTab({
  leads,
  onActionComplete,
  onNotify,
}: LeadsTableTabProps) {
  const [search, setSearch] = useState('');
  const [zoneFilter, setZoneFilter] = useState('');
  const [segmentFilter, setSegmentFilter] = useState('');
  const [enrichFilter, setEnrichFilter] = useState('');
  const [verifyFilter, setVerifyFilter] = useState('');
  const [onlyReady, setOnlyReady] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);

  const filteredLeads = useMemo(() => {
    const q = search.trim().toLowerCase();
    return leads.filter((lead) => {
      if (zoneFilter && lead.zoneCode !== zoneFilter) return false;
      if (segmentFilter && lead.segment !== segmentFilter) return false;
      if (enrichFilter && lead.enrichStatus !== enrichFilter) return false;
      if (verifyFilter && lead.emailVerifyStatus !== verifyFilter) return false;
      if (onlyReady && !lead.readyForOutreach) return false;
      if (q) {
        const hay = [
          lead.fullName,
          lead.jobTitle || '',
          lead.companyNameRef,
          lead.company?.rawName || '',
          lead.personalGmail || '',
          lead.workEmail || '',
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [leads, search, zoneFilter, segmentFilter, enrichFilter, verifyFilter, onlyReady]);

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

  const handleCopyAllValid = async () => {
    const validGmails = filteredLeads
      .filter((l) => l.readyForOutreach && l.personalGmail)
      .map((l) => l.personalGmail!)
      .filter(Boolean);

    if (validGmails.length === 0) {
      onNotify('error', UI_CONFIG.leadsTable.empty);
      return;
    }

    try {
      await navigator.clipboard.writeText(Array.from(new Set(validGmails)).join('\n'));
      onNotify('success', `${UI_CONFIG.messages.copiedEmails} (${validGmails.length})`);
    } catch {
      onNotify('error', UI_CONFIG.errors.genericError);
    }
  };

  const buildExportUrl = (format: 'csv' | 'xlsx') => {
    const qs = new URLSearchParams({ format });
    if (zoneFilter) qs.set('zoneCode', zoneFilter);
    if (segmentFilter) qs.set('segment', segmentFilter);
    if (enrichFilter) qs.set('enrichStatus', enrichFilter);
    if (verifyFilter) qs.set('emailVerifyStatus', verifyFilter);
    if (onlyReady) qs.set('onlyReady', 'true');
    if (search.trim()) qs.set('search', search.trim());
    return `/api/export?${qs.toString()}`;
  };

  const handleVerifyUnverified = async () => {
    setVerifying(true);
    try {
      const res = await fetch('/api/pipeline/stage4-verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          zoneCodes: zoneFilter ? [zoneFilter] : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || UI_CONFIG.errors.genericError);
      }
      onNotify('success', UI_CONFIG.messages.stage4Success);
      await onActionComplete();
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : UI_CONFIG.errors.networkError
      );
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h2 className="text-base font-semibold text-[#0F172A]">
            {UI_CONFIG.leadsTable.title} ({filteredLeads.length})
          </h2>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleVerifyUnverified}
              disabled={verifying}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
            >
              <ShieldCheck className="h-4 w-4" />
              <span>
                {verifying
                  ? UI_CONFIG.leadsTable.verifyingBtn
                  : UI_CONFIG.leadsTable.verifyUnverifiedBtn}
              </span>
            </button>

            <button
              type="button"
              onClick={handleCopyAllValid}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-xs font-medium text-[#0F172A] hover:bg-slate-50"
            >
              <Copy className="h-4 w-4" />
              <span>{UI_CONFIG.leadsTable.copyValidGmailsBtn}</span>
            </button>

            <a
              href={buildExportUrl('csv')}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-xs font-medium text-[#0F172A] hover:bg-slate-50"
            >
              <Download className="h-4 w-4" />
              <span>{UI_CONFIG.leadsTable.exportFilteredCsvBtn}</span>
            </a>

            <a
              href={buildExportUrl('xlsx')}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-[#0F172A] px-3 py-2 text-xs font-medium text-white hover:bg-slate-800"
            >
              <Download className="h-4 w-4" />
              <span>{UI_CONFIG.leadsTable.exportFilteredXlsxBtn}</span>
            </a>
          </div>
        </div>

        {/* Filters */}
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={UI_CONFIG.leadsTable.searchPlaceholder}
            className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-base text-[#0F172A] focus:border-[#1D4ED8] focus:outline-none sm:col-span-2 lg:col-span-1"
          />

          <select
            value={zoneFilter}
            onChange={(e) => setZoneFilter(e.target.value)}
            className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-base text-[#0F172A]"
          >
            <option value="">
              {UI_CONFIG.leadsTable.filterZone}: {UI_CONFIG.leadsTable.allOption}
            </option>
            {ALL_ZONES.map((z) => (
              <option key={z.code} value={z.code}>
                {z.name}
              </option>
            ))}
          </select>

          <select
            value={segmentFilter}
            onChange={(e) => setSegmentFilter(e.target.value)}
            className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-base text-[#0F172A]"
          >
            <option value="">
              {UI_CONFIG.leadsTable.filterSegment}: {UI_CONFIG.leadsTable.allOption}
            </option>
            <option value="P1_MANAGER">{UI_CONFIG.statusLabels.segment.P1_MANAGER}</option>
            <option value="P2_OFFICE">{UI_CONFIG.statusLabels.segment.P2_OFFICE}</option>
          </select>

          <select
            value={enrichFilter}
            onChange={(e) => setEnrichFilter(e.target.value)}
            className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-base text-[#0F172A]"
          >
            <option value="">
              {UI_CONFIG.leadsTable.filterEnrich}: {UI_CONFIG.leadsTable.allOption}
            </option>
            {Object.entries(UI_CONFIG.statusLabels.enrichStatus).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>

          <select
            value={verifyFilter}
            onChange={(e) => setVerifyFilter(e.target.value)}
            className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-base text-[#0F172A]"
          >
            <option value="">
              {UI_CONFIG.leadsTable.filterVerify}: {UI_CONFIG.leadsTable.allOption}
            </option>
            {Object.entries(UI_CONFIG.statusLabels.emailVerifyStatus).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </div>

        <label className="mt-3 flex min-h-[44px] cursor-pointer items-center gap-2 text-sm text-[#0F172A]">
          <input
            type="checkbox"
            checked={onlyReady}
            onChange={(e) => setOnlyReady(e.target.checked)}
            className="h-5 w-5 rounded border-slate-300"
          />
          <span>{UI_CONFIG.leadsTable.onlyReadyLabel}</span>
        </label>

        {/* Independent horizontal scroll wrapper for mobile Safari */}
        <div className="touch-scroll-x mt-4 overflow-x-auto rounded-lg border border-[#E2E8F0]">
          <table className="min-w-full divide-y divide-[#E2E8F0] text-left text-sm">
            <thead className="bg-[#F8FAFC] text-xs font-semibold text-slate-600">
              <tr>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.leadsTable.cols.fullName}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.leadsTable.cols.jobTitle}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.leadsTable.cols.segment}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.leadsTable.cols.company}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.leadsTable.cols.zone}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.leadsTable.cols.personalGmail}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.leadsTable.cols.workEmail}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.leadsTable.cols.phone}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.leadsTable.cols.enrichStatus}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.leadsTable.cols.verifyStatus}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.leadsTable.cols.linkedin}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0] bg-[#FFFFFF]">
              {filteredLeads.length === 0 ? (
                <tr>
                  <td colSpan={11} className="px-3 py-6 text-center text-slate-500">
                    {UI_CONFIG.leadsTable.empty}
                  </td>
                </tr>
              ) : (
                filteredLeads.map((lead) => (
                  <tr key={lead.id} className="hover:bg-slate-50">
                    <td className="whitespace-nowrap px-3 py-2.5 font-medium text-[#0F172A]">
                      {lead.fullName}
                    </td>
                    <td className="px-3 py-2.5 text-slate-700">{lead.jobTitle || '-'}</td>
                    <td className="whitespace-nowrap px-3 py-2.5">
                      <span
                        className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${
                          lead.segment === 'P1_MANAGER'
                            ? 'bg-blue-50 text-[#1D4ED8]'
                            : 'bg-slate-100 text-slate-700'
                        }`}
                      >
                        {UI_CONFIG.statusLabels.segment[lead.segment] || lead.segment}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-slate-700">
                      {lead.company?.rawName || lead.companyNameRef}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-slate-600">
                      {getZoneByCode(lead.zoneCode)?.name || lead.zoneCode}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5">
                      {lead.personalGmail ? (
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium text-[#1D4ED8]">
                            {lead.personalGmail}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleCopySingle(lead.id, lead.personalGmail!)}
                            className="inline-flex min-h-[32px] items-center gap-1 rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-0.5 text-xs text-slate-700 hover:bg-slate-100"
                          >
                            {copiedId === lead.id ? (
                              <>
                                <Check className="h-3 w-3 text-emerald-600" />
                                <span>{UI_CONFIG.leadsTable.copiedBtn}</span>
                              </>
                            ) : (
                              <>
                                <Copy className="h-3 w-3" />
                                <span>{UI_CONFIG.leadsTable.copyBtn}</span>
                              </>
                            )}
                          </button>
                        </div>
                      ) : (
                        <span className="text-slate-400">-</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-slate-600">
                      {lead.workEmail || '-'}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-slate-600">
                      {lead.personalPhone || '-'}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5">
                      <span className="inline-flex rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                        {UI_CONFIG.statusLabels.enrichStatus[lead.enrichStatus] ||
                          lead.enrichStatus}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5">
                      <span
                        className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${
                          lead.emailVerifyStatus === 'VALID'
                            ? 'bg-emerald-50 text-emerald-800'
                            : lead.emailVerifyStatus === 'INVALID'
                              ? 'bg-rose-50 text-rose-800'
                              : lead.emailVerifyStatus === 'CATCH_ALL'
                                ? 'bg-amber-50 text-amber-800'
                                : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {UI_CONFIG.statusLabels.emailVerifyStatus[lead.emailVerifyStatus] ||
                          lead.emailVerifyStatus}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5">
                      <a
                        href={lead.linkedinUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#1D4ED8] hover:underline"
                      >
                        <span>LinkedIn</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
