'use client';

import React, { useState } from 'react';
import { RefreshCw, RotateCcw, Zap } from 'lucide-react';
import { getZoneByCode } from '@/config/duc-hoa-zones';
import { UI_CONFIG } from '@/config/ui-config';

export interface EnrichmentJobRow {
  id: string;
  requestId: string;
  runId: string;
  batchSize: number;
  status: string;
  creditsBefore: number | null;
  creditsAfter: number | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface WebhookEventRow {
  id: string;
  requestId: string;
  processed: boolean;
  errorLog: string | null;
  receivedAt: string;
  processedAt: string | null;
}

export interface PipelineRunRow {
  id: string;
  stage: string;
  zoneCodesJson: string;
  status: string;
  summaryJson: string;
  createdAt: string;
}

interface RollbackPreview {
  runId: string;
  companiesAffected: number;
  leadsAffected: number;
  protectedEnrichedLeads: number;
  warning: string | null;
}

interface JobsRollbackTabProps {
  mode: 'MOCK' | 'LIVE';
  jobs: EnrichmentJobRow[];
  webhooks: WebhookEventRow[];
  runs: PipelineRunRow[];
  onActionComplete: () => Promise<void>;
  onNotify: (type: 'success' | 'error', message: string) => void;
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

export function JobsRollbackTab({
  mode,
  jobs,
  webhooks,
  runs,
  onActionComplete,
  onNotify,
}: JobsRollbackTabProps) {
  const [processingWebhooks, setProcessingWebhooks] = useState(false);
  const [triggeringMockId, setTriggeringMockId] = useState<string | null>(null);
  const [preview, setPreview] = useState<RollbackPreview | null>(null);
  const [rollingBack, setRollingBack] = useState(false);

  const handleProcessPending = async () => {
    setProcessingWebhooks(true);
    try {
      const res = await fetch('/api/webhooks/process-pending', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      onNotify('success', UI_CONFIG.messages.webhookProcessedSuccess);
      await onActionComplete();
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : UI_CONFIG.errors.networkError
      );
    } finally {
      setProcessingWebhooks(false);
    }
  };

  const handleTriggerMockCallback = async (requestId: string) => {
    setTriggeringMockId(requestId);
    try {
      const res = await fetch('/api/webhooks/mock-callback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      onNotify('success', UI_CONFIG.messages.mockCallbackSuccess);
      await onActionComplete();
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : UI_CONFIG.errors.networkError
      );
    } finally {
      setTriggeringMockId(null);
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
      onNotify(
        'error',
        err instanceof Error ? err.message : UI_CONFIG.errors.networkError
      );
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
      onNotify(
        'error',
        err instanceof Error ? err.message : UI_CONFIG.errors.networkError
      );
    } finally {
      setRollingBack(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Enrichment Jobs */}
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
        <h2 className="text-base font-semibold text-[#0F172A]">
          {UI_CONFIG.jobsRollback.jobsTitle} ({jobs.length})
        </h2>

        <div className="touch-scroll-x mt-3 overflow-x-auto rounded-lg border border-[#E2E8F0]">
          <table className="min-w-full divide-y divide-[#E2E8F0] text-left text-sm">
            <thead className="bg-[#F8FAFC] text-xs font-semibold text-slate-600">
              <tr>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.jobsRollback.jobCols.requestId}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.jobsRollback.jobCols.batchSize}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.jobsRollback.jobCols.credits}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.jobsRollback.jobCols.status}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.jobsRollback.jobCols.createdAt}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.jobsRollback.jobCols.action}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0] bg-[#FFFFFF]">
              {jobs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-3 py-4 text-center text-slate-500">
                    {UI_CONFIG.jobsRollback.jobsEmpty}
                  </td>
                </tr>
              ) : (
                jobs.map((job) => (
                  <tr key={job.id}>
                    <td className="whitespace-nowrap px-3 py-2.5 font-mono text-xs text-[#0F172A]">
                      {job.requestId}
                    </td>
                    <td className="px-3 py-2.5">{job.batchSize}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-slate-600">
                      {job.creditsBefore ?? '-'} / {job.creditsAfter ?? '-'}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5">
                      <span
                        className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${
                          job.status === 'PROCESSED'
                            ? 'bg-emerald-50 text-emerald-800'
                            : job.status === 'FAILED'
                              ? 'bg-rose-50 text-rose-800'
                              : 'bg-blue-50 text-[#1D4ED8]'
                        }`}
                      >
                        {UI_CONFIG.statusLabels.jobStatus[job.status] || job.status}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-xs text-slate-600">
                      {new Date(job.createdAt).toLocaleString('vi-VN')}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5">
                      {mode === 'MOCK' && job.status !== 'PROCESSED' ? (
                        <button
                          type="button"
                          onClick={() => handleTriggerMockCallback(job.requestId)}
                          disabled={triggeringMockId === job.requestId}
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-medium text-[#1D4ED8] hover:bg-blue-100 disabled:opacity-50"
                        >
                          <Zap className="h-3.5 w-3.5" />
                          <span>{UI_CONFIG.jobsRollback.triggerMockCallbackBtn}</span>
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

      {/* Webhook Events */}
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h2 className="text-base font-semibold text-[#0F172A]">
            {UI_CONFIG.jobsRollback.webhooksTitle} ({webhooks.length})
          </h2>
          <button
            type="button"
            onClick={handleProcessPending}
            disabled={processingWebhooks}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-xs font-medium text-[#0F172A] hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${processingWebhooks ? 'animate-spin' : ''}`} />
            <span>
              {processingWebhooks
                ? UI_CONFIG.jobsRollback.processingBtn
                : UI_CONFIG.jobsRollback.processPendingBtn}
            </span>
          </button>
        </div>

        <div className="touch-scroll-x mt-3 overflow-x-auto rounded-lg border border-[#E2E8F0]">
          <table className="min-w-full divide-y divide-[#E2E8F0] text-left text-sm">
            <thead className="bg-[#F8FAFC] text-xs font-semibold text-slate-600">
              <tr>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.jobsRollback.webhookCols.requestId}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.jobsRollback.webhookCols.processed}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.jobsRollback.webhookCols.receivedAt}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.jobsRollback.webhookCols.processedAt}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.jobsRollback.webhookCols.error}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0] bg-[#FFFFFF]">
              {webhooks.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-3 py-4 text-center text-slate-500">
                    {UI_CONFIG.jobsRollback.webhooksEmpty}
                  </td>
                </tr>
              ) : (
                webhooks.map((evt) => (
                  <tr key={evt.id}>
                    <td className="whitespace-nowrap px-3 py-2.5 font-mono text-xs text-[#0F172A]">
                      {evt.requestId}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5">
                      <span
                        className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${
                          evt.processed
                            ? 'bg-emerald-50 text-emerald-800'
                            : 'bg-amber-50 text-amber-800'
                        }`}
                      >
                        {evt.processed
                          ? UI_CONFIG.jobsRollback.webhookProcessedYes
                          : UI_CONFIG.jobsRollback.webhookProcessedNo}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-xs text-slate-600">
                      {new Date(evt.receivedAt).toLocaleString('vi-VN')}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-xs text-slate-600">
                      {evt.processedAt
                        ? new Date(evt.processedAt).toLocaleString('vi-VN')
                        : '-'}
                    </td>
                    <td className="px-3 py-2.5 text-xs text-rose-700">
                      {evt.errorLog || '-'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Pipeline Runs & Safe Rollback */}
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
        <h2 className="text-base font-semibold text-[#0F172A]">
          {UI_CONFIG.jobsRollback.runsTitle} ({runs.length})
        </h2>

        {preview && (
          <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
            <h3 className="font-semibold">
              {UI_CONFIG.jobsRollback.rollbackPreviewTitle}:{' '}
              <span className="font-mono text-xs">{preview.runId}</span>
            </h3>
            <ul className="mt-2 space-y-1">
              <li>
                {UI_CONFIG.jobsRollback.rollbackPreviewCompanies}{' '}
                <strong>{preview.companiesAffected}</strong>
              </li>
              <li>
                {UI_CONFIG.jobsRollback.rollbackPreviewLeads}{' '}
                <strong>{preview.leadsAffected}</strong>
              </li>
              <li>
                {UI_CONFIG.jobsRollback.rollbackPreviewProtected}{' '}
                <strong>{preview.protectedEnrichedLeads}</strong>
              </li>
            </ul>
            <p className="mt-2 text-xs text-amber-900">
              {preview.warning || UI_CONFIG.jobsRollback.rollbackProtectedNote}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleConfirmRollback}
                disabled={rollingBack}
                className="min-h-[44px] rounded-lg bg-rose-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-rose-800 disabled:opacity-50"
              >
                {UI_CONFIG.jobsRollback.confirmRollbackBtn}
              </button>
              <button
                type="button"
                onClick={() => setPreview(null)}
                className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3.5 py-2 text-xs font-medium text-[#0F172A] hover:bg-slate-50"
              >
                {UI_CONFIG.jobsRollback.cancelRollbackBtn}
              </button>
            </div>
          </div>
        )}

        <div className="touch-scroll-x mt-3 overflow-x-auto rounded-lg border border-[#E2E8F0]">
          <table className="min-w-full divide-y divide-[#E2E8F0] text-left text-sm">
            <thead className="bg-[#F8FAFC] text-xs font-semibold text-slate-600">
              <tr>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.jobsRollback.runCols.runId}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.jobsRollback.runCols.stage}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.jobsRollback.runCols.zones}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.jobsRollback.runCols.status}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.jobsRollback.runCols.createdAt}
                </th>
                <th className="whitespace-nowrap px-3 py-2.5">
                  {UI_CONFIG.jobsRollback.runCols.action}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0] bg-[#FFFFFF]">
              {runs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-3 py-4 text-center text-slate-500">
                    {UI_CONFIG.jobsRollback.runsEmpty}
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
                          onClick={() => handlePreviewRollback(run.id)}
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-2.5 py-1 text-xs font-medium text-[#0F172A] hover:bg-slate-50"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          <span>{UI_CONFIG.jobsRollback.previewRollbackBtn}</span>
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
