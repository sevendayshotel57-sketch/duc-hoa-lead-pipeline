'use client';

import React from 'react';
import { Download, RefreshCw, ShieldCheck, AlertTriangle } from 'lucide-react';
import { UI_CONFIG } from '@/config/ui-config';

export interface CreditsData {
  credits: number;
  minThreshold: number;
  sufficient: boolean;
  mode: 'MOCK' | 'LIVE';
  error?: string;
}

interface HeaderBarProps {
  credits: CreditsData | null;
  loadingCredits: boolean;
  refreshingDashboard: boolean;
  onRefreshCredits: () => void;
  onRefreshDashboard: () => void;
  onExport: (format: 'csv' | 'xlsx') => void;
}

export function HeaderBar({
  credits,
  loadingCredits,
  refreshingDashboard,
  onRefreshCredits,
  onRefreshDashboard,
  onExport,
}: HeaderBarProps) {
  const isMock = credits?.mode !== 'LIVE';
  const lowCredit = credits ? !credits.sufficient : false;

  return (
    <header className="border-b border-[#E2E8F0] bg-[#FFFFFF]">
      <div className="mx-auto max-w-7xl px-4 py-4 sm:px-6">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-semibold tracking-tight text-[#0F172A] sm:text-2xl">
                {UI_CONFIG.app.title}
              </h1>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                  isMock
                    ? 'border-blue-200 bg-blue-50 text-[#1D4ED8]'
                    : 'border-emerald-200 bg-emerald-50 text-emerald-800'
                }`}
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                {isMock ? UI_CONFIG.header.modeMockLabel : UI_CONFIG.header.modeLiveLabel}
              </span>
            </div>
            <p className="mt-1 text-sm text-slate-600">{UI_CONFIG.app.subtitle}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              className={`flex min-h-[44px] items-center gap-2 rounded-lg border px-3 py-1.5 text-sm ${
                lowCredit
                  ? 'border-amber-300 bg-amber-50 text-amber-900'
                  : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#0F172A]'
              }`}
            >
              {lowCredit && <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />}
              <div className="flex flex-col leading-tight">
                <span className="text-xs text-slate-500">
                  {UI_CONFIG.header.creditsLabel} ({UI_CONFIG.header.creditsMinPrefix}{' '}
                  {credits?.minThreshold ?? 10})
                </span>
                <span className="font-semibold">
                  {credits ? credits.credits : '--'}
                  {lowCredit ? ` - ${UI_CONFIG.header.creditsLowWarning}` : ''}
                </span>
              </div>
              <button
                type="button"
                onClick={onRefreshCredits}
                disabled={loadingCredits}
                title={UI_CONFIG.header.creditsRefresh}
                className="ml-1 inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-md border border-[#E2E8F0] bg-[#FFFFFF] text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <RefreshCw className={`h-4 w-4 ${loadingCredits ? 'animate-spin' : ''}`} />
              </button>
            </div>

            <button
              type="button"
              onClick={onRefreshDashboard}
              disabled={refreshingDashboard}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-sm font-medium text-[#0F172A] hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${refreshingDashboard ? 'animate-spin' : ''}`} />
              <span>{UI_CONFIG.header.refreshDataBtn}</span>
            </button>

            <button
              type="button"
              onClick={() => onExport('csv')}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-sm font-medium text-[#0F172A] hover:bg-slate-50"
            >
              <Download className="h-4 w-4" />
              <span>{UI_CONFIG.header.exportCsvBtn}</span>
            </button>

            <button
              type="button"
              onClick={() => onExport('xlsx')}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-[#0F172A] px-3.5 py-2 text-sm font-medium text-white hover:bg-slate-800"
            >
              <Download className="h-4 w-4" />
              <span>{UI_CONFIG.header.exportXlsxBtn}</span>
            </button>
          </div>
        </div>
      </div>
    </header>
  );
}
