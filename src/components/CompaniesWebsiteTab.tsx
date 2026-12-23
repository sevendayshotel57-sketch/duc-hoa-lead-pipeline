'use client';

import React, { useState } from 'react';
import { UI_CONFIG } from '@/config/ui-config';
import { getSafeDisplayWebsite } from '@/lib/ui-formatters';
import type { BusinessSiteData } from '@/types/tv247';
import { ExternalLinkIcon } from '@/components/Icons';

interface CompaniesWebsiteTabProps {
  sites: BusinessSiteData[];
  webDeadCount?: number;
  sourceFilter: string;
  regionFilter: string;
  categoryFilter: string;
  statusFilter: string;
  searchQuery: string;
  regionOptions: string[];
  categoryOptions: string[];
  onChangeSource: (v: string) => void;
  onChangeRegion: (v: string) => void;
  onChangeCategory: (v: string) => void;
  onChangeStatus: (v: string) => void;
  onChangeSearch: (v: string) => void;
  onRefreshDashboard?: () => Promise<void>;
  onNotify?: (type: 'success' | 'error', message: string) => void;
}

const SITE_STATUS_KEYS = [
  'DONE_HAS_GMAIL',
  'DONE_WORK_EMAIL_ONLY',
  'DONE_NO_EMAIL',
  'WEB_DEAD',
  'PENDING',
  'NO_WEBSITE',
  'SOCIAL_SKIPPED',
];

