'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { UI_CONFIG } from '@/config/ui-config';
import type {
  DashboardPayload,
  DirectorySourceId,
  EmailProviderType,
  EmailStatusFilterMode,
  GmailFoundOriginFilter,
  SesTierFilterMode,
  TaxonomyItemData,
} from '@/types/tv247';
import { FunnelHeader } from '@/components/FunnelHeader';
import { DirectoryHarvestTab } from '@/components/DirectoryHarvestTab';
import { CompaniesWebsiteTab } from '@/components/CompaniesWebsiteTab';
import { LiveGmailsExportTab } from '@/components/LiveGmailsExportTab';

type TabKey = 'harvest' | 'companies' | 'gmails';

const EMPTY_FUNNEL = {
  totalCompanies: 0,
  withWebsiteCount: 0,
  pendingWebsitesCount: 0,
  workEmailOnlyCount: 0,
  webDeadCount: 0,
  totalGmailsCount: 0,
  totalRawGmailsCount: 0,
  corporateEmailsCount: 0,
  gmailOnlyCount: 0,
  otherProviderEmailsCount: 0,
  liveGmailsCount: 0,
  catchAllEmailsCount: 0,
  syntaxMxOkCount: 0,
  usableEmailsCount: 0,
  deadGmailsCount: 0,
  fromWebsiteGmailsCount: 0,
  fromTv247GmailsCount: 0,
  unverifiedGmailsCount: 0,
  batchesCount: 0,
  sesSafeTier1Count: 0,
  sesRiskyTier2Count: 0,
  sesDeadRejectedCount: 0,
  sesUnscannedCount: 0,
};

