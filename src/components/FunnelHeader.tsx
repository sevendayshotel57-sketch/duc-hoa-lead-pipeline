'use client';

import React from 'react';
import { UI_CONFIG, UI_VISIBILITY_FLAGS } from '@/config/ui-config';
import type { FunnelStatsData } from '@/types/tv247';
import { DownloadIcon, RefreshIcon } from '@/components/Icons';

interface FunnelHeaderProps {
  funnel: FunnelStatsData;
  refreshing: boolean;
  onRefresh: () => void;
  exportCsvHref?: string;
  exportXlsxHref?: string;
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
  const totalRaw = funnel.totalRawGmailsCount ?? funnel.totalGmailsCount;

  return (
    <header className="border-b border-[#E2E8F0] bg-[#FFFFFF]">
      <div className="mx-auto max-w-7xl px-3 py-3 sm:px-6 sm:py-4">
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <h1 className="truncate text-base font-bold tracking-tight text-[#0F172A] sm:text-lg">
              {UI_CONFIG.app.title}
            </h1>
            <p className="mt-0.5 truncate text-xs text-[#64748B]">
              {UI_CONFIG.app.subtitle}
            </p>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={refreshing}
              onClick={onRefresh}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshIcon className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>{UI_CONFIG.funnel.refreshBtn}</span>
            </button>

            {UI_VISIBILITY_FLAGS.showHeaderLegacyExportButtons && exportCsvHref && (
              <a
                href={exportCsvHref}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <DownloadIcon className="h-3.5 w-3.5" />
                <span>{UI_CONFIG.funnel.exportCsvBtn}</span>
              </a>
            )}

            {UI_VISIBILITY_FLAGS.showHeaderLegacyExportButtons && exportXlsxHref && (
              <a
                href={exportXlsxHref}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <DownloadIcon className="h-3.5 w-3.5" />
                <span>{UI_CONFIG.funnel.exportXlsxBtn}</span>
              </a>
            )}
          </div>
        </div>

        <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
            <div className="text-[11px] font-medium text-[#64748B]">
              {UI_CONFIG.funnel.step1Title}
            </div>
            <div className="mt-1 text-xl font-bold text-[#0F172A] sm:text-2xl">
              {funnel.totalCompanies.toLocaleString('vi-VN')}
            </div>
            <div className="mt-0.5 text-[11px] text-[#64748B]">
              {UI_CONFIG.funnel.step1SubPrefix} {funnel.batchesCount}
            </div>
          </div>

          <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
            <div className="text-[11px] font-medium text-[#64748B]">
              {UI_CONFIG.funnel.step2Title}
            </div>
            <div className="mt-1 flex flex-wrap items-baseline gap-1.5">
              <span className="text-xl font-bold text-[#0F172A] sm:text-2xl">
                {funnel.withWebsiteCount.toLocaleString('vi-VN')}
              </span>
              <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700">
                {websiteRate}%
              </span>
            </div>
            <div className="mt-0.5 text-[11px] text-[#64748B]">
              Chờ cào: {funnel.pendingWebsitesCount.toLocaleString('vi-VN')} | Lỗi:{' '}
              {funnel.webDeadCount.toLocaleString('vi-VN')}
            </div>
          </div>

          <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
            <div className="text-[11px] font-medium text-[#64748B]">
              {UI_CONFIG.funnel.step3Title}
            </div>
            <div className="mt-1 text-xl font-bold text-[#0F172A] sm:text-2xl">
              {funnel.totalGmailsCount.toLocaleString('vi-VN')}
            </div>
            <div className="mt-0.5 text-[11px] text-[#64748B]">
              {UI_CONFIG.funnel.step3TotalRawPrefix}{' '}
              <strong className="font-semibold text-[#0F172A]">
                {totalRaw.toLocaleString('vi-VN')}
              </strong>{' '}
              | {UI_CONFIG.funnel.step3SubCorp}{' '}
              {funnel.corporateEmailsCount.toLocaleString('vi-VN')} |{' '}
              {UI_CONFIG.funnel.step3SubGmail}{' '}
              {funnel.gmailOnlyCount.toLocaleString('vi-VN')} |{' '}
              {UI_CONFIG.funnel.step3SubOther}{' '}
              {funnel.otherProviderEmailsCount.toLocaleString('vi-VN')}
            </div>
          </div>

          <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
            <div className="text-[11px] font-medium text-[#64748B]">
              {UI_CONFIG.funnel.step4Title}
            </div>
            <div className="mt-1 text-xl font-bold text-emerald-700 sm:text-2xl">
              {funnel.usableEmailsCount.toLocaleString('vi-VN')}
            </div>
            <div className="mt-0.5 text-[11px] text-[#64748B]">
              {UI_CONFIG.funnel.step4SubLivePrefix}{' '}
              {funnel.liveGmailsCount.toLocaleString('vi-VN')} |{' '}
              {UI_CONFIG.funnel.step4SubMxPrefix}{' '}
              {(funnel.catchAllEmailsCount + funnel.syntaxMxOkCount).toLocaleString('vi-VN')} |{' '}
              {UI_CONFIG.funnel.step4SubDeadPrefix}{' '}
              {funnel.deadGmailsCount.toLocaleString('vi-VN')} | Chờ KT:{' '}
              {funnel.unverifiedGmailsCount.toLocaleString('vi-VN')}
            </div>
          </div>
        </div>
      </div>
    </header>
  );
}
