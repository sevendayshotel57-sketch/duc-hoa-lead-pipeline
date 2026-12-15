'use client';

import React, { useState } from 'react';
import { MapPin, Search, Plus, Play, Terminal } from 'lucide-react';
import {
  ALL_ZONES,
  DEFAULT_MAPS_KEYWORDS,
  INDUSTRIAL_CLUSTERS,
  getZoneByCode,
} from '@/config/duc-hoa-zones';
import { FEATURE_FLAGS, UI_CONFIG } from '@/config/ui-config';

export interface CompanyRow {
  id: string;
  placeId: string;
  zoneCode: string;
  rawName: string;
  normalizedName: string;
  englishName: string | null;
  website: string | null;
  websiteDomain: string | null;
  publicGmail: string | null;
  status: string;
  createdAt: string;
}

export interface DashboardStats {
  totalCompanies: number;
  totalLeads: number;
  pendingLeads: number;
  inProgressLeads: number;
  enrichedLeads: number;
  validGmails: number;
}

interface ZoneControlTabProps {
  stats: DashboardStats;
  companies: CompanyRow[];
  selectedZones: string[];
  onChangeSelectedZones: (zones: string[]) => void;
  onActionComplete: () => Promise<void>;
  onNotify: (type: 'success' | 'error', message: string) => void;
}

