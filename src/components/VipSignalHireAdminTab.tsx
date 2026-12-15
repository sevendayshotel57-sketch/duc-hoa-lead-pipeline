'use client';

import React, { useMemo, useState } from 'react';
import {
  Activity,
  ExternalLink,
  Lock,
  RotateCcw,
  Save,
  Send,
} from 'lucide-react';
import { ALL_ZONES, getZoneByCode } from '@/config/duc-hoa-zones';
import { FEATURE_FLAGS, UI_CONFIG } from '@/config/ui-config';
import type {
  CompanyRow,
  CreditsData,
  LeadRow,
  PipelineRunRow,
} from '@/types/dashboard';

interface VipSignalHireAdminTabProps {
  linkedinEnabled: boolean;
  credits: CreditsData | null;
  leads: LeadRow[];
  companies: CompanyRow[];
  runs: PipelineRunRow[];
  onActionComplete: () => Promise<void>;
  onNotify: (type: 'success' | 'error', message: string) => void;
}

interface WebhookPingResult {
  ok: boolean;
  message: string;
}

interface RollbackPreview {
  runId: string;
  companiesAffected: number;
  leadsAffected: number;
  gmailContactsAffected: number;
  protectedEnrichedLeads: number;
  protectedGmailContacts: number;
  warning: string | null;
}

function formatZones(zoneCodesJson: string): string {
  try {
    const arr = JSON.parse(zoneCodesJson) as string[];
    if (!Array.isArray(arr) || arr.length === 0) return '-';
    return arr.map((c) => getZoneByCode(c)?.name || c).join(', ');
  } catch {
    return '-';
  }
}

