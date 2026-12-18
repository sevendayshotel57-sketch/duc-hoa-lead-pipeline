'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  APP_FEATURES,
  PRIORITY_REGION_CODES,
  TURBO_SPEED_PROFILES,
  TV247_PACE_MODES,
  UI_CONFIG,
  type TurboSpeedProfileId,
  type Tv247PaceModeId,
} from '@/config/ui-config';
import type {
  CddnAuthStatus,
  DirectorySourceId,
  MultiSourceHealthStatus,
  PreviewBusinessItem,
  TaxonomyItemData,
  TempChromeStatusData,
  TurboEngineStatus,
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
  taxonomyBySource: Record<
    DirectorySourceId,
    { regions: TaxonomyItemData[]; categories: TaxonomyItemData[] }
  >;
  pendingWebsitesCount: number;
  chromeStatus: TempChromeStatusData | null;
  onSyncTaxonomy: (source?: DirectorySourceId | 'ALL') => Promise<void>;
  onRefreshDashboard: () => Promise<void>;
  onNotify: (type: 'success' | 'error', message: string) => void;
}

export function DirectoryHarvestTab({
  regions,
  categories,
  taxonomyBySource,
  pendingWebsitesCount,
  chromeStatus,
  onSyncTaxonomy,
  onRefreshDashboard,
  onNotify,
}: DirectoryHarvestTabProps) {
  const [activeViewSource, setActiveViewSource] = useState<DirectorySourceId>('TRANGVANG247');
  const [selectedSources, setSelectedSources] = useState<DirectorySourceId[]>(['TRANGVANG247']);
  const [selectedRegions, setSelectedRegions] = useState<string[]>(['ho-chi-minh']);
  const [selectedCategories, setSelectedCategories] = useState<string[]>(['xay-dung']);
  const [regionQuery, setRegionQuery] = useState('');
  const [categoryQuery, setCategoryQuery] = useState('');
  const [keyword, setKeyword] = useState('');
  const [directUrlsText, setDirectUrlsText] = useState('');
  const [maxPages, setMaxPages] = useState<number>(APP_FEATURES.defaultMaxPages);
  const [useChrome9222, setUseChrome9222] = useState(false);

  // Source-specific options
  const [deepFetchTvvnDetail, setDeepFetchTvvnDetail] = useState(true);
  const [cddnScanSitemap, setCddnScanSitemap] = useState(false);
  const [cddnGmailOnlyUnlock, setCddnGmailOnlyUnlock] = useState(false);

  // VBC Hybrid Auth Session Manager state
  const [cddnAuthStatus, setCddnAuthStatus] = useState<CddnAuthStatus | null>(null);
  const [cddnBusyAction, setCddnBusyAction] = useState<string | null>(null);
  const [cddnAuthTab, setCddnAuthTab] = useState<'CREDENTIALS' | 'RAW_COOKIE'>('CREDENTIALS');
  const [cddnEmailInput, setCddnEmailInput] = useState('');
  const [cddnPasswordInput, setCddnPasswordInput] = useState('');
  const [cddnRawCookieInput, setCddnRawCookieInput] = useState('');

  // Turbo Streaming controls
  const [speedProfile, setSpeedProfile] = useState<TurboSpeedProfileId>('TURBO');
  const [tv247PaceMode, setTv247PaceMode] = useState<Tv247PaceModeId>('SINGLE_MACHINE');
  const [earlyExitOnEmail, setEarlyExitOnEmail] = useState(true);
  const [skipVerification, setSkipVerification] = useState(false);
  const [turboStatus, setTurboStatus] = useState<TurboEngineStatus | null>(null);
  const [turboActiveMode, setTurboActiveMode] = useState(false);

  const [checkingHealth, setCheckingHealth] = useState(false);
  const [multiHealth, setMultiHealth] = useState<MultiSourceHealthStatus | null>(null);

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
  const pollTickRef = useRef(0);

  const pollTurboStatusOnce = useCallback(async (): Promise<TurboEngineStatus | null> => {
    try {
      const res = await fetch('/api/scraper/turbo-status', { cache: 'no-store' });
      if (!res.ok) return null;
      const st = (await res.json()) as TurboEngineStatus;
      setTurboStatus(st);
      if (st.logs && st.logs.length > 0) {
        setLogs([...st.logs].reverse().slice(0, 350));
      }

      const isActive = st.state === 'RUNNING' || st.state === 'PAUSED' || st.state === 'STOPPING';
      if (isActive) {
        setTurboActiveMode(true);
        setRunning(true);
        setPaused(st.state === 'PAUSED');
        setProgressText(`${UI_CONFIG.harvest.turbo.stateLabels[st.state] || st.state}: ${st.currentScopeLabel}`);
        const totalEst = Math.max(1, st.totalCombinations);
        const comboPct = Math.round((st.completedCombinations / totalEst) * 65);
        const totalWebs = Math.max(1, st.lane2.completed + st.lane2.pending + st.lane2.active);
        const crawlPct = st.lane2.completed > 0 ? Math.round((st.lane2.completed / totalWebs) * 30) : 0;
        setProgressPct(Math.min(97, Math.max(8, comboPct + crawlPct)));
      }
      return st;
    } catch {
      return null;
    }
  }, []);

  const loadCddnAuth = useCallback(async (verifyLive = false) => {
    try {
      const res = await fetch(`/api/auth/cddn${verifyLive ? '?verify=1' : ''}`, {
        cache: 'no-store',
      });
      if (res.ok) {
        const st = (await res.json()) as CddnAuthStatus;
        setCddnAuthStatus(st);
      }
    } catch {
      // Ignore transient load error
    }
  }, []);

  useEffect(() => {
    void pollTurboStatusOnce();
    void loadCddnAuth(false);
  }, [pollTurboStatusOnce, loadCddnAuth]);

  useEffect(() => {
    if (!turboActiveMode) return;
    const timer = setInterval(async () => {
      pollTickRef.current += 1;
      const st = await pollTurboStatusOnce();
      if (!st) return;

      if (pollTickRef.current % 3 === 0) {
        void onRefreshDashboard();
      }

      if (st.state === 'COMPLETED' || st.state === 'STOPPED' || st.state === 'ERROR') {
        setTurboActiveMode(false);
        setRunning(false);
        setPaused(false);
        setProgressPct(st.state === 'COMPLETED' ? 100 : 0);
        setProgressText(
          st.state === 'COMPLETED'
            ? st.mode === 'PENDING_ONLY'
              ? UI_CONFIG.messages.crawlPendingDone
              : UI_CONFIG.messages.fullPipelineDone
            : st.state === 'ERROR'
              ? st.errorMessage || UI_CONFIG.errors.genericError
              : 'Đã dừng tiến trình Turbo an toàn.'
        );
        if (st.state === 'COMPLETED') {
          onNotify(
            'success',
            st.mode === 'PENDING_ONLY'
              ? UI_CONFIG.messages.crawlPendingDone
              : UI_CONFIG.messages.fullPipelineDone
          );
        } else if (st.state === 'ERROR') {
          onNotify('error', st.errorMessage || UI_CONFIG.errors.genericError);
        }
        await onRefreshDashboard();
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [turboActiveMode, pollTurboStatusOnce, onRefreshDashboard, onNotify]);

  const addLogs = (lines: string[]) => {
    if (!lines || lines.length === 0) return;
    setLogs((prev) => [...lines, ...prev].slice(0, 350));
  };

  const activeRegions = useMemo(() => {
    const srcList = taxonomyBySource?.[activeViewSource]?.regions;
    if (srcList && srcList.length > 0) return srcList;
    return activeViewSource === 'TRANGVANG247' ? regions : [];
  }, [taxonomyBySource, activeViewSource, regions]);

  const activeCategories = useMemo(() => {
    const srcList = taxonomyBySource?.[activeViewSource]?.categories;
    if (srcList && srcList.length > 0) return srcList;
    return activeViewSource === 'TRANGVANG247' ? categories : [];
  }, [taxonomyBySource, activeViewSource, categories]);

  const filteredRegions = useMemo(() => {
    const q = regionQuery.trim().toLowerCase();
    if (!q) return activeRegions;
    return activeRegions.filter(
      (r) => r.name.toLowerCase().includes(q) || r.code.toLowerCase().includes(q)
    );
  }, [activeRegions, regionQuery]);

  const filteredCategories = useMemo(() => {
    const q = categoryQuery.trim().toLowerCase();
    if (!q) return activeCategories;
    return activeCategories.filter(
      (c) => c.name.toLowerCase().includes(q) || c.code.toLowerCase().includes(q)
    );
  }, [activeCategories, categoryQuery]);

  const activeSelectedRegionCount = useMemo(
    () => activeRegions.filter((r) => selectedRegions.includes(r.code)).length,
    [activeRegions, selectedRegions]
  );

  const activeSelectedCategoryCount = useMemo(
    () => activeCategories.filter((c) => selectedCategories.includes(c.code)).length,
    [activeCategories, selectedCategories]
  );

  const toggleSourceSelected = (src: DirectorySourceId) => {
    setSelectedSources((prev) => {
      if (prev.includes(src)) {
        if (prev.length === 1) return prev;
        return prev.filter((x) => x !== src);
      }
      return [...prev, src];
    });
    setActiveViewSource(src);
  };

  const handleCddnAuthAction = async (
    action:
      | 'OPEN_CHROME_LOGIN'
      | 'CAPTURE_CHROME_COOKIES'
      | 'DIRECT_CREDENTIALS_LOGIN'
      | 'SAVE_RAW_COOKIE'
      | 'VERIFY_UNLOCK'
      | 'CLEAR_SESSION'
  ) => {
    setCddnBusyAction(action);
    try {
      const res = await fetch('/api/auth/cddn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          email: cddnEmailInput.trim() || undefined,
          password: cddnPasswordInput || undefined,
          cookieHeader: cddnRawCookieInput.trim() || undefined,
        }),
      });
      const data = (await res.json()) as CddnAuthStatus & {
        ok?: boolean;
        message?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || UI_CONFIG.errors.genericError);
      }
      if (data.status) {
        setCddnAuthStatus(data);
        if (data.status === 'AUTHENTICATED_UNLOCKED') {
          setCddnPasswordInput('');
          setCddnRawCookieInput('');
        }
      }
      addLogs([`[VBC AUTH] ${data.message || 'Đã cập nhật phiên VBC.'}`]);
      onNotify(
        data.status === 'SESSION_EXPIRED_OR_LOCKED' ? 'error' : 'success',
        data.message || 'Đã xử lý phiên VBC.'
      );
      await onRefreshDashboard();
    } catch (err) {
      const msg = err instanceof Error ? err.message : UI_CONFIG.errors.networkError;
      addLogs([`[LỖI VBC AUTH] ${msg}`]);
      onNotify('error', msg);
    } finally {
      setCddnBusyAction(null);
    }
  };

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
      await onSyncTaxonomy('ALL');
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

    const activeRegionPick = activeRegions.find((r) => selectedRegions.includes(r.code))?.code;
    const activeCatPick = activeCategories.find((c) => selectedCategories.includes(c.code))?.code;

    setPreviewing(true);
    try {
      const res = await fetch('/api/scraper/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: activeViewSource,
          directUrl: directUrls[0] || undefined,
          provinceSlug: directUrls[0] ? undefined : activeRegionPick,
          categorySlug: directUrls[0] ? undefined : activeCatPick,
          keyword: keyword.trim() || undefined,
          useChrome9222,
          tv247PaceMode,
        }),
      });
      const data = (await res.json()) as {
        items?: PreviewBusinessItem[];
        total?: number;
        totalEstimate?: number | null;
        warningNote?: string;
        logs?: string[];
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      setPreviewItems(data.items || []);
      setPreviewTotal(data.total ?? data.totalEstimate ?? null);
      if (data.logs) addLogs(data.logs);
      if (data.warningNote) {
        addLogs([`[CẢNH BÁO PREVIEW] ${data.warningNote}`]);
        onNotify('error', data.warningNote);
      } else {
        onNotify('success', UI_CONFIG.messages.previewLoaded);
      }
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
    if (turboActiveMode) {
      await pollTurboStatusOnce();
    }
    onNotify('success', UI_CONFIG.messages.stoppedRun);
  };

  const handleTogglePause = async () => {
    if (turboActiveMode) {
      const nextPause = !paused;
      await fetch('/api/scraper/turbo-start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: nextPause ? 'PAUSE' : 'RESUME' }),
      }).catch(() => {});
      setPaused(nextPause);
      await pollTurboStatusOnce();
      return;
    }
    pauseRef.current = !pauseRef.current;
    setPaused(pauseRef.current);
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

    // Default fast path: Server-side 3-lane Turbo Streaming Engine
    if (!useChrome9222) {
      try {
        setRunning(true);
        setPaused(false);
        setProgressPct(6);
        setProgressText('Đang khởi động động cơ Turbo Streaming 3 làn...');

        const res = await fetch('/api/scraper/turbo-start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode: 'FULL_PIPELINE',
            sources: selectedSources,
            speedProfile,
            tv247PaceMode,
            useChrome9222,
            earlyExitOnEmail,
            skipVerification,
            deepFetchTvvnDetail,
            cddnScanSitemap,
            cddnGmailOnlyUnlock,
            regionCodes: selectedRegions,
            categoryCodes: selectedCategories,
            regionLabel: regionNames,
            categoryLabel: catNames,
            keyword: keyword.trim() || undefined,
            directUrls,
            maxPages: clampedPages,
          }),
        });
        const data = (await res.json()) as {
          started?: boolean;
          alreadyRunning?: boolean;
          status?: TurboEngineStatus;
          error?: string;
        };
        if (!res.ok && !data.alreadyRunning) {
          throw new Error(data.error || UI_CONFIG.errors.genericError);
        }
        if (data.status) {
          setTurboStatus(data.status);
        }
        pollTickRef.current = 0;
        setTurboActiveMode(true);
      } catch (err) {
        const msg = err instanceof Error ? err.message : UI_CONFIG.errors.networkError;
        addLogs([`[LỖI TURBO] ${msg}`]);
        onNotify('error', msg);
        setRunning(false);
      }
      return;
    }

    stopRef.current = false;
    pauseRef.current = false;
    setPaused(false);
    setRunning(true);
    setProgressPct(5);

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
              tv247PaceMode,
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

    if (!useChrome9222) {
      try {
        setRunning(true);
        setPaused(false);
        setProgressPct(10);
        setProgressText('Đang nạp Website PENDING vào Turbo Worker Pool...');

        const res = await fetch('/api/scraper/turbo-start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode: 'PENDING_ONLY',
            speedProfile,
            earlyExitOnEmail,
            skipVerification,
          }),
        });
        const data = (await res.json()) as {
          status?: TurboEngineStatus;
          alreadyRunning?: boolean;
          error?: string;
        };
        if (!res.ok && !data.alreadyRunning) {
          throw new Error(data.error || UI_CONFIG.errors.genericError);
        }
        if (data.status) setTurboStatus(data.status);
        pollTickRef.current = 0;
        setTurboActiveMode(true);
      } catch (err) {
        const msg = err instanceof Error ? err.message : UI_CONFIG.errors.networkError;
        addLogs([`[LỖI TURBO] ${msg}`]);
        onNotify('error', msg);
        setRunning(false);
      }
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

  const handleCheckTv247Health = async () => {
    setCheckingHealth(true);
    try {
      const res = await fetch('/api/scraper/health-sources', { cache: 'no-store' });
      const data = (await res.json()) as MultiSourceHealthStatus & { error?: string };
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      setMultiHealth(data);
      if (data.cddnAuth) setCddnAuthStatus(data.cddnAuth);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setCheckingHealth(false);
    }
  };

  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h2 className="text-base font-semibold text-[#0F172A]">
            {UI_CONFIG.harvest.taxonomyTitle}
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={checkingHealth}
              onClick={() => void handleCheckTv247Health()}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-[#1D4ED8] hover:bg-blue-100 disabled:opacity-50"
            >
              <RefreshIcon className={`h-4 w-4 ${checkingHealth ? 'animate-spin' : ''}`} />
              <span>
                {checkingHealth
                  ? UI_CONFIG.harvest.tv247Health.checkingBtn
                  : UI_CONFIG.harvest.tv247Health.checkBtn}
              </span>
            </button>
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
        </div>

        {multiHealth && (
          <div className="mt-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3 text-xs">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 font-semibold text-[#0F172A]">
              <span>Trạng thái kết nối 3 nguồn danh bạ B2B:</span>
              <span>Website PENDING trong kho: {multiHealth.pendingWebsitesCount}</span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {(['TRANGVANG247', 'TRANGVANGVIETNAM', 'CONGDONGDOANHNGHIEP'] as const).map(
                (srcId) => {
                  const h = multiHealth.sources[srcId];
                  const cls =
                    h.status === 'ONLINE'
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                      : h.status === 'SLOW'
                        ? 'border-amber-200 bg-amber-50 text-amber-900'
                        : 'border-rose-200 bg-rose-50 text-rose-900';
                  return (
                    <div key={srcId} className={`rounded-lg border px-2.5 py-2 ${cls}`}>
                      <div className="font-semibold">
                        {UI_CONFIG.companies.sourceDirectoryLabels[srcId] || srcId}:{' '}
                        {UI_CONFIG.harvest.tv247Health.statusLabels[h.status] || h.status} (HTTP{' '}
                        {h.statusCode} - {h.latencyMs}ms)
                      </div>
                      <p className="mt-0.5 text-[11px] opacity-90">{h.recommendation}</p>
                    </div>
                  );
                }
              )}
            </div>
          </div>
        )}

        {/* Multi-Source B2B Directory Selector Cards */}
        <div className="mt-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-[#0F172A]">
              {UI_CONFIG.harvest.sources.sectionTitle}
            </span>
            <span className="text-slate-600">
              {UI_CONFIG.harvest.sources.viewingTreeHint}{' '}
              <strong className="text-[#1D4ED8]">
                {UI_CONFIG.companies.sourceDirectoryLabels[activeViewSource] || activeViewSource}
              </strong>
            </span>
          </div>
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
            {UI_CONFIG.harvest.sources.items.map((src) => {
              const srcId = src.id as DirectorySourceId;
              const isChecked = selectedSources.includes(srcId);
              const isViewing = activeViewSource === srcId;
              return (
                <div
                  key={srcId}
                  onClick={() => setActiveViewSource(srcId)}
                  className={`cursor-pointer rounded-xl border p-3 transition ${
                    isViewing
                      ? 'border-[#1D4ED8] bg-white ring-1 ring-[#1D4ED8]'
                      : 'border-[#E2E8F0] bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <label
                      onClick={(e) => e.stopPropagation()}
                      className="flex cursor-pointer items-center gap-2 text-xs font-bold text-[#0F172A]"
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        disabled={running}
                        onChange={() => toggleSourceSelected(srcId)}
                        className="h-4 w-4 shrink-0 rounded border-slate-300"
                      />
                      <span>{src.name}</span>
                    </label>
                    <span className="shrink-0 rounded border border-blue-200 bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-[#1D4ED8]">
                      {src.badge}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[11px] text-slate-600">{src.description}</p>
                </div>
              );
            })}
          </div>

          {(activeViewSource === 'TRANGVANGVIETNAM' ||
            selectedSources.includes('TRANGVANGVIETNAM')) && (
            <label className="mt-2.5 flex cursor-pointer items-center gap-2 rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-xs text-[#0F172A]">
              <input
                type="checkbox"
                checked={deepFetchTvvnDetail}
                disabled={running}
                onChange={(e) => setDeepFetchTvvnDetail(e.target.checked)}
                className="h-4 w-4 shrink-0 rounded border-slate-300"
              />
              <span>{UI_CONFIG.harvest.sources.tvvnDeepDetailLabel}</span>
            </label>
          )}
        </div>

        {/* VBC Hybrid Auth Session Manager (Shown when CONGDONGDOANHNGHIEP is active or selected) */}
        {(activeViewSource === 'CONGDONGDOANHNGHIEP' ||
          selectedSources.includes('CONGDONGDOANHNGHIEP')) && (
          <div className="mt-3 space-y-3 rounded-xl border border-blue-200 bg-white p-3.5">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <h3 className="text-xs font-bold text-[#0F172A]">
                {UI_CONFIG.harvest.sources.cddnAuth.panelTitle}
              </h3>
              <span
                className={`inline-block rounded-md border px-2.5 py-1 text-[11px] font-bold ${
                  cddnAuthStatus?.status === 'AUTHENTICATED_UNLOCKED'
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                    : 'border-amber-200 bg-amber-50 text-amber-900'
                }`}
              >
                {cddnAuthStatus?.status === 'AUTHENTICATED_UNLOCKED'
                  ? UI_CONFIG.harvest.sources.cddnAuth.statusUnlocked
                  : UI_CONFIG.harvest.sources.cddnAuth.statusLocked}
              </span>
            </div>

            {cddnAuthStatus?.message && (
              <p className="text-xs text-slate-600">{cddnAuthStatus.message}</p>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={Boolean(cddnBusyAction) || running}
                onClick={() => void handleCddnAuthAction('OPEN_CHROME_LOGIN')}
                className="min-h-[40px] rounded-lg border border-[#1D4ED8] bg-blue-50 px-3 py-1.5 text-xs font-semibold text-[#1D4ED8] hover:bg-blue-100 disabled:opacity-50"
              >
                {UI_CONFIG.harvest.sources.cddnAuth.openChromeBtn}
              </button>
              <button
                type="button"
                disabled={Boolean(cddnBusyAction) || running}
                onClick={() => void handleCddnAuthAction('CAPTURE_CHROME_COOKIES')}
                className="min-h-[40px] rounded-lg bg-[#1D4ED8] px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {UI_CONFIG.harvest.sources.cddnAuth.captureCookieBtn}
              </button>
              <button
                type="button"
                disabled={Boolean(cddnBusyAction) || running}
                onClick={() => void handleCddnAuthAction('VERIFY_UNLOCK')}
                className="min-h-[40px] rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-xs font-semibold text-[#0F172A] hover:bg-slate-100 disabled:opacity-50"
              >
                {UI_CONFIG.harvest.sources.cddnAuth.verifyUnlockBtn}
              </button>
              {cddnAuthStatus?.hasCookie && (
                <button
                  type="button"
                  disabled={Boolean(cddnBusyAction) || running}
                  onClick={() => void handleCddnAuthAction('CLEAR_SESSION')}
                  className="min-h-[40px] rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-50"
                >
                  {UI_CONFIG.harvest.sources.cddnAuth.clearSessionBtn}
                </button>
              )}
            </div>

            <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3">
              <div className="mb-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setCddnAuthTab('CREDENTIALS')}
                  className={`rounded-md border px-2.5 py-1 text-xs font-semibold ${
                    cddnAuthTab === 'CREDENTIALS'
                      ? 'border-[#1D4ED8] bg-[#1D4ED8] text-white'
                      : 'border-[#E2E8F0] bg-white text-slate-700'
                  }`}
                >
                  {UI_CONFIG.harvest.sources.cddnAuth.tabCredentials}
                </button>
                <button
                  type="button"
                  onClick={() => setCddnAuthTab('RAW_COOKIE')}
                  className={`rounded-md border px-2.5 py-1 text-xs font-semibold ${
                    cddnAuthTab === 'RAW_COOKIE'
                      ? 'border-[#1D4ED8] bg-[#1D4ED8] text-white'
                      : 'border-[#E2E8F0] bg-white text-slate-700'
                  }`}
                >
                  {UI_CONFIG.harvest.sources.cddnAuth.tabRawCookie}
                </button>
              </div>

              {cddnAuthTab === 'CREDENTIALS' ? (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <input
                    type="email"
                    value={cddnEmailInput}
                    disabled={Boolean(cddnBusyAction)}
                    onChange={(e) => setCddnEmailInput(e.target.value)}
                    placeholder={UI_CONFIG.harvest.sources.cddnAuth.emailPlaceholder}
                    className="min-h-[42px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-base text-[#0F172A] sm:text-sm"
                  />
                  <input
                    type="password"
                    value={cddnPasswordInput}
                    disabled={Boolean(cddnBusyAction)}
                    onChange={(e) => setCddnPasswordInput(e.target.value)}
                    placeholder={UI_CONFIG.harvest.sources.cddnAuth.passwordPlaceholder}
                    className="min-h-[42px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-base text-[#0F172A] sm:text-sm"
                  />
                  <button
                    type="button"
                    disabled={Boolean(cddnBusyAction)}
                    onClick={() => void handleCddnAuthAction('DIRECT_CREDENTIALS_LOGIN')}
                    className="min-h-[42px] rounded-lg bg-[#0F172A] px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    {UI_CONFIG.harvest.sources.cddnAuth.loginCredsBtn}
                  </button>
                </div>
              ) : (
                <div className="flex flex-col gap-2 sm:flex-row">
                  <input
                    type="text"
                    value={cddnRawCookieInput}
                    disabled={Boolean(cddnBusyAction)}
                    onChange={(e) => setCddnRawCookieInput(e.target.value)}
                    placeholder={UI_CONFIG.harvest.sources.cddnAuth.rawCookiePlaceholder}
                    className="min-h-[42px] min-w-0 flex-1 rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-base text-[#0F172A] sm:text-sm"
                  />
                  <button
                    type="button"
                    disabled={Boolean(cddnBusyAction)}
                    onClick={() => void handleCddnAuthAction('SAVE_RAW_COOKIE')}
                    className="min-h-[42px] shrink-0 rounded-lg bg-[#0F172A] px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    {UI_CONFIG.harvest.sources.cddnAuth.saveRawCookieBtn}
                  </button>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0F172A]">
                <input
                  type="checkbox"
                  checked={cddnScanSitemap}
                  disabled={running}
                  onChange={(e) => setCddnScanSitemap(e.target.checked)}
                  className="h-4 w-4 shrink-0 rounded border-slate-300"
                />
                <span>{UI_CONFIG.harvest.sources.cddnAuth.scanSitemapLabel}</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs text-[#0F172A]">
                <input
                  type="checkbox"
                  checked={cddnGmailOnlyUnlock}
                  disabled={running}
                  onChange={(e) => setCddnGmailOnlyUnlock(e.target.checked)}
                  className="h-4 w-4 shrink-0 rounded border-slate-300"
                />
                <span>{UI_CONFIG.harvest.sources.cddnAuth.gmailOnlyUnlockLabel}</span>
              </label>
            </div>
          </div>
        )}

        {/* Priority region presets (TrangVang247 view) */}
        {activeViewSource === 'TRANGVANG247' && (
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-xs font-medium text-slate-600">
              {UI_CONFIG.harvest.quickPresetsLabel}
            </span>
            {PRIORITY_REGION_CODES.map((code) => {
              const reg = activeRegions.find((r) => r.code === code);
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
        )}

        {/* Region + Category Dual Selectors */}
        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#0F172A]">
                {UI_CONFIG.harvest.regionsLabel} ({activeSelectedRegionCount}/{activeRegions.length})
              </span>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  disabled={running}
                  onClick={() =>
                    setSelectedRegions((prev) =>
                      Array.from(new Set([...prev, ...activeRegions.map((r) => r.code)]))
                    )
                  }
                  className="rounded border border-[#E2E8F0] bg-white px-2 py-1 text-xs text-[#1D4ED8]"
                >
                  {UI_CONFIG.harvest.selectAllBtn}
                </button>
                <button
                  type="button"
                  disabled={running}
                  onClick={() => {
                    const activeSet = new Set(activeRegions.map((r) => r.code));
                    setSelectedRegions((prev) => prev.filter((code) => !activeSet.has(code)));
                  }}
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
                {UI_CONFIG.harvest.categoriesLabel} ({activeSelectedCategoryCount}/
                {activeCategories.length})
              </span>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  disabled={running}
                  onClick={() =>
                    setSelectedCategories((prev) =>
                      Array.from(new Set([...prev, ...activeCategories.map((c) => c.code)]))
                    )
                  }
                  className="rounded border border-[#E2E8F0] bg-white px-2 py-1 text-xs text-[#1D4ED8]"
                >
                  {UI_CONFIG.harvest.selectAllBtn}
                </button>
                <button
                  type="button"
                  disabled={running}
                  onClick={() => {
                    const activeSet = new Set(activeCategories.map((c) => c.code));
                    setSelectedCategories((prev) => prev.filter((code) => !activeSet.has(code)));
                  }}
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

        {/* Turbo Streaming Speed Profile & Pipeline Options */}
        <div className="mt-4 rounded-xl border border-blue-200 bg-[#F8FAFC] p-3.5">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <h3 className="text-xs font-semibold text-[#0F172A]">
              {UI_CONFIG.harvest.turbo.panelTitle}
            </h3>
            {useChrome9222 && (
              <span className="text-[11px] font-medium text-amber-800">
                Đang bật Chrome 9222 tuần tự (tắt Chrome 9222 để chạy đa luồng Turbo tối đa)
              </span>
            )}
          </div>

          <div className="mt-2.5 grid grid-cols-1 gap-3 lg:grid-cols-2">
            <div>
              <label
                htmlFor="turbo-speed-select"
                className="block text-xs font-medium text-slate-700"
              >
                {UI_CONFIG.harvest.turbo.speedLabel}
              </label>
              <select
                id="turbo-speed-select"
                disabled={running}
                value={speedProfile}
                onChange={(e) => setSpeedProfile(e.target.value as TurboSpeedProfileId)}
                className="mt-1.5 min-h-[44px] w-full rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-base font-medium text-[#0F172A] sm:text-sm"
              >
                {(Object.keys(TURBO_SPEED_PROFILES) as TurboSpeedProfileId[]).map((key) => (
                  <option key={key} value={key}>
                    {TURBO_SPEED_PROFILES[key].label}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-[11px] text-slate-600">
                {TURBO_SPEED_PROFILES[speedProfile].description}
              </p>
            </div>

            <div>
              <label
                htmlFor="tv247-pace-select"
                className="block text-xs font-medium text-slate-700"
              >
                {UI_CONFIG.harvest.turbo.paceLabel}
              </label>
              <select
                id="tv247-pace-select"
                disabled={running}
                value={tv247PaceMode}
                onChange={(e) => setTv247PaceMode(e.target.value as Tv247PaceModeId)}
                className="mt-1.5 min-h-[44px] w-full rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-base font-medium text-[#0F172A] sm:text-sm"
              >
                {(Object.keys(TV247_PACE_MODES) as Tv247PaceModeId[]).map((key) => (
                  <option key={key} value={key}>
                    {TV247_PACE_MODES[key].label}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-[11px] text-slate-600">
                {TV247_PACE_MODES[tv247PaceMode].description}
              </p>
            </div>
          </div>

          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[#E2E8F0] bg-white p-2.5 text-xs text-[#0F172A]">
              <input
                type="checkbox"
                checked={earlyExitOnEmail}
                disabled={running}
                onChange={(e) => setEarlyExitOnEmail(e.target.checked)}
                className="mt-0.5 h-5 w-5 shrink-0 rounded border-slate-300"
              />
              <span>{UI_CONFIG.harvest.turbo.earlyExitLabel}</span>
            </label>

            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[#E2E8F0] bg-white p-2.5 text-xs text-[#0F172A]">
              <input
                type="checkbox"
                checked={skipVerification}
                disabled={running}
                onChange={(e) => setSkipVerification(e.target.checked)}
                className="mt-0.5 h-5 w-5 shrink-0 rounded border-slate-300"
              />
              <span>{UI_CONFIG.harvest.turbo.skipVerifyLabel}</span>
            </label>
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
                onClick={() => void handleTogglePause()}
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

        {/* Live Speed Gauge & 3-Lane Telemetry Strip */}
        {turboStatus && turboStatus.state !== 'IDLE' && (
          <div className="mt-4 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-[#0F172A]">
                {UI_CONFIG.harvest.turbo.gaugeTitle}
              </h3>
              <span className="rounded-md border border-[#E2E8F0] bg-white px-2 py-0.5 text-[11px] font-semibold text-[#1D4ED8]">
                {UI_CONFIG.harvest.turbo.stateLabels[turboStatus.state] || turboStatus.state} -{' '}
                {turboStatus.elapsedSec}s
              </span>
            </div>

            <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="rounded-lg border border-[#E2E8F0] bg-white p-2.5">
                <div className="text-[11px] text-slate-500">
                  {UI_CONFIG.harvest.turbo.websitesPerMinLabel}
                </div>
                <div className="mt-0.5 text-lg font-bold text-[#1D4ED8]">
                  {turboStatus.websitesPerMin}
                </div>
              </div>
              <div className="rounded-lg border border-[#E2E8F0] bg-white p-2.5">
                <div className="text-[11px] text-slate-500">
                  {UI_CONFIG.harvest.turbo.emailsPerMinLabel}
                </div>
                <div className="mt-0.5 text-lg font-bold text-emerald-700">
                  {turboStatus.emailsPerMin}
                </div>
              </div>
              <div className="rounded-lg border border-[#E2E8F0] bg-white p-2.5">
                <div className="text-[11px] text-slate-500">
                  {UI_CONFIG.harvest.turbo.verifiedPerMinLabel}
                </div>
                <div className="mt-0.5 text-lg font-bold text-[#0F172A]">
                  {turboStatus.lane3.enabled ? turboStatus.verifiedPerMin : 'Tắt'}
                </div>
              </div>
              <div className="rounded-lg border border-[#E2E8F0] bg-white p-2.5">
                <div className="text-[11px] text-slate-500">
                  {UI_CONFIG.harvest.turbo.elapsedLabel}
                </div>
                <div className="mt-0.5 text-lg font-bold text-[#0F172A]">
                  {Math.floor(turboStatus.elapsedSec / 60)}:
                  {String(turboStatus.elapsedSec % 60).padStart(2, '0')}
                </div>
              </div>
            </div>

            <div className="mt-2.5 grid grid-cols-1 gap-2 md:grid-cols-3">
              <div className="rounded-lg border border-[#E2E8F0] bg-white p-2.5 text-xs">
                <div className="font-semibold text-[#0F172A]">
                  {UI_CONFIG.harvest.turbo.lane1Label}
                </div>
                <div className="mt-1 text-slate-600">
                  Trang: {turboStatus.lane1.pagesScanned} | DN mới: {turboStatus.lane1.companiesSaved} | Web đẩy:{' '}
                  {turboStatus.lane1.websitesQueued}
                </div>
                {turboStatus.tv247CooldownActive && turboStatus.tv247CooldownMessage && (
                  <div className="mt-1 rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] font-medium text-amber-900">
                    {turboStatus.tv247CooldownMessage}
                  </div>
                )}
              </div>

              <div className="rounded-lg border border-[#E2E8F0] bg-white p-2.5 text-xs">
                <div className="font-semibold text-[#0F172A]">
                  {UI_CONFIG.harvest.turbo.lane2Label}
                </div>
                <div className="mt-1 text-slate-600">
                  Đang chạy: {turboStatus.lane2.active} | Chờ: {turboStatus.lane2.pending} | Xong:{' '}
                  {turboStatus.lane2.completed} | Email mới:{' '}
                  {turboStatus.lane2.newEmailsSaved + turboStatus.lane1.directEmailsSaved}
                </div>
              </div>

              <div className="rounded-lg border border-[#E2E8F0] bg-white p-2.5 text-xs">
                <div className="font-semibold text-[#0F172A]">
                  {UI_CONFIG.harvest.turbo.lane3Label}
                </div>
                {turboStatus.lane3.enabled ? (
                  <div className="mt-1 text-slate-600">
                    Cty ({turboStatus.lane3.corpActive}/{turboStatus.lane3.corpPending}) | Gmail (
                    {turboStatus.lane3.gmailActive}/{turboStatus.lane3.gmailPending}) | 250 OK:{' '}
                    {turboStatus.lane3.liveCount}
                  </div>
                ) : (
                  <div className="mt-1 text-slate-500">
                    {UI_CONFIG.harvest.turbo.lane3BypassedText}
                  </div>
                )}
              </div>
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