export function CompaniesWebsiteTab({
  sites,
  webDeadCount = 0,
  sourceFilter,
  regionFilter,
  categoryFilter,
  statusFilter,
  searchQuery,
  regionOptions,
  categoryOptions,
  onChangeSource,
  onChangeRegion,
  onChangeCategory,
  onChangeStatus,
  onChangeSearch,
  onRefreshDashboard,
  onNotify,
}: CompaniesWebsiteTabProps) {
  const [retryingDeadDns, setRetryingDeadDns] = useState(false);

  const handleRetryDeadDns = async () => {
    setRetryingDeadDns(true);
    try {
      const res = await fetch('/api/scraper/retry-dead-dns', { method: 'POST' });
      const data = (await res.json()) as { message?: string; error?: string };
      if (!res.ok) {
        throw new Error(data.error || UI_CONFIG.errors.genericError);
      }
      if (data.message) {
        onNotify?.('success', data.message);
      }
      await onRefreshDashboard?.();
    } catch (err) {
      onNotify?.('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setRetryingDeadDns(false);
    }
  };

  return (
    <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
      {/* Compact 1-Row Filter & Recovery Bar */}
      <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
        <h2 className="shrink-0 text-sm font-semibold text-[#0F172A] sm:text-base">
          {UI_CONFIG.companies.title}{' '}
          <span className="font-normal text-[#64748B]">({sites.length})</span>
        </h2>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={retryingDeadDns || webDeadCount === 0}
            onClick={() => void handleRetryDeadDns()}
            className="inline-flex min-h-[38px] items-center justify-center rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
          >
            {retryingDeadDns
              ? UI_CONFIG.companies.retryingDeadDnsBtn
              : `${UI_CONFIG.companies.retryDeadDnsBtn} (${webDeadCount.toLocaleString('vi-VN')})`}
          </button>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => onChangeSearch(e.target.value)}
          placeholder={UI_CONFIG.companies.searchPlaceholder}
          className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-base text-[#0F172A] sm:text-sm"
        />

        <select
          value={sourceFilter}
          onChange={(e) => onChangeSource(e.target.value)}
          className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-1.5 text-base text-[#0F172A] sm:text-sm"
        >
          {UI_CONFIG.companies.sourceOptions.map((opt) => (
            <option key={opt.code} value={opt.code}>
              {opt.label}
            </option>
          ))}
        </select>

        <select
          value={regionFilter}
          onChange={(e) => onChangeRegion(e.target.value)}
          className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-1.5 text-base text-[#0F172A] sm:text-sm"
        >
          <option value="ALL">
            {UI_CONFIG.companies.filterRegion}: {UI_CONFIG.companies.allOption}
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
          className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-1.5 text-base text-[#0F172A] sm:text-sm"
        >
          <option value="ALL">
            {UI_CONFIG.companies.filterCategory}: {UI_CONFIG.companies.allOption}
          </option>
          {categoryOptions.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>

        <select
          value={statusFilter}
          onChange={(e) => onChangeStatus(e.target.value)}
          className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-1.5 text-base text-[#0F172A] sm:text-sm"
        >
          <option value="ALL">
            {UI_CONFIG.companies.filterStatus}: {UI_CONFIG.companies.allOption}
          </option>
          {SITE_STATUS_KEYS.map((st) => (
            <option key={st} value={st}>
              {UI_CONFIG.statusLabels.webCrawlStatus[st] || st}
            </option>
          ))}
        </select>
      </div>

      {/* Table */}
      <div className="touch-scroll-x mt-3 overflow-x-auto">
        {sites.length === 0 ? (
          <p className="rounded-lg border border-dashed border-[#E2E8F0] p-6 text-center text-sm text-[#64748B]">
            {UI_CONFIG.companies.empty}
          </p>
        ) : (
          <table className="w-full min-w-[820px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[#64748B]">
                <th className="px-3 py-2 font-semibold">{UI_CONFIG.companies.cols.company}</th>
                <th className="px-3 py-2 font-semibold">
                  {UI_CONFIG.companies.cols.regionCategory}
                </th>
                <th className="px-3 py-2 font-semibold">{UI_CONFIG.companies.cols.website}</th>
                <th className="px-3 py-2 font-semibold">{UI_CONFIG.companies.cols.crawlResult}</th>
                <th className="px-3 py-2 font-semibold">{UI_CONFIG.companies.cols.emailsFound}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              {sites.map((site) => {
                const statusBadge =
                  site.webCrawlStatus === 'DONE_HAS_GMAIL'
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : site.webCrawlStatus === 'DONE_WORK_EMAIL_ONLY'
                      ? 'bg-blue-50 text-blue-700 border-blue-200'
                      : site.webCrawlStatus === 'WEB_DEAD'
                        ? 'bg-rose-50 text-rose-800 border-rose-200'
                        : 'bg-slate-50 text-slate-600 border-[#E2E8F0]';

                const safeWeb =
                  getSafeDisplayWebsite(site.websiteUrl) ??
                  getSafeDisplayWebsite(site.rawWebsiteUrl);
                const safeListing = getSafeDisplayWebsite(site.tv247ListingUrl);

                return (
                  <tr key={site.id} className="align-top hover:bg-slate-50/70">
                    <td className="px-3 py-2.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-[#0F172A]">{site.companyName}</span>
                        {site.sourceDirectory && (
                          <span className="rounded border border-[#E2E8F0] bg-[#F8FAFC] px-1.5 py-0.5 text-[10px] font-medium text-[#64748B]">
                            {UI_CONFIG.companies.sourceDirectoryLabels[site.sourceDirectory] ||
                              site.sourceDirectory}
                          </span>
                        )}
                      </div>
                      {site.phone && <div className="mt-0.5 text-[#64748B]">{site.phone}</div>}
                      {site.address && (
                        <div className="mt-0.5 max-w-xs truncate text-[11px] text-[#64748B]" title={site.address}>
                          {site.address}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-slate-700">
                      <div className="font-medium">{site.regionName}</div>
                      <div className="mt-0.5 text-[11px] text-[#64748B]">{site.categoryName}</div>
                    </td>
                    <td className="space-y-1 px-3 py-2.5">
                      {safeWeb ? (
                        <div>
                          <a
                            href={safeWeb.href}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 font-medium text-blue-700 hover:underline"
                          >
                            <span>{safeWeb.label}</span>
                            <ExternalLinkIcon />
                          </a>
                        </div>
                      ) : (
                        <span className="text-[#64748B]">
                          {UI_CONFIG.companies.noWebsiteLabel}
                        </span>
                      )}
                      {safeListing && (
                        <div>
                          <a
                            href={safeListing.href}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] text-[#64748B] hover:text-[#0F172A]"
                          >
                            <span>{UI_CONFIG.companies.openTv247Btn}</span>
                            <ExternalLinkIcon />
                          </a>
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={`inline-block rounded-md border px-2 py-0.5 text-[11px] font-medium ${statusBadge}`}
                      >
                        {UI_CONFIG.statusLabels.webCrawlStatus[site.webCrawlStatus] ||
                          site.webCrawlStatus}
                      </span>
                      <div className="mt-1 text-[11px] text-[#64748B]">
                        {site.httpStatus !== null ? `HTTP ${site.httpStatus}` : '-'} |{' '}
                        {UI_CONFIG.companies.subpagesLabel} {site.subpagesScanned}
                      </div>
                      {site.errorNote && (
                        <div className="mt-0.5 max-w-[200px] truncate text-[11px] text-rose-700" title={site.errorNote}>
                          {site.errorNote}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      {site.gmails.length > 0 && (
                        <div className="space-y-1">
                          {site.gmails.map((g) => (
                            <div key={g.id} className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                                  g.emailType === 'CORPORATE'
                                    ? 'border-blue-200 bg-blue-50 text-blue-700'
                                    : g.emailType === 'GMAIL'
                                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                      : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#64748B]'
                                }`}
                              >
                                {UI_CONFIG.statusLabels.emailType[g.emailType] || g.emailType}
                              </span>
                              <span className="font-medium text-[#0F172A]">{g.email}</span>
                            </div>
                          ))}
                        </div>
                      )}
                      {site.workEmailsNote && site.gmails.length === 0 && (
                        <div className="mt-1 text-[11px] text-[#64748B]">
                          <span className="font-medium">{UI_CONFIG.companies.workEmailsLabel}</span>{' '}
                          {site.workEmailsNote}
                        </div>
                      )}
                      {site.gmails.length === 0 && !site.workEmailsNote && (
                        <span className="text-slate-400">-</span>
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
  );
}