export function VipSignalHireAdminTab({
  linkedinEnabled,
  credits,
  leads,
  companies,
  runs,
  onActionComplete,
  onNotify,
}: VipSignalHireAdminTabProps) {
  const [companySearch, setCompanySearch] = useState('');
  const [companyZoneFilter, setCompanyZoneFilter] = useState('');

  const [selectedLeadIds, setSelectedLeadIds] = useState<string[]>([]);
  const [confirmedBatch, setConfirmedBatch] = useState(false);
  const [submittingBatch, setSubmittingBatch] = useState(false);
  const [pingResult, setPingResult] = useState<WebhookPingResult | null>(null);
  const [pinging, setPinging] = useState(false);
  const [manualInputs, setManualInputs] = useState<Record<string, string>>({});
  const [savingLeadId, setSavingLeadId] = useState<string | null>(null);

  const [preview, setPreview] = useState<RollbackPreview | null>(null);
  const [rollingBack, setRollingBack] = useState(false);

  const filteredCompanies = useMemo(() => {
    const q = companySearch.trim().toLowerCase();
    return companies.filter((c) => {
      if (companyZoneFilter && c.zoneCode !== companyZoneFilter) return false;
      if (!q) return true;
      return [
        c.rawName,
        c.normalizedName,
        c.address || '',
        c.website || '',
        c.publicGmail || '',
      ]
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [companies, companySearch, companyZoneFilter]);

  const handlePingWebhook = async () => {
    setPinging(true);
    try {
      const res = await fetch('/api/webhooks/ping', { method: 'POST' });
      const data = (await res.json()) as WebhookPingResult;
      setPingResult(data);
    } catch (err) {
      setPingResult({
        ok: false,
        message: err instanceof Error ? err.message : UI_CONFIG.errors.networkError,
      });
    } finally {
      setPinging(false);
    }
  };

  const handleSubmitSignalHire = async () => {
    if (!confirmedBatch) {
      onNotify('error', UI_CONFIG.errors.mustConfirmDryRun);
      return;
    }
    if (selectedLeadIds.length === 0) {
      onNotify('error', UI_CONFIG.errors.noLeadsSelected);
      return;
    }

    setSubmittingBatch(true);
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
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      setSelectedLeadIds([]);
      setConfirmedBatch(false);
      onNotify('success', UI_CONFIG.messages.stage3Success);
      await onActionComplete();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setSubmittingBatch(false);
    }
  };

  const handleSaveManualGmail = async (leadId: string) => {
    const gmail = (manualInputs[leadId] || '').trim();
    if (!gmail) {
      onNotify('error', UI_CONFIG.errors.invalidGmailInput);
      return;
    }
    setSavingLeadId(leadId);
    try {
      const res = await fetch(`/api/leads/${encodeURIComponent(leadId)}/manual-gmail`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gmail }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      setManualInputs((prev) => ({ ...prev, [leadId]: '' }));
      onNotify('success', UI_CONFIG.messages.manualGmailSaved);
      await onActionComplete();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setSavingLeadId(null);
    }
  };

  const handlePreviewRollback = async (runId: string) => {
    try {
      const res = await fetch(`/api/runs/${encodeURIComponent(runId)}/rollback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dryRun: true }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      setPreview(data as RollbackPreview);
      onNotify('success', UI_CONFIG.messages.rollbackPreviewLoaded);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    }
  };

  const handleConfirmRollback = async () => {
    if (!preview) return;
    setRollingBack(true);
    try {
      const res = await fetch(`/api/runs/${encodeURIComponent(preview.runId)}/rollback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dryRun: false }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      setPreview(null);
      onNotify('success', UI_CONFIG.messages.rollbackSuccess);
      await onActionComplete();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setRollingBack(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* LinkedIn Safety Status or Unlocked VIP Panel */}
      {!linkedinEnabled ? (
        <section className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 sm:p-5">
          <div className="flex items-start gap-3">
            <Lock className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700" />
            <div>
              <h2 className="text-base font-semibold text-emerald-950">
                {UI_CONFIG.vipAdmin.linkedinLockedBannerTitle}
              </h2>
              <p className="mt-1 text-sm text-emerald-900">
                {UI_CONFIG.vipAdmin.linkedinLockedBannerDesc}
              </p>
            </div>
          </div>
        </section>
      ) : (
        <section className="rounded-xl border border-amber-300 bg-[#FFFFFF] p-4 sm:p-5">
          <h2 className="text-base font-semibold text-[#0F172A]">
            {UI_CONFIG.vipAdmin.vipSectionTitle} ({leads.length})
          </h2>

          <div className="mt-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#0F172A]">
                {UI_CONFIG.vipAdmin.webhookGuardTitle}
              </span>
              <button
                type="button"
                onClick={() => void handlePingWebhook()}
                disabled={pinging}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-1.5 text-xs font-medium text-[#1D4ED8] hover:bg-slate-50"
              >
                <Activity className="h-4 w-4" />
                <span>
                  {pinging
                    ? UI_CONFIG.vipAdmin.pingingWebhookBtn
                    : UI_CONFIG.vipAdmin.pingWebhookBtn}
                </span>
              </button>
            </div>
            {pingResult && (
              <p
                className={`mt-2 text-xs font-medium ${
                  pingResult.ok ? 'text-emerald-800' : 'text-rose-800'
                }`}
              >
                {pingResult.message}
              </p>
            )}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
            <span>
              {UI_CONFIG.vipAdmin.creditsCurrentLabel}{' '}
              <strong>{credits?.credits ?? 0}</strong>
            </span>
            <span>
              {UI_CONFIG.vipAdmin.creditsSelectedLabel}{' '}
              <strong className="text-[#1D4ED8]">{selectedLeadIds.length}</strong>
            </span>
            <button
              type="button"
              onClick={() =>
                setSelectedLeadIds(
                  leads
                    .filter((l) => l.enrichStatus === 'PENDING' && l.segment === 'P1_MANAGER')
                    .slice(0, Math.max(1, credits?.credits || 1))
                    .map((l) => l.id)
                )
              }
              className="min-h-[38px] rounded-lg border border-blue-200 bg-blue-50 px-3 py-1 text-xs font-medium text-[#1D4ED8]"
            >
              {UI_CONFIG.vipAdmin.selectOnlyP1Btn}
            </button>
            <button
              type="button"
              onClick={() => setSelectedLeadIds([])}
              className="min-h-[38px] rounded-lg border border-[#E2E8F0] px-3 py-1 text-xs text-slate-600"
            >
              {UI_CONFIG.vipAdmin.deselectAllBtn}
            </button>
          </div>

          <label className="mt-3 flex min-h-[42px] cursor-pointer items-center gap-2 text-sm text-[#0F172A]">
            <input
              type="checkbox"
              checked={confirmedBatch}
              onChange={(e) => setConfirmedBatch(e.target.checked)}
              className="h-5 w-5 rounded border-slate-300"
            />
            <span>{UI_CONFIG.vipAdmin.confirmBatchLabel}</span>
          </label>

          <button
            type="button"
            disabled={submittingBatch || selectedLeadIds.length === 0}
            onClick={() => void handleSubmitSignalHire()}
            className="mt-3 inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#1D4ED8] px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            <Send className="h-4 w-4" />
            <span>
              {submittingBatch
                ? UI_CONFIG.vipAdmin.submittingSignalHireBtn
                : UI_CONFIG.vipAdmin.submitSignalHireBtn}
            </span>
          </button>

          <div className="touch-scroll-x mt-4 overflow-x-auto rounded-lg border border-[#E2E8F0]">
            <table className="min-w-full divide-y divide-[#E2E8F0] text-left text-sm">
              <thead className="bg-[#F8FAFC] text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-3 py-2">#</th>
                  <th className="px-3 py-2">Nhân sự</th>
                  <th className="px-3 py-2">Doanh nghiệp</th>
                  <th className="px-3 py-2">Trạng thái</th>
                  <th className="px-3 py-2">Dán Gmail thủ công</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0] bg-[#FFFFFF]">
                {leads.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-5 text-center text-slate-500">
                      {UI_CONFIG.vipAdmin.vipEmpty}
                    </td>
                  </tr>
                ) : (
                  leads.slice(0, 120).map((lead) => (
                    <tr key={lead.id}>
                      <td className="px-3 py-2.5">
                        <input
                          type="checkbox"
                          disabled={lead.enrichStatus !== 'PENDING'}
                          checked={selectedLeadIds.includes(lead.id)}
                          onChange={() =>
                            setSelectedLeadIds((prev) =>
                              prev.includes(lead.id)
                                ? prev.filter((x) => x !== lead.id)
                                : [...prev, lead.id]
                            )
                          }
                          className="h-5 w-5"
                        />
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="font-medium text-[#0F172A]">{lead.fullName}</div>
                        <div className="text-xs text-slate-500">{lead.jobTitle || '-'}</div>
                        <a
                          href={lead.linkedinUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-[#1D4ED8] hover:underline"
                        >
                          <span>{UI_CONFIG.vipAdmin.openLinkedinBtn}</span>
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      </td>
                      <td className="px-3 py-2.5 text-xs text-slate-700">
                        {lead.company?.rawName || lead.companyNameRef}
                      </td>
                      <td className="px-3 py-2.5 text-xs">
                        <div>
                          {UI_CONFIG.statusLabels.enrichStatus[lead.enrichStatus] ||
                            lead.enrichStatus}
                        </div>
                        {lead.personalGmail && (
                          <div className="font-semibold text-emerald-700">
                            {lead.personalGmail}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex min-w-[230px] gap-1.5">
                          <input
                            type="email"
                            value={manualInputs[lead.id] || ''}
                            onChange={(e) =>
                              setManualInputs((prev) => ({
                                ...prev,
                                [lead.id]: e.target.value,
                              }))
                            }
                            placeholder={UI_CONFIG.vipAdmin.pasteGmailPlaceholder}
                            className="min-h-[38px] flex-1 rounded-lg border border-[#E2E8F0] px-2.5 py-1 text-base"
                          />
                          <button
                            type="button"
                            disabled={savingLeadId === lead.id}
                            onClick={() => void handleSaveManualGmail(lead.id)}
                            className="inline-flex min-h-[38px] items-center gap-1 rounded-lg bg-[#0F172A] px-2.5 py-1 text-xs text-white"
                          >
                            <Save className="h-3.5 w-3.5" />
                            <span>
                              {savingLeadId === lead.id
                                ? UI_CONFIG.vipAdmin.savingVerifyBtn
                                : UI_CONFIG.vipAdmin.saveVerifyBtn}
                            </span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Duc Hoa Companies Directory */}
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h2 className="text-base font-semibold text-[#0F172A]">
            {UI_CONFIG.vipAdmin.companiesTitle} ({filteredCompanies.length})
          </h2>

          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              type="text"
              value={companySearch}
              onChange={(e) => setCompanySearch(e.target.value)}
              placeholder={UI_CONFIG.vipAdmin.companiesSearchPlaceholder}
              className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-base text-[#0F172A] sm:w-64"
            />

            <select
              value={companyZoneFilter}
              onChange={(e) => setCompanyZoneFilter(e.target.value)}
              className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-base text-[#0F172A]"
            >
              <option value="">{UI_CONFIG.vipAdmin.companiesFilterZone}: Tất cả</option>
              {ALL_ZONES.map((z) => (
                <option key={z.code} value={z.code}>
                  {z.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="touch-scroll-x mt-3 overflow-x-auto rounded-lg border border-[#E2E8F0]">
          <table className="min-w-full divide-y divide-[#E2E8F0] text-left text-sm">
            <thead className="bg-[#F8FAFC] text-xs font-semibold text-slate-600">
              <tr>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.vipAdmin.companyCols.name}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.vipAdmin.companyCols.zone}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.vipAdmin.companyCols.website}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.vipAdmin.companyCols.gmailCount}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.vipAdmin.companyCols.links}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0] bg-[#FFFFFF]">
              {filteredCompanies.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-3 py-5 text-center text-slate-500">
                    {UI_CONFIG.vipAdmin.companiesEmpty}
                  </td>
                </tr>
              ) : (
                filteredCompanies.slice(0, 120).map((c) => {
                  const gmailCount = c._count?.gmailContacts ?? (c.publicGmail ? 1 : 0);
                  return (
                    <tr key={c.id} className="hover:bg-slate-50 align-top">
                      <td className="px-3 py-2.5">
                        <div className="font-medium text-[#0F172A]">{c.rawName}</div>
                        {c.address && (
                          <div className="mt-0.5 text-xs text-slate-500">{c.address}</div>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-xs text-slate-600">
                        {getZoneByCode(c.zoneCode)?.name || c.zoneCode}
                      </td>
                      <td className="px-3 py-2.5 text-xs">
                        <span className="inline-flex rounded-full bg-slate-100 px-2 py-0.5 font-medium text-slate-700">
                          {UI_CONFIG.statusLabels.websiteStatus[c.websiteStatus] ||
                            c.websiteStatus}
                        </span>
                        {c.websiteDomain && (
                          <div className="mt-1 text-slate-600">{c.websiteDomain}</div>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-xs">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 font-semibold ${
                            gmailCount > 0
                              ? 'bg-emerald-50 text-emerald-800'
                              : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {gmailCount} {UI_CONFIG.vipAdmin.gmailCountSuffix}
                        </span>
                        {c.publicGmail && (
                          <div className="mt-1 font-medium text-[#1D4ED8]">
                            {c.publicGmail}
                          </div>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-xs">
                        <div className="flex flex-col gap-1">
                          {c.googleMapsUrl && (
                            <a
                              href={c.googleMapsUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 font-medium text-[#1D4ED8] hover:underline"
                            >
                              <span>{UI_CONFIG.vipAdmin.openMapsBtn}</span>
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                          {c.website && (
                            <a
                              href={c.website}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 font-medium text-slate-700 hover:underline"
                            >
                              <span>Website</span>
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Pipeline Runs & Safe Rollback */}
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
        <h2 className="text-base font-semibold text-[#0F172A]">
          {UI_CONFIG.vipAdmin.runsTitle} ({runs.length})
        </h2>

        {preview && (
          <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
            <h3 className="font-semibold">
              {UI_CONFIG.vipAdmin.rollbackPreviewTitle}:{' '}
              <span className="font-mono text-xs">{preview.runId}</span>
            </h3>
            <ul className="mt-2 space-y-1 text-xs">
              <li>
                {UI_CONFIG.vipAdmin.rollbackPreviewCompanies}{' '}
                <strong>{preview.companiesAffected}</strong>
              </li>
              <li>
                {UI_CONFIG.vipAdmin.rollbackPreviewLeads}{' '}
                <strong>{preview.leadsAffected}</strong>
              </li>
              <li>
                {UI_CONFIG.vipAdmin.rollbackPreviewGmails}{' '}
                <strong>{preview.gmailContactsAffected}</strong>
              </li>
              <li>
                {UI_CONFIG.vipAdmin.rollbackPreviewProtected}{' '}
                <strong>
                  {preview.protectedEnrichedLeads + preview.protectedGmailContacts}
                </strong>
              </li>
            </ul>
            {preview.warning && <p className="mt-2 text-xs text-amber-900">{preview.warning}</p>}
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void handleConfirmRollback()}
                disabled={rollingBack}
                className="min-h-[44px] rounded-lg bg-rose-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-rose-800 disabled:opacity-50"
              >
                {UI_CONFIG.vipAdmin.confirmRollbackBtn}
              </button>
              <button
                type="button"
                onClick={() => setPreview(null)}
                className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3.5 py-2 text-xs font-medium text-[#0F172A] hover:bg-slate-50"
              >
                {UI_CONFIG.vipAdmin.cancelRollbackBtn}
              </button>
            </div>
          </div>
        )}

        <div className="touch-scroll-x mt-3 overflow-x-auto rounded-lg border border-[#E2E8F0]">
          <table className="min-w-full divide-y divide-[#E2E8F0] text-left text-sm">
            <thead className="bg-[#F8FAFC] text-xs font-semibold text-slate-600">
              <tr>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.vipAdmin.rollbackCols.runId}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.vipAdmin.rollbackCols.stage}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.vipAdmin.rollbackCols.zones}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.vipAdmin.rollbackCols.status}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.vipAdmin.rollbackCols.createdAt}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.vipAdmin.rollbackCols.action}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0] bg-[#FFFFFF]">
              {runs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-3 py-4 text-center text-slate-500">
                    {UI_CONFIG.vipAdmin.runsEmpty}
                  </td>
                </tr>
              ) : (
                runs.map((run) => (
                  <tr key={run.id}>
                    <td className="whitespace-nowrap px-3 py-2.5 font-mono text-xs text-[#0F172A]">
                      {run.id.slice(0, 8)}...
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5">
                      {UI_CONFIG.statusLabels.runStage[run.stage] || run.stage}
                    </td>
                    <td className="px-3 py-2.5 text-xs text-slate-600">
                      {formatZones(run.zoneCodesJson)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5">
                      <span
                        className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${
                          run.status === 'COMPLETED'
                            ? 'bg-emerald-50 text-emerald-800'
                            : run.status === 'ROLLED_BACK'
                              ? 'bg-amber-50 text-amber-800'
                              : run.status === 'FAILED'
                                ? 'bg-rose-50 text-rose-800'
                                : 'bg-blue-50 text-[#1D4ED8]'
                        }`}
                      >
                        {UI_CONFIG.statusLabels.runStatus[run.status] || run.status}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-xs text-slate-600">
                      {new Date(run.createdAt).toLocaleString('vi-VN')}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5">
                      {run.status !== 'ROLLED_BACK' ? (
                        <button
                          type="button"
                          onClick={() => void handlePreviewRollback(run.id)}
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-2.5 py-1 text-xs font-medium text-[#0F172A] hover:bg-slate-50"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          <span>{UI_CONFIG.vipAdmin.previewRollbackBtn}</span>
                        </button>
                      ) : (
                        <span className="text-xs text-slate-400">-</span>
                      )}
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
