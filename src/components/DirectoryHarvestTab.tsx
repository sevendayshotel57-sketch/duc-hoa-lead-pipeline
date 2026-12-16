'use client';

import React, { useMemo, useRef, useState } from 'react';
import { APP_FEATURES, PRIORITY_REGION_CODES, UI_CONFIG } from '@/config/ui-config';
import type {
  PreviewBusinessItem,
  TaxonomyItemData,
  TempChromeStatusData,
} from '@/types/tv247';
import {
  ExternalLinkIcon,
  EyeIcon,
  PauseIcon,
  PlayIcon,
  RefreshIcon,
  StopIcon,
} from '@/components/Icons';

interface DirectoryHarvestTabProps {
  regions: TaxonomyItemData[];
  categories: TaxonomyItemData[];
  pendingWebsitesCount: number;
  chromeStatus: TempChromeStatusData | null;
  onSyncTaxonomy: () => Promise<void>;
  onRefreshDashboard: () => Promise<void>;
  onNotify: (type: 'success' | 'error', message: string) => void;
}

export function DirectoryHarvestTab({
  regions,
  categories,
  pendingWebsitesCount,
  chromeStatus,
  onSyncTaxonomy,
  onRefreshDashboard,
  onNotify,
}: DirectoryHarvestTabProps) {
  const [selectedRegions, setSelectedRegions] = useState<string[]>(['ho-chi-minh']);
  const [selectedCategories, setSelectedCategories] = useState<string[]>(['xay-dung']);
  const [regionQuery, setRegionQuery] = useState('');
  const [categoryQuery, setCategoryQuery] = useState('');
  const [keyword, setKeyword] = useState('');
  const [directUrlsText, setDirectUrlsText] = useState('');
  const [maxPages, setMaxPages] = useState<number>(APP_FEATURES.defaultMaxPages);
  const [useChrome9222, setUseChrome9222] = useState(false);

  const [syncingTax, setSyncingTax] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [previewItems, setPreviewItems] = useState<PreviewBusinessItem[]>([]);
  const [previewTotal, setPreviewTotal] = useState<number | null>(null);

  const [running, setRunning] = useState(false);
  const [paused, setPaused] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [progressText, setProgressText] = useState<string>(UI_CONFIG.harvest.progressIdle);
  const [logs, setLogs] = useState<string[]>([]);

  const pauseRef = useRef(false);
  const stopRef = useRef(false);

  const addLogs = (lines: string[]) => {
    if (!lines || lines.length === 0) return;
    setLogs((prev) => [...lines, ...prev].slice(0, 350));
  };

  const filteredRegions = useMemo(() => {
    const q = regionQuery.trim().toLowerCase();
    if (!q) return regions;
    return regions.filter(
      (r) => r.name.toLowerCase().includes(q) || r.code.toLowerCase().includes(q)
    );
  }, [regions, regionQuery]);

  const filteredCategories = useMemo(() => {
    const q = categoryQuery.trim().toLowerCase();
    if (!q) return categories;
    return categories.filter(
      (c) => c.name.toLowerCase().includes(q) || c.code.toLowerCase().includes(q)
    );
  }, [categories, categoryQuery]);

  const toggleRegion = (code: string) => {
    setSelectedRegions((prev) =>
      prev.includes(code) ? prev.filter((x) => x !== code) : [...prev, code]
    );
  };

  const toggleCategory = (code: string) => {
    setSelectedCategories((prev) =>
      prev.includes(code) ? prev.filter((x) => x !== code) : [...prev, code]
    );
  };

  const handleSyncClick = async () => {
    setSyncingTax(true);
    try {
      await onSyncTaxonomy();
      onNotify('success', UI_CONFIG.messages.taxonomySynced);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.genericError);
    } finally {
      setSyncingTax(false);
    }
  };

  const handleCloseTempChrome = async () => {
    try {
      const res = await fetch('/api/scraper/stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'CLOSE_CHROME' }),
      });
      if (res.ok) {
        onNotify('success', UI_CONFIG.messages.chromeClosed);
        await onRefreshDashboard();
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    }
  };

  const getDirectUrlList = (): string[] =>
    directUrlsText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

  const handlePreview = async () => {
    const directUrls = getDirectUrlList();
    if (
      directUrls.length === 0 &&
      selectedRegions.length === 0 &&
      selectedCategories.length === 0 &&
      !keyword.trim()
    ) {
      onNotify('error', UI_CONFIG.errors.missingInput);
      return;
    }

    setPreviewing(true);
    try {
      const res = await fetch('/api/scraper/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          directUrl: directUrls[0] || undefined,
          provinceSlug: directUrls[0] ? undefined : selectedRegions[0],
          categorySlug: directUrls[0] ? undefined : selectedCategories[0],
          keyword: keyword.trim() || undefined,
          useChrome9222,
        }),
      });
      const data = (await res.json()) as {
        items?: PreviewBusinessItem[];
        total?: number;
        logs?: string[];
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      setPreviewItems(data.items || []);
      setPreviewTotal(data.total ?? null);
      if (data.logs) addLogs(data.logs);
      onNotify('success', UI_CONFIG.messages.previewLoaded);
    } catch (err) {
      const msg = err instanceof Error ? err.message : UI_CONFIG.errors.networkError;
      addLogs([`[LỖI PREVIEW] ${msg}`]);
      onNotify('error', msg);
    } finally {
      setPreviewing(false);
      await onRefreshDashboard();
    }
  };

  const waitIfPaused = async () => {
    while (pauseRef.current) {
      if (stopRef.current) break;
      await new Promise((r) => setTimeout(r, 250));
    }
  };

  const handleStop = async () => {
    stopRef.current = true;
    pauseRef.current = false;
    setPaused(false);
    setProgressText('Đang dừng khẩn cấp...');
    await fetch('/api/scraper/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'STOP' }),
    }).catch(() => {});
    onNotify('success', UI_CONFIG.messages.stoppedRun);
  };

  const runWebsiteAndVerifyLoop = async (batchId?: string) => {
    setProgressText('Bước 2: Đang truy cập Website doanh nghiệp tìm @gmail.com...');
    while (!stopRef.current) {
      await waitIfPaused();
      if (stopRef.current) break;

      const res = await fetch('/api/scraper/stage2-websites', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          batchId,
          limit: APP_FEATURES.websiteBatchSize,
          useChrome9222,
        }),
      });
      const data = (await res.json()) as {
        processedCount?: number;
        pendingRemaining?: number;
        logs?: string[];
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      if (data.logs) addLogs(data.logs);
      await onRefreshDashboard();

      if (!data.processedCount || data.processedCount === 0 || !data.pendingRemaining) {
        break;
      }
      setProgressText(
        `Bước 2: Đã cào thêm ${data.processedCount} website (còn ${data.pendingRemaining} đang chờ)...`
      );
      setProgressPct((prev) => Math.min(85, Math.max(prev + 4, 65)));
    }

    if (stopRef.current) return;

    setProgressText('Bước 3: Đang bắt tay Google MX Port 25 kiểm tra Gmail Sống...');
    while (!stopRef.current) {
      await waitIfPaused();
      if (stopRef.current) break;

      const res = await fetch('/api/scraper/stage3-verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          batchId,
          limit: APP_FEATURES.verifyBatchSize,
        }),
      });
      const data = (await res.json()) as {
        checkedCount?: number;
        remainingUnverified?: number;
        logs?: string[];
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      if (data.logs) addLogs(data.logs);
      await onRefreshDashboard();

      if (!data.checkedCount || data.checkedCount === 0 || !data.remainingUnverified) {
        break;
      }
      setProgressText(
        `Bước 3: Đã kiểm tra ${data.checkedCount} Gmail (còn ${data.remainingUnverified})...`
      );
      setProgressPct((prev) => Math.min(98, Math.max(prev + 5, 90)));
    }
  };

  const handleRunFullPipeline = async () => {
    const directUrls = getDirectUrlList();
    if (
      directUrls.length === 0 &&
      selectedRegions.length === 0 &&
      selectedCategories.length === 0 &&
      !keyword.trim()
    ) {
      onNotify('error', UI_CONFIG.errors.missingInput);
      return;
    }

    stopRef.current = false;
    pauseRef.current = false;
    setPaused(false);
    setRunning(true);
    setProgressPct(5);

    const clampedPages = Math.min(
      APP_FEATURES.maxMaxPages,
      Math.max(APP_FEATURES.minMaxPages, Number(maxPages) || APP_FEATURES.defaultMaxPages)
    );

    const regionNames =
      selectedRegions
        .map((c) => regions.find((r) => r.code === c)?.name || c)
        .slice(0, 3)
        .join(', ') || 'URL trực tiếp';
    const catNames =
      selectedCategories
        .map((c) => categories.find((x) => x.code === c)?.name || c)
        .slice(0, 3)
        .join(', ') || 'Tất cả';

    let batchId: string | undefined;

    try {
      const startRes = await fetch('/api/scraper/stage1-directory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'START_BATCH',
          regionLabel: regionNames,
          categoryLabel: catNames,
          sourceEntryUrl: directUrls[0] || undefined,
        }),
      });
      const startData = (await startRes.json()) as { batchId?: string; error?: string };
      if (!startRes.ok || !startData.batchId) {
        throw new Error(startData.error || UI_CONFIG.errors.genericError);
      }
      batchId = startData.batchId;

      type ComboJob = {
        directUrl?: string;
        provinceSlug?: string;
        categorySlug?: string;
      };
      const jobs: ComboJob[] = [];
      if (directUrls.length > 0) {
        for (const u of directUrls) jobs.push({ directUrl: u });
      } else {
        const provList = selectedRegions.length > 0 ? selectedRegions : [undefined];
        const catList = selectedCategories.length > 0 ? selectedCategories : [undefined];
        for (const p of provList) {
          for (const c of catList) {
            jobs.push({ provinceSlug: p, categorySlug: c });
          }
        }
      }

      const totalStepsEst = Math.max(1, jobs.length * clampedPages);
      let completedSteps = 0;

      for (const job of jobs) {
        for (let page = 1; page <= clampedPages; page += 1) {
          await waitIfPaused();
          if (stopRef.current) break;

          setProgressText(
            `Bước 1: Đang quét TrangVang247 (${job.directUrl || `${job.provinceSlug || 'Toàn quốc'} x ${job.categorySlug || 'Tất cả'}`}) trang ${page}/${clampedPages}...`
          );

          const res = await fetch('/api/scraper/stage1-directory', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              batchId,
              provinceSlug: job.provinceSlug,
              categorySlug: job.categorySlug,
              keyword: keyword.trim() || undefined,
              directUrl: job.directUrl,
              page,
              useChrome9222,
            }),
          });
          const data = (await res.json()) as {
            hasMore?: boolean;
            logs?: string[];
            error?: string;
          };
          if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
          if (data.logs) addLogs(data.logs);
          completedSteps += 1;
          setProgressPct(Math.min(55, Math.round((completedSteps / totalStepsEst) * 55)));
          await onRefreshDashboard();

          if (!data.hasMore) break;
        }
        if (stopRef.current) break;
      }

      if (!stopRef.current) {
        await runWebsiteAndVerifyLoop(batchId);
      }

      await fetch('/api/scraper/stage1-directory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'FINISH_BATCH',
          batchId,
          finalStatus: stopRef.current ? 'STOPPED' : 'COMPLETED',
        }),
      });

      if (!stopRef.current) {
        setProgressPct(100);
        setProgressText(UI_CONFIG.messages.fullPipelineDone);
        onNotify('success', UI_CONFIG.messages.fullPipelineDone);
      } else {
        setProgressText('Đã dừng tiến trình theo yêu cầu.');
      }
      await onRefreshDashboard();
    } catch (err) {
      const msg = err instanceof Error ? err.message : UI_CONFIG.errors.networkError;
      addLogs([`[LỖI] ${msg}`]);
      onNotify('error', msg);
      if (batchId) {
        await fetch('/api/scraper/stage1-directory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'FINISH_BATCH',
            batchId,
            finalStatus: 'STOPPED',
          }),
        }).catch(() => {});
      }
    } finally {
      setRunning(false);
      setPaused(false);
    }
  };

  const handleCrawlPendingOnly = async () => {
    if (pendingWebsitesCount === 0) {
      onNotify('error', UI_CONFIG.errors.noPendingWebsites);
      return;
    }

    stopRef.current = false;
    pauseRef.current = false;
    setPaused(false);
    setRunning(true);
    setProgressPct(15);

    try {
      await fetch('/api/scraper/stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'RESET' }),
      });

      await runWebsiteAndVerifyLoop();
      if (!stopRef.current) {
        setProgressPct(100);
        setProgressText(UI_CONFIG.messages.crawlPendingDone);
        onNotify('success', UI_CONFIG.messages.crawlPendingDone);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : UI_CONFIG.errors.networkError;
      addLogs([`[LỖI] ${msg}`]);
      onNotify('error', msg);
    } finally {
      setRunning(false);
      setPaused(false);
    }
  };

  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h2 className="text-base font-semibold text-[#0F172A]">
            {UI_CONFIG.harvest.taxonomyTitle}
          </h2>
          <button
            type="button"
            disabled={syncingTax || running}
            onClick={() => void handleSyncClick()}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs font-semibold text-[#0F172A] hover:bg-slate-100 disabled:opacity-50"
          >
            <RefreshIcon className={`h-4 w-4 ${syncingTax ? 'animate-spin' : ''}`} />
            <span>
              {syncingTax
                ? UI_CONFIG.harvest.syncingTaxonomyBtn
                : UI_CONFIG.harvest.syncTaxonomyBtn}
            </span>
          </button>
        </div>

        {/* Priority region presets */}
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-xs font-medium text-slate-600">
            {UI_CONFIG.harvest.quickPresetsLabel}
          </span>
          {PRIORITY_REGION_CODES.map((code) => {
            const reg = regions.find((r) => r.code === code);
            if (!reg) return null;
            const active = selectedRegions.includes(code);
            return (
              <button
                key={code}
                type="button"
                disabled={running}
                onClick={() => toggleRegion(code)}
                className={`min-h-[34px] rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                  active
                    ? 'border-[#1D4ED8] bg-[#1D4ED8] text-white'
                    : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#0F172A] hover:border-slate-300'
                }`}
              >
                {reg.name}
              </button>
            );
          })}
        </div>

        {/* Region + Category Dual Selectors */}
        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#0F172A]">
                {UI_CONFIG.harvest.regionsLabel} ({selectedRegions.length}/{regions.length})
              </span>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  disabled={running}
                  onClick={() => setSelectedRegions(regions.map((r) => r.code))}
                  className="rounded border border-[#E2E8F0] bg-white px-2 py-1 text-xs text-[#1D4ED8]"
                >
                  {UI_CONFIG.harvest.selectAllBtn}
                </button>
                <button
                  type="button"
                  disabled={running}
                  onClick={() => setSelectedRegions([])}
                  className="rounded border border-[#E2E8F0] bg-white px-2 py-1 text-xs text-slate-600"
                >
                  {UI_CONFIG.harvest.clearSelectBtn}
                </button>
              </div>
            </div>
            <input
              type="text"
              value={regionQuery}
              onChange={(e) => setRegionQuery(e.target.value)}
              placeholder={UI_CONFIG.harvest.regionSearchPlaceholder}
              className="mt-2 min-h-[42px] w-full rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-base text-[#0F172A] sm:text-sm"
            />
            <div className="mt-2 grid max-h-52 grid-cols-1 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2">
              {filteredRegions.map((reg) => {
                const checked = selectedRegions.includes(reg.code);
                return (
                  <label
                    key={reg.code}
                    className={`flex min-h-[38px] cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
                      checked
                        ? 'border-[#1D4ED8] bg-white font-semibold text-[#1D4ED8]'
                        : 'border-[#E2E8F0] bg-white text-[#0F172A]'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={running}
                      onChange={() => toggleRegion(reg.code)}
                      className="h-4 w-4 shrink-0 rounded border-slate-300"
                    />
                    <span className="truncate">{reg.name}</span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#0F172A]">
                {UI_CONFIG.harvest.categoriesLabel} ({selectedCategories.length}/{categories.length})
              </span>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  disabled={running}
                  onClick={() => setSelectedCategories(categories.map((c) => c.code))}
                  className="rounded border border-[#E2E8F0] bg-white px-2 py-1 text-xs text-[#1D4ED8]"
                >
                  {UI_CONFIG.harvest.selectAllBtn}
                </button>
                <button
                  type="button"
                  disabled={running}
                  onClick={() => setSelectedCategories([])}
                  className="rounded border border-[#E2E8F0] bg-white px-2 py-1 text-xs text-slate-600"
                >
                  {UI_CONFIG.harvest.clearSelectBtn}
                </button>
              </div>
            </div>
            <input
              type="text"
              value={categoryQuery}
              onChange={(e) => setCategoryQuery(e.target.value)}
              placeholder={UI_CONFIG.harvest.categorySearchPlaceholder}
              className="mt-2 min-h-[42px] w-full rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-base text-[#0F172A] sm:text-sm"
            />
            <div className="mt-2 grid max-h-52 grid-cols-1 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2">
              {filteredCategories.map((cat) => {
                const checked = selectedCategories.includes(cat.code);
                return (
                  <label
                    key={cat.code}
                    className={`flex min-h-[38px] cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
                      checked
                        ? 'border-[#1D4ED8] bg-white font-semibold text-[#1D4ED8]'
                        : 'border-[#E2E8F0] bg-white text-[#0F172A]'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={running}
                      onChange={() => toggleCategory(cat.code)}
                      className="h-4 w-4 shrink-0 rounded border-slate-300"
                    />
                    <span className="truncate">{cat.name}</span>
                  </label>
                );
              })}
            </div>
          </div>
        </div>

        {/* Keyword, Direct URLs, and Max Pages */}
        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
          <div>
            <label className="block text-xs font-semibold text-[#0F172A]">
              {UI_CONFIG.harvest.keywordLabel}
            </label>
            <input
              type="text"
              disabled={running}
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder={UI_CONFIG.harvest.keywordPlaceholder}
              className="mt-1.5 min-h-[44px] w-full rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-base text-[#0F172A] sm:text-sm"
            />
            <label className="mt-3 block text-xs font-semibold text-[#0F172A]">
              {UI_CONFIG.harvest.maxPagesLabel}
            </label>
            <input
              type="number"
              min={APP_FEATURES.minMaxPages}
              max={APP_FEATURES.maxMaxPages}
              disabled={running}
              value={maxPages}
              onChange={(e) => setMaxPages(Number(e.target.value))}
              className="mt-1.5 min-h-[44px] w-32 rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-base text-[#0F172A] sm:text-sm"
            />
          </div>

          <div className="lg:col-span-2">
            <label className="block text-xs font-semibold text-[#0F172A]">
              {UI_CONFIG.harvest.directUrlLabel}
            </label>
            <textarea
              rows={3}
              disabled={running}
              value={directUrlsText}
              onChange={(e) => setDirectUrlsText(e.target.value)}
              placeholder={UI_CONFIG.harvest.directUrlPlaceholder}
              className="mt-1.5 w-full rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-base text-[#0F172A] sm:text-sm"
            />
          </div>
        </div>

        {/* Optional Lightweight Chrome 9222 Temp Profile Toggle */}
        <div className="mt-4 flex flex-col gap-2 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3 sm:flex-row sm:items-center sm:justify-between">
          <label className="flex cursor-pointer items-center gap-2.5 text-xs font-medium text-[#0F172A]">
            <input
              type="checkbox"
              checked={useChrome9222}
              disabled={running}
              onChange={(e) => setUseChrome9222(e.target.checked)}
              className="h-5 w-5 shrink-0 rounded border-slate-300"
            />
            <span>{UI_CONFIG.harvest.chromeSectionLabel}</span>
          </label>
          <div className="flex items-center gap-2">
            <span className="text-xs text-slate-600">
              {chromeStatus?.isOpen
                ? UI_CONFIG.harvest.chromeStatusOpen
                : UI_CONFIG.harvest.chromeStatusClosed}
            </span>
            {chromeStatus?.isOpen && (
              <button
                type="button"
                onClick={() => void handleCloseTempChrome()}
                className="min-h-[36px] rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-800 hover:bg-rose-100"
              >
                {UI_CONFIG.harvest.closeChromeBtn}
              </button>
            )}
          </div>
        </div>

        {/* 3 Clear Execution Buttons + Pause/Stop */}
        <div className="mt-4 flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={running || previewing}
            onClick={() => void handlePreview()}
            className="inline-flex min-h-[46px] items-center gap-1.5 rounded-xl border border-[#0F172A] bg-white px-4 py-2 text-xs font-semibold text-[#0F172A] hover:bg-slate-50 disabled:opacity-50"
          >
            <EyeIcon className="h-4 w-4 shrink-0" />
            <span>
              {previewing ? UI_CONFIG.harvest.previewingBtn : UI_CONFIG.harvest.previewBtn}
            </span>
          </button>

          <button
            type="button"
            disabled={running}
            onClick={() => void handleRunFullPipeline()}
            className="inline-flex min-h-[46px] items-center gap-1.5 rounded-xl bg-[#1D4ED8] px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
          >
            <PlayIcon className="h-4 w-4 shrink-0" />
            <span>{UI_CONFIG.harvest.runFullBtn}</span>
          </button>

          <button
            type="button"
            disabled={running || pendingWebsitesCount === 0}
            onClick={() => void handleCrawlPendingOnly()}
            className="inline-flex min-h-[46px] items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-4 py-2 text-xs font-semibold text-[#1D4ED8] hover:bg-blue-100 disabled:opacity-50"
          >
            <PlayIcon className="h-4 w-4 shrink-0" />
            <span>
              {UI_CONFIG.harvest.crawlPendingBtn} ({pendingWebsitesCount})
            </span>
          </button>

          {running && (
            <>
              <button
                type="button"
                onClick={() => {
                  pauseRef.current = !pauseRef.current;
                  setPaused(pauseRef.current);
                }}
                className="inline-flex min-h-[46px] items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-semibold text-amber-900"
              >
                {paused ? <PlayIcon className="h-4 w-4" /> : <PauseIcon className="h-4 w-4" />}
                <span>
                  {paused ? UI_CONFIG.harvest.resumeBtn : UI_CONFIG.harvest.pauseBtn}
                </span>
              </button>

              <button
                type="button"
                onClick={() => void handleStop()}
                className="inline-flex min-h-[46px] items-center gap-1.5 rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-800"
              >
                <StopIcon className="h-4 w-4" />
                <span>{UI_CONFIG.harvest.stopBtn}</span>
              </button>
            </>
          )}
        </div>

        {/* Live Progress Strip */}
        {(running || progressPct > 0) && (
          <div className="mt-4 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-[#0F172A]">
              <span>{paused ? 'Đang tạm dừng...' : progressText}</span>
              <span>{progressPct}%</span>
            </div>
            <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-slate-200">
              <div
                className="h-full rounded-full bg-[#1D4ED8] transition-all duration-300"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>
        )}
      </section>

      {/* Preview Result Table */}
      {previewItems.length > 0 && (
        <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[#0F172A]">
              {UI_CONFIG.harvest.progressPreviewDone}
            </h3>
            {previewTotal !== null && (
              <span className="text-xs font-medium text-slate-600">
                Tổng kết quả trên TV247: {previewTotal.toLocaleString('vi-VN')}
              </span>
            )}
          </div>
          <div className="touch-scroll-x mt-3 overflow-x-auto">
            <table className="w-full min-w-[700px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-slate-600">
                  <th className="px-3 py-2 font-semibold">{UI_CONFIG.harvest.previewCols.company}</th>
                  <th className="px-3 py-2 font-semibold">
                    {UI_CONFIG.harvest.previewCols.regionCategory}
                  </th>
                  <th className="px-3 py-2 font-semibold">{UI_CONFIG.harvest.previewCols.website}</th>
                  <th className="px-3 py-2 font-semibold">{UI_CONFIG.harvest.previewCols.contact}</th>
                  <th className="px-3 py-2 font-semibold">{UI_CONFIG.harvest.previewCols.source}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
                {previewItems.map((it) => (
                  <tr key={it.slug} className="hover:bg-slate-50">
                    <td className="px-3 py-2.5 font-medium text-[#0F172A]">
                      <a
                        href={it.tv247ListingUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 hover:text-[#1D4ED8]"
                      >
                        <span>{it.companyName}</span>
                        <ExternalLinkIcon />
                      </a>
                      {it.address && <div className="mt-0.5 text-[11px] text-slate-500">{it.address}</div>}
                    </td>
                    <td className="px-3 py-2.5 text-slate-700">
                      <div>{it.regionName}</div>
                      <div className="text-[11px] text-slate-500">{it.categoryName}</div>
                    </td>
                    <td className="px-3 py-2.5">
                      {it.websiteUrl ? (
                        <a
                          href={it.websiteUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="font-medium text-[#1D4ED8] hover:underline"
                        >
                          {it.cleanDomain}
                        </a>
                      ) : (
                        <span className="text-slate-400">
                          {it.websiteStatus === 'SOCIAL_SKIPPED'
                            ? `MXH/TMĐT (${it.cleanDomain || '-'})`
                            : 'Không có'}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-slate-700">
                      <div>{it.phone || '-'}</div>
                      {it.directoryGmails.length > 0 && (
                        <div className="mt-0.5 font-medium text-emerald-700">
                          {it.directoryGmails.map((g) => g.email).join(', ')}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-[11px] text-slate-500">
                      {it.websiteSourceMethod}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Live Execution Log */}
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
        <h3 className="text-sm font-semibold text-[#0F172A]">{UI_CONFIG.harvest.logsTitle}</h3>
        <div className="mt-2.5 max-h-64 overflow-y-auto rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3 font-mono text-xs text-slate-700">
          {logs.length === 0 ? (
            <p className="font-sans text-slate-500">{UI_CONFIG.harvest.logsEmpty}</p>
          ) : (
            <ul className="space-y-1">
              {logs.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