export function ZoneControlTab({
  stats,
  companies,
  selectedZones,
  onChangeSelectedZones,
  onActionComplete,
  onNotify,
}: ZoneControlTabProps) {
  const [keywords, setKeywords] = useState<string[]>(DEFAULT_MAPS_KEYWORDS);
  const [activeKeywords, setActiveKeywords] = useState<string[]>(DEFAULT_MAPS_KEYWORDS);
  const [customKeyword, setCustomKeyword] = useState('');
  const [maxPagesPerQuery, setMaxPagesPerQuery] = useState(1);
  const [enableWebsiteScrape, setEnableWebsiteScrape] = useState<boolean>(
    FEATURE_FLAGS.enableWebsiteScrapeDefault
  );
  const [enableSignalHireSearch, setEnableSignalHireSearch] = useState<boolean>(
    FEATURE_FLAGS.enableSignalHireSearchDefault
  );
  const [runningStage1, setRunningStage1] = useState(false);
  const [runningStage2, setRunningStage2] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);

  const toggleZone = (zoneCode: string) => {
    if (selectedZones.includes(zoneCode)) {
      onChangeSelectedZones(selectedZones.filter((z) => z !== zoneCode));
    } else {
      onChangeSelectedZones([...selectedZones, zoneCode]);
    }
  };

  const toggleCluster = (clusterZoneCodes: string[]) => {
    const allChecked = clusterZoneCodes.every((c) => selectedZones.includes(c));
    if (allChecked) {
      onChangeSelectedZones(selectedZones.filter((z) => !clusterZoneCodes.includes(z)));
    } else {
      const merged = Array.from(new Set([...selectedZones, ...clusterZoneCodes]));
      onChangeSelectedZones(merged);
    }
  };

  const toggleKeyword = (kw: string) => {
    if (activeKeywords.includes(kw)) {
      setActiveKeywords(activeKeywords.filter((k) => k !== kw));
    } else {
      setActiveKeywords([...activeKeywords, kw]);
    }
  };

  const handleAddCustomKeyword = () => {
    const trimmed = customKeyword.trim();
    if (!trimmed) return;
    if (!keywords.includes(trimmed)) {
      setKeywords([...keywords, trimmed]);
    }
    if (!activeKeywords.includes(trimmed)) {
      setActiveKeywords([...activeKeywords, trimmed]);
    }
    setCustomKeyword('');
  };

  const appendLogs = (newEntries: string[]) => {
    const stamped = newEntries.map(
      (line) => `[${new Date().toLocaleTimeString('vi-VN')}] ${line}`
    );
    setLogs((prev) => [...stamped, ...prev].slice(0, 60));
  };

  const handleRunStage1 = async () => {
    if (selectedZones.length === 0) {
      onNotify('error', UI_CONFIG.errors.selectAtLeastOneZone);
      return;
    }
    if (activeKeywords.length === 0) {
      onNotify('error', UI_CONFIG.errors.selectAtLeastOneKeyword);
      return;
    }

    setRunningStage1(true);
    try {
      const res = await fetch('/api/pipeline/stage1-maps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          zoneCodes: selectedZones,
          keywords: activeKeywords,
          maxPagesPerQuery,
          enableWebsiteScrape,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || UI_CONFIG.errors.genericError);
      }
      if (Array.isArray(data.logs)) {
        appendLogs(data.logs);
      }
      onNotify('success', UI_CONFIG.messages.stage1Success);
      await onActionComplete();
    } catch (err) {
      const msg = err instanceof Error ? err.message : UI_CONFIG.errors.networkError;
      appendLogs([msg]);
      onNotify('error', msg);
    } finally {
      setRunningStage1(false);
    }
  };

  const handleRunStage2 = async () => {
    if (selectedZones.length === 0) {
      onNotify('error', UI_CONFIG.errors.selectAtLeastOneZone);
      return;
    }

    setRunningStage2(true);
    try {
      const res = await fetch('/api/pipeline/stage2-discover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          zoneCodes: selectedZones,
          enableSignalHireSearch,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || UI_CONFIG.errors.genericError);
      }
      if (Array.isArray(data.logs)) {
        appendLogs(data.logs);
      }
      onNotify('success', UI_CONFIG.messages.stage2Success);
      await onActionComplete();
    } catch (err) {
      const msg = err instanceof Error ? err.message : UI_CONFIG.errors.networkError;
      appendLogs([msg]);
      onNotify('error', msg);
    } finally {
      setRunningStage2(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* KPI Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4">
          <p className="text-xs font-medium text-slate-500">
            {UI_CONFIG.zoneControl.kpiCompanies}
          </p>
          <p className="mt-1 text-2xl font-semibold text-[#0F172A]">{stats.totalCompanies}</p>
        </div>
        <div className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4">
          <p className="text-xs font-medium text-slate-500">
            {UI_CONFIG.zoneControl.kpiPendingLeads}
          </p>
          <p className="mt-1 text-2xl font-semibold text-[#1D4ED8]">{stats.pendingLeads}</p>
        </div>
        <div className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4">
          <p className="text-xs font-medium text-slate-500">
            {UI_CONFIG.zoneControl.kpiEnrichedGmail}
          </p>
          <p className="mt-1 text-2xl font-semibold text-[#0F172A]">{stats.enrichedLeads}</p>
        </div>
        <div className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4">
          <p className="text-xs font-medium text-slate-500">
            {UI_CONFIG.zoneControl.kpiValidReady}
          </p>
          <p className="mt-1 text-2xl font-semibold text-emerald-700">{stats.validGmails}</p>
        </div>
      </div>

      {/* Clusters & Zones */}
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2">
            <MapPin className="h-5 w-5 text-[#1D4ED8]" />
            <h2 className="text-base font-semibold text-[#0F172A]">
              {UI_CONFIG.zoneControl.selectClustersTitle}
            </h2>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => onChangeSelectedZones(['KCN_TAN_DUC', 'KCN_XUYEN_A'])}
              className="min-h-[44px] rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-medium text-[#1D4ED8] hover:bg-blue-100"
            >
              {UI_CONFIG.zoneControl.selectPilotBtn}
            </button>
            <button
              type="button"
              onClick={() => onChangeSelectedZones(ALL_ZONES.map((z) => z.code))}
              className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-xs font-medium text-[#0F172A] hover:bg-slate-50"
            >
              {UI_CONFIG.zoneControl.selectAllBtn}
            </button>
            <button
              type="button"
              onClick={() => onChangeSelectedZones([])}
              className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              {UI_CONFIG.zoneControl.clearAllBtn}
            </button>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
          {INDUSTRIAL_CLUSTERS.map((cluster) => {
            const clusterCodes = cluster.zones.map((z) => z.code);
            const allChecked = clusterCodes.every((c) => selectedZones.includes(c));
            return (
              <div
                key={cluster.code}
                className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4"
              >
                <div className="flex items-start justify-between gap-2 border-b border-[#E2E8F0] pb-2.5">
                  <h3 className="text-sm font-semibold text-[#0F172A]">{cluster.name}</h3>
                  <button
                    type="button"
                    onClick={() => toggleCluster(clusterCodes)}
                    className="shrink-0 rounded-md border border-[#E2E8F0] bg-[#FFFFFF] px-2.5 py-1 text-xs font-medium text-[#1D4ED8] hover:bg-slate-50"
                  >
                    {UI_CONFIG.zoneControl.toggleClusterLabel}
                  </button>
                </div>

                <div className="mt-3 space-y-2.5">
                  {cluster.zones.map((zone) => {
                    const checked = selectedZones.includes(zone.code);
                    return (
                      <label
                        key={zone.code}
                        className={`flex min-h-[44px] cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 text-sm transition ${
                          checked
                            ? 'border-[#1D4ED8] bg-[#FFFFFF]'
                            : 'border-[#E2E8F0] bg-[#FFFFFF] hover:border-slate-300'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleZone(zone.code)}
                          className="mt-0.5 h-5 w-5 shrink-0 rounded border-slate-300 text-[#1D4ED8]"
                        />
                        <div className="min-w-0">
                          <span className="block font-medium text-[#0F172A]">{zone.name}</span>
                          {zone.subZones && zone.subZones.length > 0 && (
                            <span className="mt-1 block text-xs text-slate-500">
                              {UI_CONFIG.zoneControl.subZonesLabel} {zone.subZones.join(', ')}
                            </span>
                          )}
                        </div>
                      </label>
                    );
                  })}
                </div>
                {allChecked && (
                  <p className="mt-2 text-xs font-medium text-[#1D4ED8]">
                    {cluster.zones.length}/{cluster.zones.length}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Keywords & Options */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
          <div className="flex items-center gap-2">
            <Search className="h-5 w-5 text-[#1D4ED8]" />
            <h2 className="text-base font-semibold text-[#0F172A]">
              {UI_CONFIG.zoneControl.keywordsTitle}
            </h2>
          </div>

          <div className="mt-3 flex flex-wrap gap-2">
            {keywords.map((kw) => {
              const active = activeKeywords.includes(kw);
              return (
                <button
                  key={kw}
                  type="button"
                  onClick={() => toggleKeyword(kw)}
                  className={`min-h-[40px] rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                    active
                      ? 'border-[#1D4ED8] bg-[#1D4ED8] text-white'
                      : 'border-[#E2E8F0] bg-[#F8FAFC] text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {kw}
                </button>
              );
            })}
          </div>

          <div className="mt-4 flex gap-2">
            <input
              type="text"
              value={customKeyword}
              onChange={(e) => setCustomKeyword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAddCustomKeyword();
                }
              }}
              placeholder={UI_CONFIG.zoneControl.customKeywordPlaceholder}
              className="min-h-[44px] flex-1 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-base text-[#0F172A] focus:border-[#1D4ED8] focus:outline-none"
            />
            <button
              type="button"
              onClick={handleAddCustomKeyword}
              className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 py-2 text-sm font-medium text-[#0F172A] hover:bg-slate-100"
            >
              <Plus className="h-4 w-4" />
              <span>{UI_CONFIG.zoneControl.addKeywordBtn}</span>
            </button>
          </div>
        </section>

        <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
          <h2 className="text-base font-semibold text-[#0F172A]">
            {UI_CONFIG.zoneControl.optionsTitle}
          </h2>

          <div className="mt-3 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <label
                htmlFor="max-pages-select"
                className="text-sm text-slate-700"
              >
                {UI_CONFIG.zoneControl.maxPagesLabel}
              </label>
              <select
                id="max-pages-select"
                value={maxPagesPerQuery}
                onChange={(e) => setMaxPagesPerQuery(Number(e.target.value))}
                className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-base text-[#0F172A]"
              >
                <option value={1}>1</option>
                <option value={2}>2</option>
                <option value={3}>3</option>
              </select>
            </div>

            <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={enableWebsiteScrape}
                onChange={(e) => setEnableWebsiteScrape(e.target.checked)}
                className="h-5 w-5 shrink-0 rounded border-slate-300"
              />
              <span>{UI_CONFIG.zoneControl.websiteScrapeLabel}</span>
            </label>

            <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={enableSignalHireSearch}
                onChange={(e) => setEnableSignalHireSearch(e.target.checked)}
                className="h-5 w-5 shrink-0 rounded border-slate-300"
              />
              <span>{UI_CONFIG.zoneControl.signalhireSearchLabel}</span>
            </label>
          </div>

          <div className="mt-5 flex flex-col gap-2.5 sm:flex-row">
            <button
              type="button"
              onClick={handleRunStage1}
              disabled={runningStage1 || runningStage2}
              className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-lg bg-[#0F172A] px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              <Play className="h-4 w-4" />
              <span>
                {runningStage1
                  ? UI_CONFIG.zoneControl.runStage1Running
                  : UI_CONFIG.zoneControl.runStage1Btn}
              </span>
            </button>

            <button
              type="button"
              onClick={handleRunStage2}
              disabled={runningStage1 || runningStage2}
              className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              <Play className="h-4 w-4" />
              <span>
                {runningStage2
                  ? UI_CONFIG.zoneControl.runStage2Running
                  : UI_CONFIG.zoneControl.runStage2Btn}
              </span>
            </button>
          </div>
        </section>
      </div>

      {/* Execution Logs */}
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
        <div className="flex items-center gap-2">
          <Terminal className="h-4 w-4 text-slate-600" />
          <h2 className="text-sm font-semibold text-[#0F172A]">
            {UI_CONFIG.zoneControl.logsTitle}
          </h2>
        </div>
        <div className="mt-3 max-h-44 overflow-y-auto rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3 font-mono text-xs text-slate-700">
          {logs.length === 0 ? (
            <p className="text-slate-500">{UI_CONFIG.zoneControl.logsEmpty}</p>
          ) : (
            <ul className="space-y-1">
              {logs.map((line, index) => (
                <li key={`${index}-${line.slice(0, 12)}`}>{line}</li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {/* Recent Companies Table */}
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
        <h2 className="text-base font-semibold text-[#0F172A]">
          {UI_CONFIG.zoneControl.recentCompaniesTitle} ({companies.length})
        </h2>

        {companies.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">
            {UI_CONFIG.zoneControl.recentCompaniesEmpty}
          </p>
        ) : (
          <div className="touch-scroll-x mt-3 overflow-x-auto rounded-lg border border-[#E2E8F0]">
            <table className="min-w-full divide-y divide-[#E2E8F0] text-left text-sm">
              <thead className="bg-[#F8FAFC] text-xs font-semibold text-slate-600">
                <tr>
                  <th className="whitespace-nowrap px-3 py-2.5">
                    {UI_CONFIG.zoneControl.companyCols.name}
                  </th>
                  <th className="whitespace-nowrap px-3 py-2.5">
                    {UI_CONFIG.zoneControl.companyCols.normalized}
                  </th>
                  <th className="whitespace-nowrap px-3 py-2.5">
                    {UI_CONFIG.zoneControl.companyCols.zone}
                  </th>
                  <th className="whitespace-nowrap px-3 py-2.5">
                    {UI_CONFIG.zoneControl.companyCols.website}
                  </th>
                  <th className="whitespace-nowrap px-3 py-2.5">
                    {UI_CONFIG.zoneControl.companyCols.status}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0] bg-[#FFFFFF]">
                {companies.slice(0, 40).map((company) => (
                  <tr key={company.id} className="hover:bg-slate-50">
                    <td className="px-3 py-2.5 font-medium text-[#0F172A]">
                      {company.rawName}
                    </td>
                    <td className="px-3 py-2.5 text-slate-600">{company.normalizedName}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-slate-600">
                      {getZoneByCode(company.zoneCode)?.name || company.zoneCode}
                    </td>
                    <td className="px-3 py-2.5 text-xs text-slate-600">
                      <div>{company.websiteDomain || '-'}</div>
                      {company.publicGmail && (
                        <div className="font-medium text-[#1D4ED8]">{company.publicGmail}</div>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5">
                      <span
                        className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${
                          company.status === 'DISCOVERED'
                            ? 'bg-emerald-50 text-emerald-800'
                            : 'bg-slate-100 text-slate-700'
                        }`}
                      >
                        {UI_CONFIG.statusLabels.companyStatus[company.status] || company.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
