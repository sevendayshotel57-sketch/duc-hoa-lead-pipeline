'use client';

import React, { useState } from 'react';
import { Copy, Download, Lock, RefreshCw, ShieldAlert, Unlock } from 'lucide-react';
import { UI_CONFIG } from '@/config/ui-config';
import type { DashboardStats, SystemSettingsState } from '@/types/dashboard';

interface HeaderBarProps {
  stats: DashboardStats;
  settings: SystemSettingsState;
  updatingSettings: boolean;
  refreshingDashboard: boolean;
  onToggleLinkedin: (enable: boolean, confirmedDisableExtension?: boolean) => Promise<void>;
  onRefreshDashboard: () => void;
  onCopyLiveGmails: () => void;
  onExportLiveXlsx: () => void;
}

export function HeaderBar({
  stats,
  settings,
  updatingSettings,
  refreshingDashboard,
  onToggleLinkedin,
  onRefreshDashboard,
  onCopyLiveGmails,
  onExportLiveXlsx,
}: HeaderBarProps) {
  const [showUnlockModal, setShowUnlockModal] = useState(false);
  const [confirmedExtensionOff, setConfirmedExtensionOff] = useState(false);

  const handleConfirmUnlock = async () => {
    if (!confirmedExtensionOff) return;
    await onToggleLinkedin(true, true);
    setShowUnlockModal(false);
    setConfirmedExtensionOff(false);
  };

  return (
    <header className="border-b border-[#E2E8F0] bg-[#FFFFFF]">
      <div className="mx-auto max-w-7xl px-4 py-4 sm:px-6">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold tracking-tight text-[#0F172A] sm:text-2xl">
              {UI_CONFIG.app.title}
            </h1>
            <p className="mt-0.5 text-sm text-slate-600">{UI_CONFIG.app.subtitle}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* LinkedIn Safety Kill-Switch */}
            {!settings.linkedinEnabled ? (
              <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5">
                <Lock className="h-4 w-4 shrink-0 text-emerald-700" />
                <span className="text-xs font-semibold text-emerald-900">
                  {UI_CONFIG.header.linkedinLockedBadge}
                </span>
                <button
                  type="button"
                  disabled={updatingSettings}
                  onClick={() => {
                    setConfirmedExtensionOff(false);
                    setShowUnlockModal(true);
                  }}
                  className="ml-1 min-h-[32px] rounded-md border border-emerald-300 bg-[#FFFFFF] px-2.5 py-1 text-xs font-medium text-emerald-900 hover:bg-emerald-100 disabled:opacity-50"
                >
                  {UI_CONFIG.header.linkedinEnableBtn}
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5">
                <Unlock className="h-4 w-4 shrink-0 text-amber-800" />
                <span className="text-xs font-semibold text-amber-900">
                  {UI_CONFIG.header.linkedinActiveBadge}
                </span>
                <button
                  type="button"
                  disabled={updatingSettings}
                  onClick={() => void onToggleLinkedin(false)}
                  className="ml-1 min-h-[32px] rounded-md bg-amber-800 px-2.5 py-1 text-xs font-medium text-white hover:bg-amber-900 disabled:opacity-50"
                >
                  {UI_CONFIG.header.linkedinDisableBtn}
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={onExportLiveXlsx}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-[#0F172A] px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 sm:text-sm"
            >
              <Download className="h-4 w-4 shrink-0" />
              <span>{UI_CONFIG.header.exportLiveXlsxBtn}</span>
            </button>

            <button
              type="button"
              onClick={onCopyLiveGmails}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-900 hover:bg-emerald-100 sm:text-sm"
            >
              <Copy className="h-4 w-4 shrink-0" />
              <span>{UI_CONFIG.header.copyLiveQuickBtn}</span>
            </button>

            <button
              type="button"
              onClick={onRefreshDashboard}
              disabled={refreshingDashboard}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-xs font-medium text-[#0F172A] hover:bg-slate-50 disabled:opacity-50 sm:text-sm"
            >
              <RefreshCw
                className={`h-4 w-4 shrink-0 ${refreshingDashboard ? 'animate-spin' : ''}`}
              />
              <span>{UI_CONFIG.header.refreshDataBtn}</span>
            </button>
          </div>
        </div>

        {/* 4 Real-Time KPI Cards */}
        <div className="mt-4 grid grid-cols-2 gap-2.5 lg:grid-cols-4">
          <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 py-2.5">
            <p className="text-xs font-medium text-slate-500">
              {UI_CONFIG.header.statCompanies}
            </p>
            <p className="mt-0.5 text-xl font-semibold text-[#0F172A]">{stats.totalCompanies}</p>
          </div>

          <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 py-2.5">
            <p className="text-xs font-medium text-slate-500">
              {UI_CONFIG.header.statTotalGmails}
            </p>
            <p className="mt-0.5 text-xl font-semibold text-[#1D4ED8]">{stats.totalGmails}</p>
          </div>

          <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5">
            <p className="text-xs font-medium text-emerald-800">
              {UI_CONFIG.header.statLiveGmails}
            </p>
            <p className="mt-0.5 text-xl font-semibold text-emerald-900">{stats.liveGmails}</p>
          </div>

          <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 py-2.5">
            <p className="text-xs font-medium text-slate-500">
              {UI_CONFIG.header.statCachedQueries}
            </p>
            <p className="mt-0.5 text-xl font-semibold text-[#0F172A]">
              {stats.cachedQueriesCount}
            </p>
          </div>
        </div>
      </div>

      {/* Confirmation Dialog for Unlocking LinkedIn */}
      {showUnlockModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-[#E2E8F0] bg-[#FFFFFF] p-5 shadow-lg">
            <div className="flex items-start gap-3">
              <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
              <div>
                <h2 className="text-base font-semibold text-[#0F172A]">
                  {UI_CONFIG.header.linkedinModalTitle}
                </h2>
                <p className="mt-1.5 text-sm text-slate-600">
                  {UI_CONFIG.header.linkedinModalBody}
                </p>
              </div>
            </div>

            <label className="mt-4 flex min-h-[44px] cursor-pointer items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
              <input
                type="checkbox"
                checked={confirmedExtensionOff}
                onChange={(e) => setConfirmedExtensionOff(e.target.checked)}
                className="mt-0.5 h-5 w-5 shrink-0 rounded border-slate-300"
              />
              <span>{UI_CONFIG.header.linkedinModalCheckbox}</span>
            </label>

            <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={() => {
                  setShowUnlockModal(false);
                  setConfirmedExtensionOff(false);
                }}
                className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-4 py-2 text-sm font-medium text-[#0F172A] hover:bg-slate-50"
              >
                {UI_CONFIG.header.linkedinModalCancelBtn}
              </button>
              <button
                type="button"
                disabled={!confirmedExtensionOff || updatingSettings}
                onClick={() => void handleConfirmUnlock()}
                className="min-h-[44px] rounded-lg bg-amber-700 px-4 py-2 text-sm font-medium text-white hover:bg-amber-800 disabled:opacity-50"
              >
                {UI_CONFIG.header.linkedinModalConfirmBtn}
              </button>
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
