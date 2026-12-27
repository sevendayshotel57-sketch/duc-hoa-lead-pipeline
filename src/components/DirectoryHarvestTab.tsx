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
import {
  ALL_DIRECTORY_SOURCES,
  DIRECTORY_SCRAPER_UI,
  ONLINEGOV_PAGE_DEFAULTS,
  VIETNAM_63_PROVINCE_MST_PREFIXES,
  formatTv247RegionDisplayName,
} from '@/config/directory-scraper-ui';
import type {
  CddnAuthStatus,
  DirectorySourceId,
  MultiSourceHealthStatus,
  OnlineGovCrawlMode,
  OnlineGovIndexPreviewResult,
  OnlineGovRadioSearch,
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
import { RealTimeDiagnosticConsole } from '@/components/RealTimeDiagnosticConsole';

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

  // Native Catalog State: ONLINEGOV IndexTimKiem (54.795 websites)
  const [ogovMode, setOgovMode] = useState<OnlineGovCrawlMode>('INDEX_TIMKIEM_ALL');
  const [ogovStartPage, setOgovStartPage] = useState<number>(ONLINEGOV_PAGE_DEFAULTS.defaultStartPage);
  const [ogovEndPage, setOgovEndPage] = useState<number>(ONLINEGOV_PAGE_DEFAULTS.defaultEndPage);
  const [ogovSweepAllPages, setOgovSweepAllPages] = useState<boolean>(false);
  const [ogovLastSavedPage, setOgovLastSavedPage] = useState<number>(0);
  const [ogovMstPrefixes, setOgovMstPrefixes] = useState<Array<{ prefix: string; name: string }>>([]);
  const [ogovRadioSearch, setOgovRadioSearch] = useState<OnlineGovRadioSearch>('opt-mst');
  const [ogovKeywordsText, setOgovKeywordsText] = useState<string>('03, 39, 11, 37, 36, 01');
  const [ogovPreviewLoading, setOgovPreviewLoading] = useState(false);
  const [ogovPreviewData, setOgovPreviewData] = useState<OnlineGovIndexPreviewResult | null>(null);

  // Native Catalog State: TRANGVANGVIETNAM /findex A-Z
  const [tvvnFindexAutoSweep, setTvvnFindexAutoSweep] = useState(false);
  const [tvvnIncludePsearchEmail, setTvvnIncludePsearchEmail] = useState(false);
  const [tvvnActiveLetter, setTvvnActiveLetter] = useState<string>('ALL');
  const [tvvnSortBy, setTvvnSortBy] = useState<'COUNT_DESC' | 'NAME_ASC'>('COUNT_DESC');
  const [tvvnOnlyParentBold, setTvvnOnlyParentBold] = useState(false);
  const [tvvnProvinceScopeMode, setTvvnProvinceScopeMode] = useState<'NATIONWIDE' | 'BY_PROVINCE'>('NATIONWIDE');
  const [tvvnSyncingFindex, setTvvnSyncingFindex] = useState(false);
  const [tvvnFindexMirrorNote, setTvvnFindexMirrorNote] = useState<string | null>(null);

  // Native Catalog State: CONGDONGDOANHNGHIEP /doanh-nghiep
  const [cddnTotalProfiles, setCddnTotalProfiles] = useState<number>(174);
  const [cddnSyncingNative, setCddnSyncingNative] = useState(false);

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
  const [contactFirstCrawl, setContactFirstCrawl] = useState(true);
  const [retryingDeadDns, setRetryingDeadDns] = useState(false);
  const [skipVerification, setSkipVerification] = useState(false);
  const [autoGeminiAudit, setAutoGeminiAudit] = useState(false);
  const [turboStatus, setTurboStatus] = useState<TurboEngineStatus | null>(null);
  const [turboActiveMode, setTurboActiveMode] = useState(false);

  const [checkingHealth, setCheckingHealth] = useState(false);
  const [openingTvvnBridge, setOpeningTvvnBridge] = useState(false);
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

  const loadOnlineGovMeta = useCallback(async () => {
    try {
      const res = await fetch('/api/catalog/native?source=ONLINEGOV', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as {
        lastSavedPage?: number;
        mstPrefixes?: Array<{ prefix: string; name: string }>;
      };
      if (typeof data.lastSavedPage === 'number' && data.lastSavedPage > 0) {
        setOgovLastSavedPage(data.lastSavedPage);
      }
      if (Array.isArray(data.mstPrefixes)) {
        setOgovMstPrefixes(data.mstPrefixes);
      }
    } catch {
      // Ignore transient error
    }
  }, []);

  useEffect(() => {
    void pollTurboStatusOnce();
    void loadCddnAuth(false);
    void loadOnlineGovMeta();
  }, [pollTurboStatusOnce, loadCddnAuth, loadOnlineGovMeta]);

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

  const selectedRegionSet = useMemo(() => new Set(selectedRegions), [selectedRegions]);
  const selectedCategorySet = useMemo(() => new Set(selectedCategories), [selectedCategories]);

  const parsedOgovKeywords = useMemo(
    () =>
      ogovKeywordsText
        .split(/[,\r\n;]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    [ogovKeywordsText]
  );

  const parsedOgovKeywordSet = useMemo(() => new Set(parsedOgovKeywords), [parsedOgovKeywords]);

  const getSourceTaxonomy = useCallback(
    (src: DirectorySourceId) => {
      const srcRegions =
        taxonomyBySource?.[src]?.regions && taxonomyBySource[src].regions.length > 0
          ? taxonomyBySource[src].regions
          : src === 'TRANGVANG247'
            ? regions
            : [];
      const srcCats =
        taxonomyBySource?.[src]?.categories && taxonomyBySource[src].categories.length > 0
          ? taxonomyBySource[src].categories
          : src === 'TRANGVANG247'
            ? categories
            : [];
      return { regions: srcRegions, categories: srcCats };
    },
    [taxonomyBySource, regions, categories]
  );

  const activeRegions = useMemo(
    () => getSourceTaxonomy(activeViewSource).regions,
    [getSourceTaxonomy, activeViewSource]
  );

  const activeCategories = useMemo(
    () => getSourceTaxonomy(activeViewSource).categories,
    [getSourceTaxonomy, activeViewSource]
  );

  const filteredRegions = useMemo(() => {
    const q = regionQuery.trim().toLowerCase();
    if (!q) return activeRegions;
    return activeRegions.filter(
      (r) => r.name.toLowerCase().includes(q) || r.code.toLowerCase().includes(q)
    );
  }, [activeRegions, regionQuery]);

  const handleSyncTvvnFindex = async (letter?: string) => {
    setTvvnSyncingFindex(true);
    try {
      const targetLetter = letter && letter !== 'ALL' ? letter : undefined;
      const res = await fetch('/api/catalog/native', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: 'TRANGVANGVIETNAM',
          action: 'SYNC_FINDEX',
          letter: targetLetter,
          maxPages: targetLetter ? 8 : 4,
          useChrome9222,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        syncedCount?: number;
        totalPagesDetected?: number;
        usedMirror?: boolean;
        error?: string;
      };
      if (!res.ok || !data.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      setTvvnFindexMirrorNote(
        data.usedMirror
          ? 'www.yellowpages.vn/cate (mirror chính thức không chặn Cloudflare)'
          : 'www.trangvangvietnam.com/findex'
      );
      await onSyncTaxonomy('TRANGVANGVIETNAM');
      onNotify(
        'success',
        `Đã đồng bộ ${data.syncedCount ?? 0} ngành nghề thật từ mục lục /findex${
          targetLetter ? ` (chữ ${targetLetter})` : ''
        }.`
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setTvvnSyncingFindex(false);
    }
  };

  const handleSyncCddnNative = async () => {
    setCddnSyncingNative(true);
    try {
      const res = await fetch('/api/catalog/native', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: 'CONGDONGDOANHNGHIEP',
          action: 'SYNC_NATIVE',
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        totalProfiles?: number;
        categories?: TaxonomyItemData[];
        regions?: TaxonomyItemData[];
        error?: string;
      };
      if (!res.ok || !data.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      if (data.totalProfiles) setCddnTotalProfiles(data.totalProfiles);
      await onSyncTaxonomy('CONGDONGDOANHNGHIEP');
      onNotify(
        'success',
        `Đã đồng bộ dropdown gốc VBC (${data.categories?.length ?? 0} ngành, ${data.regions?.length ?? 0} tỉnh, ~${data.totalProfiles ?? 174} hồ sơ).`
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setCddnSyncingNative(false);
    }
  };

  const handlePreviewOnlineGovIndex = async (targetPage = 1) => {
    setOgovPreviewLoading(true);
    try {
      const firstKw =
        ogovMode === 'INDEX_TIMKIEM_SEARCH'
          ? ogovKeywordsText
              .split(/[,\r\n;]+/)
              .map((k) => k.trim())
              .filter(Boolean)[0] || ''
          : '';
      const res = await fetch('/api/catalog/native', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: 'ONLINEGOV',
          action: 'PREVIEW_INDEXTIMKIEM',
          keySearch: firstKw,
          btnRadioSearch:
            ogovMode === 'INDEX_TIMKIEM_SEARCH' ? ogovRadioSearch : 'opt-domain-web-name-app',
          page: targetPage,
        }),
      });
      const data = (await res.json()) as OnlineGovIndexPreviewResult & { error?: string };
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      setOgovPreviewData(data);
      if (data.lastSavedPage > 0) setOgovLastSavedPage(data.lastSavedPage);
      onNotify(
        'success',
        `Đã tải xem trước ${data.rows.length} dòng từ kho ${data.totalWebsites.toLocaleString('vi-VN')} website Bộ Công Thương.`
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setOgovPreviewLoading(false);
    }
  };

  const toggleOgovMstPrefix = (prefix: string) => {
    const parts = ogovKeywordsText
      .split(/[,\r\n;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const exists = parts.includes(prefix);
    const next = exists ? parts.filter((x) => x !== prefix) : [...parts, prefix];
    setOgovKeywordsText(next.join(', '));
  };

  const filteredCategories = useMemo(() => {
    const q = categoryQuery.trim().toLowerCase();
    let list = activeCategories;
    if (activeViewSource === 'TRANGVANGVIETNAM') {
      if (tvvnActiveLetter !== 'ALL') {
        list = list.filter((c) => c.letter?.toUpperCase() === tvvnActiveLetter);
      }
      if (tvvnOnlyParentBold) {
        list = list.filter((c) => c.isParentBold === true);
      }
    }
    if (q) {
      list = list.filter(
        (c) => c.name.toLowerCase().includes(q) || c.code.toLowerCase().includes(q)
      );
    }
    if (activeViewSource === 'TRANGVANGVIETNAM') {
      return [...list].sort((a, b) => {
        if (tvvnSortBy === 'COUNT_DESC') {
          const diff = (b.companyCount ?? -1) - (a.companyCount ?? -1);
          if (diff !== 0) return diff;
        }
        return a.name.localeCompare(b.name, 'vi');
      });
    }
    return list;
  }, [activeCategories, categoryQuery, activeViewSource, tvvnActiveLetter, tvvnOnlyParentBold, tvvnSortBy]);

  const activeSelectedRegionCount = useMemo(
    () => activeRegions.filter((r) => selectedRegionSet.has(r.code)).length,
    [activeRegions, selectedRegionSet]
  );

  const activeSelectedCategoryCount = useMemo(
    () => activeCategories.filter((c) => selectedCategorySet.has(c.code)).length,
    [activeCategories, selectedCategorySet]
  );

  const toggleSourceSelected = (src: DirectorySourceId) => {
    const isChecked = selectedSources.includes(src);
    const next = isChecked
      ? selectedSources.filter((x) => x !== src)
      : [...selectedSources, src];
    setSelectedSources(next);
    if (!isChecked) {
      setActiveViewSource(src);
    } else if (activeViewSource === src && next.length > 0) {
      setActiveViewSource(next[0]);
    }
  };

  const getSourceSelectedCounts = useCallback(
    (src: DirectorySourceId) => {
      const tax = getSourceTaxonomy(src);
      return {
        regCount: tax.regions.filter((r) => selectedRegionSet.has(r.code)).length,
        totalRegs: tax.regions.length,
        catCount: tax.categories.filter((c) => selectedCategorySet.has(c.code)).length,
        totalCats: tax.categories.length,
      };
    },
    [getSourceTaxonomy, selectedRegionSet, selectedCategorySet]
  );

  const formatSourceSwitcherBadge = useCallback(
    (srcId: DirectorySourceId): string => {
      const name = UI_CONFIG.companies.sourceDirectoryLabels[srcId] || srcId;
      const counts = getSourceSelectedCounts(srcId);
      if (srcId === 'TRANGVANG247') {
        return `${name}: ${counts.regCount}/${counts.totalRegs} tỉnh, ${counts.catCount}/${counts.totalCats} mục`;
      }
      if (srcId === 'TRANGVANGVIETNAM') {
        if (tvvnFindexAutoSweep) {
          return `${name}: Full /findex${tvvnIncludePsearchEmail ? ' + Email' : ''}${counts.catCount > 0 ? ` (${counts.catCount} mục)` : ''}`;
        }
        if (tvvnProvinceScopeMode === 'NATIONWIDE') {
          return `${name}: Toàn quốc, ${counts.catCount} mục${tvvnIncludePsearchEmail ? ' + Email' : ''}`;
        }
        return `${name}: ${counts.regCount} tỉnh, ${counts.catCount} mục${tvvnIncludePsearchEmail ? ' + Email' : ''}`;
      }
      if (srcId === 'CONGDONGDOANHNGHIEP') {
        return `${name}: ${counts.regCount}/${counts.totalRegs} tỉnh, ${counts.catCount}/${counts.totalCats} mục${cddnScanSitemap ? ' + Sitemap' : ''}`;
      }
      if (ogovMode === 'INDEX_TIMKIEM_ALL') {
        return `${name}: ${ogovSweepAllPages ? 'Toàn kho (Trang 1-Cuối)' : `Trang ${ogovStartPage}-${ogovEndPage}`}`;
      }
      if (ogovMode === 'INDEX_TIMKIEM_SEARCH') {
        return `${name}: ${parsedOgovKeywords.length} MST/từ khóa`;
      }
      return `${name}: ${counts.regCount}/${counts.totalRegs} tỉnh, ${counts.catCount}/${counts.totalCats} mục`;
    },
    [
      getSourceSelectedCounts,
      tvvnFindexAutoSweep,
      tvvnIncludePsearchEmail,
      tvvnProvinceScopeMode,
      cddnScanSitemap,
      ogovMode,
      ogovSweepAllPages,
      ogovStartPage,
      ogovEndPage,
      parsedOgovKeywords.length,
    ]
  );

  const handleSelectAll4Sources = () => {
    setSelectedSources([...ALL_DIRECTORY_SOURCES]);
    setDeepFetchTvvnDetail(true);
  };

  const handleClearAllSources = () => {
    setSelectedSources([]);
  };

  const handleMasterSelectAll4Tools = () => {
    const nextRegSet = new Set<string>(selectedRegions);
    const nextCatSet = new Set<string>(selectedCategories);

    // 1. TRANGVANG247: all regions + all categories
    const tv247Tax = getSourceTaxonomy('TRANGVANG247');
    for (const r of tv247Tax.regions) nextRegSet.add(r.code);
    for (const c of tv247Tax.categories) nextCatSet.add(c.code);

    // 2. TRANGVANGVIETNAM: auto sweep /findex + /psearch/email + all parent-bold categories (fallback all) + nationwide
    const tvvnTax = getSourceTaxonomy('TRANGVANGVIETNAM');
    const tvvnParentCats = tvvnTax.categories.filter((c) => c.isParentBold === true);
    const tvvnTargets = tvvnParentCats.length > 0 ? tvvnParentCats : tvvnTax.categories;
    for (const c of tvvnTargets) nextCatSet.add(c.code);
    setTvvnFindexAutoSweep(true);
    setTvvnIncludePsearchEmail(true);
    setTvvnProvinceScopeMode('NATIONWIDE');
    setDeepFetchTvvnDetail(true);

    // 3. CONGDONGDOANHNGHIEP: all regions + all categories + sitemap
    const cddnTax = getSourceTaxonomy('CONGDONGDOANHNGHIEP');
    for (const r of cddnTax.regions) nextRegSet.add(r.code);
    for (const c of cddnTax.categories) nextCatSet.add(c.code);
    setCddnScanSitemap(true);

    // 4. ONLINEGOV: full catalog sweep (1 -> actual maxPage or 2800) + preload Tab 3 regions/cats
    const ogovTax = getSourceTaxonomy('ONLINEGOV');
    for (const r of ogovTax.regions) nextRegSet.add(r.code);
    for (const c of ogovTax.categories) nextCatSet.add(c.code);
    setOgovMode('INDEX_TIMKIEM_ALL');
    setOgovSweepAllPages(true);
    setOgovStartPage(1);
    setOgovEndPage(ogovPreviewData?.maxPage || ONLINEGOV_PAGE_DEFAULTS.fullCatalogFallbackMaxPage);

    setSelectedSources([...ALL_DIRECTORY_SOURCES]);
    setSelectedRegions(Array.from(nextRegSet));
    setSelectedCategories(Array.from(nextCatSet));
  };

  const handleSelectAllCurrentTool = () => {
    const src = activeViewSource;
    const tax = getSourceTaxonomy(src);
    if (!selectedSources.includes(src)) {
      setSelectedSources((prev) => Array.from(new Set([...prev, src])));
    }

    if (src === 'TRANGVANGVIETNAM') {
      const parentCats = tax.categories.filter((c) => c.isParentBold === true);
      const targets = parentCats.length > 0 ? parentCats : tax.categories;
      setSelectedCategories((prev) =>
        Array.from(new Set([...prev, ...targets.map((c) => c.code)]))
      );
      if (tvvnProvinceScopeMode === 'BY_PROVINCE') {
        setSelectedRegions((prev) =>
          Array.from(new Set([...prev, ...tax.regions.map((r) => r.code)]))
        );
      }
      setTvvnFindexAutoSweep(true);
      setTvvnIncludePsearchEmail(true);
      return;
    }

    if (src === 'ONLINEGOV') {
      if (ogovMode === 'INDEX_TIMKIEM_ALL') {
        setOgovSweepAllPages(true);
        setOgovStartPage(1);
        setOgovEndPage(ogovPreviewData?.maxPage || ONLINEGOV_PAGE_DEFAULTS.fullCatalogFallbackMaxPage);
      } else if (ogovMode === 'INDEX_TIMKIEM_SEARCH') {
        setOgovRadioSearch('opt-mst');
        setOgovKeywordsText(VIETNAM_63_PROVINCE_MST_PREFIXES.map((m) => m.prefix).join(', '));
      } else {
        setSelectedRegions((prev) =>
          Array.from(new Set([...prev, ...tax.regions.map((r) => r.code)]))
        );
        setSelectedCategories((prev) =>
          Array.from(new Set([...prev, ...tax.categories.map((c) => c.code)]))
        );
      }
      return;
    }

    setSelectedRegions((prev) =>
      Array.from(new Set([...prev, ...tax.regions.map((r) => r.code)]))
    );
    setSelectedCategories((prev) =>
      Array.from(new Set([...prev, ...tax.categories.map((c) => c.code)]))
    );
    if (src === 'CONGDONGDOANHNGHIEP') {
      setCddnScanSitemap(true);
    }
  };

  const handleResetAll4Tools = () => {
    setSelectedRegions([]);
    setSelectedCategories([]);
    setTvvnFindexAutoSweep(false);
    setTvvnIncludePsearchEmail(false);
    setCddnScanSitemap(false);
    setOgovSweepAllPages(false);
    setOgovStartPage(ONLINEGOV_PAGE_DEFAULTS.defaultStartPage);
    setOgovEndPage(ONLINEGOV_PAGE_DEFAULTS.defaultEndPage);
    setOgovKeywordsText('');
  };

  const isAll4ToolsSelected = useMemo(() => {
    if (selectedSources.length < ALL_DIRECTORY_SOURCES.length) return false;
    const tv247 = getSourceSelectedCounts('TRANGVANG247');
    const cddn = getSourceSelectedCounts('CONGDONGDOANHNGHIEP');
    const tv247Done =
      tv247.totalRegs > 0 &&
      tv247.regCount === tv247.totalRegs &&
      tv247.totalCats > 0 &&
      tv247.catCount === tv247.totalCats;
    const cddnDone =
      cddn.totalRegs > 0 &&
      cddn.regCount === cddn.totalRegs &&
      cddn.totalCats > 0 &&
      cddn.catCount === cddn.totalCats &&
      cddnScanSitemap;
    const tvvnDone = tvvnFindexAutoSweep && tvvnIncludePsearchEmail;
    const ogovDone = ogovMode === 'INDEX_TIMKIEM_ALL' && ogovSweepAllPages;
    return tv247Done && cddnDone && tvvnDone && ogovDone;
  }, [
    selectedSources.length,
    getSourceSelectedCounts,
    cddnScanSitemap,
    tvvnFindexAutoSweep,
    tvvnIncludePsearchEmail,
    ogovMode,
    ogovSweepAllPages,
  ]);

  const tvvnParentCategories = useMemo(
    () => getSourceTaxonomy('TRANGVANGVIETNAM').categories.filter((c) => c.isParentBold === true),
    [getSourceTaxonomy]
  );

  const tvvnHasFilter =
    tvvnActiveLetter !== 'ALL' || tvvnOnlyParentBold || categoryQuery.trim().length > 0;

  const isAllActiveRegionsSelected =
    activeRegions.length > 0 && activeSelectedRegionCount === activeRegions.length;
  const isAllActiveCategoriesSelected =
    activeCategories.length > 0 && activeSelectedCategoryCount === activeCategories.length;
  const isAllActiveBothSelected = isAllActiveRegionsSelected && isAllActiveCategoriesSelected;

  const handleSelectAllPriorityRegions = () => {
    const codes = PRIORITY_REGION_CODES.filter((code) =>
      activeRegions.some((r) => r.code === code)
    );
    if (codes.length === 0) return;
    setSelectedRegions((prev) => Array.from(new Set([...prev, ...codes])));
  };

  const handleSelectAll34Tvvn = () => {
    const tvvnTax = getSourceTaxonomy('TRANGVANGVIETNAM');
    setSelectedRegions((prev) =>
      Array.from(new Set([...prev, ...tvvnTax.regions.map((r) => r.code)]))
    );
    setSelectedCategories((prev) =>
      Array.from(new Set([...prev, ...tvvnTax.categories.map((c) => c.code)]))
    );
    if (!selectedSources.includes('TRANGVANGVIETNAM')) {
      setSelectedSources((prev) => [...prev, 'TRANGVANGVIETNAM']);
    }
    setActiveViewSource('TRANGVANGVIETNAM');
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

  const handleRetryDeadDns = async () => {
    setRetryingDeadDns(true);
    try {
      const res = await fetch('/api/scraper/retry-dead-dns', {
        method: 'POST',
      });
      const data = (await res.json()) as {
        resetCount?: number;
        pendingTotal?: number;
        message?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || UI_CONFIG.errors.genericError);
      }
      if (data.message) {
        addLogs([`[PHỤC HỒI DNS] ${data.message}`]);
        onNotify('success', data.message);
      }
      await onRefreshDashboard();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setRetryingDeadDns(false);
    }
  };

  const getDirectUrlList = (): string[] =>
    directUrlsText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

  const handlePreview = async () => {
    const directUrls = getDirectUrlList();
    if (selectedSources.length === 0 && directUrls.length === 0) {
      onNotify('error', UI_CONFIG.errors.noSourceSelected);
      return;
    }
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

  const handleStop = async () => {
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
    const nextPause = !paused;
    await fetch('/api/scraper/turbo-start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: nextPause ? 'PAUSE' : 'RESUME' }),
    }).catch(() => {});
    setPaused(nextPause);
    await pollTurboStatusOnce();
  };

  const handleRunFullPipeline = async () => {
    const directUrls = getDirectUrlList();
    if (selectedSources.length === 0 && directUrls.length === 0) {
      onNotify('error', UI_CONFIG.errors.noSourceSelected);
      return;
    }

    const hasNativeAutoSelection =
      (selectedSources.includes('ONLINEGOV') &&
        (ogovMode === 'INDEX_TIMKIEM_ALL' || ogovMode === 'INDEX_TIMKIEM_SEARCH')) ||
      (selectedSources.includes('TRANGVANGVIETNAM') &&
        (tvvnFindexAutoSweep || tvvnIncludePsearchEmail)) ||
      selectedSources.includes('CONGDONGDOANHNGHIEP');

    if (
      directUrls.length === 0 &&
      !hasNativeAutoSelection &&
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

    const parsedOgovKeywords = ogovKeywordsText
      .split(/[,\r\n;]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const tvvnRegionCodes = selectedRegions.filter((c) => c.startsWith('TVVN_REGION_'));

    const regionNames =
      selectedRegions
        .map((c) => regions.find((r) => r.code === c)?.name || c)
        .slice(0, 3)
        .join(', ') || 'Mặc định theo mục lục gốc';
    const catNames =
      selectedCategories
        .map((c) => categories.find((x) => x.code === c)?.name || c)
        .slice(0, 3)
        .join(', ') || 'Theo mục lục gốc';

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
          contactFirstCrawl,
          skipVerification,
          autoGeminiAudit,
          deepFetchTvvnDetail,
          allowTvvnCfBridge: true,
          tvvnFindexAutoSweep,
          tvvnSelectedProvinces:
            tvvnProvinceScopeMode === 'BY_PROVINCE' ? tvvnRegionCodes : [],
          tvvnIncludePsearchEmail,
          onlineGovMode: ogovMode,
          onlineGovStartPage: ogovStartPage,
          onlineGovEndPage: ogovEndPage,
          onlineGovSweepAll: ogovSweepAllPages,
          onlineGovRadioSearch: ogovRadioSearch,
          onlineGovKeywords: parsedOgovKeywords,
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
  };

  const handleCrawlPendingOnly = async () => {
    if (pendingWebsitesCount === 0) {
      onNotify('error', UI_CONFIG.errors.noPendingWebsites);
      return;
    }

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
          useChrome9222,
          earlyExitOnEmail,
          contactFirstCrawl,
          skipVerification,
          autoGeminiAudit,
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
              <span>Trạng thái kết nối 4 nguồn danh bạ B2B:</span>
              <span>Website PENDING trong kho: {multiHealth.pendingWebsitesCount}</span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {(
                ['ONLINEGOV', 'TRANGVANG247', 'TRANGVANGVIETNAM', 'CONGDONGDOANHNGHIEP'] as const
              ).map((srcId) => {
                const h = multiHealth.sources[srcId];
                if (!h) return null;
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
                    {srcId === 'TRANGVANGVIETNAM' && h.status === 'CLOUDFLARE_BLOCKED' && (
                      <button
                        type="button"
                        disabled={openingTvvnBridge}
                        onClick={() => {
                          void (async () => {
                            setOpeningTvvnBridge(true);
                            try {
                              const r = await fetch('/api/auth/tvvn-cf', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ url: 'https://www.trangvangvietnam.com/' }),
                              });
                              const d = (await r.json()) as { ok?: boolean; error?: string };
                              if (!r.ok || !d.ok) {
                                throw new Error(d.error || UI_CONFIG.errors.genericError);
                              }
                              onNotify(
                                'success',
                                'Đã mở Cầu nối Chrome 9222 cho Trang Vàng VN. Nếu thấy ô xác nhận Cloudflare trên cửa sổ Chrome, hãy nhấp 1 lần rồi bấm Kiểm tra lại.'
                              );
                            } catch (err) {
                              onNotify(
                                'error',
                                err instanceof Error ? err.message : UI_CONFIG.errors.networkError
                              );
                            } finally {
                              setOpeningTvvnBridge(false);
                            }
                          })();
                        }}
                        className="mt-2 inline-flex min-h-[32px] w-full items-center justify-center rounded-md border border-[#1D4ED8] bg-[#1D4ED8] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                      >
                        {openingTvvnBridge
                          ? UI_CONFIG.harvest.sources.tvvnCfBridgeOpeningBtn
                          : UI_CONFIG.harvest.sources.tvvnCfBridgeBtn}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Multi-Source B2B Directory Selector Cards */}
        <div className="mt-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-[#0F172A]">
                {UI_CONFIG.harvest.sources.sectionTitle}
              </span>
              <button
                type="button"
                disabled={running}
                onClick={handleSelectAll4Sources}
                className={`min-h-[30px] rounded-md border px-2 py-0.5 text-[11px] font-semibold transition disabled:opacity-50 ${
                  selectedSources.length === ALL_DIRECTORY_SOURCES.length
                    ? 'border-[#1D4ED8] bg-blue-100 text-[#1D4ED8]'
                    : 'border-blue-200 bg-white text-[#1D4ED8] hover:bg-blue-50'
                }`}
              >
                {DIRECTORY_SCRAPER_UI.selectAll4SourcesBtn}
              </button>
              <button
                type="button"
                disabled={running || selectedSources.length === 0}
                onClick={handleClearAllSources}
                className="min-h-[30px] rounded-md border border-[#E2E8F0] bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
              >
                {DIRECTORY_SCRAPER_UI.clearSourcesBtn}
              </button>
            </div>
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

          {selectedSources.length === 0 && getDirectUrlList().length === 0 && (
            <div className="mt-2.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
              {UI_CONFIG.errors.noSourceSelected}
            </div>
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
            <p className="text-[11px] font-medium text-slate-600">
              {UI_CONFIG.harvest.sources.cddnAuth.scopeNote}
            </p>
          </div>
        )}

        {/* Level 1: Master Select All Control Bar */}
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-blue-200 bg-blue-50/40 px-3 py-2.5">
          <button
            type="button"
            disabled={running}
            onClick={handleMasterSelectAll4Tools}
            className={`min-h-[38px] rounded-lg border px-3 py-1.5 text-xs font-bold transition disabled:opacity-50 ${
              isAll4ToolsSelected
                ? 'border-[#1D4ED8] bg-[#1D4ED8] text-white'
                : 'border-[#1D4ED8] bg-white text-[#1D4ED8] hover:bg-blue-50'
            }`}
          >
            {DIRECTORY_SCRAPER_UI.selectAll4ToolsBtn}
          </button>
          <button
            type="button"
            disabled={running}
            onClick={handleSelectAllCurrentTool}
            className="min-h-[38px] rounded-lg border border-blue-200 bg-white px-3 py-1.5 text-xs font-semibold text-[#0F172A] hover:bg-blue-50 disabled:opacity-50"
          >
            {DIRECTORY_SCRAPER_UI.selectCurrentToolBtn}
          </button>
          <button
            type="button"
            disabled={running}
            onClick={handleResetAll4Tools}
            className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
          >
            {DIRECTORY_SCRAPER_UI.resetAll4ToolsBtn}
          </button>
        </div>

        {/* Active Source Taxonomy Switcher Bar (prevents selecting an unchecked source's tree) */}
        {selectedSources.length > 0 && (
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-xs font-medium text-slate-700">
                {UI_CONFIG.harvest.sources.configTabsTitle}
              </span>
              {selectedSources.map((srcId) => {
                const active = activeViewSource === srcId;
                return (
                  <button
                    key={srcId}
                    type="button"
                    onClick={() => setActiveViewSource(srcId)}
                    className={`min-h-[34px] rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
                      active
                        ? 'border-[#1D4ED8] bg-[#1D4ED8] text-white'
                        : 'border-[#E2E8F0] bg-white text-[#0F172A] hover:border-slate-300'
                    }`}
                  >
                    {formatSourceSwitcherBadge(srcId)}
                  </button>
                );
              })}
            </div>
            {activeViewSource === 'TRANGVANGVIETNAM' && (
              <button
                type="button"
                disabled={running}
                onClick={handleSelectAll34Tvvn}
                className="min-h-[36px] rounded-lg border border-blue-300 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-[#1D4ED8] hover:bg-blue-100 disabled:opacity-50"
              >
                {UI_CONFIG.harvest.sources.selectAll34TvvnBtn}
              </button>
            )}
          </div>
        )}

        {/* Compact Selection Summary Strip */}
        <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-[11px] text-slate-600">
          <span className="font-semibold text-[#0F172A]">
            {DIRECTORY_SCRAPER_UI.summary.title}: {selectedSources.length}/4 nguồn
          </span>
          {selectedSources.map((srcId) => (
            <span key={`sum-${srcId}`} className="rounded bg-[#F8FAFC] px-1.5 py-0.5 text-slate-700">
              {formatSourceSwitcherBadge(srcId)}
            </span>
          ))}
          {selectedSources.includes('TRANGVANGVIETNAM') &&
            tvvnFindexAutoSweep &&
            getSourceSelectedCounts('TRANGVANGVIETNAM').catCount > 0 && (
              <span className="font-medium text-emerald-700">
                {DIRECTORY_SCRAPER_UI.summary.tvvnDedupHint}
              </span>
            )}
        </div>

        {/* Priority region presets (TrangVang247 view) */}
        {activeViewSource === 'TRANGVANG247' && (
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-xs font-medium text-slate-600">
              {UI_CONFIG.harvest.quickPresetsLabel}
            </span>
            <button
              type="button"
              disabled={running}
              onClick={handleSelectAllPriorityRegions}
              className={`min-h-[34px] rounded-lg border px-2.5 py-1 text-xs font-semibold transition disabled:opacity-50 ${
                PRIORITY_REGION_CODES.every(
                  (code) => !activeRegions.some((r) => r.code === code) || selectedRegionSet.has(code)
                )
                  ? 'border-[#1D4ED8] bg-blue-100 text-[#1D4ED8]'
                  : 'border-blue-200 bg-blue-50 text-[#1D4ED8] hover:bg-blue-100'
              }`}
            >
              {DIRECTORY_SCRAPER_UI.dual.selectAllPriorityRegionsBtn}
            </button>
            {PRIORITY_REGION_CODES.map((code) => {
              const reg = activeRegions.find((r) => r.code === code);
              if (!reg) return null;
              const active = selectedRegionSet.has(code);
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
                  {formatTv247RegionDisplayName(reg.name)}
                </button>
              );
            })}
          </div>
        )}

        {/* Source-Specific Native Catalog Controls (Zero fake Cartesian trees) */}
        {activeViewSource === 'ONLINEGOV' && (
          <div className="mt-4 space-y-3 rounded-xl border border-emerald-200 bg-emerald-50/30 p-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="text-sm font-bold text-[#0F172A]">
                  {UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.title}
                </h3>
                <p className="mt-0.5 text-xs text-slate-600">
                  {UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.subtitle}
                </p>
              </div>
              <span className="shrink-0 rounded-md border border-emerald-300 bg-white px-2.5 py-1 text-[11px] font-bold text-emerald-800">
                {ogovPreviewData
                  ? `KHO GỐC: ${ogovPreviewData.totalWebsites.toLocaleString('vi-VN')} WEBSITE`
                  : UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.scaleBadge}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
              {UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.modes.map((m) => {
                const active = ogovMode === m.code;
                return (
                  <button
                    key={m.code}
                    type="button"
                    disabled={running}
                    onClick={() => setOgovMode(m.code as OnlineGovCrawlMode)}
                    className={`min-h-[44px] rounded-lg border px-3 py-2 text-left text-xs font-semibold transition ${
                      active
                        ? 'border-[#1D4ED8] bg-[#1D4ED8] text-white'
                        : 'border-[#E2E8F0] bg-white text-[#0F172A] hover:border-slate-300'
                    }`}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>

            {ogovMode === 'INDEX_TIMKIEM_ALL' && (
              <div className="flex flex-wrap items-end gap-2.5 rounded-lg border border-[#E2E8F0] bg-white p-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    {UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.startPageLabel}
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={ONLINEGOV_PAGE_DEFAULTS.maxInputPage}
                    disabled={running}
                    value={ogovStartPage}
                    onChange={(e) => {
                      setOgovSweepAllPages(false);
                      setOgovStartPage(Math.max(1, Number(e.target.value) || 1));
                    }}
                    className="mt-1 min-h-[42px] w-28 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-sm text-[#0F172A]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    {UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.endPageLabel}
                  </label>
                  <input
                    type="number"
                    min={ogovStartPage}
                    max={ONLINEGOV_PAGE_DEFAULTS.maxInputPage}
                    disabled={running}
                    value={ogovEndPage}
                    onChange={(e) => {
                      setOgovSweepAllPages(false);
                      setOgovEndPage(Math.max(ogovStartPage, Number(e.target.value) || ogovStartPage));
                    }}
                    className="mt-1 min-h-[42px] w-28 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-sm text-[#0F172A]"
                  />
                </div>
                <button
                  type="button"
                  disabled={running}
                  onClick={() => {
                    setOgovSweepAllPages(true);
                    setOgovStartPage(1);
                    setOgovEndPage(
                      ogovPreviewData?.maxPage || ONLINEGOV_PAGE_DEFAULTS.fullCatalogFallbackMaxPage
                    );
                  }}
                  className={`min-h-[42px] rounded-lg border px-3 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${
                    ogovSweepAllPages
                      ? 'border-[#1D4ED8] bg-[#1D4ED8] text-white'
                      : 'border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100'
                  }`}
                >
                  {DIRECTORY_SCRAPER_UI.onlineGov.selectAllPagesBtn}
                </button>
                <button
                  type="button"
                  disabled={running}
                  onClick={() => {
                    setOgovSweepAllPages(false);
                    setOgovStartPage(ONLINEGOV_PAGE_DEFAULTS.defaultStartPage);
                    setOgovEndPage(ONLINEGOV_PAGE_DEFAULTS.defaultEndPage);
                  }}
                  className="min-h-[42px] rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                >
                  {DIRECTORY_SCRAPER_UI.onlineGov.resetDefaultPagesBtn}
                </button>
                {ogovLastSavedPage > 0 && (
                  <button
                    type="button"
                    disabled={running}
                    onClick={() => {
                      setOgovSweepAllPages(false);
                      const nextStart = ogovLastSavedPage + 1;
                      setOgovStartPage(nextStart);
                      setOgovEndPage(nextStart + 19);
                    }}
                    className="min-h-[42px] rounded-lg border border-blue-300 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-[#1D4ED8] hover:bg-blue-100"
                  >
                    {UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.continueFromPrefix} {ogovLastSavedPage + 1}
                  </button>
                )}
              </div>
            )}

            {ogovMode === 'INDEX_TIMKIEM_SEARCH' && (
              <div className="space-y-2.5 rounded-lg border border-[#E2E8F0] bg-white p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="text-xs font-semibold text-slate-700">
                      {UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.radioSearchLabel}
                    </span>
                    {UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.radios.map((r) => (
                      <label key={r.code} className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[#0F172A]">
                        <input
                          type="radio"
                          name="ogov-radio-search"
                          checked={ogovRadioSearch === r.code}
                          onChange={() => setOgovRadioSearch(r.code as OnlineGovRadioSearch)}
                          className="h-4 w-4"
                        />
                        <span>{r.label}</span>
                      </label>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={running}
                      onClick={() => {
                        setOgovRadioSearch('opt-mst');
                        setOgovKeywordsText(
                          VIETNAM_63_PROVINCE_MST_PREFIXES.map((m) => m.prefix).join(', ')
                        );
                      }}
                      className={`min-h-[34px] rounded-lg border px-2.5 py-1 text-xs font-semibold transition disabled:opacity-50 ${
                        parsedOgovKeywords.length >= VIETNAM_63_PROVINCE_MST_PREFIXES.length &&
                        ogovRadioSearch === 'opt-mst'
                          ? 'border-[#1D4ED8] bg-blue-100 text-[#1D4ED8]'
                          : 'border-blue-200 bg-blue-50 text-[#1D4ED8] hover:bg-blue-100'
                      }`}
                    >
                      {DIRECTORY_SCRAPER_UI.onlineGov.selectAll63MstBtn}
                    </button>
                    <button
                      type="button"
                      disabled={running || !ogovKeywordsText.trim()}
                      onClick={() => setOgovKeywordsText('')}
                      className="min-h-[34px] rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                    >
                      {DIRECTORY_SCRAPER_UI.onlineGov.clearMstBtn}
                    </button>
                  </div>
                </div>

                {ogovRadioSearch === 'opt-mst' && ogovMstPrefixes.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="mr-1 text-[11px] font-medium text-slate-600">
                      {UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.mstPresetsLabel}
                    </span>
                    {ogovMstPrefixes.map((m) => {
                      const active = parsedOgovKeywordSet.has(m.prefix);
                      return (
                        <button
                          key={m.prefix}
                          type="button"
                          onClick={() => toggleOgovMstPrefix(m.prefix)}
                          className={`rounded-md border px-2 py-1 text-[11px] font-semibold ${
                            active
                              ? 'border-[#1D4ED8] bg-[#1D4ED8] text-white'
                              : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#0F172A]'
                          }`}
                        >
                          {m.prefix} - {m.name}
                        </button>
                      );
                    })}
                    <span className="ml-1 text-[11px] font-semibold text-[#1D4ED8]">
                      ({parsedOgovKeywords.length}/{VIETNAM_63_PROVINCE_MST_PREFIXES.length} tỉnh)
                    </span>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    {UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.keywordsLabel}
                  </label>
                  <input
                    type="text"
                    disabled={running}
                    value={ogovKeywordsText}
                    onChange={(e) => setOgovKeywordsText(e.target.value)}
                    placeholder={UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.keywordsPlaceholder}
                    className="mt-1 min-h-[42px] w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-sm text-[#0F172A]"
                  />
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={ogovPreviewLoading || running}
                onClick={() => void handlePreviewOnlineGovIndex(ogovMode === 'INDEX_TIMKIEM_ALL' ? ogovStartPage : 1)}
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-emerald-700 bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
              >
                <EyeIcon className="h-4 w-4 shrink-0" />
                <span>
                  {ogovPreviewLoading
                    ? UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.previewingBtn
                    : UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.previewBtn}
                </span>
              </button>
              {ogovPreviewData && (
                <span className="text-xs font-medium text-slate-700">
                  Trang {ogovPreviewData.page} / {ogovPreviewData.maxPage.toLocaleString('vi-VN')} (Tổng:{' '}
                  {ogovPreviewData.totalWebsites.toLocaleString('vi-VN')} website)
                </span>
              )}
            </div>

            {ogovPreviewData && ogovPreviewData.rows.length > 0 && (
              <div className="rounded-lg border border-[#E2E8F0] bg-white p-3">
                <div className="mb-2 text-xs font-semibold text-[#0F172A]">
                  {UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.previewTableTitle}
                </div>
                <div className="touch-scroll-x overflow-x-auto">
                  <table className="w-full min-w-[720px] border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-slate-600">
                        <th className="px-2 py-2 font-semibold">{UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.previewCols.stt}</th>
                        <th className="px-2 py-2 font-semibold">{UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.previewCols.domain}</th>
                        <th className="px-2 py-2 font-semibold">{UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.previewCols.company}</th>
                        <th className="px-2 py-2 font-semibold">{UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.previewCols.taxCode}</th>
                        <th className="px-2 py-2 font-semibold">{UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.previewCols.type}</th>
                        <th className="px-2 py-2 font-semibold">{UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.previewCols.detail}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E2E8F0]">
                      {ogovPreviewData.rows.map((r) => (
                        <tr key={`${r.stt}-${r.rawDomain}`}>
                          <td className="px-2 py-2 text-slate-600">{r.stt}</td>
                          <td className="px-2 py-2">
                            <div className="font-semibold text-[#0F172A]">{r.rawDomain}</div>
                            <span
                              className={`mt-0.5 inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                r.websiteStatus === 'VALID'
                                  ? 'bg-emerald-50 text-emerald-800'
                                  : 'bg-slate-100 text-slate-600'
                              }`}
                            >
                              {r.websiteStatus === 'VALID'
                                ? UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.validDomainBadge
                                : UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.skippedDomainBadge}
                            </span>
                          </td>
                          <td className="px-2 py-2 text-slate-800">{r.companyName}</td>
                          <td className="px-2 py-2 font-mono text-slate-700">{r.taxCode || '-'}</td>
                          <td className="px-2 py-2 text-slate-600">{r.websiteType}</td>
                          <td className="px-2 py-2">
                            <a
                              href={r.detailUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 font-semibold text-[#1D4ED8] hover:underline"
                            >
                              <span>{UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.detailLinkText}</span>
                              <ExternalLinkIcon className="h-3.5 w-3.5" />
                            </a>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {activeViewSource === 'TRANGVANGVIETNAM' && (
          <div className="mt-4 space-y-3 rounded-xl border border-blue-200 bg-blue-50/30 p-4">
            <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
              <div>
                <h3 className="text-sm font-bold text-[#0F172A]">
                  {UI_CONFIG.harvest.sources.nativeCatalog.tvvn.title}
                </h3>
                <p className="mt-0.5 text-xs text-slate-600">
                  {UI_CONFIG.harvest.sources.nativeCatalog.tvvn.subtitle}
                </p>
                {tvvnFindexMirrorNote && (
                  <p className="mt-1 text-[11px] font-semibold text-emerald-800">
                    {UI_CONFIG.harvest.sources.nativeCatalog.tvvn.mirrorNoticePrefix} {tvvnFindexMirrorNote}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={tvvnSyncingFindex || running}
                  onClick={() => void handleSyncTvvnFindex()}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#1D4ED8] px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  <RefreshIcon className={`h-4 w-4 ${tvvnSyncingFindex ? 'animate-spin' : ''}`} />
                  <span>
                    {tvvnSyncingFindex
                      ? UI_CONFIG.harvest.sources.nativeCatalog.tvvn.syncingBtn
                      : UI_CONFIG.harvest.sources.nativeCatalog.tvvn.syncAllBtn}
                  </span>
                </button>
                {tvvnActiveLetter !== 'ALL' && (
                  <button
                    type="button"
                    disabled={tvvnSyncingFindex || running}
                    onClick={() => void handleSyncTvvnFindex(tvvnActiveLetter)}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#1D4ED8] bg-white px-3 py-1.5 text-xs font-semibold text-[#1D4ED8] hover:bg-blue-50 disabled:opacity-50"
                  >
                    <span>
                      {UI_CONFIG.harvest.sources.nativeCatalog.tvvn.syncLetterBtn} ({tvvnActiveLetter})
                    </span>
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-blue-200 bg-white p-2.5 text-xs font-semibold text-[#0F172A]">
                <input
                  type="checkbox"
                  checked={tvvnFindexAutoSweep}
                  disabled={running}
                  onChange={(e) => setTvvnFindexAutoSweep(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300"
                />
                <span>
                  {UI_CONFIG.harvest.sources.nativeCatalog.tvvn.autoSweepLabel}
                  <span className="mt-0.5 block text-[11px] font-normal text-slate-600">
                    {UI_CONFIG.harvest.sources.nativeCatalog.tvvn.autoSweepHint}
                  </span>
                </span>
              </label>

              <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-[#E2E8F0] bg-white p-2.5 text-xs font-medium text-[#0F172A]">
                <input
                  type="checkbox"
                  checked={tvvnIncludePsearchEmail}
                  disabled={running}
                  onChange={(e) => setTvvnIncludePsearchEmail(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300"
                />
                <span>{UI_CONFIG.harvest.sources.nativeCatalog.tvvn.psearchEmailLabel}</span>
              </label>
            </div>

            <div className="rounded-lg border border-[#E2E8F0] bg-white p-3">
              <div className="mb-2 flex flex-wrap items-center gap-1">
                {['ALL', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z'].map(
                  (ltr) => (
                    <button
                      key={ltr}
                      type="button"
                      onClick={() => setTvvnActiveLetter(ltr)}
                      className={`min-h-[30px] min-w-[30px] rounded border px-2 py-0.5 text-[11px] font-semibold ${
                        tvvnActiveLetter === ltr
                          ? 'border-[#1D4ED8] bg-[#1D4ED8] text-white'
                          : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#0F172A] hover:border-slate-300'
                      }`}
                    >
                      {ltr === 'ALL' ? UI_CONFIG.harvest.sources.nativeCatalog.tvvn.allLettersLabel : ltr}
                    </button>
                  )
                )}
              </div>

              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <input
                  type="text"
                  value={categoryQuery}
                  onChange={(e) => setCategoryQuery(e.target.value)}
                  placeholder={UI_CONFIG.harvest.sources.nativeCatalog.tvvn.searchPlaceholder}
                  className="min-h-[40px] flex-1 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-sm text-[#0F172A]"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={tvvnSortBy}
                    onChange={(e) => setTvvnSortBy(e.target.value as 'COUNT_DESC' | 'NAME_ASC')}
                    className="min-h-[40px] rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 text-xs font-medium text-[#0F172A]"
                  >
                    <option value="COUNT_DESC">
                      {UI_CONFIG.harvest.sources.nativeCatalog.tvvn.sortCountDescLabel}
                    </option>
                    <option value="NAME_ASC">
                      {UI_CONFIG.harvest.sources.nativeCatalog.tvvn.sortNameAscLabel}
                    </option>
                  </select>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[#0F172A]">
                    <input
                      type="checkbox"
                      checked={tvvnOnlyParentBold}
                      onChange={(e) => setTvvnOnlyParentBold(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300"
                    />
                    <span>{UI_CONFIG.harvest.sources.nativeCatalog.tvvn.onlyParentBoldLabel}</span>
                  </label>
                </div>
              </div>

              {/* Level 2: TVVN /findex Select All Toolbar */}
              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-2 text-xs">
                <span className="font-semibold text-[#0F172A]">
                  {DIRECTORY_SCRAPER_UI.tvvn.selectedPrefix}{' '}
                  <span className="text-[#1D4ED8]">
                    {activeSelectedCategoryCount}/{activeCategories.length}
                  </span>{' '}
                  ngành
                  {tvvnHasFilter ? ` (đang hiện ${filteredCategories.length})` : ''}
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={running || filteredCategories.length === 0}
                    onClick={() =>
                      setSelectedCategories((prev) =>
                        Array.from(new Set([...prev, ...filteredCategories.map((c) => c.code)]))
                      )
                    }
                    className={`min-h-[32px] rounded-md border px-2.5 py-1 text-[11px] font-semibold transition disabled:opacity-50 ${
                      filteredCategories.length > 0 &&
                      filteredCategories.every((c) => selectedCategorySet.has(c.code))
                        ? 'border-[#1D4ED8] bg-blue-100 text-[#1D4ED8]'
                        : 'border-blue-200 bg-white text-[#1D4ED8] hover:bg-blue-50'
                    }`}
                  >
                    {DIRECTORY_SCRAPER_UI.tvvn.selectAllFilteredBtn} ({filteredCategories.length})
                  </button>
                  <button
                    type="button"
                    disabled={running || tvvnParentCategories.length === 0}
                    onClick={() =>
                      setSelectedCategories((prev) =>
                        Array.from(new Set([...prev, ...tvvnParentCategories.map((c) => c.code)]))
                      )
                    }
                    className={`min-h-[32px] rounded-md border px-2.5 py-1 text-[11px] font-semibold transition disabled:opacity-50 ${
                      tvvnParentCategories.length > 0 &&
                      tvvnParentCategories.every((c) => selectedCategorySet.has(c.code))
                        ? 'border-[#1D4ED8] bg-[#1D4ED8] text-white'
                        : 'border-[#1D4ED8] bg-blue-50 text-[#1D4ED8] hover:bg-blue-100'
                    }`}
                  >
                    {DIRECTORY_SCRAPER_UI.tvvn.selectAllParentBoldBtn} ({tvvnParentCategories.length})
                  </button>
                  {tvvnHasFilter && (
                    <button
                      type="button"
                      disabled={running || filteredCategories.length === 0}
                      onClick={() => {
                        const filteredSet = new Set(filteredCategories.map((c) => c.code));
                        setSelectedCategories((prev) => prev.filter((c) => !filteredSet.has(c)));
                      }}
                      className="min-h-[32px] rounded-md border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                    >
                      {DIRECTORY_SCRAPER_UI.tvvn.clearFilteredBtn}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={running || activeSelectedCategoryCount === 0}
                    onClick={() => {
                      const activeSet = new Set(activeCategories.map((c) => c.code));
                      setSelectedCategories((prev) => prev.filter((c) => !activeSet.has(c)));
                    }}
                    className="min-h-[32px] rounded-md border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                  >
                    {DIRECTORY_SCRAPER_UI.tvvn.clearAllBtn}
                  </button>
                </div>
              </div>

              <div className="mt-2.5 grid max-h-64 grid-cols-1 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3">
                {filteredCategories.map((cat) => {
                  const checked = selectedCategorySet.has(cat.code);
                  return (
                    <label
                      key={cat.code}
                      className={`flex min-h-[38px] cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
                        checked
                          ? 'border-[#1D4ED8] bg-blue-50 text-[#1D4ED8]'
                          : 'border-[#E2E8F0] bg-white text-[#0F172A]'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={running}
                          onChange={() => toggleCategory(cat.code)}
                          className="h-4 w-4 shrink-0 rounded border-slate-300"
                        />
                        <span className={`truncate ${cat.isParentBold ? 'font-bold' : 'font-normal'}`}>
                          {cat.name}
                        </span>
                      </span>
                      {typeof cat.companyCount === 'number' && cat.companyCount > 0 && (
                        <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">
                          ({cat.companyCount.toLocaleString('vi-VN')})
                        </span>
                      )}
                    </label>
                  );
                })}
                {filteredCategories.length === 0 && (
                  <p className="col-span-full py-3 text-center text-xs text-slate-500">
                    {UI_CONFIG.harvest.sources.nativeCatalog.tvvn.noCatalogHint}
                  </p>
                )}
              </div>

              <div className="mt-3 border-t border-[#E2E8F0] pt-2.5 text-xs">
                <div className="font-semibold text-[#0F172A]">
                  {UI_CONFIG.harvest.sources.nativeCatalog.tvvn.scopeModeTitle}
                </div>
                <div className="mt-1.5 flex flex-wrap gap-3">
                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="radio"
                      name="tvvn-scope-mode"
                      checked={tvvnProvinceScopeMode === 'NATIONWIDE'}
                      onChange={() => setTvvnProvinceScopeMode('NATIONWIDE')}
                      className="h-4 w-4"
                    />
                    <span>{UI_CONFIG.harvest.sources.nativeCatalog.tvvn.scopeNationwideLabel}</span>
                  </label>
                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="radio"
                      name="tvvn-scope-mode"
                      checked={tvvnProvinceScopeMode === 'BY_PROVINCE'}
                      onChange={() => setTvvnProvinceScopeMode('BY_PROVINCE')}
                      className="h-4 w-4"
                    />
                    <span>{UI_CONFIG.harvest.sources.nativeCatalog.tvvn.scopeByProvinceLabel}</span>
                  </label>
                </div>
              </div>
            </div>
          </div>
        )}

        {activeViewSource === 'CONGDONGDOANHNGHIEP' && (
          <div className="mt-4 flex flex-col gap-2 rounded-xl border border-indigo-200 bg-indigo-50/30 p-3.5 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h3 className="text-xs font-bold text-[#0F172A]">
                {UI_CONFIG.harvest.sources.nativeCatalog.cddn.title}
              </h3>
              <p className="mt-0.5 text-[11px] text-slate-600">
                {UI_CONFIG.harvest.sources.nativeCatalog.cddn.autoCollapseNote} ({UI_CONFIG.harvest.sources.nativeCatalog.cddn.totalProfilesPrefix}{' '}
                <strong>{cddnTotalProfiles}</strong>)
              </p>
            </div>
            <button
              type="button"
              disabled={cddnSyncingNative || running}
              onClick={() => void handleSyncCddnNative()}
              className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-lg border border-[#1D4ED8] bg-white px-3 py-1.5 text-xs font-semibold text-[#1D4ED8] hover:bg-blue-50 disabled:opacity-50"
            >
              <RefreshIcon className={`h-4 w-4 ${cddnSyncingNative ? 'animate-spin' : ''}`} />
              <span>
                {cddnSyncingNative
                  ? UI_CONFIG.harvest.sources.nativeCatalog.cddn.syncingBtn
                  : UI_CONFIG.harvest.sources.nativeCatalog.cddn.syncBtn}
              </span>
            </button>
          </div>
        )}

        {/* TVVN Province-Only Selector when scope = BY_PROVINCE */}
        {activeViewSource === 'TRANGVANGVIETNAM' && tvvnProvinceScopeMode === 'BY_PROVINCE' && (
          <div className="mt-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#0F172A]">
                {UI_CONFIG.harvest.regionsLabel} ({activeSelectedRegionCount}/{activeRegions.length})
              </span>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  disabled={running || filteredRegions.length === 0}
                  onClick={() => {
                    const targets = regionQuery.trim() ? filteredRegions : activeRegions;
                    setSelectedRegions((prev) =>
                      Array.from(new Set([...prev, ...targets.map((r) => r.code)]))
                    );
                  }}
                  className={`rounded border px-2 py-1 text-xs font-semibold transition disabled:opacity-50 ${
                    isAllActiveRegionsSelected && !regionQuery.trim()
                      ? 'border-[#1D4ED8] bg-blue-100 text-[#1D4ED8]'
                      : 'border-blue-200 bg-white text-[#1D4ED8] hover:bg-blue-50'
                  }`}
                >
                  {regionQuery.trim()
                    ? `${DIRECTORY_SCRAPER_UI.dual.selectFilteredResultsPrefix} (${filteredRegions.length})`
                    : DIRECTORY_SCRAPER_UI.tvvn.provinceSelectAllBtn}
                </button>
                <button
                  type="button"
                  disabled={running}
                  onClick={() => {
                    const activeSet = new Set(activeRegions.map((r) => r.code));
                    setSelectedRegions((prev) => prev.filter((code) => !activeSet.has(code)));
                  }}
                  className="rounded border border-[#E2E8F0] bg-white px-2 py-1 text-xs text-slate-600 hover:bg-slate-50"
                >
                  {DIRECTORY_SCRAPER_UI.tvvn.provinceClearBtn}
                </button>
              </div>
            </div>
            <input
              type="text"
              value={regionQuery}
              onChange={(e) => setRegionQuery(e.target.value)}
              placeholder={DIRECTORY_SCRAPER_UI.tvvn.provinceSearchPlaceholder}
              className="mt-2 min-h-[42px] w-full rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-base text-[#0F172A] sm:text-sm"
            />
            <div className="mt-2 grid max-h-52 grid-cols-1 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3">
              {filteredRegions.map((reg) => {
                const checked = selectedRegionSet.has(reg.code);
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
        )}

        {/* Region + Category Dual Selectors (TV247, VBC, ONLINEGOV Province Portal) */}
        {(activeViewSource === 'TRANGVANG247' ||
          activeViewSource === 'CONGDONGDOANHNGHIEP' ||
          (activeViewSource === 'ONLINEGOV' && ogovMode === 'PROVINCE_PORTAL')) && (
        <div className="mt-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[#0F172A]">
              {UI_CONFIG.companies.sourceDirectoryLabels[activeViewSource] || activeViewSource}:{' '}
              {activeSelectedRegionCount}/{activeRegions.length} tỉnh,{' '}
              {activeSelectedCategoryCount}/{activeCategories.length} ngành
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={running}
                onClick={() => {
                  setSelectedRegions((prev) =>
                    Array.from(new Set([...prev, ...activeRegions.map((r) => r.code)]))
                  );
                  setSelectedCategories((prev) =>
                    Array.from(new Set([...prev, ...activeCategories.map((c) => c.code)]))
                  );
                }}
                className={`min-h-[34px] rounded-lg border px-3 py-1 text-xs font-semibold transition disabled:opacity-50 ${
                  isAllActiveBothSelected
                    ? 'border-[#1D4ED8] bg-[#1D4ED8] text-white'
                    : 'border-blue-200 bg-blue-50 text-[#1D4ED8] hover:bg-blue-100'
                }`}
              >
                {DIRECTORY_SCRAPER_UI.dual.selectAllRegionAndCatBtn}
              </button>
              <button
                type="button"
                disabled={running}
                onClick={() => {
                  const regSet = new Set(activeRegions.map((r) => r.code));
                  const catSet = new Set(activeCategories.map((c) => c.code));
                  setSelectedRegions((prev) => prev.filter((code) => !regSet.has(code)));
                  setSelectedCategories((prev) => prev.filter((code) => !catSet.has(code)));
                }}
                className="min-h-[34px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
              >
                {DIRECTORY_SCRAPER_UI.dual.clearRegionAndCatBtn}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#0F172A]">
                {UI_CONFIG.harvest.regionsLabel} ({activeSelectedRegionCount}/{activeRegions.length})
              </span>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  disabled={running || filteredRegions.length === 0}
                  onClick={() => {
                    const targets = regionQuery.trim() ? filteredRegions : activeRegions;
                    setSelectedRegions((prev) =>
                      Array.from(new Set([...prev, ...targets.map((r) => r.code)]))
                    );
                  }}
                  className={`rounded border px-2 py-1 text-xs font-semibold transition disabled:opacity-50 ${
                    isAllActiveRegionsSelected && !regionQuery.trim()
                      ? 'border-[#1D4ED8] bg-blue-100 text-[#1D4ED8]'
                      : 'border-[#E2E8F0] bg-white text-[#1D4ED8]'
                  }`}
                >
                  {regionQuery.trim()
                    ? `${DIRECTORY_SCRAPER_UI.dual.selectFilteredResultsPrefix} (${filteredRegions.length})`
                    : activeViewSource === 'ONLINEGOV'
                      ? DIRECTORY_SCRAPER_UI.onlineGov.selectAllProvincesBtn
                      : UI_CONFIG.harvest.selectAllBtn}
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
                  {activeViewSource === 'ONLINEGOV'
                    ? DIRECTORY_SCRAPER_UI.onlineGov.clearProvincesBtn
                    : UI_CONFIG.harvest.clearSelectBtn}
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
                const checked = selectedRegionSet.has(reg.code);
                const label =
                  activeViewSource === 'TRANGVANG247'
                    ? formatTv247RegionDisplayName(reg.name)
                    : reg.name;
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
                    <span className="truncate">{label}</span>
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
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  disabled={running || filteredCategories.length === 0}
                  onClick={() => {
                    const targets = categoryQuery.trim() ? filteredCategories : activeCategories;
                    setSelectedCategories((prev) =>
                      Array.from(new Set([...prev, ...targets.map((c) => c.code)]))
                    );
                  }}
                  className={`rounded border px-2 py-1 text-xs font-semibold transition disabled:opacity-50 ${
                    isAllActiveCategoriesSelected && !categoryQuery.trim()
                      ? 'border-[#1D4ED8] bg-blue-100 text-[#1D4ED8]'
                      : 'border-[#E2E8F0] bg-white text-[#1D4ED8]'
                  }`}
                >
                  {categoryQuery.trim()
                    ? `${DIRECTORY_SCRAPER_UI.dual.selectFilteredResultsPrefix} (${filteredCategories.length})`
                    : UI_CONFIG.harvest.selectAllBtn}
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
                const checked = selectedCategorySet.has(cat.code);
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
        </div>
        )}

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

          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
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
                checked={contactFirstCrawl}
                disabled={running}
                onChange={(e) => setContactFirstCrawl(e.target.checked)}
                className="mt-0.5 h-5 w-5 shrink-0 rounded border-slate-300"
              />
              <span>{UI_CONFIG.harvest.turbo.contactFirstLabel}</span>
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

            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-blue-200 bg-blue-50/40 p-2.5 text-xs text-[#0F172A] sm:col-span-3">
              <input
                type="checkbox"
                checked={autoGeminiAudit}
                disabled={running}
                onChange={(e) => setAutoGeminiAudit(e.target.checked)}
                className="mt-0.5 h-5 w-5 shrink-0 rounded border-slate-300"
              />
              <span>{UI_CONFIG.harvest.turbo.autoGeminiAuditLabel}</span>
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
              onChange={(e) => {
                const next = e.target.checked;
                setUseChrome9222(next);
                if (!next) void handleCloseTempChrome();
              }}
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
            <button
              type="button"
              onClick={() => void handleCloseTempChrome()}
              className="min-h-[36px] rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-800 hover:bg-rose-100"
            >
              {chromeStatus?.isOpen
                ? UI_CONFIG.harvest.closeChromeBtn
                : UI_CONFIG.harvest.closeChromeAlwaysBtn}
            </button>
          </div>
        </div>

        {/* 3 Clear Execution Buttons + Pause/Stop */}
        <div className="mt-4 flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={running || previewing || (selectedSources.length === 0 && getDirectUrlList().length === 0)}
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
            disabled={running || (selectedSources.length === 0 && getDirectUrlList().length === 0)}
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

          <button
            type="button"
            disabled={running || retryingDeadDns}
            onClick={() => void handleRetryDeadDns()}
            className="inline-flex min-h-[46px] items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
          >
            <span>
              {retryingDeadDns
                ? UI_CONFIG.harvest.retryingDeadDnsBtn
                : UI_CONFIG.harvest.retryDeadDnsBtn}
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
                  {turboStatus.activeSources && turboStatus.activeSources.length > 0
                    ? `${UI_CONFIG.harvest.turbo.lane1DynamicPrefix} ${turboStatus.activeSources
                        .map((s) => UI_CONFIG.companies.sourceDirectoryLabels[s] || s)
                        .join(' + ')})`
                    : UI_CONFIG.harvest.turbo.lane1Label}
                </div>
                <div className="mt-1 text-slate-600">
                  Trang: {turboStatus.lane1.pagesScanned} | DN mới: {turboStatus.lane1.companiesSaved} | Web đẩy:{' '}
                  {turboStatus.lane1.websitesQueued} | {UI_CONFIG.harvest.turbo.lane1DirectEmailsLabel}:{' '}
                  {turboStatus.lane1.directEmailsSaved}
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
                  {turboStatus.lane2.completed} | {UI_CONFIG.harvest.turbo.lane2WebEmailsLabel}:{' '}
                  {turboStatus.lane2.newEmailsSaved}
                </div>
              </div>

              <div className="rounded-lg border border-[#E2E8F0] bg-white p-2.5 text-xs">
                <div className="font-semibold text-[#0F172A]">
                  {UI_CONFIG.harvest.turbo.lane3Label}
                </div>
                {turboStatus.lane3.enabled ? (
                  <div className="mt-1 text-slate-600">
                    {UI_CONFIG.harvest.turbo.lane3CheckedLabel}: {turboStatus.lane3.checkedCount} | Cty (
                    {turboStatus.lane3.corpActive}/{turboStatus.lane3.corpPending}) | Gmail (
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

      {/* Real-Time SSE Diagnostic Console */}
      <RealTimeDiagnosticConsole fallbackLogs={logs} onNotify={onNotify} />
    </div>
  );
}
