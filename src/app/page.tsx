'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { UI_CONFIG } from '@/config/ui-config';
import { HeaderBar } from '@/components/HeaderBar';
import { AutopilotTab } from '@/components/AutopilotTab';
import { GmailVaultTab } from '@/components/GmailVaultTab';
import { VipSignalHireAdminTab } from '@/components/VipSignalHireAdminTab';
import type {
  CreditsData,
  DashboardPayload,
  DashboardStats,
  SystemSettingsState,
} from '@/types/dashboard';

type TabKey = 'autopilot' | 'gmailVault' | 'vipAdmin';

const EMPTY_SETTINGS: SystemSettingsState = {
  linkedinEnabled: false,
  verifySmtpEnabled: true,
};

const EMPTY_STATS: DashboardStats = {
  totalCompanies: 0,
  totalGmails: 0,
  liveGmails: 0,
  syntaxMxGmails: 0,
  unverifiedGmails: 0,
  invalidGmails: 0,
  cachedQueriesCount: 0,
  totalLeads: 0,
  pendingLeads: 0,
  p1PendingLeads: 0,
};

export default function HomePage() {
  const [activeTab, setActiveTab] = useState<TabKey>('autopilot');
  const [selectedZones, setSelectedZones] = useState<string[]>([
    'KCN_TAN_DUC',
    'KCN_HAI_SON',
    'KCN_XUYEN_A',
  ]);
  const [credits, setCredits] = useState<CreditsData | null>(null);
  const [updatingSettings, setUpdatingSettings] = useState(false);
  const [dashboard, setDashboard] = useState<DashboardPayload>({
    settings: EMPTY_SETTINGS,
    stats: EMPTY_STATS,
    gmailContacts: [],
    companies: [],
    leads: [],
    jobs: [],
    webhooks: [],
    runs: [],
  });
  const [refreshingDashboard, setRefreshingDashboard] = useState(false);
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

  const fetchCreditsIfUnlocked = useCallback(async (linkedinEnabled: boolean) => {
    if (!linkedinEnabled) {
      setCredits({
        locked: true,
        credits: 0,
        minThreshold: 1,
        sufficient: false,
        lowCreditWarning: false,
      });
      return;
    }
    try {
      const res = await fetch('/api/credits');
      const data = (await res.json()) as CreditsData;
      if (res.ok) setCredits(data);
    } catch {
      // Keep previous credits on transient fetch error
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
      await fetchCreditsIfUnlocked(Boolean(data.settings?.linkedinEnabled));
    } catch (err) {
      notify(
        'error',
        err instanceof Error ? err.message : UI_CONFIG.errors.networkError
      );
    } finally {
      setRefreshingDashboard(false);
    }
  }, [fetchCreditsIfUnlocked, notify]);

  useEffect(() => {
    void fetchDashboard();
  }, [fetchDashboard]);

  const handleToggleLinkedin = async (
    enable: boolean,
    confirmedDisableExtension = false
  ) => {
    setUpdatingSettings(true);
    try {
      const res = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          linkedinEnabled: enable,
          confirmedDisableExtension,
        }),
      });
      const data = (await res.json()) as SystemSettingsState & { error?: string };
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      notify(
        'success',
        enable
          ? UI_CONFIG.messages.linkedinUnlockedSuccess
          : UI_CONFIG.messages.linkedinLockedSuccess
      );
      await fetchDashboard();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setUpdatingSettings(false);
    }
  };

  const handleExportLiveXlsx = () => {
    window.location.href = '/api/export?format=xlsx&statusMode=live_only';
  };

  const handleCopyLiveGmails = async () => {
    const liveList = dashboard.gmailContacts
      .filter((c) => c.isLive)
      .map((c) => c.email);
    const fallbackList =
      liveList.length > 0
        ? liveList
        : dashboard.gmailContacts
            .filter((c) => c.verifyStatus !== 'INVALID')
            .map((c) => c.email);

    const unique = Array.from(new Set(fallbackList));
    if (unique.length === 0) {
      notify('error', UI_CONFIG.gmailVault.empty);
      return;
    }

    try {
      await navigator.clipboard.writeText(unique.join('\n'));
      notify('success', `${UI_CONFIG.messages.copiedEmails} (${unique.length})`);
    } catch {
      notify('error', UI_CONFIG.errors.genericError);
    }
  };

  const tabItems: Array<{ key: TabKey; label: string }> = [
    { key: 'autopilot', label: UI_CONFIG.tabs.autopilot },
    { key: 'gmailVault', label: UI_CONFIG.tabs.gmailVault },
    { key: 'vipAdmin', label: UI_CONFIG.tabs.vipAdmin },
  ];

  return (
    <div className="min-h-screen bg-[#F8FAFC]">
      <HeaderBar
        stats={dashboard.stats}
        settings={dashboard.settings}
        updatingSettings={updatingSettings}
        refreshingDashboard={refreshingDashboard}
        onToggleLinkedin={handleToggleLinkedin}
        onRefreshDashboard={() => void fetchDashboard()}
        onCopyLiveGmails={() => void handleCopyLiveGmails()}
        onExportLiveXlsx={handleExportLiveXlsx}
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

        {activeTab === 'autopilot' && (
          <AutopilotTab
            linkedinEnabled={dashboard.settings.linkedinEnabled}
            selectedZones={selectedZones}
            onChangeSelectedZones={setSelectedZones}
            onActionComplete={fetchDashboard}
            onOpenGmailVault={() => setActiveTab('gmailVault')}
            onNotify={notify}
          />
        )}

        {activeTab === 'gmailVault' && (
          <GmailVaultTab
            linkedinEnabled={dashboard.settings.linkedinEnabled}
            gmailContacts={dashboard.gmailContacts}
            unverifiedCount={dashboard.stats.unverifiedGmails}
            onActionComplete={fetchDashboard}
            onNotify={notify}
          />
        )}

        {activeTab === 'vipAdmin' && (
          <VipSignalHireAdminTab
            linkedinEnabled={dashboard.settings.linkedinEnabled}
            credits={credits}
            leads={dashboard.leads}
            companies={dashboard.companies}
            runs={dashboard.runs}
            onActionComplete={fetchDashboard}
            onNotify={notify}
          />
        )}
      </main>
    </div>
  );
}
