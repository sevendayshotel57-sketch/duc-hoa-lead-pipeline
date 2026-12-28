'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  APP_FEATURES,
  PRIORITY_REGION_CODES,
  SOUTHEAST_CLUSTER_REGION_CODES,
  TURBO_SPEED_PROFILES,
  TV247_PACE_MODES,
  UI_CONFIG,
  UI_VISIBILITY_FLAGS,
  type TurboSpeedProfileId,
  type Tv247PaceModeId,
} from '@/config/ui-config';
import { formatCleanRegionDisplay } from '@/lib/ui-formatters';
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
  ChevronDownIcon,
  ExternalLinkIcon,
  EyeIcon,
  PauseIcon,
  PlayIcon,
  RefreshIcon,
  SlidersIcon,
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
  unverifiedGmailsCount: number;
  chromeStatus: TempChromeStatusData | null;
  onSyncTaxonomy: (source?: DirectorySourceId | 'ALL') => Promise<void>;
  onRefreshDashboard: () => Promise<void>;
  onNotify: (type: 'success' | 'error', message: string) => void;
  onSelectTab: (tab: 'harvest' | 'verify' | 'gmails' | 'companies') => void;
}

export function DirectoryHarvestTab({
  regions,
  categories,
  taxonomyBySource,
  pendingWebsitesCount,
  unverifiedGmailsCount,
  chromeStatus,
  onSyncTaxonomy,
  onRefreshDashboard,
  onNotify,
  onSelectTab,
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
  const [deepFetchDcdnDetail, setDeepFetchDcdnDetail] = useState(false);
  const [dcdnSyncingNative, setDcdnSyncingNative] = useState(false);
  const [dcdnShowAdminGroups, setDcdnShowAdminGroups] = useState(false);
  const [dcdnExpandedParents, setDcdnExpandedParents] = useState<Record<string, boolean>>({});
  const [openingChromeObserver, setOpeningChromeObserver] = useState(false);
  const [cddnScanSitemap, setCddnScanSitemap] = useState(false);
  const [cddnGmailOnlyUnlock, setCddnGmailOnlyUnlock] = useState(false);

  // Native Catalog State: ONLINEGOV IndexTimKiem (54.795 websites)
  const [ogovMode, setOgovMode] = useState<OnlineGovCrawlMode>('INDEX_TIMKIEM_ALL');
  const [ogovStartPage, setOgovStartPage] = useState<number>(1);
  const [ogovEndPage, setOgovEndPage] = useState<number>(20);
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
  const [showCddnAuthDrawer, setShowCddnAuthDrawer] = useState(false);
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
  const [incrementalFastSkip, setIncrementalFastSkip] = useState(true);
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
  const [skippingSlowCombo, setSkippingSlowCombo] = useState(false);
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
        if (typeof st.progressPctExact === 'number') {
          setProgressPct(Math.min(99.9, Math.max(0.1, st.progressPctExact)));
        } else {
          const totalEst = Math.max(1, st.totalCombinations);
          const comboPct = Math.round((st.completedCombinations / totalEst) * 65);
          const totalWebs = Math.max(1, st.lane2.completed + st.lane2.pending + st.lane2.active);
          const crawlPct = st.lane2.completed > 0 ? Math.round((st.lane2.completed / totalWebs) * 30) : 0;
          setProgressPct(Math.min(97, Math.max(8, comboPct + crawlPct)));
        }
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

  const activeRegions = useMemo(() => {
    const srcList = taxonomyBySource?.[activeViewSource]?.regions;
    const rawList =
      srcList && srcList.length > 0
        ? srcList
        : activeViewSource === 'TRANGVANG247'
          ? regions
          : [];
    const seen = new Set<string>();
    const deduped: Array<
      TaxonomyItemData & {
        cleanName: string;
        regionGroup: string | null;
        countLabel: string | null;
        dedupeKey: string;
      }
    > = [];
    for (const r of rawList) {
      const parsed = formatCleanRegionDisplay(r.name, r.code);
      const key = parsed.dedupeKey || r.code.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push({
        ...r,
        cleanName: parsed.cleanName,
        regionGroup: parsed.regionGroup,
        countLabel: parsed.countLabel,
        dedupeKey: key,
      });
    }
    return deduped;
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
      (r) =>
        r.cleanName.toLowerCase().includes(q) ||
        r.name.toLowerCase().includes(q) ||
        r.code.toLowerCase().includes(q)
    );
  }, [activeRegions, regionQuery]);

  const selectRegionPreset = (targetKeys: readonly string[]) => {
    const wanted = new Set(targetKeys.map((k) => k.toLowerCase()));
    const matchedCodes = activeRegions
      .filter((r) => wanted.has(r.dedupeKey) || wanted.has(r.code.toLowerCase()))
      .map((r) => r.code);
    if (matchedCodes.length === 0) return;
    setSelectedRegions((prev) => Array.from(new Set([...prev, ...matchedCodes])));
  };

  const handleOpenTvvnBridge = async () => {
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
      await onRefreshDashboard();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setOpeningTvvnBridge(false);
    }
  };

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

  const handleSyncDcdnNative = async () => {
    setDcdnSyncingNative(true);
    try {
      await onSyncTaxonomy('DIACHIDOANHNGHIEP');
      onNotify('success', 'Đã đồng bộ danh sách tỉnh và ngành thương mại từ diachidoanhnghiep.com.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setDcdnSyncingNative(false);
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
    () => activeRegions.filter((r) => selectedRegions.includes(r.code)).length,
    [activeRegions, selectedRegions]
  );

  const activeSelectedCategoryCount = useMemo(
    () => activeCategories.filter((c) => selectedCategories.includes(c.code)).length,
    [activeCategories, selectedCategories]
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

  const isNationwideDuplicateRegion = (code: string) => {
    const low = code.toLowerCase();
    return low.includes('toan-quoc') || low.endsWith('_799') || low === '799';
  };

  const getSourceSelectedCounts = (src: DirectorySourceId) => {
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
    return {
      regCount: srcRegions.filter((r) => selectedRegions.includes(r.code)).length,
      catCount: srcCats.filter((c) => selectedCategories.includes(c.code)).length,
    };
  };

  const formatSourcePillLabel = (srcId: DirectorySourceId) => {
    const label = UI_CONFIG.companies.sourceDirectoryLabels[srcId] || srcId;
    const counts = getSourceSelectedCounts(srcId);
    if (srcId === 'ONLINEGOV' && ogovMode === 'INDEX_TIMKIEM_ALL') {
      return `${label}: ${UI_CONFIG.harvest.sources.ogovAutoBadgeText}`;
    }
    if (srcId === 'ONLINEGOV' && ogovMode === 'INDEX_TIMKIEM_SEARCH') {
      const kwCount = ogovKeywordsText
        .split(/[,\r\n;]+/)
        .map((s) => s.trim())
        .filter(Boolean).length;
      return `${label}: ${kwCount} từ khóa/MST`;
    }
    if (srcId === 'TRANGVANGVIETNAM' && tvvnFindexAutoSweep && counts.catCount === 0) {
      return `${label}: ${UI_CONFIG.harvest.sources.tvvnAutoSweepPillText}`;
    }
    if (
      srcId === 'TRANGVANGVIETNAM' &&
      tvvnProvinceScopeMode === 'NATIONWIDE' &&
      counts.catCount > 0
    ) {
      return `${label}: ${UI_CONFIG.harvest.sources.tvvnAutoBadgeText} (${counts.catCount} mục)`;
    }
    return `${label}: ${counts.regCount} tỉnh, ${counts.catCount} mục`;
  };

  const handleSelectAllSources = () => {
    const allIds = UI_CONFIG.harvest.sources.items.map((s) => s.id as DirectorySourceId);
    setSelectedSources(allIds);
  };

  const handleClearAllSources = () => {
    setSelectedSources([]);
  };

  const handleSelectAllActiveSourcesData = () => {
    const nextRegions = new Set<string>(selectedRegions);
    const nextCategories = new Set<string>(selectedCategories);

    for (const srcId of selectedSources) {
      const srcRegions =
        taxonomyBySource?.[srcId]?.regions && taxonomyBySource[srcId].regions.length > 0
          ? taxonomyBySource[srcId].regions
          : srcId === 'TRANGVANG247'
            ? regions
            : [];
      const srcCats =
        taxonomyBySource?.[srcId]?.categories && taxonomyBySource[srcId].categories.length > 0
          ? taxonomyBySource[srcId].categories
          : srcId === 'TRANGVANG247'
            ? categories
            : [];

      const usableRegions =
        srcRegions.length > 1
          ? srcRegions.filter((r) => !isNationwideDuplicateRegion(r.code))
          : srcRegions;

      if (srcId === 'DIACHIDOANHNGHIEP') {
        for (const r of usableRegions) nextRegions.add(r.code);
        for (const c of srcCats) {
          if (c.letter !== 'ADMIN' && c.letter !== 'SPECIAL') {
            nextCategories.add(c.code);
          }
        }
      } else if (srcId === 'TRANGVANGVIETNAM') {
        for (const r of usableRegions) nextRegions.add(r.code);
        for (const c of srcCats) nextCategories.add(c.code);
        setTvvnFindexAutoSweep(true);
        setTvvnIncludePsearchEmail(true);
      } else if (srcId === 'ONLINEGOV') {
        if (ogovMode === 'PROVINCE_PORTAL') {
          for (const r of usableRegions) nextRegions.add(r.code);
          for (const c of srcCats) nextCategories.add(c.code);
        } else if (ogovMode === 'INDEX_TIMKIEM_SEARCH' && ogovMstPrefixes.length > 0) {
          setOgovKeywordsText(ogovMstPrefixes.map((m) => m.prefix).join(', '));
        }
      } else {
        for (const r of usableRegions) nextRegions.add(r.code);
        for (const c of srcCats) nextCategories.add(c.code);
      }
    }

    setSelectedRegions(Array.from(nextRegions));
    setSelectedCategories(Array.from(nextCategories));
  };

  const handleClearAllActiveSourcesData = () => {
    setSelectedRegions([]);
    setSelectedCategories([]);
    setTvvnFindexAutoSweep(false);
    setTvvnIncludePsearchEmail(false);
  };

  const handleSelectAllVisibleTvvnFindex = async () => {
    if (filteredCategories.length > 0) {
      setSelectedCategories((prev) =>
        Array.from(new Set([...prev, ...filteredCategories.map((c) => c.code)]))
      );
      return;
    }

    await handleSyncTvvnFindex(tvvnActiveLetter !== 'ALL' ? tvvnActiveLetter : undefined);
    try {
      const res = await fetch('/api/taxonomy?source=TRANGVANGVIETNAM', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as {
        categories?: TaxonomyItemData[];
        bySource?: Record<
          DirectorySourceId,
          { regions: TaxonomyItemData[]; categories: TaxonomyItemData[] }
        >;
      };
      let syncedCats =
        data.bySource?.TRANGVANGVIETNAM?.categories || data.categories || [];
      if (tvvnActiveLetter !== 'ALL') {
        syncedCats = syncedCats.filter(
          (c) => c.letter?.toUpperCase() === tvvnActiveLetter
        );
      }
      if (tvvnOnlyParentBold) {
        syncedCats = syncedCats.filter((c) => c.isParentBold === true);
      }
      const q = categoryQuery.trim().toLowerCase();
      if (q) {
        syncedCats = syncedCats.filter(
          (c) => c.name.toLowerCase().includes(q) || c.code.toLowerCase().includes(q)
        );
      }
      if (syncedCats.length > 0) {
        setSelectedCategories((prev) =>
          Array.from(new Set([...prev, ...syncedCats.map((c) => c.code)]))
        );
      }
    } catch {
      // Ignore transient taxonomy reload errors
    }
  };

  const handleClearTvvnCategories = () => {
    const tvvnSet = new Set(
      (taxonomyBySource?.TRANGVANGVIETNAM?.categories || []).map((c) => c.code)
    );
    setSelectedCategories((prev) =>
      prev.filter((code) => !tvvnSet.has(code) && !code.startsWith('TVVN_'))
    );
  };

  const handleSelectAll34Tvvn = () => {
    const tvvnRegs = (taxonomyBySource?.TRANGVANGVIETNAM?.regions || []).map((r) => r.code);
    const tvvnCats = (taxonomyBySource?.TRANGVANGVIETNAM?.categories || []).map((c) => c.code);
    setSelectedRegions((prev) => Array.from(new Set([...prev, ...tvvnRegs])));
    setSelectedCategories((prev) => Array.from(new Set([...prev, ...tvvnCats])));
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

  const handleOpenChromeObserver = async () => {
    setOpeningChromeObserver(true);
    try {
      const targetUrl =
        activeViewSource === 'DIACHIDOANHNGHIEP'
          ? 'https://diachidoanhnghiep.com/'
          : activeViewSource === 'TRANGVANGVIETNAM'
            ? 'https://www.trangvangvietnam.com/'
            : activeViewSource === 'ONLINEGOV'
              ? 'https://dichvucong.online.gov.vn/searchProfile/IndexTimKiem?KeySearch='
              : activeViewSource === 'CONGDONGDOANHNGHIEP'
                ? 'https://congdongdoanhnghiep.vn/doanh-nghiep'
                : 'https://trangvang247.com/';
      const res = await fetch('/api/scraper/chrome-observer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'OPEN', url: targetUrl }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || UI_CONFIG.errors.genericError);
      }
      setUseChrome9222(true);
      onNotify('success', 'Đã mở cửa sổ Chrome 9222 sẵn sàng quan sát trực tiếp.');
      await onRefreshDashboard();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setOpeningChromeObserver(false);
    }
  };

  const handleCloseChromeObserver = async () => {
    try {
      const res = await fetch('/api/scraper/chrome-observer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'CLOSE' }),
      });
      if (res.ok) {
        setUseChrome9222(false);
        onNotify('success', UI_CONFIG.messages.chromeClosed);
        await onRefreshDashboard();
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    }
  };

  const handleSkipSlowCombo = async () => {
    setSkippingSlowCombo(true);
    try {
      const res = await fetch('/api/scraper/turbo-start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'SKIP_CURRENT_COMBO' }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        skippedCount?: number;
        labels?: string[];
        status?: TurboEngineStatus;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || UI_CONFIG.errors.genericError);
      if (data.status) setTurboStatus(data.status);
      onNotify(
        'success',
        (data.skippedCount ?? 0) > 0
          ? `Đã bỏ qua ${data.skippedCount} chặng đang chậm để chuyển sang chặng kế.`
          : 'Hiện không có chặng nào đang chờ để bỏ qua.'
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : UI_CONFIG.errors.networkError);
    } finally {
      setSkippingSlowCombo(false);
    }
  };

  const handleCloseTempChrome = async () => {
    await handleCloseChromeObserver();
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
      selectedSources.includes('CONGDONGDOANHNGHIEP') ||
      selectedSources.includes('DIACHIDOANHNGHIEP');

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
          skipVerification: true,
          incrementalFastSkip,
          autoGeminiAudit: false,
          deepFetchTvvnDetail,
          deepFetchDcdnDetail,
          allowTvvnCfBridge: true,
          tvvnFindexAutoSweep,
          tvvnSelectedProvinces:
            tvvnProvinceScopeMode === 'BY_PROVINCE' ? tvvnRegionCodes : [],
          tvvnIncludePsearchEmail,
          onlineGovMode: ogovMode,
          onlineGovStartPage: ogovStartPage,
          onlineGovEndPage: ogovEndPage,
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
          skipVerification: true,
          incrementalFastSkip,
          autoGeminiAudit: false,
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

  const tvvnBridgeReady = Boolean(multiHealth?.tvvnBridgeOpen || chromeStatus?.isOpen);
  const vbcUnlocked = cddnAuthStatus?.status === 'AUTHENTICATED_UNLOCKED';
  const showActiveTelemetry =
    running || progressPct > 0 || Boolean(turboStatus && turboStatus.state !== 'IDLE');

  const getSourceStatusDot = (srcId: DirectorySourceId): { dot: string; label: string } => {
    const h = multiHealth?.sources?.[srcId];
    if (srcId === 'CONGDONGDOANHNGHIEP' && vbcUnlocked) {
      return { dot: 'bg-emerald-500', label: 'Đã mở khóa Email' };
    }
    if (srcId === 'TRANGVANGVIETNAM' && tvvnBridgeReady) {
      return { dot: 'bg-emerald-500', label: 'Cầu nối CF' };
    }
    if (!h) {
      return { dot: 'bg-slate-300', label: 'Sẵn sàng' };
    }
    if (h.status === 'ONLINE') {
      return { dot: 'bg-emerald-500', label: `HTTP ${h.statusCode || 200}` };
    }
    if (h.status === 'SLOW') {
      return { dot: 'bg-amber-500', label: 'Chậm' };
    }
    if (h.status === 'CLOUDFLARE_BLOCKED') {
      return { dot: 'bg-amber-500', label: 'Cầu nối CF' };
    }
    return { dot: 'bg-rose-500', label: `Lỗi ${h.statusCode || 0}` };
  };

  return (
    <div className="space-y-3">
      {/* PRIMARY CONTROL BAR — Immediately visible at top of Tab 1 */}
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-3.5 sm:px-5 sm:py-3.5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0 text-xs text-[#64748B]">
            <span className="font-semibold text-[#0F172A]">Đang chọn:</span>{' '}
            <strong className="text-[#0F172A]">{selectedSources.length} nguồn</strong> |{' '}
            <span>
              {activeSelectedRegionCount > 0 ? `${activeSelectedRegionCount} tỉnh` : 'Toàn quốc'}
            </span>{' '}
            |{' '}
            <span>
              {activeSelectedCategoryCount > 0
                ? `${activeSelectedCategoryCount} ngành`
                : 'Tất cả ngành'}
            </span>{' '}
            | <span>Tối đa {maxPages} trang/mục</span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={
                running ||
                previewing ||
                (selectedSources.length === 0 && getDirectUrlList().length === 0)
              }
              onClick={() => void handlePreview()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
            >
              <EyeIcon className="h-3.5 w-3.5 shrink-0" />
              <span>
                {previewing
                  ? UI_CONFIG.harvest.previewingBtn
                  : UI_CONFIG.harvest.previewShortBtn}
              </span>
            </button>

            {pendingWebsitesCount > 0 && (
              <button
                type="button"
                disabled={running}
                onClick={() => void handleCrawlPendingOnly()}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
              >
                <PlayIcon className="h-3.5 w-3.5 shrink-0" />
                <span>
                  {UI_CONFIG.harvest.crawlPendingShortBtn} (
                  {pendingWebsitesCount.toLocaleString('vi-VN')})
                </span>
              </button>
            )}

            {!(chromeStatus?.isOpen || useChrome9222) ? (
              <button
                type="button"
                disabled={openingChromeObserver}
                onClick={() => void handleOpenChromeObserver()}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
              >
                <EyeIcon className="h-3.5 w-3.5 shrink-0" />
                <span>
                  {openingChromeObserver
                    ? UI_CONFIG.harvest.openingChromeObserverBtn
                    : UI_CONFIG.harvest.openChromeObserverBtn}
                </span>
              </button>
            ) : (
              <div className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setUseChrome9222((v) => !v)}
                  className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                    useChrome9222
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : 'border-[#E2E8F0] bg-[#FFFFFF] text-slate-700'
                  }`}
                >
                  <span
                    className={`h-2 w-2 rounded-full ${
                      useChrome9222 ? 'bg-emerald-500' : 'bg-slate-400'
                    }`}
                  />
                  <span>{UI_CONFIG.harvest.chromeObserverActiveBtn}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleCloseChromeObserver()}
                  className="inline-flex min-h-[38px] items-center rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-700 transition hover:bg-rose-100"
                >
                  {UI_CONFIG.harvest.closeChromeObserverShortBtn}
                </button>
              </div>
            )}

            {!running ? (
              <button
                type="button"
                disabled={selectedSources.length === 0 && getDirectUrlList().length === 0}
                onClick={() => void handleRunFullPipeline()}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-1.5 text-xs font-semibold text-white transition hover:bg-blue-800 disabled:opacity-50"
              >
                <PlayIcon className="h-3.5 w-3.5 shrink-0" />
                <span>{UI_CONFIG.harvest.startAutoBtn}</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => void handleTogglePause()}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  {paused ? <PlayIcon className="h-3.5 w-3.5" /> : <PauseIcon className="h-3.5 w-3.5" />}
                  <span>{paused ? UI_CONFIG.harvest.resumeBtn : UI_CONFIG.harvest.pauseBtn}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleStop()}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                >
                  <StopIcon className="h-3.5 w-3.5" />
                  <span>{UI_CONFIG.harvest.stopNowBtn}</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Post-harvest quick navigation banner when unverified emails exist */}
        {!running && unverifiedGmailsCount > 0 && (
          <div className="mt-3 flex flex-col gap-2 rounded-lg border border-blue-200 bg-blue-50/70 px-3 py-2 text-xs text-blue-950 sm:flex-row sm:items-center sm:justify-between">
            <div>
              {UI_CONFIG.harvest.postHarvestVerifyBannerPrefix}{' '}
              <strong className="font-semibold">
                {unverifiedGmailsCount.toLocaleString('vi-VN')}
              </strong>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onSelectTab('verify')}
                className="min-h-[34px] rounded-lg bg-[#0F172A] px-3 py-1 text-xs font-semibold text-white transition hover:bg-slate-800"
              >
                {UI_CONFIG.harvest.goToVerifyTabBtn}
              </button>
              <button
                type="button"
                onClick={() => onSelectTab('gmails')}
                className="min-h-[34px] rounded-lg border border-blue-300 bg-white px-3 py-1 text-xs font-semibold text-blue-800 transition hover:bg-blue-50"
              >
                {UI_CONFIG.harvest.goToExportTabBtn}
              </button>
            </div>
          </div>
        )}

        {/* Progress & 2-Lane Telemetry (Only shown while running or just finished) */}
        {showActiveTelemetry && (
          <div className="mt-3 space-y-3 border-t border-[#E2E8F0] pt-3">
            <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-[#0F172A]">
                <span className="truncate">{paused ? 'Đang tạm dừng...' : progressText}</span>
                <span className="shrink-0 font-semibold">
                  {progressPct >= 100 ? '100%' : `${progressPct.toFixed(1)}%`}
                </span>
              </div>
              <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-200">
                <div
                  className="h-full rounded-full bg-blue-700 transition-all duration-300"
                  style={{ width: `${progressPct}%` }}
                />
              </div>

              {turboStatus && turboStatus.state !== 'IDLE' && (() => {
                const liveness = turboStatus.livenessState || 'IDLE';
                const agoSec = Math.round(((turboStatus.lastActivityAgoMs ?? 0) / 1000) * 10) / 10;
                const liveCopy = UI_CONFIG.harvest.liveness;
                const pillClass =
                  liveness === 'ACTIVE_RECEIVING'
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                    : liveness === 'WAITING_REMOTE_SERVER'
                      ? 'border-amber-200 bg-amber-50 text-amber-900'
                      : liveness === 'STALLED_WARNING'
                        ? 'border-rose-200 bg-rose-50 text-rose-800'
                        : 'border-[#E2E8F0] bg-white text-slate-700';
                const dotClass =
                  liveness === 'ACTIVE_RECEIVING'
                    ? 'bg-emerald-500'
                    : liveness === 'WAITING_REMOTE_SERVER'
                      ? 'bg-amber-500'
                      : liveness === 'STALLED_WARNING'
                        ? 'bg-rose-500'
                        : 'bg-slate-400';
                const badgeLabel =
                  liveness === 'ACTIVE_RECEIVING'
                    ? liveCopy.activeBadge
                    : liveness === 'WAITING_REMOTE_SERVER'
                      ? liveCopy.waitingBadge
                      : liveness === 'STALLED_WARNING'
                        ? liveCopy.stalledBadge
                        : UI_CONFIG.harvest.turbo.stateLabels[turboStatus.state] || turboStatus.state;
                const formatShortUrl = (rawUrl: string) => {
                  try {
                    const u = new URL(rawUrl);
                    const full = `${u.hostname}${u.pathname}${u.search}`;
                    return full.length > 42 ? `${full.slice(0, 39)}...` : full;
                  } catch {
                    return rawUrl.length > 42 ? `${rawUrl.slice(0, 39)}...` : rawUrl;
                  }
                };
                return (
                  <div className="mt-2.5 space-y-1.5 rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-[11px] text-[#0F172A]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-bold ${pillClass}`}
                        >
                          <span className="relative flex h-2 w-2">
                            {liveness === 'ACTIVE_RECEIVING' && (
                              <span
                                className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-75 ${dotClass}`}
                              />
                            )}
                            <span className={`relative inline-flex h-2 w-2 rounded-full ${dotClass}`} />
                          </span>
                          <span>{badgeLabel}</span>
                        </span>
                        <span className="text-[#64748B]">
                          {liveCopy.lastSignalPrefix}{' '}
                          <strong className="text-[#0F172A]">
                            {agoSec < 1
                              ? liveCopy.justNowText
                              : `${agoSec.toFixed(1)} ${liveCopy.secondsAgoSuffix}`}
                          </strong>
                        </span>
                        <span className="text-[#64748B]">
                          {liveCopy.httpRequestsPrefix}{' '}
                          <strong className="text-[#0F172A]">
                            {(turboStatus.httpRequestsTotal ?? 0).toLocaleString('vi-VN')}
                          </strong>
                        </span>
                        <span className="text-[#64748B]">
                          {liveCopy.inFlightPrefix}{' '}
                          <strong className="text-blue-700">
                            {turboStatus.inFlightCount ?? 0}
                          </strong>
                        </span>
                        {(turboStatus.emptyCombosSkipped ?? 0) > 0 && (
                          <span className="text-[#64748B]">
                            {liveCopy.emptySkippedPrefix}{' '}
                            <strong className="text-[#0F172A]">
                              {turboStatus.emptyCombosSkipped}
                            </strong>
                          </span>
                        )}
                      </div>
                      {running && turboStatus.lane1.active && (
                        <button
                          type="button"
                          disabled={skippingSlowCombo}
                          onClick={() => void handleSkipSlowCombo()}
                          className="min-h-[30px] shrink-0 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-900 transition hover:bg-amber-100 disabled:opacity-50"
                        >
                          {skippingSlowCombo
                            ? liveCopy.skippingSlowComboBtn
                            : liveCopy.skipSlowComboBtn}
                        </button>
                      )}
                    </div>

                    <div className="truncate text-[#64748B]">
                      <span className="font-semibold text-[#0F172A]">
                        {liveCopy.currentActionPrefix}
                      </span>{' '}
                      <span>{turboStatus.currentActionDetail || progressText}</span>
                    </div>

                    {turboStatus.inFlightSample && turboStatus.inFlightSample.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[10px] font-semibold text-[#64748B]">
                          {liveCopy.inFlightUrlsPrefix}
                        </span>
                        {turboStatus.inFlightSample.slice(0, 3).map((item) => (
                          <span
                            key={item.id}
                            title={item.url}
                            className="inline-flex max-w-[260px] items-center gap-1 truncate rounded border border-[#E2E8F0] bg-[#F8FAFC] px-1.5 py-0.5 font-mono text-[10px] text-slate-700"
                          >
                            <span className="truncate">{formatShortUrl(item.url)}</span>
                            <span className="shrink-0 font-semibold text-blue-700">
                              {`(${(item.elapsedMs / 1000).toFixed(1)}s)`}
                            </span>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>

            {turboStatus && turboStatus.state !== 'IDLE' && (
              <div className="space-y-2.5">
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2.5">
                    <div className="text-[11px] text-[#64748B]">
                      {UI_CONFIG.harvest.turbo.websitesPerMinLabel}
                    </div>
                    <div className="mt-0.5 text-lg font-bold text-[#0F172A]">
                      {turboStatus.websitesPerMin}
                    </div>
                  </div>
                  <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2.5">
                    <div className="text-[11px] text-[#64748B]">
                      {UI_CONFIG.harvest.turbo.emailsPerMinLabel}
                    </div>
                    <div className="mt-0.5 text-lg font-bold text-emerald-700">
                      {turboStatus.emailsPerMin}
                    </div>
                  </div>
                  <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2.5">
                    <div className="text-[11px] text-[#64748B]">
                      {UI_CONFIG.harvest.turbo.elapsedLabel}
                    </div>
                    <div className="mt-0.5 text-lg font-bold text-[#0F172A]">
                      {Math.floor(turboStatus.elapsedSec / 60)}:
                      {String(turboStatus.elapsedSec % 60).padStart(2, '0')}
                    </div>
                  </div>
                  <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2.5">
                    <div className="text-[11px] text-[#64748B]">
                      {UI_CONFIG.harvest.turbo.etaLabel}
                    </div>
                    <div className="mt-0.5 text-lg font-bold text-blue-700">
                      {typeof turboStatus.etaSeconds === 'number'
                        ? turboStatus.etaSeconds >= 3600
                          ? `${Math.floor(turboStatus.etaSeconds / 3600)}h ${Math.floor(
                              (turboStatus.etaSeconds % 3600) / 60
                            )}m`
                          : `${Math.floor(turboStatus.etaSeconds / 60)}:${String(
                              turboStatus.etaSeconds % 60
                            ).padStart(2, '0')}`
                        : UI_CONFIG.harvest.turbo.etaComputingText}
                    </div>
                  </div>
                </div>

                {turboStatus.lane1BySource && turboStatus.lane1BySource.length > 0 && (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
                    {turboStatus.lane1BySource.map((sp) => (
                      <div
                        key={sp.source}
                        className="rounded-lg border border-[#E2E8F0] bg-white p-2 text-[11px]"
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="truncate font-semibold text-[#0F172A]">
                            {UI_CONFIG.companies.sourceDirectoryLabels[sp.source] || sp.source}
                          </span>
                          <span
                            className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                              sp.state === 'RUNNING'
                                ? 'bg-blue-50 text-blue-700'
                                : sp.state === 'DONE'
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : 'bg-slate-100 text-[#64748B]'
                            }`}
                          >
                            {sp.state === 'RUNNING'
                              ? 'Đang chạy'
                              : sp.state === 'DONE'
                                ? 'Hoàn tất'
                                : sp.state === 'STOPPED'
                                  ? 'Đã dừng'
                                  : 'Chờ'}
                          </span>
                        </div>
                        <div className="mt-1 text-[#64748B]">
                          Chặng: {sp.completedCombos}/{sp.totalCombos} | Trang: {sp.pagesScanned} |
                          Mới: {sp.companiesSaved} | Bỏ qua: {sp.skippedOldCount}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="text-[11px] text-[#64748B]">
                  Làn 2 Web: đang chạy <strong className="text-[#0F172A]">{turboStatus.lane2.active}</strong> | chờ{' '}
                  {turboStatus.lane2.pending} | xong {turboStatus.lane2.completed} | Email từ Web:{' '}
                  <strong className="text-emerald-700">{turboStatus.lane2.newEmailsSaved}</strong>
                </div>

                {turboStatus.tv247CooldownActive && turboStatus.tv247CooldownMessage && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-[11px] text-amber-900">
                    {turboStatus.tv247CooldownMessage}
                  </div>
                )}
              </div>
            )}

            <RealTimeDiagnosticConsole fallbackLogs={logs} hideSmtpFilter={true} onNotify={onNotify} />
          </div>
        )}

        {/* Collapsed 1-line Diagnostic Console toggle when idle */}
        {!showActiveTelemetry && (
          <details
            className="mt-3 border-t border-[#E2E8F0] pt-2.5"
            open={UI_VISIBILITY_FLAGS.defaultExpandDiagnosticConsoleWhenIdle}
          >
            <summary className="flex cursor-pointer list-none items-center justify-between text-xs font-medium text-[#64748B] hover:text-[#0F172A]">
              <span>{UI_CONFIG.harvest.consoleCollapsedLabel}</span>
              <ChevronDownIcon className="h-4 w-4" />
            </summary>
            <div className="mt-3">
              <RealTimeDiagnosticConsole fallbackLogs={logs} hideSmtpFilter={true} onNotify={onNotify} />
            </div>
          </details>
        )}
      </section>

      {/* BLOCK 1: 5 Equal Source Bento Cards + Thin Session Strip */}
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[#0F172A]">
            {UI_CONFIG.harvest.sources.sourcesToolbarTitle}{' '}
            <span className="font-normal text-[#64748B]">
              (Đang bật {selectedSources.length}/{UI_CONFIG.harvest.sources.items.length})
            </span>
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={running}
              onClick={handleSelectAllSources}
              className="min-h-[32px] rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
            >
              {UI_CONFIG.harvest.sources.selectAllSourcesBtn}
            </button>
            <button
              type="button"
              disabled={running || selectedSources.length === 0}
              onClick={handleClearAllSources}
              className="min-h-[32px] rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-xs font-medium text-[#64748B] transition hover:bg-slate-50 disabled:opacity-50"
            >
              {UI_CONFIG.harvest.sources.clearAllSourcesBtn}
            </button>
          </div>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {UI_CONFIG.harvest.sources.items.map((src) => {
            const srcId = src.id as DirectorySourceId;
            const isChecked = selectedSources.includes(srcId);
            const isViewing = activeViewSource === srcId;
            const stDot = getSourceStatusDot(srcId);
            return (
              <div
                key={srcId}
                onClick={() => setActiveViewSource(srcId)}
                className={`flex cursor-pointer flex-col justify-between rounded-xl border p-3 transition ${
                  isViewing
                    ? 'border-blue-700 bg-white ring-1 ring-blue-700/20'
                    : 'border-[#E2E8F0] bg-[#F8FAFC] hover:border-slate-300 hover:bg-white'
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <label
                      onClick={(e) => e.stopPropagation()}
                      className="flex min-w-0 cursor-pointer items-center gap-2 text-xs font-semibold text-[#0F172A]"
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        disabled={running}
                        onChange={() => toggleSourceSelected(srcId)}
                        className="h-4 w-4 shrink-0 rounded border-slate-300"
                      />
                      <span className="truncate">{src.shortName}</span>
                    </label>
                    <span className="inline-flex shrink-0 items-center gap-1 rounded border border-[#E2E8F0] bg-white px-1.5 py-0.5 text-[10px] font-medium text-[#64748B]">
                      <span className={`h-1.5 w-1.5 rounded-full ${stDot.dot}`} />
                      <span>{stDot.label}</span>
                    </span>
                  </div>
                  <p className="mt-1.5 line-clamp-2 text-[11px] text-[#64748B]">
                    {src.description}
                  </p>
                </div>
                <div className="mt-2 flex items-center justify-between text-[10px] font-medium text-[#64748B]">
                  <span>{src.badge}</span>
                  {isViewing && <span className="text-blue-700">Đang cấu hình</span>}
                </div>
              </div>
            );
          })}
        </div>

        {/* Thin 1-Line Session Strip (only for VBC / TVVN when selected or viewed) */}
        {(selectedSources.includes('CONGDONGDOANHNGHIEP') ||
          selectedSources.includes('TRANGVANGVIETNAM')) && (
          <div className="mt-3 flex flex-col gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            {selectedSources.includes('CONGDONGDOANHNGHIEP') && (
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`h-2 w-2 rounded-full ${vbcUnlocked ? 'bg-emerald-500' : 'bg-amber-500'}`}
                />
                <span className="text-[#0F172A]">
                  <strong>{UI_CONFIG.harvest.vbcSessionBarPrefix}</strong>{' '}
                  {vbcUnlocked ? 'Đã đăng nhập mở khóa Email' : 'Chưa đăng nhập / Hết hạn'}
                </span>
                <button
                  type="button"
                  onClick={() => setShowCddnAuthDrawer((v) => !v)}
                  className="min-h-[30px] rounded-md border border-[#E2E8F0] bg-white px-2.5 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                >
                  {showCddnAuthDrawer ? 'Ẩn cấu hình' : UI_CONFIG.harvest.vbcConfigBtn}
                </button>
              </div>
            )}

            {selectedSources.includes('TRANGVANGVIETNAM') && (
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`h-2 w-2 rounded-full ${tvvnBridgeReady ? 'bg-emerald-500' : 'bg-slate-400'}`}
                />
                <span className="text-[#0F172A]">
                  <strong>{UI_CONFIG.harvest.tvvnBridgeBarPrefix}</strong>{' '}
                  {tvvnBridgeReady
                    ? UI_CONFIG.harvest.tvvnBridgeReadyText
                    : UI_CONFIG.harvest.tvvnBridgeStandbyText}
                </span>
                <button
                  type="button"
                  disabled={openingTvvnBridge}
                  onClick={() => void handleOpenTvvnBridge()}
                  className="min-h-[30px] rounded-md border border-[#E2E8F0] bg-white px-2.5 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  {openingTvvnBridge
                    ? UI_CONFIG.harvest.sources.tvvnCfBridgeOpeningBtn
                    : UI_CONFIG.harvest.tvvnBridgeActionBtn}
                </button>
              </div>
            )}
          </div>
        )}

        {/* Expandable VBC Auth Drawer (only opens when user clicks "Cấu hình lại") */}
        {showCddnAuthDrawer && selectedSources.includes('CONGDONGDOANHNGHIEP') && (
          <div className="mt-3 space-y-2.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-[#0F172A]">
                {UI_CONFIG.harvest.sources.cddnAuth.panelTitle}
              </h3>
              <span className="text-[11px] font-medium text-[#64748B]">
                {vbcUnlocked
                  ? UI_CONFIG.harvest.sources.cddnAuth.statusUnlocked
                  : UI_CONFIG.harvest.sources.cddnAuth.statusLocked}
              </span>
            </div>
            {cddnAuthStatus?.message && (
              <p className="text-xs text-[#64748B]">{cddnAuthStatus.message}</p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={Boolean(cddnBusyAction) || running}
                onClick={() => void handleCddnAuthAction('OPEN_CHROME_LOGIN')}
                className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {UI_CONFIG.harvest.sources.cddnAuth.openChromeBtn}
              </button>
              <button
                type="button"
                disabled={Boolean(cddnBusyAction) || running}
                onClick={() => void handleCddnAuthAction('CAPTURE_CHROME_COOKIES')}
                className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-[#0F172A] px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {UI_CONFIG.harvest.sources.cddnAuth.captureCookieBtn}
              </button>
              <button
                type="button"
                disabled={Boolean(cddnBusyAction) || running}
                onClick={() => void handleCddnAuthAction('VERIFY_UNLOCK')}
                className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {UI_CONFIG.harvest.sources.cddnAuth.verifyUnlockBtn}
              </button>
              {cddnAuthStatus?.hasCookie && (
                <button
                  type="button"
                  disabled={Boolean(cddnBusyAction) || running}
                  onClick={() => void handleCddnAuthAction('CLEAR_SESSION')}
                  className="min-h-[38px] rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                >
                  {UI_CONFIG.harvest.sources.cddnAuth.clearSessionBtn}
                </button>
              )}
            </div>

            <div className="rounded-lg border border-[#E2E8F0] bg-white p-3">
              <div className="mb-2 flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setCddnAuthTab('CREDENTIALS')}
                  className={`rounded-md border px-2.5 py-1 text-xs font-medium ${
                    cddnAuthTab === 'CREDENTIALS'
                      ? 'border-[#0F172A] bg-[#0F172A] text-white'
                      : 'border-[#E2E8F0] bg-white text-slate-700'
                  }`}
                >
                  {UI_CONFIG.harvest.sources.cddnAuth.tabCredentials}
                </button>
                <button
                  type="button"
                  onClick={() => setCddnAuthTab('RAW_COOKIE')}
                  className={`rounded-md border px-2.5 py-1 text-xs font-medium ${
                    cddnAuthTab === 'RAW_COOKIE'
                      ? 'border-[#0F172A] bg-[#0F172A] text-white'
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
                    className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-base text-[#0F172A] sm:text-sm"
                  />
                  <input
                    type="password"
                    value={cddnPasswordInput}
                    disabled={Boolean(cddnBusyAction)}
                    onChange={(e) => setCddnPasswordInput(e.target.value)}
                    placeholder={UI_CONFIG.harvest.sources.cddnAuth.passwordPlaceholder}
                    className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-base text-[#0F172A] sm:text-sm"
                  />
                  <button
                    type="button"
                    disabled={Boolean(cddnBusyAction)}
                    onClick={() => void handleCddnAuthAction('DIRECT_CREDENTIALS_LOGIN')}
                    className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-semibold text-[#0F172A] hover:bg-slate-50 disabled:opacity-50"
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
                    className="min-h-[38px] min-w-0 flex-1 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-base text-[#0F172A] sm:text-sm"
                  />
                  <button
                    type="button"
                    disabled={Boolean(cddnBusyAction)}
                    onClick={() => void handleCddnAuthAction('SAVE_RAW_COOKIE')}
                    className="min-h-[38px] shrink-0 rounded-lg border border-[#E2E8F0] bg-white px-3.5 py-1.5 text-xs font-semibold text-[#0F172A] hover:bg-slate-50 disabled:opacity-50"
                  >
                    {UI_CONFIG.harvest.sources.cddnAuth.saveRawCookieBtn}
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {selectedSources.length === 0 && getDirectUrlList().length === 0 && (
          <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900">
            {UI_CONFIG.errors.noSourceSelected}
          </div>
        )}
      </section>

      {/* BLOCK 2: Region & Native Catalog Selector (Glued Province Fix + 4 Compact Chips) */}
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
        {selectedSources.length >= 1 && (
          <div className="mb-3 flex flex-col gap-2 border-b border-[#E2E8F0] pb-2.5 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-1.5">
              {selectedSources.map((srcId) => {
                const active = activeViewSource === srcId;
                return (
                  <button
                    key={srcId}
                    type="button"
                    onClick={() => setActiveViewSource(srcId)}
                    className={`min-h-[32px] rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                      active
                        ? 'border-[#0F172A] bg-[#0F172A] text-white'
                        : 'border-[#E2E8F0] bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {formatSourcePillLabel(srcId)}
                  </button>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={running}
                onClick={handleSelectAllActiveSourcesData}
                className="min-h-[34px] rounded-lg bg-[#0F172A] px-3 py-1 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:opacity-50"
              >
                {UI_CONFIG.harvest.sources.selectAllActiveSourcesDataBtn}
              </button>
              <button
                type="button"
                disabled={running}
                onClick={handleClearAllActiveSourcesData}
                className="min-h-[34px] rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-xs font-medium text-[#64748B] transition hover:bg-slate-50 disabled:opacity-50"
              >
                {UI_CONFIG.harvest.sources.clearAllActiveSourcesDataBtn}
              </button>
              {activeViewSource === 'TRANGVANGVIETNAM' && (
                <button
                  type="button"
                  disabled={running}
                  onClick={handleSelectAll34Tvvn}
                  className="min-h-[34px] rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  {UI_CONFIG.harvest.sources.selectAll34TvvnBtn}
                </button>
              )}
            </div>
          </div>
        )}

        {/* ONLINEGOV Native 54.795 Website Panel */}
        {activeViewSource === 'ONLINEGOV' && (
          <div className="mb-4 space-y-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="text-xs font-semibold text-[#0F172A]">
                  {UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.title}
                </h3>
                <p className="mt-0.5 text-[11px] text-[#64748B]">
                  {UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.subtitle}
                </p>
              </div>
              <span className="shrink-0 rounded-md border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] font-medium text-[#0F172A]">
                {ogovPreviewData
                  ? `KHO GỐC: ${ogovPreviewData.totalWebsites.toLocaleString('vi-VN')} WEB`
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
                    className={`min-h-[38px] rounded-lg border px-3 py-1.5 text-left text-xs font-medium transition ${
                      active
                        ? 'border-[#0F172A] bg-[#0F172A] text-white'
                        : 'border-[#E2E8F0] bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>

            {ogovMode === 'INDEX_TIMKIEM_ALL' && (
              <div className="flex flex-wrap items-end gap-3 rounded-lg border border-[#E2E8F0] bg-white p-3">
                <div>
                  <label className="block text-[11px] font-medium text-[#64748B]">
                    {UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.startPageLabel}
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={6000}
                    disabled={running}
                    value={ogovStartPage}
                    onChange={(e) => setOgovStartPage(Math.max(1, Number(e.target.value) || 1))}
                    className="mt-1 min-h-[38px] w-24 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1 text-base text-[#0F172A] sm:text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[#64748B]">
                    {UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.endPageLabel}
                  </label>
                  <input
                    type="number"
                    min={ogovStartPage}
                    max={6000}
                    disabled={running}
                    value={ogovEndPage}
                    onChange={(e) =>
                      setOgovEndPage(Math.max(ogovStartPage, Number(e.target.value) || ogovStartPage))
                    }
                    className="mt-1 min-h-[38px] w-24 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1 text-base text-[#0F172A] sm:text-sm"
                  />
                </div>
                {ogovLastSavedPage > 0 && (
                  <button
                    type="button"
                    disabled={running}
                    onClick={() => {
                      const nextStart = ogovLastSavedPage + 1;
                      setOgovStartPage(nextStart);
                      setOgovEndPage(nextStart + 19);
                    }}
                    className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    {UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.continueFromPrefix}{' '}
                    {ogovLastSavedPage + 1}
                  </button>
                )}
                <button
                  type="button"
                  disabled={ogovPreviewLoading || running}
                  onClick={() => void handlePreviewOnlineGovIndex(ogovStartPage)}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <EyeIcon className="h-3.5 w-3.5" />
                  <span>
                    {ogovPreviewLoading
                      ? UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.previewingBtn
                      : UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.previewBtn}
                  </span>
                </button>
              </div>
            )}

            {ogovMode === 'INDEX_TIMKIEM_SEARCH' && (
              <div className="space-y-2 rounded-lg border border-[#E2E8F0] bg-white p-3">
                <div className="flex flex-wrap items-center gap-3">
                  {UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.radios.map((r) => (
                    <label
                      key={r.code}
                      className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[#0F172A]"
                    >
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
                {ogovRadioSearch === 'opt-mst' && ogovMstPrefixes.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-[#64748B]">
                        {UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.mstPresetsLabel}
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          disabled={running}
                          onClick={() =>
                            setOgovKeywordsText(ogovMstPrefixes.map((m) => m.prefix).join(', '))
                          }
                          className="min-h-[32px] rounded-md border border-[#E2E8F0] bg-white px-2.5 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                        >
                          {UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.selectAllMstBtn}
                        </button>
                        <button
                          type="button"
                          disabled={running}
                          onClick={() => setOgovKeywordsText('')}
                          className="min-h-[32px] rounded-md border border-[#E2E8F0] bg-white px-2.5 py-0.5 text-[11px] font-medium text-[#64748B] hover:bg-slate-50 disabled:opacity-50"
                        >
                          {UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.clearAllMstBtn}
                        </button>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {ogovMstPrefixes.map((m) => {
                        const active = ogovKeywordsText
                          .split(/[,\r\n;]+/)
                          .map((s) => s.trim())
                          .includes(m.prefix);
                        return (
                          <button
                            key={m.prefix}
                            type="button"
                            onClick={() => toggleOgovMstPrefix(m.prefix)}
                            className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                              active
                                ? 'border-[#0F172A] bg-[#0F172A] text-white'
                                : 'border-[#E2E8F0] bg-[#F8FAFC] text-slate-700'
                            }`}
                          >
                            {m.prefix} - {m.name}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
                <input
                  type="text"
                  disabled={running}
                  value={ogovKeywordsText}
                  onChange={(e) => setOgovKeywordsText(e.target.value)}
                  placeholder={UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.keywordsPlaceholder}
                  className="min-h-[38px] w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-base text-[#0F172A] sm:text-sm"
                />
              </div>
            )}

            {ogovPreviewData && ogovPreviewData.rows.length > 0 && (
              <div className="touch-scroll-x overflow-x-auto rounded-lg border border-[#E2E8F0] bg-white p-2.5">
                <table className="w-full min-w-[680px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[#64748B]">
                      <th className="px-2 py-1.5 font-semibold">
                        {UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.previewCols.stt}
                      </th>
                      <th className="px-2 py-1.5 font-semibold">
                        {UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.previewCols.domain}
                      </th>
                      <th className="px-2 py-1.5 font-semibold">
                        {UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.previewCols.company}
                      </th>
                      <th className="px-2 py-1.5 font-semibold">
                        {UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.previewCols.taxCode}
                      </th>
                      <th className="px-2 py-1.5 font-semibold">
                        {UI_CONFIG.harvest.sources.nativeCatalog.onlineGov.previewCols.type}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0]">
                    {ogovPreviewData.rows.map((r) => (
                      <tr key={`${r.stt}-${r.rawDomain}`}>
                        <td className="px-2 py-1.5 text-[#64748B]">{r.stt}</td>
                        <td className="px-2 py-1.5 font-medium text-[#0F172A]">{r.rawDomain}</td>
                        <td className="px-2 py-1.5 text-slate-700">{r.companyName}</td>
                        <td className="px-2 py-1.5 font-mono text-[#64748B]">{r.taxCode || '-'}</td>
                        <td className="px-2 py-1.5 text-[#64748B]">{r.websiteType}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* TVVN Native /findex A-Z Panel */}
        {activeViewSource === 'TRANGVANGVIETNAM' && (
          <div className="mb-4 space-y-2.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <h3 className="text-xs font-semibold text-[#0F172A]">
                  {UI_CONFIG.harvest.sources.nativeCatalog.tvvn.title}
                </h3>
                {tvvnFindexMirrorNote && (
                  <p className="text-[11px] text-emerald-700">
                    {UI_CONFIG.harvest.sources.nativeCatalog.tvvn.mirrorNoticePrefix}{' '}
                    {tvvnFindexMirrorNote}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={tvvnSyncingFindex || running}
                  onClick={() => void handleSyncTvvnFindex()}
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <RefreshIcon className={`h-3.5 w-3.5 ${tvvnSyncingFindex ? 'animate-spin' : ''}`} />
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
                    className="min-h-[34px] rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    {UI_CONFIG.harvest.sources.nativeCatalog.tvvn.syncLetterBtn} ({tvvnActiveLetter})
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-xs text-[#0F172A]">
                <input
                  type="checkbox"
                  checked={tvvnFindexAutoSweep}
                  disabled={running}
                  onChange={(e) => setTvvnFindexAutoSweep(e.target.checked)}
                  className="h-4 w-4 shrink-0 rounded border-slate-300"
                />
                <span>{UI_CONFIG.harvest.sources.nativeCatalog.tvvn.autoSweepLabel}</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-xs text-[#0F172A]">
                <input
                  type="checkbox"
                  checked={tvvnIncludePsearchEmail}
                  disabled={running}
                  onChange={(e) => setTvvnIncludePsearchEmail(e.target.checked)}
                  className="h-4 w-4 shrink-0 rounded border-slate-300"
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
                      className={`min-h-[28px] min-w-[28px] rounded border px-1.5 text-[11px] font-medium ${
                        tvvnActiveLetter === ltr
                          ? 'border-[#0F172A] bg-[#0F172A] text-white'
                          : 'border-[#E2E8F0] bg-[#F8FAFC] text-slate-700'
                      }`}
                    >
                      {ltr === 'ALL'
                        ? UI_CONFIG.harvest.sources.nativeCatalog.tvvn.allLettersFilterLabel
                        : ltr}
                    </button>
                  )
                )}
              </div>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <input
                  type="text"
                  value={categoryQuery}
                  onChange={(e) => setCategoryQuery(e.target.value)}
                  placeholder={UI_CONFIG.harvest.sources.nativeCatalog.tvvn.searchPlaceholder}
                  className="min-h-[38px] flex-1 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-base text-[#0F172A] sm:text-sm"
                />
                <select
                  value={tvvnSortBy}
                  onChange={(e) => setTvvnSortBy(e.target.value as 'COUNT_DESC' | 'NAME_ASC')}
                  className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 text-base text-[#0F172A] sm:text-xs"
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
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5">
                <span className="text-xs font-medium text-[#0F172A]">
                  {UI_CONFIG.harvest.sources.nativeCatalog.tvvn.selectedCountPrefix}{' '}
                  <strong>{activeSelectedCategoryCount}</strong> / {filteredCategories.length} ngành
                  đang hiện
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={running || tvvnSyncingFindex}
                    onClick={() => void handleSelectAllVisibleTvvnFindex()}
                    className="min-h-[32px] rounded-md border border-[#E2E8F0] bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
                  >
                    {UI_CONFIG.harvest.sources.nativeCatalog.tvvn.selectAllVisibleFindexBtn}
                  </button>
                  <button
                    type="button"
                    disabled={running || tvvnSyncingFindex}
                    onClick={handleClearTvvnCategories}
                    className="min-h-[32px] rounded-md border border-[#E2E8F0] bg-white px-2.5 py-1 text-xs font-medium text-[#64748B] transition hover:bg-slate-50 disabled:opacity-50"
                  >
                    {UI_CONFIG.harvest.sources.nativeCatalog.tvvn.clearAllFindexBtn}
                  </button>
                </div>
              </div>
              <div className="mt-2 grid max-h-56 grid-cols-1 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3">
                {filteredCategories.map((cat) => {
                  const checked = selectedCategories.includes(cat.code);
                  return (
                    <label
                      key={cat.code}
                      className={`flex min-h-[36px] cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-1 text-xs ${
                        checked
                          ? 'border-blue-700 bg-blue-50/40 text-blue-700'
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
                        <span className={`truncate ${cat.isParentBold ? 'font-semibold' : ''}`}>
                          {cat.name}
                        </span>
                      </span>
                      {typeof cat.companyCount === 'number' && cat.companyCount > 0 && (
                        <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-[#64748B]">
                          {cat.companyCount.toLocaleString('vi-VN')}
                        </span>
                      )}
                    </label>
                  );
                })}
                {filteredCategories.length === 0 && (
                  <p className="col-span-full py-3 text-center text-xs text-[#64748B]">
                    {UI_CONFIG.harvest.sources.nativeCatalog.tvvn.noCatalogHint}
                  </p>
                )}
              </div>
              <div className="mt-2.5 flex flex-wrap gap-3 border-t border-[#E2E8F0] pt-2 text-xs">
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
        )}

        {/* CDDN Native Summary Strip */}
        {activeViewSource === 'CONGDONGDOANHNGHIEP' && (
          <div className="mb-3 flex flex-col gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs sm:flex-row sm:items-center sm:justify-between">
            <span className="text-[#64748B]">
              <strong className="text-[#0F172A]">
                {UI_CONFIG.harvest.sources.nativeCatalog.cddn.totalProfilesPrefix}{' '}
                {cddnTotalProfiles}
              </strong>{' '}
              — {UI_CONFIG.harvest.sources.nativeCatalog.cddn.autoCollapseNote}
            </span>
            <button
              type="button"
              disabled={cddnSyncingNative || running}
              onClick={() => void handleSyncCddnNative()}
              className="inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshIcon className={`h-3.5 w-3.5 ${cddnSyncingNative ? 'animate-spin' : ''}`} />
              <span>
                {cddnSyncingNative
                  ? UI_CONFIG.harvest.sources.nativeCatalog.cddn.syncingBtn
                  : UI_CONFIG.harvest.sources.nativeCatalog.cddn.syncBtn}
              </span>
            </button>
          </div>
        )}

        {/* DCDN Native Summary Strip */}
        {activeViewSource === 'DIACHIDOANHNGHIEP' && (
          <div className="mb-3 flex flex-col gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-xs sm:flex-row sm:items-center sm:justify-between">
            <span className="text-[#64748B]">
              <strong className="text-[#0F172A]">
                {UI_CONFIG.harvest.sources.nativeCatalog.dcdn.title}
              </strong>{' '}
              — {UI_CONFIG.harvest.sources.nativeCatalog.dcdn.antiExplosionNote}
            </span>
            <button
              type="button"
              disabled={dcdnSyncingNative || running}
              onClick={() => void handleSyncDcdnNative()}
              className="inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshIcon className={`h-3.5 w-3.5 ${dcdnSyncingNative ? 'animate-spin' : ''}`} />
              <span>
                {dcdnSyncingNative
                  ? UI_CONFIG.harvest.sources.nativeCatalog.dcdn.syncingBtn
                  : UI_CONFIG.harvest.sources.nativeCatalog.dcdn.syncBtn}
              </span>
            </button>
          </div>
        )}

        {/* Clean Dual Selector: Regions (Deduplicated + Clean Name) & Categories */}
        {(activeViewSource === 'TRANGVANG247' ||
          activeViewSource === 'CONGDONGDOANHNGHIEP' ||
          activeViewSource === 'DIACHIDOANHNGHIEP' ||
          (activeViewSource === 'ONLINEGOV' && ogovMode === 'PROVINCE_PORTAL') ||
          (activeViewSource === 'TRANGVANGVIETNAM' && tvvnProvinceScopeMode === 'BY_PROVINCE')) && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#0F172A]">
                  Khu vực ({activeSelectedRegionCount}/{activeRegions.length})
                </span>
                <div className="flex flex-wrap gap-1">
                  <button
                    type="button"
                    disabled={running}
                    onClick={() => selectRegionPreset(SOUTHEAST_CLUSTER_REGION_CODES)}
                    className="rounded border border-[#E2E8F0] bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                  >
                    {UI_CONFIG.harvest.southeastClusterChip}
                  </button>
                  <button
                    type="button"
                    disabled={running}
                    onClick={() => selectRegionPreset(PRIORITY_REGION_CODES)}
                    className="rounded border border-[#E2E8F0] bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                  >
                    {UI_CONFIG.harvest.priority8Chip}
                  </button>
                  <button
                    type="button"
                    disabled={running}
                    onClick={() => {
                      const usableCodes = (
                        activeRegions.length > 1
                          ? activeRegions.filter((r) => !isNationwideDuplicateRegion(r.code))
                          : activeRegions
                      ).map((r) => r.code);
                      setSelectedRegions((prev) => Array.from(new Set([...prev, ...usableCodes])));
                    }}
                    className="min-h-[32px] rounded border border-[#E2E8F0] bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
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
                    className="rounded border border-[#E2E8F0] bg-white px-2 py-0.5 text-[11px] font-medium text-[#64748B] hover:bg-slate-50"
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
                className="mt-2 min-h-[38px] w-full rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-base text-[#0F172A] sm:text-sm"
              />
              <div className="mt-2 grid max-h-52 grid-cols-1 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2">
                {filteredRegions.map((reg) => {
                  const checked = selectedRegions.includes(reg.code);
                  return (
                    <label
                      key={reg.code}
                      className={`flex min-h-[36px] cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-1 text-xs ${
                        checked
                          ? 'border-blue-700 bg-white font-semibold text-blue-700'
                          : 'border-[#E2E8F0] bg-white text-[#0F172A]'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={running}
                          onChange={() => toggleRegion(reg.code)}
                          className="h-4 w-4 shrink-0 rounded border-slate-300"
                        />
                        <span className="truncate">{reg.cleanName}</span>
                      </span>
                      {reg.countLabel && (
                        <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-[#64748B]">
                          {reg.countLabel}
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
            </div>

            {activeViewSource !== 'TRANGVANGVIETNAM' && activeViewSource !== 'DIACHIDOANHNGHIEP' && (
              <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#0F172A]">
                    Ngành nghề ({activeSelectedCategoryCount}/{activeCategories.length})
                  </span>
                  <div className="flex gap-1">
                    <button
                      type="button"
                      disabled={running}
                      onClick={() =>
                        setSelectedCategories((prev) =>
                          Array.from(new Set([...prev, ...activeCategories.map((c) => c.code)]))
                        )
                      }
                      className="rounded border border-[#E2E8F0] bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                    >
                      {UI_CONFIG.harvest.selectAllBtn}
                    </button>
                    <button
                      type="button"
                      disabled={running}
                      onClick={() => {
                        const activeSet = new Set(activeCategories.map((c) => c.code));
                        setSelectedCategories((prev) =>
                          prev.filter((code) => !activeSet.has(code))
                        );
                      }}
                      className="rounded border border-[#E2E8F0] bg-white px-2 py-0.5 text-[11px] font-medium text-[#64748B] hover:bg-slate-50"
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
                  className="mt-2 min-h-[38px] w-full rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-base text-[#0F172A] sm:text-sm"
                />
                <div className="mt-2 grid max-h-52 grid-cols-1 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2">
                  {filteredCategories.map((cat) => {
                    const checked = selectedCategories.includes(cat.code);
                    return (
                      <label
                        key={cat.code}
                        className={`flex min-h-[36px] cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1 text-xs ${
                          checked
                            ? 'border-blue-700 bg-white font-semibold text-blue-700'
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
            )}
            {activeViewSource === 'DIACHIDOANHNGHIEP' && (() => {
              const allDcdnCats = activeCategories;
              const specialItems = allDcdnCats.filter((c) => c.letter === 'SPECIAL');
              const subItems = allDcdnCats.filter((c) => c.code.startsWith('DCDN_SUB_'));
              const parentItems = allDcdnCats.filter(
                (c) => c.code.startsWith('DCDN_CAT_') && c.letter !== 'SPECIAL'
              );
              const childrenByParent = new Map<string, TaxonomyItemData[]>();
              for (const sub of subItems) {
                const pk = sub.parentCode || '';
                if (!childrenByParent.has(pk)) childrenByParent.set(pk, []);
                childrenByParent.get(pk)!.push(sub);
              }
              const qLower = categoryQuery.trim().toLowerCase();
              const visibleParents = parentItems.filter((p) => {
                if (!dcdnShowAdminGroups && p.letter === 'ADMIN') return false;
                if (!qLower) return true;
                if (p.name.toLowerCase().includes(qLower)) return true;
                const kids = childrenByParent.get(p.code) || [];
                return kids.some(
                  (k) =>
                    (dcdnShowAdminGroups || k.letter !== 'ADMIN') &&
                    k.name.toLowerCase().includes(qLower)
                );
              });

              const toggleDcdnParentWithKids = (parent: TaxonomyItemData) => {
                const kids = (childrenByParent.get(parent.code) || []).filter(
                  (k) => dcdnShowAdminGroups || k.letter !== 'ADMIN'
                );
                const groupCodes = [parent.code, ...kids.map((k) => k.code)];
                const allSelected =
                  kids.length > 0
                    ? kids.every((k) => selectedCategories.includes(k.code))
                    : selectedCategories.includes(parent.code);
                if (allSelected) {
                  const drop = new Set(groupCodes);
                  setSelectedCategories((prev) => prev.filter((x) => !drop.has(x)));
                } else {
                  setSelectedCategories((prev) => Array.from(new Set([...prev, ...groupCodes])));
                }
              };

              const handleSelectAllDcdnB2b = () => {
                const toAdd: string[] = [];
                for (const p of parentItems) {
                  if (p.letter === 'ADMIN') continue;
                  toAdd.push(p.code);
                  const kids = (childrenByParent.get(p.code) || []).filter(
                    (k) => k.letter !== 'ADMIN'
                  );
                  for (const k of kids) toAdd.push(k.code);
                }
                setSelectedCategories((prev) => Array.from(new Set([...prev, ...toAdd])));
              };

              return (
                <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#0F172A]">
                      {UI_CONFIG.harvest.sources.nativeCatalog.dcdn.dcdnTreeTitle} ({activeSelectedCategoryCount})
                    </span>
                    <div className="flex flex-wrap gap-1">
                      <button
                        type="button"
                        disabled={running}
                        onClick={handleSelectAllDcdnB2b}
                        className="rounded border border-[#E2E8F0] bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                      >
                        {UI_CONFIG.harvest.sources.nativeCatalog.dcdn.dcdnSelectAllB2bBtn}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const allOpen: Record<string, boolean> = {};
                          for (const p of parentItems) allOpen[p.code] = true;
                          setDcdnExpandedParents(allOpen);
                        }}
                        className="rounded border border-[#E2E8F0] bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                      >
                        {UI_CONFIG.harvest.sources.nativeCatalog.dcdn.dcdnExpandAllBtn}
                      </button>
                      <button
                        type="button"
                        onClick={() => setDcdnExpandedParents({})}
                        className="rounded border border-[#E2E8F0] bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                      >
                        {UI_CONFIG.harvest.sources.nativeCatalog.dcdn.dcdnCollapseAllBtn}
                      </button>
                      <button
                        type="button"
                        disabled={running}
                        onClick={() => {
                          const activeSet = new Set(allDcdnCats.map((c) => c.code));
                          setSelectedCategories((prev) =>
                            prev.filter((code) => !activeSet.has(code))
                          );
                        }}
                        className="rounded border border-[#E2E8F0] bg-white px-2 py-0.5 text-[11px] font-medium text-[#64748B] hover:bg-slate-50"
                      >
                        {UI_CONFIG.harvest.clearSelectBtn}
                      </button>
                    </div>
                  </div>

                  {specialItems.length > 0 && (
                    <div className="mt-2 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-2">
                      <div className="text-[11px] font-medium text-[#64748B]">
                        {UI_CONFIG.harvest.sources.nativeCatalog.dcdn.dcdnSpecialTitle}
                      </div>
                      <div className="mt-1.5 flex flex-wrap gap-2">
                        {specialItems.map((sp) => (
                          <label
                            key={sp.code}
                            className="inline-flex cursor-pointer items-center gap-1.5 rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-1 text-xs text-[#0F172A]"
                          >
                            <input
                              type="checkbox"
                              checked={selectedCategories.includes(sp.code)}
                              disabled={running}
                              onChange={() => toggleCategory(sp.code)}
                              className="h-4 w-4 rounded border-slate-300"
                            />
                            <span>{sp.name}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center">
                    <input
                      type="text"
                      value={categoryQuery}
                      onChange={(e) => setCategoryQuery(e.target.value)}
                      placeholder={UI_CONFIG.harvest.categorySearchPlaceholder}
                      className="min-h-[38px] flex-1 rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-base text-[#0F172A] sm:text-sm"
                    />
                    <label className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 text-[11px] text-[#64748B]">
                      <input
                        type="checkbox"
                        checked={dcdnShowAdminGroups}
                        onChange={(e) => setDcdnShowAdminGroups(e.target.checked)}
                        className="h-4 w-4 rounded border-slate-300"
                      />
                      <span>{UI_CONFIG.harvest.sources.nativeCatalog.dcdn.dcdnShowAdminToggleLabel}</span>
                    </label>
                  </div>

                  <div className="mt-2 max-h-60 space-y-1.5 overflow-y-auto pr-1">
                    {visibleParents.map((parent) => {
                      const rawKids = (childrenByParent.get(parent.code) || []).filter(
                        (k) => dcdnShowAdminGroups || k.letter !== 'ADMIN'
                      );
                      const kids = qLower
                        ? rawKids.filter(
                            (k) =>
                              k.name.toLowerCase().includes(qLower) ||
                              parent.name.toLowerCase().includes(qLower)
                          )
                        : rawKids;
                      const selectedKidCount = rawKids.filter((k) =>
                        selectedCategories.includes(k.code)
                      ).length;
                      const parentChecked =
                        rawKids.length > 0
                          ? selectedKidCount === rawKids.length
                          : selectedCategories.includes(parent.code);
                      const expanded = Boolean(dcdnExpandedParents[parent.code]) || Boolean(qLower && kids.length > 0);

                      return (
                        <div
                          key={parent.code}
                          className="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-xs font-semibold text-[#0F172A]">
                              <input
                                type="checkbox"
                                checked={parentChecked}
                                disabled={running}
                                onChange={() => toggleDcdnParentWithKids(parent)}
                                className="h-4 w-4 shrink-0 rounded border-slate-300"
                              />
                              <span className="truncate">{parent.name}</span>
                              {parent.letter === 'ADMIN' && (
                                <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-normal text-[#64748B]">
                                  Hành chính
                                </span>
                              )}
                            </label>
                            {rawKids.length > 0 && (
                              <button
                                type="button"
                                onClick={() =>
                                  setDcdnExpandedParents((prev) => ({
                                    ...prev,
                                    [parent.code]: !prev[parent.code],
                                  }))
                                }
                                className="shrink-0 rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-0.5 text-[10px] font-medium text-[#64748B] hover:text-[#0F172A]"
                              >
                                {selectedKidCount}/{rawKids.length}{' '}
                                {UI_CONFIG.harvest.sources.nativeCatalog.dcdn.dcdnSubcategoriesSuffix}
                              </button>
                            )}
                          </div>
                          {expanded && kids.length > 0 && (
                            <div className="mt-1.5 grid grid-cols-1 gap-1 border-t border-[#E2E8F0] pl-5 pt-1.5 sm:grid-cols-2">
                              {kids.map((kid) => {
                                const kidChecked = selectedCategories.includes(kid.code);
                                return (
                                  <label
                                    key={kid.code}
                                    className={`flex min-h-[30px] cursor-pointer items-center gap-1.5 rounded px-1.5 py-0.5 text-[11px] ${
                                      kidChecked
                                        ? 'bg-blue-50/70 font-medium text-blue-700'
                                        : 'text-slate-700 hover:bg-slate-50'
                                    }`}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={kidChecked}
                                      disabled={running}
                                      onChange={() => toggleCategory(kid.code)}
                                      className="h-3.5 w-3.5 shrink-0 rounded border-slate-300"
                                    />
                                    <span className="truncate">{kid.name}</span>
                                  </label>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })()}
          </div>
        )}
        <div className="mt-3 flex flex-col gap-2.5 border-t border-[#E2E8F0] pt-3 sm:flex-row sm:items-end">
          <div className="min-w-0 flex-1">
            <label className="block text-[11px] font-medium text-[#64748B]">
              {UI_CONFIG.harvest.keywordShortLabel}
            </label>
            <input
              type="text"
              disabled={running}
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder={UI_CONFIG.harvest.keywordPlaceholder}
              className="mt-1 min-h-[38px] w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-base text-[#0F172A] sm:text-sm"
            />
          </div>
          <div className="w-full sm:w-36">
            <label className="block text-[11px] font-medium text-[#64748B]">
              {UI_CONFIG.harvest.maxPagesShortLabel}
            </label>
            <input
              type="number"
              min={APP_FEATURES.minMaxPages}
              max={APP_FEATURES.maxMaxPages}
              disabled={running}
              value={maxPages}
              onChange={(e) => setMaxPages(Number(e.target.value))}
              className="mt-1 min-h-[38px] w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-base text-[#0F172A] sm:text-sm"
            />
          </div>
        </div>
      </section>

      {/* BLOCK 3: Collapsed Advanced Settings Drawer */}
      <details
        className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF]"
        open={UI_VISIBILITY_FLAGS.defaultExpandAdvancedSettings}
      >
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-xs font-medium text-[#0F172A] hover:bg-slate-50 sm:px-5">
          <span className="flex min-w-0 items-center gap-2">
            <SlidersIcon className="h-4 w-4 shrink-0 text-[#64748B]" />
            <span className="truncate">
              <strong>{UI_CONFIG.harvest.advancedSettingsTitle}</strong>{' '}
              <span className="font-normal text-[#64748B]">
                (Đang dùng: {TURBO_SPEED_PROFILES[speedProfile].shortLabel} |{' '}
                {incrementalFastSkip ? 'Tự bỏ qua hồ sơ cũ' : 'Quét lại toàn bộ'} |{' '}
                {contactFirstCrawl ? 'Ưu tiên trang Liên hệ' : 'Chỉ trang chủ'})
              </span>
            </span>
          </span>
          <ChevronDownIcon className="h-4 w-4 shrink-0 text-[#64748B]" />
        </summary>

        <div className="grid grid-cols-1 gap-4 border-t border-[#E2E8F0] p-4 lg:grid-cols-2 sm:p-5">
          <div className="space-y-3">
            <div>
              <label className="block text-[11px] font-medium text-[#64748B]">
                {UI_CONFIG.harvest.turbo.speedLabel}
              </label>
              <select
                disabled={running}
                value={speedProfile}
                onChange={(e) => setSpeedProfile(e.target.value as TurboSpeedProfileId)}
                className="mt-1 min-h-[38px] w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-base text-[#0F172A] sm:text-sm"
              >
                {(Object.keys(TURBO_SPEED_PROFILES) as TurboSpeedProfileId[]).map((key) => (
                  <option key={key} value={key}>
                    {TURBO_SPEED_PROFILES[key].label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-[#64748B]">
                {UI_CONFIG.harvest.turbo.paceLabel}
              </label>
              <select
                disabled={running}
                value={tv247PaceMode}
                onChange={(e) => setTv247PaceMode(e.target.value as Tv247PaceModeId)}
                className="mt-1 min-h-[38px] w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-base text-[#0F172A] sm:text-sm"
              >
                {(Object.keys(TV247_PACE_MODES) as Tv247PaceModeId[]).map((key) => (
                  <option key={key} value={key}>
                    {TV247_PACE_MODES[key].label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5 text-xs text-[#0F172A]">
              <label className="flex cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  checked={earlyExitOnEmail}
                  disabled={running}
                  onChange={(e) => setEarlyExitOnEmail(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300"
                />
                <span>{UI_CONFIG.harvest.turbo.earlyExitLabel}</span>
              </label>
              <label className="flex cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  checked={contactFirstCrawl}
                  disabled={running}
                  onChange={(e) => setContactFirstCrawl(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300"
                />
                <span>{UI_CONFIG.harvest.turbo.contactFirstLabel}</span>
              </label>
              <label className="flex cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  checked={incrementalFastSkip}
                  disabled={running}
                  onChange={(e) => setIncrementalFastSkip(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300"
                />
                <span>{UI_CONFIG.harvest.turbo.incrementalFastSkipLabel}</span>
              </label>
              <label className="flex cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  checked={deepFetchTvvnDetail}
                  disabled={running}
                  onChange={(e) => setDeepFetchTvvnDetail(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300"
                />
                <span>{UI_CONFIG.harvest.sources.tvvnDeepDetailLabel}</span>
              </label>
              <label className="flex cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  checked={deepFetchDcdnDetail}
                  disabled={running}
                  onChange={(e) => setDeepFetchDcdnDetail(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300"
                />
                <span>{UI_CONFIG.harvest.sources.dcdnDeepDetailLabel}</span>
              </label>
              <label className="flex cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  checked={cddnScanSitemap}
                  disabled={running}
                  onChange={(e) => setCddnScanSitemap(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300"
                />
                <span>{UI_CONFIG.harvest.sources.cddnAuth.scanSitemapLabel}</span>
              </label>
              <label className="flex cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  checked={cddnGmailOnlyUnlock}
                  disabled={running}
                  onChange={(e) => setCddnGmailOnlyUnlock(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300"
                />
                <span>{UI_CONFIG.harvest.sources.cddnAuth.gmailOnlyUnlockLabel}</span>
              </label>
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <label className="block text-[11px] font-medium text-[#64748B]">
                {UI_CONFIG.harvest.directUrlLabel}
              </label>
              <textarea
                rows={4}
                disabled={running}
                value={directUrlsText}
                onChange={(e) => setDirectUrlsText(e.target.value)}
                placeholder={UI_CONFIG.harvest.directUrlPlaceholder}
                className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-base text-[#0F172A] sm:text-sm"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2.5 text-xs">
              <label className="flex cursor-pointer items-center gap-2 text-[#0F172A]">
                <input
                  type="checkbox"
                  checked={useChrome9222}
                  disabled={running}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setUseChrome9222(next);
                  }}
                  className="h-4 w-4 shrink-0 rounded border-slate-300"
                />
                <span>Quan sát Chrome cổng 9222</span>
              </label>
              <button
                type="button"
                onClick={() => void handleCloseTempChrome()}
                className="min-h-[32px] rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-100"
              >
                {UI_CONFIG.harvest.closeChromeAlwaysBtn}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={checkingHealth}
                onClick={() => void handleCheckTv247Health()}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <RefreshIcon className={`h-3.5 w-3.5 ${checkingHealth ? 'animate-spin' : ''}`} />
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
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <RefreshIcon className={`h-3.5 w-3.5 ${syncingTax ? 'animate-spin' : ''}`} />
                <span>
                  {syncingTax
                    ? UI_CONFIG.harvest.syncingTaxonomyBtn
                    : UI_CONFIG.harvest.syncTaxonomyBtn}
                </span>
              </button>
              <button
                type="button"
                disabled={running || retryingDeadDns}
                onClick={() => void handleRetryDeadDns()}
                className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {retryingDeadDns
                  ? UI_CONFIG.harvest.retryingDeadDnsBtn
                  : UI_CONFIG.harvest.retryDeadDnsBtn}
              </button>
            </div>
          </div>
        </div>
      </details>

      {/* Preview Result Table */}
      {previewItems.length > 0 && (
        <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[#0F172A]">
              {UI_CONFIG.harvest.progressPreviewDone}
            </h3>
            {previewTotal !== null && (
              <span className="text-xs text-[#64748B]">
                Tổng kết quả: {previewTotal.toLocaleString('vi-VN')}
              </span>
            )}
          </div>
          <div className="touch-scroll-x mt-3 overflow-x-auto">
            <table className="w-full min-w-[700px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[#64748B]">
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
                  <tr key={it.slug} className="hover:bg-slate-50/70">
                    <td className="px-3 py-2 font-medium text-[#0F172A]">
                      <a
                        href={it.tv247ListingUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 hover:text-blue-700"
                      >
                        <span>{it.companyName}</span>
                        <ExternalLinkIcon />
                      </a>
                      {it.address && (
                        <div className="mt-0.5 text-[11px] font-normal text-[#64748B]">
                          {it.address}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2 text-slate-700">
                      <div>{it.regionName}</div>
                      <div className="text-[11px] text-[#64748B]">{it.categoryName}</div>
                    </td>
                    <td className="px-3 py-2">
                      {it.websiteUrl ? (
                        <a
                          href={it.websiteUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="font-medium text-blue-700 hover:underline"
                        >
                          {it.cleanDomain}
                        </a>
                      ) : (
                        <span className="text-[#64748B]">
                          {it.websiteStatus === 'SOCIAL_SKIPPED'
                            ? `MXH/TMĐT (${it.cleanDomain || '-'})`
                            : UI_CONFIG.companies.noWebsiteLabel}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-slate-700">
                      <div>{it.phone || '-'}</div>
                      {it.directoryGmails.length > 0 && (
                        <div className="mt-0.5 font-medium text-emerald-700">
                          {it.directoryGmails.map((g) => g.email).join(', ')}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2 text-[11px] text-[#64748B]">
                      {it.websiteSourceMethod}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
