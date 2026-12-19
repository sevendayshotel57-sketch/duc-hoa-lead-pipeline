'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ALL_PRESET_PINTEREST_KEYWORDS,
  PINTEREST_KEYWORD_GROUPS,
} from '@/config/pinterest-keywords';
import { UI_CONFIG } from '@/config/ui-config';
import type {
  PinterestAspectFilter,
  PinterestFolderMode,
  PinterestGalleryResponse,
  PinterestManifestItem,
  PinterestStatusResponse,
} from '@/types/pinterest';
import {
  DownloadIcon,
  ExternalLinkIcon,
  EyeIcon,
  PlayIcon,
  RefreshIcon,
  StopIcon,
} from '@/components/Icons';

interface PinterestDownloaderTabProps {
  onNotify?: (type: 'success' | 'error', text: string) => void;
}

const MAX_IMAGES_OPTIONS = [15, 25, 30, 60, 100];
const MIN_WIDTH_OPTIONS = [600, 800, 1080, 1440];

function formatBytesKb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${Math.round(bytes / 1024)} KB`;
}

export function PinterestDownloaderTab({ onNotify }: PinterestDownloaderTabProps) {
  const copy = UI_CONFIG.pinterestTab;

  const [outputRootDir, setOutputRootDir] = useState<string>('');
  const [selectedKeywords, setSelectedKeywords] = useState<string[]>(() => [
    ...ALL_PRESET_PINTEREST_KEYWORDS,
  ]);
  const [customKeywordsText, setCustomKeywordsText] = useState<string>('');
  const [maxImagesPerKeyword, setMaxImagesPerKeyword] = useState<number>(25);
  const [minWidth, setMinWidth] = useState<number>(800);
  const [aspectFilter, setAspectFilter] = useState<PinterestAspectFilter>('ALL');
  const [folderMode, setFolderMode] = useState<PinterestFolderMode>('GROUP_FOLDERS');
  const [useHeadless, setUseHeadless] = useState<boolean>(true);

  const [status, setStatus] = useState<PinterestStatusResponse | null>(null);
  const [gallery, setGallery] = useState<PinterestGalleryResponse | null>(null);
  const [galleryGroupFilter, setGalleryGroupFilter] = useState<string>('ALL');
  const [galleryAspectFilter, setGalleryAspectFilter] = useState<PinterestAspectFilter>('ALL');
  const [gallerySearch, setGallerySearch] = useState<string>('');
  const [galleryLoading, setGalleryLoading] = useState<boolean>(false);

  const [actionBusy, setActionBusy] = useState<boolean>(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [zoomItem, setZoomItem] = useState<PinterestManifestItem | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const lastDownloadedRef = useRef<number>(0);
  const prevStatusRef = useRef<string>('IDLE');
  const initializedDirRef = useRef<boolean>(false);

  const notify = useCallback(
    (type: 'success' | 'error', text: string) => {
      if (type === 'error') {
        setLocalError(text);
      } else {
        setLocalError(null);
      }
      if (onNotify) {
        onNotify(type, text);
      }
    },
    [onNotify]
  );

  const parsedCustomKeywords = useMemo(() => {
    return customKeywordsText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  }, [customKeywordsText]);

  const totalSelectedCount = useMemo(() => {
    const uniq = new Set<string>();
    for (const kw of selectedKeywords) uniq.add(kw.trim().toLowerCase());
    for (const kw of parsedCustomKeywords) uniq.add(kw.trim().toLowerCase());
    return uniq.size;
  }, [selectedKeywords, parsedCustomKeywords]);

  const fetchStatus = useCallback(async (dirOverride?: string) => {
    const dirToQuery = dirOverride ?? outputRootDir;
    const qs = dirToQuery ? `?outputRootDir=${encodeURIComponent(dirToQuery)}` : '';
    const res = await fetch(`/api/pinterest/status${qs}`, { cache: 'no-store' });
    if (!res.ok) {
      throw new Error(copy.notices.loadError);
    }
    const data = (await res.json()) as PinterestStatusResponse;
    setStatus(data);
    if (!initializedDirRef.current) {
      initializedDirRef.current = true;
      setOutputRootDir(data.outputRootDir || data.defaultOutputRootDir);
    }
    return data;
  }, [copy.notices.loadError, outputRootDir]);

  const fetchGallery = useCallback(
    async (opts?: { dir?: string; groupId?: string; aspect?: PinterestAspectFilter; q?: string }) => {
      const root = opts?.dir ?? outputRootDir;
      const groupId = opts?.groupId ?? galleryGroupFilter;
      const aspect = opts?.aspect ?? galleryAspectFilter;
      const search = opts?.q ?? gallerySearch;

      const params = new URLSearchParams();
      if (root) params.set('outputRootDir', root);
      if (groupId && groupId !== 'ALL') params.set('groupId', groupId);
      if (aspect && aspect !== 'ALL') params.set('aspectFilter', aspect);
      if (search.trim()) params.set('search', search.trim());

      setGalleryLoading(true);
      try {
        const res = await fetch(`/api/pinterest/gallery?${params.toString()}`, {
          cache: 'no-store',
        });
        if (!res.ok) {
          throw new Error(copy.notices.loadError);
        }
        const data = (await res.json()) as PinterestGalleryResponse;
        setGallery(data);
      } catch {
        // Keep current gallery on transient error
      } finally {
        setGalleryLoading(false);
      }
    },
    [copy.notices.loadError, galleryAspectFilter, galleryGroupFilter, gallerySearch, outputRootDir]
  );

  // Initial load
  useEffect(() => {
    void (async () => {
      try {
        const st = await fetchStatus();
        await fetchGallery({ dir: st.outputRootDir || st.defaultOutputRootDir });
      } catch (err) {
        const msg = err instanceof Error ? err.message : copy.notices.loadError;
        setLocalError(msg);
      }
    })();
    // Run once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Poll status while running/stopping
  const isRunning = status?.status === 'RUNNING' || status?.status === 'STOPPING';

  useEffect(() => {
    if (!isRunning) return;
    const timer = window.setInterval(() => {
      void (async () => {
        try {
          const st = await fetchStatus();
          if (st.totalDownloaded > lastDownloadedRef.current) {
            lastDownloadedRef.current = st.totalDownloaded;
            await fetchGallery({ dir: st.outputRootDir });
          }
          if (
            prevStatusRef.current !== st.status &&
            (st.status === 'COMPLETED' || st.status === 'STOPPED' || st.status === 'ERROR')
          ) {
            await fetchGallery({ dir: st.outputRootDir });
          }
          prevStatusRef.current = st.status;
        } catch {
          // Ignore transient poll hiccup
        }
      })();
    }, 1200);

    return () => window.clearInterval(timer);
  }, [isRunning, fetchStatus, fetchGallery]);

  // Reload gallery when filters change
  useEffect(() => {
    if (!initializedDirRef.current) return;
    void fetchGallery();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [galleryGroupFilter, galleryAspectFilter]);

  // Escape key closes zoom modal
  useEffect(() => {
    if (!zoomItem) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setZoomItem(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [zoomItem]);

  const toggleKeyword = (kw: string) => {
    setSelectedKeywords((prev) =>
      prev.includes(kw) ? prev.filter((item) => item !== kw) : [...prev, kw]
    );
  };

  const selectGroupKeywords = (keywords: string[]) => {
    setSelectedKeywords((prev) => Array.from(new Set([...prev, ...keywords])));
  };

  const clearGroupKeywords = (keywords: string[]) => {
    const removeSet = new Set(keywords);
    setSelectedKeywords((prev) => prev.filter((item) => !removeSet.has(item)));
  };

  const handleStart = async () => {
    setActionBusy(true);
    setLocalError(null);
    try {
      const res = await fetch('/api/pinterest/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          outputRootDir: outputRootDir.trim() || undefined,
          selectedKeywords,
          customKeywords: parsedCustomKeywords,
          maxImagesPerKeyword,
          minWidth,
          aspectFilter,
          folderMode,
          concurrency: 4,
          useHeadless,
        }),
      });
      const data = (await res.json()) as PinterestStatusResponse & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || copy.notices.loadError);
      }
      lastDownloadedRef.current = data.totalDownloaded;
      prevStatusRef.current = data.status;
      setStatus(data);
      notify('success', copy.notices.started);
    } catch (err) {
      const msg = err instanceof Error ? err.message : copy.notices.loadError;
      notify('error', msg);
    } finally {
      setActionBusy(false);
    }
  };

  const handleStop = async () => {
    setActionBusy(true);
    try {
      const res = await fetch('/api/pinterest/stop', { method: 'POST' });
      const data = (await res.json()) as PinterestStatusResponse & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || copy.notices.loadError);
      }
      setStatus(data);
      notify('success', copy.notices.stopped);
    } catch (err) {
      const msg = err instanceof Error ? err.message : copy.notices.loadError;
      notify('error', msg);
    } finally {
      setActionBusy(false);
    }
  };

  const handleOpenFolder = async () => {
    setActionBusy(true);
    try {
      const res = await fetch('/api/pinterest/open-folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'OPEN_FOLDER',
          outputRootDir: outputRootDir.trim() || undefined,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; message?: string; error?: string };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || data.message || copy.notices.loadError);
      }
      notify('success', data.message || copy.buttons.openFolder);
    } catch (err) {
      const msg = err instanceof Error ? err.message : copy.notices.loadError;
      notify('error', msg);
    } finally {
      setActionBusy(false);
    }
  };

  const handleOpenLoginChrome = async () => {
    setActionBusy(true);
    try {
      const res = await fetch('/api/pinterest/open-folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'OPEN_LOGIN_CHROME',
          outputRootDir: outputRootDir.trim() || undefined,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; message?: string; error?: string };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || data.message || copy.notices.loadError);
      }
      notify('success', data.message || copy.buttons.openLoginChrome);
      void fetchStatus();
    } catch (err) {
      const msg = err instanceof Error ? err.message : copy.notices.loadError;
      notify('error', msg);
    } finally {
      setActionBusy(false);
    }
  };

  const handleDeleteImage = async (item: PinterestManifestItem) => {
    const confirmed = window.confirm(copy.modal.confirmDelete);
    if (!confirmed) return;

    setDeletingId(item.id);
    try {
      const res = await fetch('/api/pinterest/gallery', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          outputRootDir: outputRootDir.trim() || status?.outputRootDir,
          id: item.id,
          relativePath: item.relativePath,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || copy.notices.loadError);
      }
      if (zoomItem?.id === item.id) {
        setZoomItem(null);
      }
      notify('success', copy.notices.deleted);
      await Promise.all([fetchGallery(), fetchStatus()]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : copy.notices.loadError;
      notify('error', msg);
    } finally {
      setDeletingId(null);
    }
  };

  const keywordCounts = gallery?.keywordCounts ?? status?.keywordCounts ?? {};
  const groupCounts = gallery?.groupCounts ?? status?.groupCounts ?? {};
  const effectiveRoot = gallery?.outputRootDir || status?.outputRootDir || outputRootDir;

  const progressPct = useMemo(() => {
    if (!status || status.totalKeywords <= 0) return 0;
    if (status.status === 'COMPLETED') return 100;
    return Math.min(100, Math.round((status.currentKeywordIndex / status.totalKeywords) * 100));
  }, [status]);

  const buildFileUrl = (relativePath: string, download = false) => {
    const params = new URLSearchParams();
    params.set('path', relativePath);
    if (effectiveRoot) params.set('root', effectiveRoot);
    if (download) params.set('download', '1');
    return `/api/pinterest/file?${params.toString()}`;
  };

  const selectedSet = useMemo(() => new Set(selectedKeywords), [selectedKeywords]);

  return (
    <div className="space-y-4">
      {/* Intro Banner */}
      <section className="rounded-2xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 shadow-sm sm:p-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
          <div className="space-y-1">
            <h2 className="text-lg font-bold text-[#0F172A] sm:text-xl">{copy.title}</h2>
            <p className="text-xs leading-relaxed text-slate-600 sm:text-sm">{copy.subtitle}</p>
            <p className="text-xs font-medium text-[#1D4ED8]">{copy.isolationNote}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={actionBusy}
              onClick={() => void handleOpenFolder()}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 py-2 text-xs font-semibold text-[#0F172A] transition hover:bg-slate-100 disabled:opacity-50 sm:text-sm"
            >
              <ExternalLinkIcon className="h-4 w-4 text-slate-600" />
              {copy.buttons.openFolder}
            </button>
            <button
              type="button"
              disabled={actionBusy}
              onClick={() => void handleOpenLoginChrome()}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-[#1D4ED8]/30 bg-blue-50 px-3.5 py-2 text-xs font-semibold text-[#1D4ED8] transition hover:bg-blue-100 disabled:opacity-50 sm:text-sm"
            >
              <EyeIcon className="h-4 w-4" />
              {copy.buttons.openLoginChrome}
            </button>
          </div>
        </div>

        {localError && (
          <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-900 sm:text-sm">
            {localError}
          </div>
        )}
      </section>

      {/* Bento Controls Bar */}
      <section className="rounded-2xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 shadow-sm sm:p-5">
        <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <h3 className="text-sm font-bold text-[#0F172A] sm:text-base">{copy.settingsTitle}</h3>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setSelectedKeywords([...ALL_PRESET_PINTEREST_KEYWORDS])}
              className="min-h-[40px] rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-xs font-semibold text-[#0F172A] hover:bg-slate-100"
            >
              {copy.buttons.selectAll35}
            </button>
            <button
              type="button"
              onClick={() => setSelectedKeywords([])}
              className="min-h-[40px] rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50"
            >
              {copy.buttons.clearAll}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
          <div className="md:col-span-2 lg:col-span-4">
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              {copy.outputDirLabel}
            </label>
            <input
              type="text"
              value={outputRootDir}
              onChange={(e) => setOutputRootDir(e.target.value)}
              disabled={isRunning}
              className="w-full rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2.5 text-base text-[#0F172A] outline-none transition focus:border-[#1D4ED8] focus:bg-[#FFFFFF] disabled:opacity-60"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              {copy.maxImagesLabel}
            </label>
            <select
              value={maxImagesPerKeyword}
              onChange={(e) => setMaxImagesPerKeyword(Number(e.target.value))}
              disabled={isRunning}
              className="w-full rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2.5 text-base text-[#0F172A] outline-none focus:border-[#1D4ED8] disabled:opacity-60"
            >
              {MAX_IMAGES_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {opt} ảnh / từ khóa
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              {copy.minWidthLabel}
            </label>
            <select
              value={minWidth}
              onChange={(e) => setMinWidth(Number(e.target.value))}
              disabled={isRunning}
              className="w-full rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2.5 text-base text-[#0F172A] outline-none focus:border-[#1D4ED8] disabled:opacity-60"
            >
              {MIN_WIDTH_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}px
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              {copy.aspectFilterLabel}
            </label>
            <select
              value={aspectFilter}
              onChange={(e) => setAspectFilter(e.target.value as PinterestAspectFilter)}
              disabled={isRunning}
              className="w-full rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2.5 text-base text-[#0F172A] outline-none focus:border-[#1D4ED8] disabled:opacity-60"
            >
              <option value="ALL">{copy.aspectOptions.ALL}</option>
              <option value="PORTRAIT">{copy.aspectOptions.PORTRAIT}</option>
              <option value="LANDSCAPE">{copy.aspectOptions.LANDSCAPE}</option>
              <option value="SQUARE">{copy.aspectOptions.SQUARE}</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              {copy.folderModeLabel}
            </label>
            <select
              value={folderMode}
              onChange={(e) => setFolderMode(e.target.value as PinterestFolderMode)}
              disabled={isRunning}
              className="w-full rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2.5 text-base text-[#0F172A] outline-none focus:border-[#1D4ED8] disabled:opacity-60"
            >
              <option value="GROUP_FOLDERS">{copy.folderModeOptions.GROUP_FOLDERS}</option>
              <option value="KEYWORD_SUBFOLDERS">{copy.folderModeOptions.KEYWORD_SUBFOLDERS}</option>
            </select>
          </div>
        </div>

        <div className="mt-4 flex flex-col gap-3 border-t border-[#E2E8F0] pt-4 sm:flex-row sm:items-center sm:justify-between">
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700 sm:text-sm">
            <input
              type="checkbox"
              checked={useHeadless}
              onChange={(e) => setUseHeadless(e.target.checked)}
              disabled={isRunning}
              className="h-4 w-4 rounded border-slate-300 text-[#1D4ED8]"
            />
            {copy.headlessLabel}
          </label>

          <div className="flex flex-wrap items-center gap-2">
            {!isRunning ? (
              <button
                type="button"
                disabled={actionBusy || totalSelectedCount === 0}
                onClick={() => void handleStart()}
                className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-[#1D4ED8] px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-blue-800 disabled:opacity-50 sm:w-auto"
              >
                <PlayIcon className="h-4 w-4" />
                {`${copy.buttons.start} (${totalSelectedCount})`}
              </button>
            ) : (
              <button
                type="button"
                disabled={actionBusy || status?.status === 'STOPPING'}
                onClick={() => void handleStop()}
                className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-rose-600 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-rose-700 disabled:opacity-50 sm:w-auto"
              >
                <StopIcon className="h-4 w-4" />
                {status?.status === 'STOPPING' ? copy.buttons.stopping : copy.buttons.stop}
              </button>
            )}
          </div>
        </div>
      </section>

      {/* 3 Preset Keyword Group Cards + Custom Keywords Card (Bento Grid) */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-[#0F172A] sm:text-base">
            {copy.keywordsSectionTitle}
          </h3>
          <span className="rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-2.5 py-1 text-xs font-semibold text-[#1D4ED8]">
            {`${copy.selectedCountPrefix}: ${totalSelectedCount}`}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {PINTEREST_KEYWORD_GROUPS.map((group) => {
            const meta = copy.groups[group.id];
            const selectedInGroup = group.keywords.filter((kw) => selectedSet.has(kw)).length;
            const downloadedInGroup = groupCounts[group.id] || 0;

            return (
              <article
                key={group.id}
                className="flex flex-col rounded-2xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 shadow-sm"
              >
                <div className="mb-2 flex items-start justify-between gap-2">
                  <div>
                    <h4 className="text-sm font-bold text-[#0F172A]">{meta.title}</h4>
                    <p className="mt-0.5 text-xs text-slate-600">{meta.description}</p>
                  </div>
                  <span className="shrink-0 rounded-lg border border-blue-200 bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-[#1D4ED8]">
                    {`${copy.downloadedBadgePrefix}: ${downloadedInGroup}`}
                  </span>
                </div>

                <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0] pb-2.5">
                  <span className="font-mono text-[11px] text-slate-500">{group.folderName}</span>
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] font-semibold text-slate-600">
                      {`${selectedInGroup}/${group.keywords.length}`}
                    </span>
                    <button
                      type="button"
                      onClick={() => selectGroupKeywords(group.keywords)}
                      className="rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-1 text-[11px] font-semibold text-[#0F172A] hover:bg-slate-100"
                    >
                      {copy.buttons.selectGroup}
                    </button>
                    <button
                      type="button"
                      onClick={() => clearGroupKeywords(group.keywords)}
                      className="rounded-md border border-[#E2E8F0] bg-[#FFFFFF] px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
                    >
                      {copy.buttons.clearGroup}
                    </button>
                  </div>
                </div>

                <ul className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
                  {group.keywords.map((kw) => {
                    const checked = selectedSet.has(kw);
                    const count = keywordCounts[kw] || 0;
                    return (
                      <li key={kw}>
                        <label
                          className={`flex cursor-pointer items-center justify-between gap-2 rounded-xl border px-2.5 py-2 text-xs transition ${
                            checked
                              ? 'border-[#1D4ED8]/40 bg-blue-50/70 text-[#0F172A]'
                              : 'border-[#E2E8F0] bg-[#F8FAFC] text-slate-600 hover:bg-slate-100'
                          }`}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleKeyword(kw)}
                              className="h-4 w-4 shrink-0 rounded border-slate-300 text-[#1D4ED8]"
                            />
                            <span className="truncate font-medium">{kw}</span>
                          </span>
                          <span
                            className={`shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-semibold ${
                              count > 0
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-slate-200/70 text-slate-600'
                            }`}
                          >
                            {count}
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              </article>
            );
          })}
        </div>

        {/* Custom Keywords Card */}
        <div className="rounded-2xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 shadow-sm">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-bold text-[#0F172A]">{copy.groups.CUSTOM.title}</h4>
              <p className="text-xs text-slate-600">{copy.groups.CUSTOM.description}</p>
            </div>
            <span className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-0.5 text-xs font-semibold text-slate-700">
              {`+${parsedCustomKeywords.length}`}
            </span>
          </div>
          <label className="sr-only">{copy.customKeywordsLabel}</label>
          <textarea
            rows={3}
            value={customKeywordsText}
            onChange={(e) => setCustomKeywordsText(e.target.value)}
            disabled={isRunning}
            placeholder={copy.customKeywordsPlaceholder}
            className="w-full rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-base text-[#0F172A] outline-none transition focus:border-[#1D4ED8] focus:bg-[#FFFFFF] disabled:opacity-60"
          />
        </div>
      </section>

      {/* Live Progress & Logs */}
      <section className="rounded-2xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 shadow-sm sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-bold text-[#0F172A] sm:text-base">{copy.progressTitle}</h3>
            <span
              className={`rounded-lg px-2.5 py-0.5 text-xs font-semibold ${
                status?.status === 'RUNNING'
                  ? 'bg-blue-100 text-[#1D4ED8]'
                  : status?.status === 'COMPLETED'
                  ? 'bg-emerald-100 text-emerald-800'
                  : status?.status === 'ERROR'
                  ? 'bg-rose-100 text-rose-800'
                  : 'bg-slate-100 text-slate-700'
              }`}
            >
              {copy.statusLabels[status?.status || 'IDLE']}
            </span>
          </div>
          <span className="text-xs font-semibold text-slate-600">
            {`${status?.currentKeywordIndex || 0} / ${status?.totalKeywords || 0} (${progressPct}%)`}
          </span>
        </div>

        <div className="mb-3 h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
          <div
            className="h-full rounded-full bg-[#1D4ED8] transition-all duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>

        {status?.currentKeyword && (
          <p className="mb-3 truncate text-xs font-medium text-slate-600">
            {`Từ khóa hiện tại: ${status.currentKeyword}`}
          </p>
        )}

        <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {[
            { label: copy.stats.discovered, value: status?.totalDiscovered ?? 0, tone: 'text-[#0F172A]' },
            { label: copy.stats.downloaded, value: status?.totalDownloaded ?? 0, tone: 'text-emerald-700' },
            { label: copy.stats.skippedDup, value: status?.totalSkippedDup ?? 0, tone: 'text-amber-700' },
            { label: copy.stats.skippedLowRes, value: status?.totalSkippedLowRes ?? 0, tone: 'text-slate-600' },
            { label: copy.stats.skippedAspect, value: status?.totalSkippedAspect ?? 0, tone: 'text-slate-600' },
            { label: copy.stats.failed, value: status?.totalFailed ?? 0, tone: 'text-rose-700' },
          ].map((tile) => (
            <div
              key={tile.label}
              className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2"
            >
              <div className="text-[11px] font-medium text-slate-500">{tile.label}</div>
              <div className={`text-lg font-bold ${tile.tone}`}>{tile.value}</div>
            </div>
          ))}
        </div>

        <div className="max-h-52 overflow-y-auto rounded-xl border border-[#E2E8F0] bg-slate-50 p-3 font-mono text-[11px] leading-relaxed text-slate-700 sm:text-xs">
          {status && status.logs.length > 0 ? (
            status.logs.map((line, idx) => (
              <div key={`${idx}-${line.slice(0, 12)}`} className="whitespace-pre-wrap break-words">
                {line}
              </div>
            ))
          ) : (
            <div className="text-slate-500">{copy.logEmpty}</div>
          )}
        </div>
      </section>

      {/* Bento Image Gallery */}
      <section className="rounded-2xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 shadow-sm sm:p-5">
        <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h3 className="text-sm font-bold text-[#0F172A] sm:text-base">{copy.galleryTitle}</h3>
            <p className="text-xs text-slate-500">
              {`${copy.galleryShowingPrefix} ${gallery?.items.length ?? 0} ${copy.galleryOfText} ${gallery?.total ?? 0} ${copy.galleryImagesSuffix}`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={gallerySearch}
              onChange={(e) => setGallerySearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void fetchGallery();
              }}
              placeholder={copy.gallerySearchPlaceholder}
              className="min-w-[200px] flex-1 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-base text-[#0F172A] outline-none focus:border-[#1D4ED8] focus:bg-[#FFFFFF] sm:flex-initial"
            />
            <select
              value={galleryAspectFilter}
              onChange={(e) => setGalleryAspectFilter(e.target.value as PinterestAspectFilter)}
              className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-2 text-base text-[#0F172A] outline-none focus:border-[#1D4ED8]"
            >
              <option value="ALL">{copy.aspectOptions.ALL}</option>
              <option value="PORTRAIT">{copy.aspectOptions.PORTRAIT}</option>
              <option value="LANDSCAPE">{copy.aspectOptions.LANDSCAPE}</option>
              <option value="SQUARE">{copy.aspectOptions.SQUARE}</option>
            </select>
            <button
              type="button"
              onClick={() => void Promise.all([fetchGallery(), fetchStatus()])}
              disabled={galleryLoading}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 py-2 text-xs font-semibold text-[#0F172A] hover:bg-slate-100 disabled:opacity-50 sm:text-sm"
            >
              <RefreshIcon className="h-4 w-4" />
              {copy.buttons.refreshGallery}
            </button>
          </div>
        </div>

        {/* Group filter tabs */}
        <div className="mb-4 flex flex-wrap gap-2">
          {[
            { id: 'ALL', label: `${copy.galleryGroupAll} (${gallery?.total ?? 0})` },
            {
              id: 'POSTER_SOCIAL',
              label: `Poster (${groupCounts.POSTER_SOCIAL || 0})`,
            },
            {
              id: 'WARM_BEDROOM_BG',
              label: `Phòng Ngủ (${groupCounts.WARM_BEDROOM_BG || 0})`,
            },
            {
              id: 'MINIMAL_LINE_ICONS',
              label: `Icons (${groupCounts.MINIMAL_LINE_ICONS || 0})`,
            },
            {
              id: 'CUSTOM',
              label: `${copy.galleryGroupCustom} (${groupCounts.CUSTOM || 0})`,
            },
          ].map((tab) => {
            const active = galleryGroupFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setGalleryGroupFilter(tab.id)}
                className={`min-h-[38px] rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                  active
                    ? 'border-[#1D4ED8] bg-[#1D4ED8] text-white'
                    : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#0F172A] hover:bg-slate-100'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {gallery && gallery.items.length > 0 ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {gallery.items.map((item) => (
              <div
                key={item.id}
                className="group overflow-hidden rounded-2xl border border-[#E2E8F0] bg-[#F8FAFC] transition hover:border-[#1D4ED8]/50 hover:shadow-sm"
              >
                <button
                  type="button"
                  onClick={() => setZoomItem(item)}
                  className="block w-full text-left"
                >
                  <div className="relative aspect-[3/4] w-full overflow-hidden bg-slate-200">
                    <img
                      src={buildFileUrl(item.relativePath)}
                      alt={item.title || item.keyword}
                      loading="lazy"
                      className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                    />
                    <span className="absolute right-2 top-2 rounded-md bg-slate-900/75 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                      {`${item.width}x${item.height}`}
                    </span>
                  </div>
                  <div className="space-y-1 p-2.5">
                    <div className="flex items-center justify-between gap-1 text-[10px] font-semibold uppercase text-slate-500">
                      <span>{item.format}</span>
                      <span>{formatBytesKb(item.bytes)}</span>
                    </div>
                    <p className="truncate text-xs font-medium text-[#0F172A]">{item.keyword}</p>
                  </div>
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="rounded-xl border border-dashed border-[#E2E8F0] bg-[#F8FAFC] px-4 py-10 text-center text-xs text-slate-500 sm:text-sm">
            {copy.galleryEmpty}
          </div>
        )}
      </section>

      {/* 1:1 Zoom Lightbox Modal */}
      {zoomItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-3 sm:p-6"
          onClick={() => setZoomItem(null)}
        >
          <div
            className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-[#E2E8F0] bg-[#FFFFFF] shadow-xl lg:flex-row"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex flex-1 items-center justify-center overflow-auto bg-slate-100 p-3">
              <img
                src={buildFileUrl(zoomItem.relativePath)}
                alt={zoomItem.title || zoomItem.keyword}
                className="max-h-[65vh] w-auto max-w-full rounded-lg object-contain lg:max-h-[84vh]"
              />
            </div>

            <div className="flex w-full flex-col justify-between gap-4 border-t border-[#E2E8F0] p-4 lg:w-80 lg:border-l lg:border-t-0">
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <h4 className="break-all text-sm font-bold text-[#0F172A]">
                    {zoomItem.fileName}
                  </h4>
                  <button
                    type="button"
                    onClick={() => setZoomItem(null)}
                    className="shrink-0 rounded-lg border border-[#E2E8F0] px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    {copy.modal.closeBtn}
                  </button>
                </div>

                <dl className="space-y-2 text-xs">
                  <div>
                    <dt className="font-semibold text-slate-500">{copy.modal.metaKeyword}</dt>
                    <dd className="text-[#0F172A]">{zoomItem.keyword}</dd>
                  </div>
                  <div>
                    <dt className="font-semibold text-slate-500">{copy.modal.metaDimensions}</dt>
                    <dd className="font-semibold text-[#0F172A]">
                      {`${zoomItem.width} x ${zoomItem.height} px`}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-semibold text-slate-500">{copy.modal.metaFormat}</dt>
                    <dd className="uppercase text-[#0F172A]">
                      {`${zoomItem.format} - ${formatBytesKb(zoomItem.bytes)}`}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-semibold text-slate-500">{copy.modal.metaFolder}</dt>
                    <dd className="break-all font-mono text-[11px] text-slate-700">
                      {zoomItem.relativePath}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-semibold text-slate-500">{copy.modal.metaHash}</dt>
                    <dd className="font-mono text-[11px] text-slate-700">
                      {zoomItem.sha256.slice(0, 16)}
                    </dd>
                  </div>
                </dl>
              </div>

              <div className="space-y-2">
                <a
                  href={buildFileUrl(zoomItem.relativePath, true)}
                  download={zoomItem.fileName}
                  className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl bg-[#1D4ED8] px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 sm:text-sm"
                >
                  <DownloadIcon className="h-4 w-4" />
                  {copy.modal.downloadBtn}
                </a>

                {zoomItem.pinUrl && (
                  <a
                    href={zoomItem.pinUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-4 py-2 text-xs font-semibold text-[#0F172A] hover:bg-slate-100 sm:text-sm"
                  >
                    <ExternalLinkIcon className="h-4 w-4" />
                    {copy.modal.openOriginalPinBtn}
                  </a>
                )}

                <button
                  type="button"
                  disabled={deletingId === zoomItem.id}
                  onClick={() => void handleDeleteImage(zoomItem)}
                  className="inline-flex min-h-[42px] w-full items-center justify-center rounded-xl border border-rose-200 bg-rose-50 px-4 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50 sm:text-sm"
                >
                  {deletingId === zoomItem.id ? copy.modal.deletingBtn : copy.modal.deleteBtn}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
