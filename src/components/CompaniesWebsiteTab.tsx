'use client';

import React, { useState } from 'react';
import { UI_CONFIG } from '@/config/ui-config';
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
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <h2 className="text-base font-semibold text-[#0F172A]">
          {UI_CONFIG.companies.title} ({sites.length})
        </h2>
        <button
          type="button"
          disabled={retryingDeadDns || webDeadCount === 0}
          onClick={() => void handleRetryDeadDns()}
          className="inline-flex min-h-[40px] items-center justify-center rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
        >
          {retryingDeadDns
            ? UI_CONFIG.companies.retryingDeadDnsBtn
            : `${UI_CONFIG.companies.retryDeadDnsBtn} (${webDeadCount})`}
        </button>
      </div>

      {/* Filters */}
      <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => onChangeSearch(e.target.value)}
          placeholder={UI_CONFIG.companies.searchPlaceholder}
          className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-base text-[#0F172A] sm:text-sm"
        />

        <select
          value={sourceFilter}
          onChange={(e) => onChangeSource(e.target.value)}
          className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-base text-[#0F172A] sm:text-sm"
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
          className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-base text-[#0F172A] sm:text-sm"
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
          className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-base text-[#0F172A] sm:text-sm"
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
          className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-base text-[#0F172A] sm:text-sm"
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
      <div className="touch-scroll-x mt-4 overflow-x-auto">
        {sites.length === 0 ? (
          <p className="rounded-lg border border-dashed border-[#E2E8F0] p-6 text-center text-sm text-slate-500">
            {UI_CONFIG.companies.empty}
          </p>
        ) : (
          <table className="w-full min-w-[820px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-slate-600">
                <th className="px-3 py-2.5 font-semibold">{UI_CONFIG.companies.cols.company}</th>
                <th className="px-3 py-2.5 font-semibold">
                  {UI_CONFIG.companies.cols.regionCategory}
                </th>
                <th className="px-3 py-2.5 font-semibold">{UI_CONFIG.companies.cols.website}</th>
                <th className="px-3 py-2.5 font-semibold">{UI_CONFIG.companies.cols.crawlResult}</th>
                <th className="px-3 py-2.5 font-semibold">{UI_CONFIG.companies.cols.emailsFound}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              {sites.map((site) => {
                const statusBadge =
                  site.webCrawlStatus === 'DONE_HAS_GMAIL'
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : site.webCrawlStatus === 'DONE_WORK_EMAIL_ONLY'
                      ? 'bg-blue-50 text-[#1D4ED8] border-blue-200'
                      : site.webCrawlStatus === 'WEB_DEAD'
                        ? 'bg-rose-50 text-rose-800 border-rose-200'
                        : 'bg-slate-100 text-slate-700 border-slate-200';

                return (
                  <tr key={site.id} className="align-top hover:bg-slate-50">
                    <td className="px-3 py-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-[#0F172A]">{site.companyName}</span>
                        {site.sourceDirectory && (
                          <span className="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">
                            {UI_CONFIG.companies.sourceDirectoryLabels[site.sourceDirectory] ||
                              site.sourceDirectory}
                          </span>
                        )}
                      </div>
                      {site.phone && <div className="mt-0.5 text-slate-600">{site.phone}</div>}
                      {site.address && (
                        <div className="mt-0.5 max-w-xs text-[11px] text-slate-500">
                          {site.address}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-3 text-slate-700">
                      <div className="font-medium">{site.regionName}</div>
                      <div className="mt-0.5 text-[11px] text-slate-500">{site.categoryName}</div>
                    </td>
                    <td className="px-3 py-3 space-y-1">
                      {site.websiteUrl ? (
                        <div>
                          <a
                            href={site.websiteUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 font-semibold text-[#1D4ED8] hover:underline"
                          >
                            <span>{site.cleanDomain}</span>
                            <ExternalLinkIcon />
                          </a>
                        </div>
                      ) : (
                        <span className="text-slate-400">
                          {site.rawWebsiteUrl || 'Không có website riêng'}
                        </span>
                      )}
                      <div>
                        <a
                          href={site.tv247ListingUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-[#0F172A]"
                        >
                          <span>{UI_CONFIG.companies.openTv247Btn}</span>
                          <ExternalLinkIcon />
                        </a>
                      </div>
                    </td>
                    <td className="px-3 py-3">
                      <span
                        className={`inline-block rounded-md border px-2 py-0.5 text-[11px] font-semibold ${statusBadge}`}
                      >
                        {UI_CONFIG.statusLabels.webCrawlStatus[site.webCrawlStatus] ||
                          site.webCrawlStatus}
                      </span>
                      <div className="mt-1 text-[11px] text-slate-600">
                        {site.httpStatus !== null ? `HTTP ${site.httpStatus}` : '-'} |{' '}
                        {UI_CONFIG.companies.subpagesLabel} {site.subpagesScanned}
                      </div>
                      {site.errorNote && (
                        <div className="mt-0.5 max-w-[200px] text-[11px] text-rose-700">
                          {site.errorNote}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-3">
                      {site.gmails.length > 0 && (
                        <div className="space-y-1">
                          {site.gmails.map((g) => (
                            <div key={g.id} className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                  g.emailType === 'CORPORATE'
                                    ? 'bg-blue-50 text-[#1D4ED8]'
                                    : g.emailType === 'GMAIL'
                                      ? 'bg-emerald-50 text-emerald-700'
                                      : 'bg-slate-100 text-slate-700'
                                }`}
                              >
                                {UI_CONFIG.statusLabels.emailType[g.emailType] || g.emailType}
                              </span>
                              <span
                                className={`font-semibold ${
                                  g.emailType === 'CORPORATE'
                                    ? 'text-[#1D4ED8]'
                                    : 'text-emerald-700'
                                }`}
                              >
                                {g.email}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                      {site.workEmailsNote && site.gmails.length === 0 && (
                        <div className="mt-1 text-[11px] text-slate-600">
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
