'use client';

import React from 'react';
import { UI_CONFIG } from '@/config/ui-config';
import type { FunnelStatsData } from '@/types/tv247';
import { DownloadIcon, RefreshIcon } from '@/components/Icons';

interface FunnelHeaderProps {
  funnel: FunnelStatsData;
  refreshing: boolean;
  onRefresh: () => void;
  exportCsvHref: string;
  exportXlsxHref: string;
}

export function FunnelHeader({
  funnel,
  refreshing,
  onRefresh,
  exportCsvHref,
  exportXlsxHref,
}: FunnelHeaderProps) {
  const websiteRate =
    funnel.totalCompanies > 0
      ? Math.round((funnel.withWebsiteCount / funnel.totalCompanies) * 100)
      : 0;

  return (
    <header className="border-b border-[#E2E8F0] bg-[#FFFFFF]">
      <div className="mx-auto max-w-7xl px-3 py-4 sm:px-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <h1 className="text-lg font-bold tracking-tight text-[#0F172A] sm:text-xl">
              {UI_CONFIG.app.title}
            </h1>
            <p className="mt-1 text-xs text-slate-600 sm:text-sm">
              {UI_CONFIG.app.subtitle}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={refreshing}
              onClick={onRefresh}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs font-semibold text-[#0F172A] hover:bg-slate-100 disabled:opacity-50"
            >
              <RefreshIcon className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
              <span>{UI_CONFIG.funnel.refreshBtn}</span>
            </button>

            <a
              href={exportCsvHref}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-xs font-semibold text-[#0F172A] hover:bg-slate-50"
            >
              <DownloadIcon className="h-4 w-4 text-slate-700" />
              <span>{UI_CONFIG.funnel.exportCsvBtn}</span>
            </a>

            <a
              href={exportXlsxHref}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg bg-[#1D4ED8] px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700"
            >
              <DownloadIcon className="h-4 w-4" />
              <span>{UI_CONFIG.funnel.exportXlsxBtn}</span>
            </a>
          </div>
        </div>

        <div className="mt-4">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
            {UI_CONFIG.funnel.title}
          </p>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
              <div className="text-xs font-medium text-slate-600">
                {UI_CONFIG.funnel.step1Title}
              </div>
              <div className="mt-1 text-2xl font-bold text-[#0F172A]">
                {funnel.totalCompanies.toLocaleString('vi-VN')}
              </div>
              <div className="mt-1 text-xs text-slate-500">
                {UI_CONFIG.funnel.step1SubPrefix} {funnel.batchesCount}
              </div>
            </div>

            <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
              <div className="text-xs font-medium text-slate-600">
                {UI_CONFIG.funnel.step2Title}
              </div>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="text-2xl font-bold text-[#1D4ED8]">
                  {funnel.withWebsiteCount.toLocaleString('vi-VN')}
                </span>
                <span className="rounded bg-blue-50 px-1.5 py-0.5 text-xs font-semibold text-[#1D4ED8]">
                  {websiteRate}% {UI_CONFIG.funnel.step2RateSuffix}
                </span>
              </div>
              <div className="mt-1 text-xs text-slate-500">
                Chờ cào: {funnel.pendingWebsitesCount} | Lỗi: {funnel.webDeadCount}
              </div>
            </div>

            <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
              <div className="text-xs font-medium text-slate-600">
                {UI_CONFIG.funnel.step3Title}
              </div>
              <div className="mt-1 text-2xl font-bold text-[#0F172A]">
                {funnel.totalGmailsCount.toLocaleString('vi-VN')}
              </div>
              <div className="mt-1 text-xs text-slate-700">
                <span className="font-semibold text-[#1D4ED8]">
                  {funnel.corporateEmailsCount.toLocaleString('vi-VN')} {UI_CONFIG.funnel.step3SubCorp}
                </span>{' '}
                |{' '}
                <span className="font-semibold text-emerald-700">
                  {funnel.gmailOnlyCount.toLocaleString('vi-VN')} {UI_CONFIG.funnel.step3SubGmail}
                </span>
                {funnel.otherProviderEmailsCount > 0 && (
                  <span> | {UI_CONFIG.funnel.step3SubOther} {funnel.otherProviderEmailsCount}</span>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-3.5">
              <div className="text-xs font-medium text-emerald-800">
                {UI_CONFIG.funnel.step4Title}
              </div>
              <div className="mt-1 text-2xl font-bold text-emerald-700">
                {funnel.usableEmailsCount.toLocaleString('vi-VN')}
              </div>
              <div className="mt-1 text-xs text-slate-600">
                {UI_CONFIG.funnel.step4SubLivePrefix} {funnel.liveGmailsCount} |{' '}
                {UI_CONFIG.funnel.step4SubMxPrefix}{' '}
                {funnel.catchAllEmailsCount + funnel.syntaxMxOkCount} |{' '}
                {UI_CONFIG.funnel.step4SubDeadPrefix} {funnel.deadGmailsCount}
              </div>
            </div>
          </div>
        </div>
      </div>
    </header>
  );
}
