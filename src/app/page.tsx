'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { UI_CONFIG } from '@/config/ui-config';
import { HeaderBar, type CreditsData } from '@/components/HeaderBar';
import {
  ZoneControlTab,
  type CompanyRow,
  type DashboardStats,
} from '@/components/ZoneControlTab';
import { DryRunApproveTab } from '@/components/DryRunApproveTab';
import { LeadsTableTab, type LeadRow } from '@/components/LeadsTableTab';
import {
  JobsRollbackTab,
  type EnrichmentJobRow,
  type PipelineRunRow,
  type WebhookEventRow,
} from '@/components/JobsRollbackTab';

type TabKey = 'zoneControl' | 'dryRunApprove' | 'leadsTable' | 'jobsRollback';

interface DashboardPayload {
  mode: 'MOCK' | 'LIVE';
  stats: DashboardStats;
  companies: CompanyRow[];
  leads: LeadRow[];
  jobs: EnrichmentJobRow[];
  webhooks: WebhookEventRow[];
  runs: PipelineRunRow[];
}

const EMPTY_STATS: DashboardStats = {
  totalCompanies: 0,
  totalLeads: 0,
  pendingLeads: 0,
  inProgressLeads: 0,
  enrichedLeads: 0,
  validGmails: 0,
};

export default function HomePage() {
  const [activeTab, setActiveTab] = useState<TabKey>('zoneControl');
  const [selectedZones, setSelectedZones] = useState<string[]>([
    'KCN_TAN_DUC',
    'KCN_XUYEN_A',
  ]);
  const [credits, setCredits] = useState<CreditsData | null>(null);
  const [loadingCredits, setLoadingCredits] = useState(false);
  const [dashboard, setDashboard] = useState<DashboardPayload>({
    mode: 'MOCK',
    stats: EMPTY_STATS,
    companies: [],
    leads: [],
    jobs: [],
    webhooks: [],
    runs: [],
  });
  const [refreshingDashboard, setRefreshingDashboard] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);
  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const notify = useCallback((type: 'success' | 'error', message: string) => {
    setNotice({ type, message });
    setTimeout(() => {
      setNotice((curr) => (curr?.message === message ? null : curr));
    }, 5000);
  }, []);

  const fetchCredits = useCallback(async () => {
    setLoadingCredits(true);
    try {
      const res = await fetch('/api/credits');
      const data = (await res.json()) as CreditsData;
      if (res.ok) setCredits(data);
    } catch {
      // Keep previous credits on transient fetch failure
    } finally {
      setLoadingCredits(false);
    }
  }, []);

  const fetchDashboard = useCallback(async () => {
    setRefreshingDashboard(true);
    try {
      const res = await fetch('/api/dashboard');
      const data = (await res.json()) as DashboardPayload & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || UI_CONFIG.errors.genericError);
      }
      setDashboard(data);
      setRefreshToken((t) => t + 1);
    } catch (err) {
      notify(
        'error',
        err instanceof Error ? err.message : UI_CONFIG.errors.networkError
      );
    } finally {
      setRefreshingDashboard(false);
    }
  }, [notify]);

  const refreshAll = useCallback(async () => {
    await Promise.all([fetchCredits(), fetchDashboard()]);
  }, [fetchCredits, fetchDashboard]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  const handleGlobalExport = (format: 'csv' | 'xlsx') => {
    window.location.href = `/api/export?format=${format}`;
  };

  const tabItems: Array<{ key: TabKey; label: string }> = [
    { key: 'zoneControl', label: UI_CONFIG.tabs.zoneControl },
    { key: 'dryRunApprove', label: UI_CONFIG.tabs.dryRunApprove },
    { key: 'leadsTable', label: UI_CONFIG.tabs.leadsTable },
    { key: 'jobsRollback', label: UI_CONFIG.tabs.jobsRollback },
  ];

  return (
    <div className="min-h-screen bg-[#F8FAFC]">
      <HeaderBar
        credits={credits}
        loadingCredits={loadingCredits}
        refreshingDashboard={refreshingDashboard}
        onRefreshCredits={() => void fetchCredits()}
        onRefreshDashboard={() => void refreshAll()}
        onExport={handleGlobalExport}
      />

      <main className="mx-auto max-w-7xl px-4 py-5 sm:px-6">
        {notice && (
          <div
            role="status"
            className={`mb-4 rounded-xl border px-4 py-3 text-sm font-medium ${
              notice.type === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : 'border-rose-200 bg-rose-50 text-rose-900'
            }`}
          >
            {notice.message}
          </div>
        )}

        {/* Navigation Tabs */}
        <nav
          aria-label="Pipeline tabs"
          className="touch-scroll-x mb-5 flex gap-2 overflow-x-auto pb-1"
        >
          {tabItems.map((tab) => {
            const active = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveTab(tab.key)}
                className={`min-h-[44px] shrink-0 whitespace-nowrap rounded-xl border px-4 py-2 text-sm font-medium transition ${
                  active
                    ? 'border-[#0F172A] bg-[#0F172A] text-white'
                    : 'border-[#E2E8F0] bg-[#FFFFFF] text-[#0F172A] hover:bg-slate-50'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </nav>

        {activeTab === 'zoneControl' && (
          <ZoneControlTab
            stats={dashboard.stats}
            companies={dashboard.companies}
            selectedZones={selectedZones}
            onChangeSelectedZones={setSelectedZones}
            onActionComplete={refreshAll}
            onNotify={notify}
          />
        )}

        {activeTab === 'dryRunApprove' && (
          <DryRunApproveTab
            refreshToken={refreshToken}
            onActionComplete={refreshAll}
            onNotify={notify}
          />
        )}

        {activeTab === 'leadsTable' && (
          <LeadsTableTab
            leads={dashboard.leads}
            onActionComplete={refreshAll}
            onNotify={notify}
          />
        )}

        {activeTab === 'jobsRollback' && (
          <JobsRollbackTab
            mode={dashboard.mode}
            jobs={dashboard.jobs}
            webhooks={dashboard.webhooks}
            runs={dashboard.runs}
            onActionComplete={refreshAll}
            onNotify={notify}
          />
        )}
      </main>
    </div>
  );
}
