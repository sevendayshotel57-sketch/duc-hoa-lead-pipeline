'use client';

import React, { useEffect, useState } from 'react';
import { ShieldAlert, Send, CheckCircle2 } from 'lucide-react';
import { ALL_ZONES, getZoneByCode } from '@/config/duc-hoa-zones';
import { FEATURE_FLAGS, UI_CONFIG } from '@/config/ui-config';
import type { CreditsData } from '@/components/HeaderBar';

interface DryRunLead {
  id: string;
  fullName: string;
  jobTitle: string | null;
  companyNameRef: string;
  zoneCode: string;
  segment: string;
  source: string;
  linkedinUrl: string;
  createdAt: string;
}

interface DryRunZoneRow {
  zoneCode: string;
  zoneName: string;
  p1Count: number;
  p2Count: number;
  totalPending: number;
}

interface DryRunSummaryState {
  credits: CreditsData;
  totalPending: number;
  totalP1: number;
  totalP2: number;
  byZone: DryRunZoneRow[];
  leads: DryRunLead[];
}

interface DryRunApproveTabProps {
  refreshToken: number;
  onActionComplete: () => Promise<void>;
  onNotify: (type: 'success' | 'error', message: string) => void;
}

export function DryRunApproveTab({
  refreshToken,
  onActionComplete,
  onNotify,
}: DryRunApproveTabProps) {
  const [filterZone, setFilterZone] = useState<string>('');
  const [filterSegment, setFilterSegment] = useState<string>('');
  const [summary, setSummary] = useState<DryRunSummaryState | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedLeadIds, setSelectedLeadIds] = useState<string[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [verifying, setVerifying] = useState(false);

  const loadDryRun = async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (filterZone) qs.set('zoneCodes', filterZone);
      if (filterSegment) qs.set('segments', filterSegment);
      const res = await fetch(`/api/pipeline/dry-run-summary?${qs.toString()}`);
      const data = (await res.json()) as DryRunSummaryState & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || UI_CONFIG.errors.genericError);
      }
      setSummary(data);
      setSelectedLeadIds(
        data.leads.slice(0, FEATURE_FLAGS.maxBatchSizeStage3).map((l) => l.id)
      );
      setConfirmed(false);
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : UI_CONFIG.errors.networkError
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadDryRun();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterZone, filterSegment, refreshToken]);

  const toggleLead = (id: string) => {
    if (selectedLeadIds.includes(id)) {
      setSelectedLeadIds(selectedLeadIds.filter((x) => x !== id));
    } else if (selectedLeadIds.length < FEATURE_FLAGS.maxBatchSizeStage3) {
      setSelectedLeadIds([...selectedLeadIds, id]);
    }
  };

  const selectOnlyP1 = () => {
    if (!summary) return;
    const p1Ids = summary.leads
      .filter((l) => l.segment === 'P1_MANAGER')
      .slice(0, FEATURE_FLAGS.maxBatchSizeStage3)
      .map((l) => l.id);
    setSelectedLeadIds(p1Ids);
  };

  const selectTop100 = () => {
    if (!summary) return;
    setSelectedLeadIds(
      summary.leads.slice(0, FEATURE_FLAGS.maxBatchSizeStage3).map((l) => l.id)
    );
  };

  const handleSubmitStage3 = async () => {
    if (!confirmed) {
      onNotify('error', UI_CONFIG.errors.mustConfirmDryRun);
      return;
    }
    if (selectedLeadIds.length === 0) {
      onNotify('error', UI_CONFIG.errors.noLeadsSelected);
      return;
    }
    if (summary && !summary.credits.sufficient) {
      onNotify('error', UI_CONFIG.errors.insufficientCredits);
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/pipeline/stage3-enrich', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          confirmed: true,
          leadIds: selectedLeadIds,
          maxBatchSize: FEATURE_FLAGS.maxBatchSizeStage3,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || UI_CONFIG.errors.genericError);
      }
      onNotify('success', UI_CONFIG.messages.stage3Success);
      setConfirmed(false);
      await onActionComplete();
      await loadDryRun();
      // Poll once after mock webhook 1s delay
      setTimeout(() => {
        void onActionComplete();
        void loadDryRun();
      }, 1500);
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : UI_CONFIG.errors.networkError
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleRunStage4 = async () => {
    setVerifying(true);
    try {
      const res = await fetch('/api/pipeline/stage4-verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          zoneCodes: filterZone ? [filterZone] : undefined,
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

  const creditsCurrent = summary?.credits.credits ?? 0;
  const estNeeded = selectedLeadIds.length;
  const estAfter = Math.max(0, creditsCurrent - estNeeded);

  return (
    <div className="space-y-6">
      {/* Safety Banner */}
      <section className="rounded-xl border border-blue-200 bg-[#FFFFFF] p-4 sm:p-5">
        <div className="flex items-start gap-3">
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-[#1D4ED8]" />
          <div className="space-y-2">
            <h2 className="text-base font-semibold text-[#0F172A]">
              {UI_CONFIG.dryRun.bannerTitle}
            </h2>
            <p className="text-sm text-slate-600">{UI_CONFIG.dryRun.bannerDesc}</p>

            <div className="grid grid-cols-1 gap-2 pt-2 sm:grid-cols-3">
              <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-sm">
                <span className="text-slate-500">{UI_CONFIG.dryRun.creditsCurrent} </span>
                <span className="font-semibold text-[#0F172A]">{creditsCurrent}</span>
              </div>
              <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-sm">
                <span className="text-slate-500">{UI_CONFIG.dryRun.creditsNeeded} </span>
                <span className="font-semibold text-[#1D4ED8]">{estNeeded}</span>
              </div>
              <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-sm">
                <span className="text-slate-500">
                  {UI_CONFIG.dryRun.creditsRemainingAfter}{' '}
                </span>
                <span className="font-semibold text-[#0F172A]">{estAfter}</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Breakdown by KCN */}
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
        <h2 className="text-base font-semibold text-[#0F172A]">
          {UI_CONFIG.dryRun.zoneBreakdownTitle}
        </h2>
        <div className="touch-scroll-x mt-3 overflow-x-auto rounded-lg border border-[#E2E8F0]">
          <table className="min-w-full divide-y divide-[#E2E8F0] text-left text-sm">
            <thead className="bg-[#F8FAFC] text-xs font-semibold text-slate-600">
              <tr>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.dryRun.zoneCols.zone}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.dryRun.zoneCols.p1}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.dryRun.zoneCols.p2}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.dryRun.zoneCols.total}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0] bg-[#FFFFFF]">
              {!summary || summary.byZone.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-3 py-4 text-center text-slate-500">
                    {UI_CONFIG.dryRun.pendingLeadsEmpty}
                  </td>
                </tr>
              ) : (
                summary.byZone.map((row) => (
                  <tr key={row.zoneCode}>
                    <td className="px-3 py-2.5 font-medium text-[#0F172A]">
                      {row.zoneName}
                    </td>
                    <td className="px-3 py-2.5 font-medium text-[#1D4ED8]">{row.p1Count}</td>
                    <td className="px-3 py-2.5 text-slate-700">{row.p2Count}</td>
                    <td className="px-3 py-2.5 font-semibold text-[#0F172A]">
                      {row.totalPending}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Filters + Confirmation Controls */}
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label
              htmlFor="dryrun-zone-filter"
              className="mb-1 block text-xs font-medium text-slate-600"
            >
              {UI_CONFIG.dryRun.filterZoneLabel}
            </label>
            <select
              id="dryrun-zone-filter"
              value={filterZone}
              onChange={(e) => setFilterZone(e.target.value)}
              className="min-h-[44px] w-full rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-base text-[#0F172A]"
            >
              <option value="">{UI_CONFIG.dryRun.allZonesOption}</option>
              {ALL_ZONES.map((z) => (
                <option key={z.code} value={z.code}>
                  {z.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="dryrun-segment-filter"
              className="mb-1 block text-xs font-medium text-slate-600"
            >
              {UI_CONFIG.dryRun.filterSegmentLabel}
            </label>
            <select
              id="dryrun-segment-filter"
              value={filterSegment}
              onChange={(e) => setFilterSegment(e.target.value)}
              className="min-h-[44px] w-full rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-base text-[#0F172A]"
            >
              <option value="">{UI_CONFIG.dryRun.allSegmentsOption}</option>
              <option value="P1_MANAGER">{UI_CONFIG.statusLabels.segment.P1_MANAGER}</option>
              <option value="P2_OFFICE">{UI_CONFIG.statusLabels.segment.P2_OFFICE}</option>
            </select>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={selectOnlyP1}
            className="min-h-[44px] rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-medium text-[#1D4ED8] hover:bg-blue-100"
          >
            {UI_CONFIG.dryRun.onlyP1Btn}
          </button>
          <button
            type="button"
            onClick={selectTop100}
            className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-xs font-medium text-[#0F172A] hover:bg-slate-50"
          >
            {UI_CONFIG.dryRun.selectTop100Btn}
          </button>
          <button
            type="button"
            onClick={() => setSelectedLeadIds([])}
            className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
          >
            {UI_CONFIG.dryRun.deselectAllBtn}
          </button>
          <span className="ml-auto text-sm font-medium text-[#0F172A]">
            {UI_CONFIG.dryRun.selectedCountLabel} {selectedLeadIds.length} /{' '}
            {FEATURE_FLAGS.maxBatchSizeStage3}
          </span>
        </div>

        <label className="mt-4 flex min-h-[44px] cursor-pointer items-start gap-2.5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3 text-sm text-[#0F172A]">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
            className="mt-0.5 h-5 w-5 shrink-0 rounded border-slate-300"
          />
          <span>{UI_CONFIG.dryRun.confirmCheckboxLabel}</span>
        </label>

        <div className="mt-4 flex flex-col gap-2.5 sm:flex-row">
          <button
            type="button"
            onClick={handleSubmitStage3}
            disabled={submitting || loading || selectedLeadIds.length === 0}
            className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            <Send className="h-4 w-4" />
            <span>
              {submitting
                ? UI_CONFIG.dryRun.submitStage3Running
                : UI_CONFIG.dryRun.submitStage3Btn}
            </span>
          </button>

          <button
            type="button"
            onClick={handleRunStage4}
            disabled={verifying}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-4 py-2.5 text-sm font-medium text-[#0F172A] hover:bg-slate-50 disabled:opacity-50"
          >
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            <span>
              {verifying
                ? UI_CONFIG.dryRun.runStage4Running
                : UI_CONFIG.dryRun.runStage4QuickBtn}
            </span>
          </button>
        </div>
      </section>

      {/* Pending Leads Table */}
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
        <h2 className="text-base font-semibold text-[#0F172A]">
          {UI_CONFIG.dryRun.pendingLeadsTitle} ({summary?.leads.length ?? 0})
        </h2>

        <div className="touch-scroll-x mt-3 overflow-x-auto rounded-lg border border-[#E2E8F0]">
          <table className="min-w-full divide-y divide-[#E2E8F0] text-left text-sm">
            <thead className="bg-[#F8FAFC] text-xs font-semibold text-slate-600">
              <tr>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.dryRun.leadCols.select}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.dryRun.leadCols.fullName}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.dryRun.leadCols.jobTitle}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.dryRun.leadCols.company}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.dryRun.leadCols.zone}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.dryRun.leadCols.segment}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.dryRun.leadCols.source}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0] bg-[#FFFFFF]">
              {!summary || summary.leads.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-3 py-4 text-center text-slate-500">
                    {UI_CONFIG.dryRun.pendingLeadsEmpty}
                  </td>
                </tr>
              ) : (
                summary.leads.map((lead) => {
                  const checked = selectedLeadIds.includes(lead.id);
                  return (
                    <tr key={lead.id} className="hover:bg-slate-50">
                      <td className="px-3 py-2.5">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleLead(lead.id)}
                          className="h-5 w-5 rounded border-slate-300"
                        />
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 font-medium text-[#0F172A]">
                        {lead.fullName}
                      </td>
                      <td className="px-3 py-2.5 text-slate-700">{lead.jobTitle || '-'}</td>
                      <td className="px-3 py-2.5 text-slate-700">{lead.companyNameRef}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-slate-600">
                        {getZoneByCode(lead.zoneCode)?.name || lead.zoneCode}
                      </td>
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
                      <td className="whitespace-nowrap px-3 py-2.5 text-xs text-slate-600">
                        {UI_CONFIG.statusLabels.source[lead.source] || lead.source}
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