export default function HomePage() {
  const [activeTab, setActiveTab] = useState<TabKey>('harvest');
  const [regions, setRegions] = useState<TaxonomyItemData[]>([]);
  const [categories, setCategories] = useState<TaxonomyItemData[]>([]);
  const [taxonomyBySource, setTaxonomyBySource] = useState<
    Record<DirectorySourceId, { regions: TaxonomyItemData[]; categories: TaxonomyItemData[] }>
  >({
    TRANGVANG247: { regions: [], categories: [] },
    TRANGVANGVIETNAM: { regions: [], categories: [] },
    CONGDONGDOANHNGHIEP: { regions: [], categories: [] },
    ONLINEGOV: { regions: [], categories: [] },
  });
  const [dashboard, setDashboard] = useState<DashboardPayload | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [siteSource, setSiteSource] = useState('ALL');
  const [siteRegion, setSiteRegion] = useState('ALL');
  const [siteCategory, setSiteCategory] = useState('ALL');
  const [siteStatus, setSiteStatus] = useState('ALL');
  const [siteQ, setSiteQ] = useState('');

  const [gmailEmailType, setGmailEmailType] = useState<'ALL' | EmailProviderType>('ALL');
  const [gmailRegion, setGmailRegion] = useState('ALL');
  const [gmailCategory, setGmailCategory] = useState('ALL');
  const [gmailStatusMode, setGmailStatusMode] = useState<EmailStatusFilterMode>('ALL_USABLE');
  const [gmailOrigin, setGmailOrigin] = useState<GmailFoundOriginFilter>('ALL');
  const [gmailSesTier, setGmailSesTier] = useState<SesTierFilterMode>('ALL');
  const [gmailQ, setGmailQ] = useState('');

  const showNotice = useCallback((type: 'success' | 'error', text: string) => {
    setNotice({ type, text });
    setTimeout(() => {
      setNotice((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  }, []);

  const loadTaxonomy = useCallback(async () => {
    const res = await fetch('/api/taxonomy?source=ALL', { cache: 'no-store' });
    if (res.ok) {
      const data = (await res.json()) as {
        regions?: TaxonomyItemData[];
        categories?: TaxonomyItemData[];
        bySource?: Record<
          DirectorySourceId,
          { regions: TaxonomyItemData[]; categories: TaxonomyItemData[] }
        >;
      };
      setRegions(data.regions || []);
      setCategories(data.categories || []);
      if (data.bySource) {
        setTaxonomyBySource(data.bySource);
      }
    }
  }, []);

  const syncTaxonomy = useCallback(async (source: DirectorySourceId | 'ALL' = 'ALL') => {
    const res = await fetch('/api/taxonomy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source }),
    });
    const data = (await res.json()) as {
      regions?: TaxonomyItemData[];
      categories?: TaxonomyItemData[];
      bySource?: Record<
        DirectorySourceId,
        { regions: TaxonomyItemData[]; categories: TaxonomyItemData[] }
      >;
      error?: string;
    };
    if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
    if (source === 'ALL') {
      setRegions(data.regions || []);
      setCategories(data.categories || []);
      if (data.bySource) setTaxonomyBySource(data.bySource);
    } else {
      setTaxonomyBySource((prev) => ({
        ...prev,
        [source]: { regions: data.regions || [], categories: data.categories || [] },
      }));
      if (source === 'TRANGVANG247') {
        setRegions(data.regions || []);
        setCategories(data.categories || []);
      }
    }
  }, []);

  const loadDashboard = useCallback(async () => {
    setRefreshing(true);
    try {
      const qs = new URLSearchParams({
        siteSource,
        siteRegion,
        siteCategory,
        siteStatus,
        siteQ,
        gmailEmailType,
        gmailRegion,
        gmailCategory,
        gmailStatusMode,
        gmailOrigin,
        gmailSesTier,
        gmailQ,
      });
      const res = await fetch(`/api/dashboard?${qs.toString()}`, { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as DashboardPayload;
        setDashboard(data);
      }
    } finally {
      setRefreshing(false);
    }
  }, [
    siteSource,
    siteRegion,
    siteCategory,
    siteStatus,
    siteQ,
    gmailEmailType,
    gmailRegion,
    gmailCategory,
    gmailStatusMode,
    gmailOrigin,
    gmailSesTier,
    gmailQ,
  ]);

  useEffect(() => {
    void loadTaxonomy();
  }, [loadTaxonomy]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  const exportQuerySuffix = useMemo(() => {
    const qs = new URLSearchParams({
      emailType: gmailEmailType,
      regionName: gmailRegion,
      categoryName: gmailCategory,
      statusMode: gmailStatusMode,
      origin: gmailOrigin,
      sesTier: gmailSesTier,
      q: gmailQ,
    });
    return qs.toString();
  }, [gmailEmailType, gmailRegion, gmailCategory, gmailStatusMode, gmailOrigin, gmailSesTier, gmailQ]);

  const exportCsvHref = `/api/export?format=csv&${exportQuerySuffix}`;
  const exportXlsxHref = `/api/export?format=xlsx&${exportQuerySuffix}`;

  const funnel = dashboard?.funnel ?? EMPTY_FUNNEL;

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A]">
      <FunnelHeader
        funnel={funnel}
        refreshing={refreshing}
        onRefresh={() => void loadDashboard()}
        exportCsvHref={exportCsvHref}
        exportXlsxHref={exportXlsxHref}
      />

      <main className="mx-auto max-w-7xl px-3 py-4 sm:px-6 sm:py-6">
        {notice && (
          <div
            className={`mb-4 rounded-xl border px-4 py-3 text-xs font-semibold sm:text-sm ${
              notice.type === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : 'border-rose-200 bg-rose-50 text-rose-900'
            }`}
          >
            {notice.text}
          </div>
        )}

        {/* 3 Minimal Light Tabs */}
        <nav className="mb-4 flex flex-wrap gap-2 border-b border-[#E2E8F0] pb-3">
          {(
            [
              { key: 'harvest', label: UI_CONFIG.tabs.harvest },
              {
                key: 'companies',
                label: `${UI_CONFIG.tabs.companies} (${funnel.totalCompanies})`,
              },
              {
                key: 'gmails',
                label: `${UI_CONFIG.tabs.gmails} (${funnel.totalGmailsCount})`,
              },
            ] as const
          ).map((t) => {
            const active = activeTab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => setActiveTab(t.key)}
                className={`min-h-[44px] rounded-xl border px-4 py-2 text-xs font-semibold transition sm:text-sm ${
                  active
                    ? 'border-[#1D4ED8] bg-[#1D4ED8] text-white'
                    : 'border-[#E2E8F0] bg-[#FFFFFF] text-[#0F172A] hover:bg-slate-50'
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </nav>

        {activeTab === 'harvest' && (
          <DirectoryHarvestTab
            regions={regions}
            categories={categories}
            taxonomyBySource={taxonomyBySource}
            pendingWebsitesCount={funnel.pendingWebsitesCount}
            chromeStatus={dashboard?.chromeStatus ?? null}
            onSyncTaxonomy={syncTaxonomy}
            onRefreshDashboard={loadDashboard}
            onNotify={showNotice}
          />
        )}

        {activeTab === 'companies' && (
          <CompaniesWebsiteTab
            sites={dashboard?.sites ?? []}
            webDeadCount={funnel.webDeadCount}
            sourceFilter={siteSource}
            regionFilter={siteRegion}
            categoryFilter={siteCategory}
            statusFilter={siteStatus}
            searchQuery={siteQ}
            regionOptions={dashboard?.filterOptions.siteRegions ?? []}
            categoryOptions={dashboard?.filterOptions.siteCategories ?? []}
            onChangeSource={setSiteSource}
            onChangeRegion={setSiteRegion}
            onChangeCategory={setSiteCategory}
            onChangeStatus={setSiteStatus}
            onChangeSearch={setSiteQ}
            onRefreshDashboard={loadDashboard}
            onNotify={showNotice}
          />
        )}

        {activeTab === 'gmails' && (
          <LiveGmailsExportTab
            gmails={dashboard?.gmails ?? []}
            totalRawGmailsCount={funnel.totalRawGmailsCount ?? funnel.totalGmailsCount}
            batches={dashboard?.batches ?? []}
            emailTypeFilter={gmailEmailType}
            regionFilter={gmailRegion}
            categoryFilter={gmailCategory}
            statusMode={gmailStatusMode}
            originFilter={gmailOrigin}
            sesTierFilter={gmailSesTier}
            sesSafeTier1Count={funnel.sesSafeTier1Count ?? 0}
            sesRiskyTier2Count={funnel.sesRiskyTier2Count ?? 0}
            sesDeadRejectedCount={funnel.sesDeadRejectedCount ?? 0}
            sesUnscannedCount={funnel.sesUnscannedCount ?? 0}
            searchQuery={gmailQ}
            regionOptions={dashboard?.filterOptions.gmailRegions ?? []}
            categoryOptions={dashboard?.filterOptions.gmailCategories ?? []}
            exportCsvHref={exportCsvHref}
            exportXlsxHref={exportXlsxHref}
            onChangeEmailType={setGmailEmailType}
            onChangeRegion={setGmailRegion}
            onChangeCategory={setGmailCategory}
            onChangeStatusMode={setGmailStatusMode}
            onChangeOrigin={setGmailOrigin}
            onChangeSesTier={setGmailSesTier}
            onChangeSearch={setGmailQ}
            onRefreshDashboard={loadDashboard}
            onNotify={showNotice}
          />
        )}
      </main>
    </div>
  );
}
