import { ensureSqliteWalMode, prisma } from '@/lib/prisma';
import {
  DynamicWorkerQueue,
  cddnAuthOriginGate,
  clearDnsAliveCache,
  dcdnOriginGate,
  formatTimeLog,
  onlineGovOriginGate,
  requestGlobalStop,
  resetGlobalStop,
  sleep,
  tv247OriginGate,
  tvvnOriginGate,
  type Tv247PaceMode,
} from '@/lib/async-queue';
import { diagnosticLogger } from '@/lib/diagnostic-logger';
import {
  OGOV_CAT_PREFIX,
  OGOV_REGION_PREFIX,
  ONLINEGOV_PRIORITY_PROVINCES,
  sortOnlineGovCategoryCodes,
  sortOnlineGovRegionCodes,
  streamHarvestOnlineGovForTurbo,
  streamHarvestOnlineGovIndexTimKiemForTurbo,
} from '@/services/onlinegov.service';
import {
  getGlobalGeminiKeyPoolManager,
  loadGeminiKeyPool,
  verifyAuditBatchWithGoogle,
} from '@/services/google-ai-audit.service';
import {
  sortTv247PriorityRegions,
  streamHarvestTrangVang247ForTurbo,
  type TurboDiscoveredDirectEmail,
  type TurboDiscoveredWebsiteItem,
} from '@/services/trangvang247.service';
import {
  TVVN_CAT_PREFIX,
  TVVN_DEFAULT_CATEGORIES,
  TVVN_FINDEX_PREFIX,
  TVVN_PRIORITY_REGIONS,
  TVVN_REGION_PREFIX,
  streamHarvestTrangVangVietNamForTurbo,
} from '@/services/trangvangvietnam.service';
import {
  CDDN_CAT_PREFIX,
  CDDN_DEFAULT_REGIONS,
  CDDN_REGION_PREFIX,
  buildCddnOptimizedCombos,
  streamHarvestCddnForTurbo,
} from '@/services/congdongdoanhnghiep.service';
import {
  DCDN_CAT_PREFIX,
  DCDN_DEFAULT_REGIONS,
  DCDN_REGION_PREFIX,
  DCDN_SUB_PREFIX,
  buildDcdnOptimizedCombos,
  streamHarvestDcdnForTurbo,
} from '@/services/diachidoanhnghiep.service';
import {
  closeTempChrome9222IfRunning,
  isChromeObserverKeepOpen,
  isTvvnBridgeOpen,
  mirrorObserverUrlNonBlocking,
  shouldCloseChrome9222OnStart,
} from '@/lib/chrome-temp-9222';
import { loadKnownEntityMemoryIndex } from '@/lib/known-entity-index';
import {
  BufferedCrawlWriter,
  crawlSiteWithEarlyExit,
} from '@/services/website-crawler.service';
import { DualLaneVerifierPool } from '@/services/gmail-verifier.service';
import { TURBO_SPEED_PROFILES, type TurboSpeedProfileId } from '@/config/ui-config';
import type {
  DirectorySourceId,
  OnlineGovCrawlMode,
  OnlineGovRadioSearch,
  TurboEngineRunState,
  TurboEngineStatus,
  TurboLane1SourceProgress,
} from '@/types/tv247';

export interface TurboStartInput {
  mode?: 'FULL_PIPELINE' | 'PENDING_ONLY';
  sources?: DirectorySourceId[];
  speedProfile?: TurboSpeedProfileId;
  tv247PaceMode?: Tv247PaceMode;
  useChrome9222?: boolean;
  earlyExitOnEmail?: boolean;
  contactFirstCrawl?: boolean;
  skipVerification?: boolean;
  incrementalFastSkip?: boolean;
  autoGeminiAudit?: boolean;
  deepFetchTvvnDetail?: boolean;
  deepFetchDcdnDetail?: boolean;
  allowTvvnCfBridge?: boolean;
  tvvnFindexAutoSweep?: boolean;
  tvvnSelectedProvinces?: string[];
  tvvnIncludePsearchEmail?: boolean;
  onlineGovMode?: OnlineGovCrawlMode;
  onlineGovStartPage?: number;
  onlineGovEndPage?: number;
  onlineGovRadioSearch?: OnlineGovRadioSearch;
  onlineGovKeywords?: string[];
  cddnScanSitemap?: boolean;
  cddnGmailOnlyUnlock?: boolean;
  regionCodes?: string[];
  categoryCodes?: string[];
  regionLabel?: string;
  categoryLabel?: string;
  keyword?: string;
  directUrls?: string[];
  maxPages?: number;
}

export interface TurboComboTask {
  source: DirectorySourceId;
  provinceSlug?: string;
  categorySlug?: string;
  directUrl?: string;
  tvvnFindexAutoSweep?: boolean;
  tvvnProvinceCodes?: string[];
  onlineGovMode?: OnlineGovCrawlMode;
  onlineGovKeySearch?: string;
  onlineGovRadioSearch?: OnlineGovRadioSearch;
  onlineGovStartPage?: number;
  onlineGovEndPage?: number;
  label: string;
}

export function detectDirectUrlSource(rawUrl: string): DirectorySourceId {
  const lower = rawUrl.toLowerCase();
  if (lower.includes('online.gov.vn')) return 'ONLINEGOV';
  if (lower.includes('trangvangvietnam.com') || lower.includes('yellowpages.vn')) {
    return 'TRANGVANGVIETNAM';
  }
  if (lower.includes('congdongdoanhnghiep.vn')) return 'CONGDONGDOANHNGHIEP';
  if (lower.includes('diachidoanhnghiep.com')) return 'DIACHIDOANHNGHIEP';
  return 'TRANGVANG247';
}

const TVVN_GLOBAL_CATEGORIES = new Set<string>([`${TVVN_CAT_PREFIX}psearch-email`]);

const CROSS_SOURCE_PROVINCE_ALIASES: Record<string, string> = {
  'tp-ho-chi-minh': 'ho-chi-minh',
  tphcm: 'ho-chi-minh',
  'br-vung-tau': 'ba-ria-vung-tau',
  'bac-kan-thai-nguyen': 'thai-nguyen',
  'ha-giang-tuyen-quang': 'tuyen-quang',
  'thua-thien-hue': 'hue',
};

function normalizeCrossSourceProvinceKey(rawCode: string): string {
  const bare = rawCode
    .trim()
    .toLowerCase()
    .replace(/^tvvn_region_/i, '')
    .replace(/^cddn_region_/i, '')
    .replace(/^ogov_region_/i, '')
    .replace(/^dcdn_region_/i, '');
  return CROSS_SOURCE_PROVINCE_ALIASES[bare] || bare;
}

/**
 * Maps selected province codes across directory sources (TV247 <-> TVVN <-> VBC)
 * so picking all/many provinces in one tab automatically activates matching provinces on enabled sources.
 */
export function mapSelectedProvincesAcrossSources(
  selectedRegionCodes: string[],
  targetSource: DirectorySourceId
): string[] {
  const cleaned = Array.from(
    new Set((selectedRegionCodes || []).map((c) => c.trim()).filter(Boolean))
  );
  if (cleaned.length === 0) return [];

  if (targetSource === 'TRANGVANGVIETNAM') {
    if (cleaned.length >= 30) {
      return TVVN_PRIORITY_REGIONS.map((r) => `${TVVN_REGION_PREFIX}${r.code}`);
    }
    const out = new Set<string>();
    for (const raw of cleaned) {
      if (raw.startsWith(TVVN_REGION_PREFIX)) {
        out.add(raw);
        continue;
      }
      const norm = normalizeCrossSourceProvinceKey(raw);
      const matched = TVVN_PRIORITY_REGIONS.find(
        (r) => r.code === norm || normalizeCrossSourceProvinceKey(r.code) === norm
      );
      if (matched) {
        out.add(`${TVVN_REGION_PREFIX}${matched.code}`);
      }
    }
    return Array.from(out);
  }

  if (targetSource === 'ONLINEGOV') {
    if (cleaned.length >= 30) {
      return ONLINEGOV_PRIORITY_PROVINCES.map((p) => `${OGOV_REGION_PREFIX}${p.code}`);
    }
    const out = new Set<string>();
    for (const raw of cleaned) {
      if (raw.startsWith(OGOV_REGION_PREFIX)) {
        out.add(raw);
        continue;
      }
      const norm = normalizeCrossSourceProvinceKey(raw);
      const matched = ONLINEGOV_PRIORITY_PROVINCES.find((p) => {
        const pSlug = p.name
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[đĐ]/g, 'd')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '');
        return p.code === norm || pSlug === norm || normalizeCrossSourceProvinceKey(pSlug) === norm;
      });
      if (matched) {
        out.add(`${OGOV_REGION_PREFIX}${matched.code}`);
      }
    }
    return Array.from(out);
  }

  if (targetSource === 'CONGDONGDOANHNGHIEP') {
    if (cleaned.length >= 30) {
      return CDDN_DEFAULT_REGIONS.map((r) => `${CDDN_REGION_PREFIX}${r.code}`);
    }
    const out = new Set<string>();
    for (const raw of cleaned) {
      if (raw.startsWith(CDDN_REGION_PREFIX)) {
        out.add(raw);
        continue;
      }
      const norm = normalizeCrossSourceProvinceKey(raw);
      const matched = CDDN_DEFAULT_REGIONS.find(
        (r) => r.code === norm || normalizeCrossSourceProvinceKey(r.code) === norm
      );
      if (matched) {
        out.add(`${CDDN_REGION_PREFIX}${matched.code}`);
      }
    }
    return Array.from(out);
  }

  if (targetSource === 'DIACHIDOANHNGHIEP') {
    if (cleaned.length >= 30) {
      return DCDN_DEFAULT_REGIONS.map((r) => `${DCDN_REGION_PREFIX}${r.code}`);
    }
    const out = new Set<string>();
    for (const raw of cleaned) {
      if (raw.startsWith(DCDN_REGION_PREFIX)) {
        out.add(raw);
        continue;
      }
      const norm = normalizeCrossSourceProvinceKey(raw);
      const matched = DCDN_DEFAULT_REGIONS.find(
        (r) => r.code === norm || normalizeCrossSourceProvinceKey(r.code) === norm
      );
      if (matched) {
        out.add(`${DCDN_REGION_PREFIX}${matched.code}`);
      }
    }
    return Array.from(out);
  }

  // TRANGVANG247
  const tv247Out = new Set<string>();
  for (const raw of cleaned) {
    if (
      !raw.startsWith(TVVN_REGION_PREFIX) &&
      !raw.startsWith(CDDN_REGION_PREFIX) &&
      !raw.startsWith(OGOV_REGION_PREFIX) &&
      !raw.startsWith(DCDN_REGION_PREFIX)
    ) {
      tv247Out.add(raw);
      continue;
    }
    const norm = normalizeCrossSourceProvinceKey(raw);
    if (norm === 'thai-nguyen') tv247Out.add('bac-kan-thai-nguyen');
    else if (norm === 'tuyen-quang') tv247Out.add('ha-giang-tuyen-quang');
    else tv247Out.add(norm);
  }
  return Array.from(tv247Out);
}

/**
 * Strictly builds Lane-1 tasks ONLY for explicitly selected sources.
 * Never falls back to TRANGVANG247 when TRANGVANG247 is unchecked,
 * maps selected provinces across sources automatically, eliminates empty VBC
 * Cartesian products, and schedules high-yield sources 3:1 ahead of VBC.
 */
export function isNativeTv247Slug(code: string): boolean {
  const trimmed = (code || '').trim();
  if (!trimmed) return false;
  if (/^(?:TVVN|CDDN|OGOV|DCDN)_/i.test(trimmed)) return false;
  return /^[a-z0-9-]+$/.test(trimmed);
}

export function buildIsolatedTurboCombos(input: TurboStartInput): {
  selectedSources: DirectorySourceId[];
  combos: TurboComboTask[];
} {
  const mode = input.mode === 'PENDING_ONLY' ? 'PENDING_ONLY' : 'FULL_PIPELINE';
  const directUrls = (input.directUrls || []).map((u) => u.trim()).filter(Boolean);
  const regions = input.regionCodes || [];
  const categories = input.categoryCodes || [];

  if (mode === 'PENDING_ONLY') {
    return { selectedSources: [], combos: [] };
  }

  const explicitSources =
    Array.isArray(input.sources) && input.sources.length > 0
      ? Array.from(new Set(input.sources))
      : [];

  if (directUrls.length > 0) {
    const allowedSet = explicitSources.length > 0 ? new Set(explicitSources) : null;
    const combos: TurboComboTask[] = [];
    for (const u of directUrls) {
      const detected = detectDirectUrlSource(u);
      if (allowedSet && !allowedSet.has(detected)) {
        continue;
      }
      combos.push({ source: detected, directUrl: u, label: u });
    }
    if (combos.length === 0) {
      throw new Error(
        'Các URL đã dán không thuộc nguồn danh bạ đang tích chọn. Vui lòng tích chọn đúng nguồn tương ứng.'
      );
    }
    return {
      selectedSources: Array.from(new Set(combos.map((c) => c.source))),
      combos,
    };
  }

  if (explicitSources.length === 0) {
    throw new Error('Vui lòng tích chọn ít nhất 1 nguồn danh bạ để bắt đầu.');
  }

  const tvvnCombos: TurboComboTask[] = [];
  const tv247Combos: TurboComboTask[] = [];
  const ogovCombos: TurboComboTask[] = [];
  const dcdnCombos: TurboComboTask[] = [];
  const cddnCombos: TurboComboTask[] = [];

  for (const src of explicitSources) {
    if (src === 'ONLINEGOV') {
      if (input.onlineGovMode === 'INDEX_TIMKIEM_ALL') {
        const sPage = Math.max(1, Math.floor(input.onlineGovStartPage || 1));
        const ePage = Math.max(sPage, Math.floor(input.onlineGovEndPage || sPage + (input.maxPages || 10) - 1));
        ogovCombos.push({
          source: 'ONLINEGOV',
          onlineGovMode: 'INDEX_TIMKIEM_ALL',
          onlineGovKeySearch: '',
          onlineGovRadioSearch: 'opt-domain-web-name-app',
          onlineGovStartPage: sPage,
          onlineGovEndPage: ePage,
          label: `[ONLINEGOV IndexTimKiem] Kho tổng 54.795 web (Trang ${sPage} -> ${ePage})`,
        });
        continue;
      }

      if (input.onlineGovMode === 'INDEX_TIMKIEM_SEARCH') {
        const kws = (input.onlineGovKeywords || [])
          .map((k) => k.trim())
          .filter(Boolean);
        const effKws = kws.length > 0 ? kws : ['03'];
        const radio: OnlineGovRadioSearch = input.onlineGovRadioSearch || 'opt-mst';
        const pagesPerKw = Math.max(1, Math.min(200, input.maxPages || 5));
        for (const kw of effKws) {
          ogovCombos.push({
            source: 'ONLINEGOV',
            onlineGovMode: 'INDEX_TIMKIEM_SEARCH',
            onlineGovKeySearch: kw,
            onlineGovRadioSearch: radio,
            onlineGovStartPage: 1,
            onlineGovEndPage: pagesPerKw,
            label: `[ONLINEGOV IndexTimKiem] ${radio}="${kw}" (1 -> ${pagesPerKw})`,
          });
        }
        continue;
      }

      let srcRegions = regions.filter((r) => r.startsWith(OGOV_REGION_PREFIX));
      if (srcRegions.length === 0 && regions.length > 0) {
        srcRegions = mapSelectedProvincesAcrossSources(regions, 'ONLINEGOV');
      }
      const effRegions = sortOnlineGovRegionCodes(
        srcRegions.length > 0 ? srcRegions : [`${OGOV_REGION_PREFIX}79`]
      );
      let srcCats = categories.filter((c) => c.startsWith(OGOV_CAT_PREFIX));
      if (srcCats.length === 0) {
        srcCats = [`${OGOV_CAT_PREFIX}website-banhang`];
      }
      const sortedCats = sortOnlineGovCategoryCodes(srcCats);
      for (const c of sortedCats) {
        for (const r of effRegions) {
          ogovCombos.push({
            source: 'ONLINEGOV',
            onlineGovMode: 'PROVINCE_PORTAL',
            provinceSlug: r,
            categorySlug: c,
            label: `[ONLINEGOV] ${r.replace(OGOV_REGION_PREFIX, 'Mã tỉnh ')} x ${c.replace(OGOV_CAT_PREFIX, '')}`,
          });
        }
      }
      continue;
    }

    if (src === 'TRANGVANG247') {
      let srcRegions = regions.filter((r) => isNativeTv247Slug(r));
      if (srcRegions.length === 0 && regions.length > 0) {
        srcRegions = mapSelectedProvincesAcrossSources(regions, 'TRANGVANG247');
      }
      const srcCats = categories.filter((c) => isNativeTv247Slug(c));
      const sortedRegions = sortTv247PriorityRegions(srcRegions);
      const regList = sortedRegions.length > 0 ? sortedRegions : [undefined];
      const catList = srcCats.length > 0 ? srcCats : [undefined];
      for (const r of regList) {
        for (const c of catList) {
          if (!r && !c && !input.keyword?.trim()) continue;
          tv247Combos.push({
            source: src,
            provinceSlug: r,
            categorySlug: c,
            label: `[${src}] ${r || 'Toàn quốc'} x ${c || 'Tất cả'}`,
          });
        }
      }
      continue;
    }

    if (src === 'TRANGVANGVIETNAM') {
      const explicitTvvnProvinces = Array.from(
        new Set(
          (input.tvvnSelectedProvinces && input.tvvnSelectedProvinces.length > 0
            ? input.tvvnSelectedProvinces
            : regions.filter((r) => r.startsWith(TVVN_REGION_PREFIX))
          ).filter(Boolean)
        )
      );
      const wideProvinceSelection =
        explicitTvvnProvinces.length >= 18 ||
        (explicitTvvnProvinces.length === 0 && regions.length >= 18);

      if (input.tvvnIncludePsearchEmail) {
        tvvnCombos.push({
          source: src,
          provinceSlug: undefined,
          categorySlug: `${TVVN_CAT_PREFIX}psearch-email`,
          label: `[${src}] Toàn quốc x /psearch/email.html`,
        });
      }

      if (input.tvvnFindexAutoSweep) {
        tvvnCombos.push({
          source: src,
          tvvnFindexAutoSweep: true,
          tvvnProvinceCodes:
            !wideProvinceSelection && explicitTvvnProvinces.length > 0
              ? explicitTvvnProvinces
              : undefined,
          label: `[${src}] Quét vét mục lục gốc /findex (ưu tiên ngành cấp cha đông DN)`,
        });
        continue;
      }

      const findexCats = categories.filter((c) => c.startsWith(TVVN_FINDEX_PREFIX));
      if (findexCats.length > 0) {
        // Strictly 1 combo per real /categories/{id}/{slug}.html (NO Cartesian Tỉnh x Ngành!)
        const effProvs =
          !wideProvinceSelection && explicitTvvnProvinces.length > 0
            ? explicitTvvnProvinces
            : undefined;
        for (const fc of findexCats) {
          tvvnCombos.push({
            source: src,
            categorySlug: fc,
            tvvnProvinceCodes: effProvs,
            label: `[${src}] Ngành gốc ${fc.replace(TVVN_FINDEX_PREFIX, '#')}${
              effProvs ? ` (${effProvs.length} tỉnh lọc /cateprovinces/)` : ' (Toàn quốc)'
            }`,
          });
        }
        const hasPsearch = categories.includes(`${TVVN_CAT_PREFIX}psearch-email`);
        if (hasPsearch && !input.tvvnIncludePsearchEmail) {
          tvvnCombos.push({
            source: src,
            provinceSlug: undefined,
            categorySlug: `${TVVN_CAT_PREFIX}psearch-email`,
            label: `[${src}] Toàn quốc x /psearch/email.html`,
          });
        }
        continue;
      }

      // Anti-explosion: when >= 18 provinces selected nationwide without explicit /findex cats,
      // collapse 34x30=/srch/ explosion into nationwide /psearch/email.html + /categories/ auto-sweep!
      if (wideProvinceSelection && !input.keyword?.trim()) {
        if (!input.tvvnIncludePsearchEmail) {
          tvvnCombos.push({
            source: src,
            provinceSlug: undefined,
            categorySlug: `${TVVN_CAT_PREFIX}psearch-email`,
            label: `[${src}] Toàn quốc x /psearch/email.html`,
          });
        }
        tvvnCombos.push({
          source: src,
          tvvnFindexAutoSweep: true,
          tvvnProvinceCodes: undefined,
          label: `[${src}] Toàn quốc (/categories/ giàu DN nhất - tự động gộp chống nhân chéo)`,
        });
        continue;
      }

      let srcRegions = explicitTvvnProvinces;
      if (srcRegions.length === 0 && regions.length > 0) {
        srcRegions = mapSelectedProvincesAcrossSources(regions, 'TRANGVANGVIETNAM');
      }

      let srcCats = categories.filter((c) => c.startsWith(TVVN_CAT_PREFIX));
      if (srcCats.length === 0 && !input.keyword?.trim()) {
        if (regions.length >= 10 || categories.length >= 5) {
          srcCats = TVVN_DEFAULT_CATEGORIES.map((c) => `${TVVN_CAT_PREFIX}${c.code}`);
        } else {
          srcCats = [`${TVVN_CAT_PREFIX}psearch-email`];
        }
      }

      const globalCats = srcCats.filter((c) => TVVN_GLOBAL_CATEGORIES.has(c));
      const localCats = srcCats.filter((c) => !TVVN_GLOBAL_CATEGORIES.has(c));

      for (const gc of globalCats) {
        tvvnCombos.push({
          source: src,
          provinceSlug: undefined,
          categorySlug: gc,
          label: `[${src}] Toàn quốc x ${gc}`,
        });
      }

      if (localCats.length > 0 || input.keyword?.trim()) {
        const effRegions =
          srcRegions.length > 0 ? srcRegions : [`${TVVN_REGION_PREFIX}tp-ho-chi-minh`];
        const effCats = localCats.length > 0 ? localCats : [undefined];
        for (const r of effRegions) {
          for (const c of effCats) {
            tvvnCombos.push({
              source: src,
              provinceSlug: r,
              categorySlug: c,
              label: `[${src}] ${r || 'Toàn quốc'} x ${c || 'Tìm từ khóa'}`,
            });
          }
        }
      }
      continue;
    }

    if (src === 'DIACHIDOANHNGHIEP') {
      let srcRegions = regions.filter((r) => r.startsWith(DCDN_REGION_PREFIX));
      if (srcRegions.length === 0 && regions.length > 0) {
        srcRegions = mapSelectedProvincesAcrossSources(regions, 'DIACHIDOANHNGHIEP');
      }
      const srcCats = categories.filter(
        (c) => c.startsWith(DCDN_CAT_PREFIX) || c.startsWith(DCDN_SUB_PREFIX)
      );
      const optDcdn = buildDcdnOptimizedCombos({
        regionCodes: srcRegions,
        categoryCodes: srcCats,
      });
      for (const item of optDcdn) {
        dcdnCombos.push({
          source: 'DIACHIDOANHNGHIEP',
          provinceSlug: item.provinceSlug,
          categorySlug: item.categorySlug,
          label: item.label,
        });
      }
      continue;
    }

    if (src === 'CONGDONGDOANHNGHIEP') {
      const hasExplicitCddnRegions = regions.some((r) => r.startsWith(CDDN_REGION_PREFIX));
      const effectiveCddnRegions =
        hasExplicitCddnRegions || regions.length === 0
          ? regions
          : mapSelectedProvincesAcrossSources(regions, 'CONGDONGDOANHNGHIEP');

      const optCddn = buildCddnOptimizedCombos({
        regionCodes: effectiveCddnRegions,
        categoryCodes: categories,
        keyword: input.keyword,
        scanSitemap: input.cddnScanSitemap,
      });
      for (const item of optCddn) {
        cddnCombos.push({
          source: 'CONGDONGDOANHNGHIEP',
          provinceSlug: item.provinceSlug,
          categorySlug: item.categorySlug,
          label: item.label,
        });
      }
    }
  }

  // Interleave high-yield sources (ONLINEGOV + DCDN + TVVN + TV247) and VBC 3:1 Round-Robin
  const highYieldCombos: TurboComboTask[] = [
    ...ogovCombos,
    ...dcdnCombos,
    ...tvvnCombos,
    ...tv247Combos,
  ];
  const combos: TurboComboTask[] = [];
  let hyIdx = 0;
  let cddnIdx = 0;
  while (hyIdx < highYieldCombos.length || cddnIdx < cddnCombos.length) {
    for (let k = 0; k < 3 && hyIdx < highYieldCombos.length; k += 1) {
      combos.push(highYieldCombos[hyIdx]);
      hyIdx += 1;
    }
    if (cddnIdx < cddnCombos.length) {
      combos.push(cddnCombos[cddnIdx]);
      cddnIdx += 1;
    }
  }

  if (combos.length === 0) {
    throw new Error('Vui lòng chọn ít nhất 1 Khu vực hoặc Danh mục cho nguồn đang bật.');
  }

  return { selectedSources: explicitSources, combos };
}

export function computeTurboRates(params: {
  elapsedActiveMs: number;
  startedAtMs: number;
  websitesCompleted: number;
  totalEmailsFoundInRun: number;
  verifiedCompletedInRun: number;
}): { websitesPerMin: number; emailsPerMin: number; verifiedPerMin: number } {
  if (params.startedAtMs <= 0) {
    return { websitesPerMin: 0, emailsPerMin: 0, verifiedPerMin: 0 };
  }
  const elapsedMinutes = Math.max(params.elapsedActiveMs / 60000, 0.05);
  return {
    websitesPerMin:
      params.websitesCompleted > 0
        ? Number((params.websitesCompleted / elapsedMinutes).toFixed(1))
        : 0,
    emailsPerMin:
      params.totalEmailsFoundInRun > 0
        ? Number((params.totalEmailsFoundInRun / elapsedMinutes).toFixed(1))
        : 0,
    verifiedPerMin:
      params.verifiedCompletedInRun > 0
        ? Number((params.verifiedCompletedInRun / elapsedMinutes).toFixed(1))
        : 0,
  };
}

export function computeTurboEtaSeconds(params: {
  state: TurboEngineRunState;
  mode: 'FULL_PIPELINE' | 'PENDING_ONLY';
  elapsedActiveMs: number;
  totalCombinations: number;
  completedCombinations: number;
  lane2Pending: number;
  lane2Active: number;
  lane2Completed: number;
}): number | null {
  if (params.state === 'COMPLETED' || params.state === 'STOPPED') {
    return 0;
  }
  if (params.state === 'IDLE' || params.state === 'ERROR') {
    return null;
  }
  if (params.elapsedActiveMs < 4000) {
    return null;
  }
  const elapsedSec = params.elapsedActiveMs / 1000;
  let etaLane1 = 0;
  if (params.mode === 'FULL_PIPELINE' && params.totalCombinations > params.completedCombinations) {
    if (params.completedCombinations <= 0) {
      return null;
    }
    const secPerCombo = elapsedSec / params.completedCombinations;
    etaLane1 = secPerCombo * (params.totalCombinations - params.completedCombinations);
  }
  let etaLane2 = 0;
  const remainingWebs = params.lane2Pending + params.lane2Active;
  if (remainingWebs > 0 && params.lane2Completed > 0) {
    const secPerWeb = elapsedSec / params.lane2Completed;
    etaLane2 = secPerWeb * remainingWebs;
  } else if (params.mode === 'PENDING_ONLY' && remainingWebs > 0 && params.lane2Completed <= 0) {
    return null;
  }
  return Math.max(0, Math.round(Math.max(etaLane1, etaLane2)));
}

/**
 * Runs distinct directory sources concurrently in independent producer lanes
 * so a slow source (e.g. Cloudflare / Chrome 9222) never blocks the other 3 sources.
 */
export async function runParallelSourceLanes<T extends { source: DirectorySourceId }>(
  tasks: T[],
  runTask: (task: T, indexInSource: number, totalInSource: number) => Promise<void>,
  options: {
    concurrencyBySource?: Partial<Record<DirectorySourceId, number>>;
    signal?: AbortSignal;
  } = {}
): Promise<void> {
  const bySource = new Map<DirectorySourceId, T[]>();
  for (const task of tasks) {
    let bucket = bySource.get(task.source);
    if (!bucket) {
      bucket = [];
      bySource.set(task.source, bucket);
    }
    bucket.push(task);
  }

  await Promise.all(
    Array.from(bySource.entries()).map(async ([source, sourceTasks]) => {
      const workerCount = Math.max(
        1,
        Math.min(sourceTasks.length, options.concurrencyBySource?.[source] ?? 1)
      );
      let nextIdx = 0;
      const runLaneWorker = async () => {
        while (!options.signal?.aborted) {
          const i = nextIdx;
          if (i >= sourceTasks.length) break;
          nextIdx += 1;
          await runTask(sourceTasks[i], i, sourceTasks.length);
        }
      };
      await Promise.all(Array.from({ length: workerCount }, () => runLaneWorker()));
    })
  );
}

interface TurboRuntimeState {
  state: TurboEngineRunState;
  mode: 'FULL_PIPELINE' | 'PENDING_ONLY';
  activeSources: DirectorySourceId[];
  batchId: string | null;
  speedProfile: TurboSpeedProfileId;
  tv247PaceMode: Tv247PaceMode;
  tv247CooldownActive: boolean;
  tv247CooldownMessage: string | null;
  earlyExitOnEmail: boolean;
  skipVerification: boolean;
  incrementalFastSkip: boolean;
  autoGeminiAudit: boolean;
  autoGeminiAuditedCount: number;
  currentScopeLabel: string;
  totalCombinations: number;
  completedCombinations: number;
  startedAtMs: number;
  lastActivityAtMs: number;
  finishedAtMs: number | null;
  pausedAccumulatedMs: number;
  lastPauseStartedMs: number | null;
  errorMessage: string | null;
  logs: string[];

  controller: AbortController | null;
  lane1: {
    active: boolean;
    pagesScanned: number;
    companiesSaved: number;
    websitesQueued: number;
    directEmailsSaved: number;
    skippedOldCount: number;
  };
  lane1BySource: Record<string, TurboLane1SourceProgress>;
  lane2Counters: {
    hasGmailCount: number;
    workEmailOnlyCount: number;
    noEmailCount: number;
    deadCount: number;
  };

  lane2Queue: DynamicWorkerQueue<TurboDiscoveredWebsiteItem> | null;
  crawlWriter: BufferedCrawlWriter | null;
  verifierPool: DualLaneVerifierPool | null;
  runPromise: Promise<void> | null;
  heartbeatSeq: number;
  currentActionDetail: string;
  emptyCombosSkipped: number;
  currentComboPageRatio: number;
  activeComboWatchers: Map<
    string,
    {
      source: DirectorySourceId;
      label: string;
      controller: AbortController;
      lastActivityAtMs: number;
    }
  >;
}

const globalForTurbo = globalThis as unknown as {
  __tv247TurboEngine?: TurboRuntimeState;
};

export function resolveTurboExecutionFlags(
  input?: Pick<TurboStartInput, 'skipVerification' | 'autoGeminiAudit'>
): { skipVerification: boolean; autoGeminiAudit: boolean } {
  return {
    skipVerification: input?.skipVerification !== false,
    autoGeminiAudit: false,
  };
}

function createEmptyState(): TurboRuntimeState {
  return {
    state: 'IDLE',
    mode: 'FULL_PIPELINE',
    activeSources: ['TRANGVANG247'],
    batchId: null,
    speedProfile: 'TURBO',
    tv247PaceMode: 'SINGLE_MACHINE',
    tv247CooldownActive: false,
    tv247CooldownMessage: null,
    earlyExitOnEmail: true,
    skipVerification: true,
    incrementalFastSkip: true,
    autoGeminiAudit: false,
    autoGeminiAuditedCount: 0,
    currentScopeLabel: 'Sẵn sàng',
    totalCombinations: 0,
    completedCombinations: 0,
    startedAtMs: 0,
    lastActivityAtMs: 0,
    finishedAtMs: null,
    pausedAccumulatedMs: 0,
    lastPauseStartedMs: null,
    errorMessage: null,
    logs: [],
    controller: null,
    lane1: {
      active: false,
      pagesScanned: 0,
      companiesSaved: 0,
      websitesQueued: 0,
      directEmailsSaved: 0,
      skippedOldCount: 0,
    },
    lane1BySource: {},
    lane2Counters: {
      hasGmailCount: 0,
      workEmailOnlyCount: 0,
      noEmailCount: 0,
      deadCount: 0,
    },
    lane2Queue: null,
    crawlWriter: null,
    verifierPool: null,
    runPromise: null,
    heartbeatSeq: 0,
    currentActionDetail: '',
    emptyCombosSkipped: 0,
    currentComboPageRatio: 0,
    activeComboWatchers: new Map(),
  };
}

function getRuntime(): TurboRuntimeState {
  if (!globalForTurbo.__tv247TurboEngine) {
    globalForTurbo.__tv247TurboEngine = createEmptyState();
  }
  return globalForTurbo.__tv247TurboEngine;
}

function appendTurboLog(runtime: TurboRuntimeState, line: string): void {
  runtime.logs.push(line);
  if (runtime.logs.length > 220) {
    runtime.logs.splice(0, runtime.logs.length - 220);
  }
}

export function getTurboEngineStatus(): TurboEngineStatus {
  const rt = getRuntime();
  const now = Date.now();
  const endTs = rt.finishedAtMs ?? now;
  const activePauseExtra =
    rt.state === 'PAUSED' && rt.lastPauseStartedMs ? now - rt.lastPauseStartedMs : 0;
  const elapsedActiveMs =
    rt.startedAtMs > 0
      ? Math.max(0, endTs - rt.startedAtMs - rt.pausedAccumulatedMs - activePauseExtra)
      : 0;
  const elapsedSec = Math.round(elapsedActiveMs / 1000);

  const q2 = rt.lane2Queue?.getStats() ?? {
    pending: 0,
    active: 0,
    completed: 0,
    failed: 0,
  };
  const v3 = rt.verifierPool?.getStats() ?? {
    laneAPending: 0,
    laneAActive: 0,
    laneACompleted: 0,
    laneBPending: 0,
    laneBActive: 0,
    laneBCompleted: 0,
    checkedCount: 0,
    liveCount: 0,
    catchAllCount: 0,
    deadCount: 0,
    syntaxMxCount: 0,
    deferredCount: 0,
  };

  const newEmailsFromLane2 = rt.crawlWriter?.totalNewGmailsSaved ?? 0;
  const totalEmailsCollected = rt.lane1.directEmailsSaved + newEmailsFromLane2;

  const { websitesPerMin, emailsPerMin, verifiedPerMin } = computeTurboRates({
    elapsedActiveMs,
    startedAtMs: rt.startedAtMs,
    websitesCompleted: q2.completed,
    totalEmailsFoundInRun: totalEmailsCollected,
    verifiedCompletedInRun: v3.checkedCount,
  });

  const etaSeconds = computeTurboEtaSeconds({
    state: rt.state,
    mode: rt.mode,
    elapsedActiveMs,
    totalCombinations: rt.totalCombinations,
    completedCombinations: rt.completedCombinations,
    lane2Pending: q2.pending,
    lane2Active: q2.active,
    lane2Completed: q2.completed,
  });

  const liveness = diagnosticLogger.getLivenessSnapshot();
  const lastSignalMs = Math.max(
    rt.lastActivityAtMs || 0,
    liveness.lastNetworkActivityAtMs || 0,
    rt.startedAtMs || 0
  );
  const lastActivityAgoMs =
    rt.state === 'RUNNING' && lastSignalMs > 0 ? Math.max(0, now - lastSignalMs) : 0;
  let livenessState: TurboEngineStatus['livenessState'] = 'IDLE';
  if (rt.state === 'RUNNING') {
    if (lastActivityAgoMs < 5000) livenessState = 'ACTIVE_RECEIVING';
    else if (lastActivityAgoMs <= 22_000) livenessState = 'WAITING_REMOTE_SERVER';
    else livenessState = 'STALLED_WARNING';
  }

  let progressPctExact = 0;
  if (rt.state === 'COMPLETED') {
    progressPctExact = 100;
  } else if (rt.state !== 'IDLE') {
    const totalCombos = Math.max(1, rt.totalCombinations);
    const totalWebs = Math.max(1, q2.completed + q2.pending + q2.active);
    if (rt.mode === 'PENDING_ONLY') {
      progressPctExact = Math.round(((q2.completed / totalWebs) * 100) * 10) / 10;
    } else {
      const fractionalCombo =
        (rt.completedCombinations + (rt.lane1.active ? rt.currentComboPageRatio : 0)) /
        totalCombos;
      const lane1Part = Math.min(1, fractionalCombo) * 65;
      const lane2Part = q2.completed > 0 ? Math.min(1, q2.completed / totalWebs) * 35 : 0;
      progressPctExact = Math.round(Math.min(99.9, Math.max(0.1, lane1Part + lane2Part)) * 10) / 10;
    }
  }

  return {
    state: rt.state,
    mode: rt.mode,
    activeSources: rt.activeSources,
    batchId: rt.batchId,
    speedProfile: rt.speedProfile,
    tv247PaceMode: rt.tv247PaceMode,
    tv247CooldownActive: rt.tv247CooldownActive,
    tv247CooldownMessage: rt.tv247CooldownMessage,
    earlyExitOnEmail: rt.earlyExitOnEmail,
    skipVerification: rt.skipVerification,
    incrementalFastSkip: rt.incrementalFastSkip,
    autoGeminiAudit: rt.autoGeminiAudit,
    autoGeminiAuditedCount: rt.autoGeminiAuditedCount,
    currentScopeLabel: rt.currentScopeLabel,
    totalCombinations: rt.totalCombinations,
    completedCombinations: rt.completedCombinations,
    elapsedSec,
    etaSeconds,
    websitesPerMin,
    emailsPerMin,
    verifiedPerMin,
    heartbeatSeq: rt.heartbeatSeq,
    serverTimeIso: new Date(now).toISOString(),
    lastActivityAgoMs,
    livenessState,
    progressPctExact,
    currentActionDetail: rt.currentActionDetail,
    httpRequestsTotal: liveness.totalHttpRequestsCompleted,
    emptyCombosSkipped: rt.emptyCombosSkipped,
    inFlightCount: liveness.inFlightCount,
    inFlightSample: liveness.inFlightSample,
    lane1: {
      active: rt.lane1.active,
      pagesScanned: rt.lane1.pagesScanned,
      companiesSaved: rt.lane1.companiesSaved,
      websitesQueued: rt.lane1.websitesQueued,
      directEmailsSaved: rt.lane1.directEmailsSaved,
      skippedOldCount: rt.lane1.skippedOldCount,
    },
    lane1BySource: Object.values(rt.lane1BySource),
    lane2: {
      pending: q2.pending,
      active: q2.active,
      completed: q2.completed,
      failed: q2.failed,
      hasGmailCount: rt.lane2Counters.hasGmailCount,
      workEmailOnlyCount: rt.lane2Counters.workEmailOnlyCount,
      noEmailCount: rt.lane2Counters.noEmailCount,
      deadCount: rt.lane2Counters.deadCount,
      newEmailsSaved: newEmailsFromLane2,
      agencyFiltered: rt.crawlWriter?.totalAgencyFiltered ?? 0,
    },
    lane3: {
      enabled: !rt.skipVerification,
      corpPending: v3.laneAPending,
      corpActive: v3.laneAActive,
      corpCompleted: v3.laneACompleted,
      gmailPending: v3.laneBPending,
      gmailActive: v3.laneBActive,
      gmailCompleted: v3.laneBCompleted,
      checkedCount: v3.checkedCount,
      liveCount: v3.liveCount,
      catchAllCount: v3.catchAllCount,
      deadCount: v3.deadCount,
      syntaxMxCount: v3.syntaxMxCount,
      deferredCount: v3.deferredCount,
    },
    errorMessage: rt.errorMessage,
    logs: rt.logs.slice(-80),
  };
}

export function pauseTurboPipeline(): TurboEngineStatus {
  const rt = getRuntime();
  if (rt.state === 'RUNNING') {
    rt.state = 'PAUSED';
    rt.lastPauseStartedMs = Date.now();
    appendTurboLog(rt, formatTimeLog('[TURBO] Đã tạm dừng các làn xử lý.'));
  }
  return getTurboEngineStatus();
}

export function resumeTurboPipeline(): TurboEngineStatus {
  const rt = getRuntime();
  if (rt.state === 'PAUSED') {
    if (rt.lastPauseStartedMs) {
      rt.pausedAccumulatedMs += Date.now() - rt.lastPauseStartedMs;
      rt.lastPauseStartedMs = null;
    }
    rt.state = 'RUNNING';
    appendTurboLog(rt, formatTimeLog('[TURBO] Tiếp tục chạy Turbo Streaming.'));
  }
  return getTurboEngineStatus();
}

export function skipCurrentSlowCombos(): {
  skippedCount: number;
  labels: string[];
  status: TurboEngineStatus;
} {
  const rt = getRuntime();
  if (rt.state !== 'RUNNING' || !(rt.activeComboWatchers instanceof Map) || rt.activeComboWatchers.size === 0) {
    return {
      skippedCount: 0,
      labels: [],
      status: getTurboEngineStatus(),
    };
  }
  const now = Date.now();
  const watchers = Array.from(rt.activeComboWatchers.values());
  let targets = watchers.filter((w) => now - w.lastActivityAtMs >= 5000);
  if (targets.length === 0) {
    watchers.sort((a, b) => a.lastActivityAtMs - b.lastActivityAtMs);
    targets = [watchers[0]];
  }
  const labels: string[] = [];
  for (const w of targets) {
    labels.push(w.label);
    w.controller.abort();
  }
  const msg = `Bỏ qua thủ công ${labels.length} chặng đang chậm: ${labels.join(' | ')}`;
  rt.currentActionDetail = msg;
  appendTurboLog(rt, formatTimeLog(`[SKIP] ${msg}`));
  diagnosticLogger.log({
    level: 'WARN',
    lane: 'LANE1_DIR',
    source: 'TURBO_ENGINE',
    code: 'SKIP_SLOW_COMBO',
    message: msg,
  });
  return {
    skippedCount: labels.length,
    labels,
    status: getTurboEngineStatus(),
  };
}

export async function stopTurboPipeline(): Promise<TurboEngineStatus> {
  const rt = getRuntime();
  requestGlobalStop();

  if (rt.state === 'RUNNING' || rt.state === 'PAUSED') {
    rt.state = 'STOPPING';
    if (rt.lastPauseStartedMs) {
      rt.pausedAccumulatedMs += Date.now() - rt.lastPauseStartedMs;
      rt.lastPauseStartedMs = null;
    }
    appendTurboLog(
      rt,
      formatTimeLog('[TURBO] Đang dừng an toàn và ghi hết dữ liệu trong bộ đệm SQLite...')
    );
    rt.controller?.abort();
  }

  if (rt.runPromise) {
    await Promise.race([rt.runPromise, sleep(4500)]);
  }

  return getTurboEngineStatus();
}

export async function startTurboPipeline(input: TurboStartInput): Promise<{
  started: boolean;
  alreadyRunning?: boolean;
  status: TurboEngineStatus;
}> {
  const rt = getRuntime();
  if (rt.state === 'RUNNING' || rt.state === 'PAUSED' || rt.state === 'STOPPING') {
    return {
      started: false,
      alreadyRunning: true,
      status: getTurboEngineStatus(),
    };
  }

  await ensureSqliteWalMode();
  resetGlobalStop();
  clearDnsAliveCache();

  const tvvnBridgeAlreadyOpen = await isTvvnBridgeOpen().catch(() => false);
  if (
    shouldCloseChrome9222OnStart({
      useChrome9222: input.useChrome9222 === true,
      observerKeepOpen: isChromeObserverKeepOpen(),
      sources: input.sources,
      allowTvvnCfBridge: input.allowTvvnCfBridge !== false,
      tvvnBridgeAlreadyOpen,
    })
  ) {
    await closeTempChrome9222IfRunning().catch(() => {});
  }

  const profileId: TurboSpeedProfileId =
    input.speedProfile && input.speedProfile in TURBO_SPEED_PROFILES
      ? input.speedProfile
      : 'TURBO';
  const profile = TURBO_SPEED_PROFILES[profileId];
  const tv247PaceMode: Tv247PaceMode =
    input.tv247PaceMode === 'MULTI_MACHINE_SAFE' ? 'MULTI_MACHINE_SAFE' : 'SINGLE_MACHINE';
  tv247OriginGate.setMode(tv247PaceMode);
  tvvnOriginGate.setMode(tv247PaceMode);
  cddnAuthOriginGate.setMode(tv247PaceMode);
  dcdnOriginGate.setMode(tv247PaceMode);
  const mode = input.mode === 'PENDING_ONLY' ? 'PENDING_ONLY' : 'FULL_PIPELINE';
  const earlyExitOnEmail = input.earlyExitOnEmail !== false;
  const contactFirstCrawl = input.contactFirstCrawl !== false;
  const { skipVerification, autoGeminiAudit } = resolveTurboExecutionFlags(input);
  const incrementalFastSkip = input.incrementalFastSkip !== false;
  const useChrome9222 = input.useChrome9222 === true;
  const maxPages = Math.max(1, Math.min(200, input.maxPages ?? 5));

  const directUrls = (input.directUrls || []).map((u) => u.trim()).filter(Boolean);
  const regions = input.regionCodes || [];
  const categories = input.categoryCodes || [];
  const { selectedSources, combos } = buildIsolatedTurboCombos(input);

  const batchSourceDirectory =
    selectedSources.length > 1 ? 'MULTI_SOURCE' : selectedSources[0] || 'TRANGVANG247';

  let batchId: string | null = null;
  if (mode === 'FULL_PIPELINE') {
    const batch = await prisma.scrapeBatch.create({
      data: {
        sourceDirectory: batchSourceDirectory,
        regionLabel: input.regionLabel || (regions.length > 0 ? regions.join(', ') : 'Tùy chỉnh'),
        categoryLabel:
          input.categoryLabel || (categories.length > 0 ? categories.join(', ') : 'Tất cả'),
        sourceEntryUrl: directUrls[0] || null,
        status: 'RUNNING',
      },
    });
    batchId = batch.id;
  }

  const controller = new AbortController();

  const lane1BySourceInit: Record<string, TurboLane1SourceProgress> = {};
  if (mode === 'FULL_PIPELINE') {
    for (const c of combos) {
      if (!lane1BySourceInit[c.source]) {
        lane1BySourceInit[c.source] = {
          source: c.source,
          state: 'QUEUED',
          totalCombos: 0,
          completedCombos: 0,
          pagesScanned: 0,
          companiesSaved: 0,
          skippedOldCount: 0,
          currentLabel: 'Đang chờ',
        };
      }
      lane1BySourceInit[c.source].totalCombos += 1;
    }
  }

  Object.assign(rt, {
    state: 'RUNNING' as TurboEngineRunState,
    mode,
    activeSources: selectedSources,
    batchId,
    speedProfile: profile.id,
    tv247PaceMode,
    tv247CooldownActive: false,
    tv247CooldownMessage: null,
    earlyExitOnEmail,
    skipVerification,
    incrementalFastSkip,
    autoGeminiAudit,
    autoGeminiAuditedCount: 0,
    currentScopeLabel:
      mode === 'PENDING_ONLY'
        ? 'Cào Website đang chờ (PENDING)'
        : `${Object.keys(lane1BySourceInit).length} luồng nguồn Làn 1 song song`,
    totalCombinations: mode === 'PENDING_ONLY' ? 1 : combos.length,
    completedCombinations: 0,
    startedAtMs: Date.now(),
    lastActivityAtMs: Date.now(),
    finishedAtMs: null,
    pausedAccumulatedMs: 0,
    lastPauseStartedMs: null,
    errorMessage: null,
    logs: [],
    controller,
    heartbeatSeq: 0,
    currentActionDetail: 'Đang khởi tạo các làn quét...',
    emptyCombosSkipped: 0,
    currentComboPageRatio: 0,
    activeComboWatchers: new Map(),
    lane1: {
      active: mode === 'FULL_PIPELINE',
      pagesScanned: 0,
      companiesSaved: 0,
      websitesQueued: 0,
      directEmailsSaved: 0,
      skippedOldCount: 0,
    },
    lane1BySource: lane1BySourceInit,
    lane2Counters: {
      hasGmailCount: 0,
      workEmailOnlyCount: 0,
      noEmailCount: 0,
      deadCount: 0,
    },
  });

  const isPausedFn = () => rt.state === 'PAUSED';

  const verifierPool = skipVerification
    ? null
    : new DualLaneVerifierPool({
        corpConcurrency: profile.corpVerifyConcurrency,
        gmailConcurrency: profile.gmailVerifyConcurrency,
        signal: controller.signal,
        isPaused: isPausedFn,
        onOutcome: () => {
          rt.lastActivityAtMs = Date.now();
        },
      });

  const crawlWriter = new BufferedCrawlWriter({
    flushThreshold: 25,
    flushIntervalMs: 1500,
    onEmailsCommitted: (emails) => {
      if (!verifierPool || controller.signal.aborted) return;
      verifierPool.pushMany(
        emails.map((em) => ({
          id: em.id,
          email: em.email,
          emailType: em.emailType,
          emailDomain: em.emailDomain,
        }))
      );
    },
  });

  await crawlWriter.init();

  const lane2Queue = new DynamicWorkerQueue<TurboDiscoveredWebsiteItem>(
    async (site) => {
      if (controller.signal.aborted) return;

      // Keep all 48 Lane-2 workers strictly on fast HTTP (decoupled from Chrome navLock)
      const result = await crawlSiteWithEarlyExit(site.websiteUrl, {
        earlyExitOnEmail,
        contactFirstCrawl,
        useChrome9222: false,
        signal: controller.signal,
      });
      rt.lastActivityAtMs = Date.now();

      if (controller.signal.aborted && !result.ok && result.errorNote === 'ABORTED') {
        return;
      }

      if (!result.ok) {
        rt.lane2Counters.deadCount += 1;
        crawlWriter.enqueueResult(
          {
            id: site.id,
            batchId: site.batchId,
            webCrawlStatus: 'WEB_DEAD',
            httpStatus: result.httpStatus || 0,
            subpagesScanned: 0,
            errorNote: result.errorNote || 'Không kết nối được website',
            crawledAt: new Date(),
          },
          []
        );
        return;
      }

      const validAllEmails = crawlWriter.filterAgencyAndDedupeEmails(
        result.allEmails,
        site.cleanDomain,
        site.companyName
      );
      const validGmails = validAllEmails.filter((e) => e.emailType === 'GMAIL');
      const validCorpOrOther = validAllEmails.filter((e) => e.emailType !== 'GMAIL');
      const workNote =
        result.workEmails.length > 0 ? result.workEmails.slice(0, 8).join(', ') : null;

      let finalStatus: string;
      if (validGmails.length > 0) {
        finalStatus = 'DONE_HAS_GMAIL';
        rt.lane2Counters.hasGmailCount += 1;
        appendTurboLog(
          rt,
          formatTimeLog(
            `[+GMAIL] ${site.companyName} (${site.cleanDomain}, ${result.subpagesScanned} trang con): ${validAllEmails.map((e) => e.email).join(', ')}`
          )
        );
        diagnosticLogger.log({
          level: 'SUCCESS',
          lane: 'LANE2_WEB',
          source: 'WEBSITE_CRAWLER',
          code: 'NEW_EMAIL_FOUND',
          message: `Thu được +${validAllEmails.length} email từ ${site.cleanDomain} (${site.companyName}).`,
          url: site.websiteUrl,
        });
      } else if (validCorpOrOther.length > 0 || result.workEmails.length > 0) {
        finalStatus = 'DONE_WORK_EMAIL_ONLY';
        rt.lane2Counters.workEmailOnlyCount += 1;
        appendTurboLog(
          rt,
          formatTimeLog(
            `[+EMAIL CTY] ${site.companyName} (${site.cleanDomain}): ${workNote || validCorpOrOther.map((e) => e.email).join(', ')}`
          )
        );
        if (validCorpOrOther.length > 0) {
          diagnosticLogger.log({
            level: 'SUCCESS',
            lane: 'LANE2_WEB',
            source: 'WEBSITE_CRAWLER',
            code: 'NEW_EMAIL_FOUND',
            message: `Thu được +${validCorpOrOther.length} email công ty từ ${site.cleanDomain} (${site.companyName}).`,
            url: site.websiteUrl,
          });
        }
      } else {
        finalStatus = 'DONE_NO_EMAIL';
        rt.lane2Counters.noEmailCount += 1;
      }

      if (useChrome9222 && validAllEmails.length > 0) {
        const snap = getTurboEngineStatus();
        mirrorObserverUrlNonBlocking({
          url: site.websiteUrl,
          hudTitle: `Làn 2 Web: ${site.companyName.slice(0, 42)}`,
          statsLine: `Web/phút: ${snap.websitesPerMin} | Email/phút: ${snap.emailsPerMin} | Email mới: ${snap.lane1.directEmailsSaved + snap.lane2.newEmailsSaved}`,
          recentEmails: validAllEmails.map((e) => e.email).slice(0, 4),
        });
      }

      crawlWriter.enqueueResult(
        {
          id: site.id,
          batchId: site.batchId,
          webCrawlStatus: finalStatus,
          httpStatus: result.httpStatus,
          subpagesScanned: result.subpagesScanned,
          workEmailsNote: workNote ?? site.workEmailsNote,
          crawledAt: new Date(),
        },
        validAllEmails.map((em) => ({
          canonicalGmail: em.canonicalKey,
          email: em.email,
          emailType: em.emailType,
          emailDomain: em.emailDomain,
          businessId: site.id,
          batchId: site.batchId,
          companyName: site.companyName,
          regionName: site.regionName,
          categoryName: site.categoryName,
          phone: site.phone,
          address: site.address,
          websiteUrl: site.websiteUrl,
          foundOnUrl: em.foundOnUrl,
        }))
      );
    },
    {
      concurrency: profile.websiteConcurrency,
      signal: controller.signal,
      isPaused: isPausedFn,
    }
  );

  rt.lane2Queue = lane2Queue;
  rt.crawlWriter = crawlWriter;
  rt.verifierPool = verifierPool;

  const enqueuedSiteIds = new Set<string>();
  const pushUniqueSitesToLane2 = (sites: TurboDiscoveredWebsiteItem[]) => {
    const fresh: TurboDiscoveredWebsiteItem[] = [];
    for (const s of sites) {
      if (enqueuedSiteIds.has(s.id)) continue;
      enqueuedSiteIds.add(s.id);
      fresh.push(s);
    }
    if (fresh.length > 0) {
      rt.lane1.websitesQueued += fresh.length;
      lane2Queue.pushMany(fresh);
    }
  };

  let pendingBackfillDone = false;
  const backfillPendingSitesIntoLane2 = async () => {
    if (pendingBackfillDone || controller.signal.aborted) return;
    pendingBackfillDone = true;
    try {
      const existingPending = await prisma.businessSite.findMany({
        where: {
          webCrawlStatus: 'PENDING',
          websiteUrl: { not: null },
        },
        orderBy: { createdAt: 'asc' },
        take: 2000,
      });
      const items: TurboDiscoveredWebsiteItem[] = existingPending
        .filter((s): s is typeof s & { websiteUrl: string } => Boolean(s.websiteUrl))
        .map((s) => ({
          id: s.id,
          batchId: s.batchId,
          companyName: s.companyName,
          regionName: s.regionName,
          categoryName: s.categoryName,
          phone: s.phone,
          address: s.address,
          websiteUrl: s.websiteUrl,
          cleanDomain: s.cleanDomain,
          workEmailsNote: s.workEmailsNote,
        }));
      const before = enqueuedSiteIds.size;
      pushUniqueSitesToLane2(items);
      const added = enqueuedSiteIds.size - before;
      if (added > 0) {
        appendTurboLog(
          rt,
          formatTimeLog(
            `[LÀN 2 ĐỘC LẬP] Nạp bổ sung ${added} Website PENDING sẵn có vào ${profile.websiteConcurrency} luồng cào trong lúc chờ TrangVang247.`
          )
        );
      }
    } catch {
      // Ignore backfill probe errors
    }
  };

  appendTurboLog(
    rt,
    formatTimeLog(
      `[TURBO BẮT ĐẦU] ${profile.label} | Nguồn: ${selectedSources.join(' + ')} | Nhịp=${tv247PaceMode} | EarlyExit=${earlyExitOnEmail ? 'BẬT' : 'TẮT'} | Xác thực=${skipVerification ? 'TẮT (Thu thập 2 làn thuần túy)' : 'SONG SONG 2 LÀN'}`
    )
  );
  diagnosticLogger.log({
    level: 'INFO',
    lane: 'SYSTEM',
    source: 'TURBO_ENGINE',
    code: 'TURBO_START',
    message: `Bắt đầu Turbo (${profile.label}) | Nguồn: ${selectedSources.join(' + ')} | Tổ hợp: ${combos.length}`,
  });
  onlineGovOriginGate.setMode(tv247PaceMode);

  const pushDirectEmailsToLane3 = (directEmails: TurboDiscoveredDirectEmail[]) => {
    rt.lane1.directEmailsSaved += directEmails.length;
    if (verifierPool && !controller.signal.aborted) {
      verifierPool.pushMany(
        directEmails.map((em) => ({
          id: em.id,
          email: em.email,
          emailType: em.emailType,
          emailDomain: em.emailDomain,
        }))
      );
    }
  };

  rt.runPromise = (async () => {
    const activeComboWatchers = rt.activeComboWatchers;
    activeComboWatchers.clear();
    let lane3SweepTimer: NodeJS.Timeout | null = null;
    let autoGeminiTimer: NodeJS.Timeout | null = null;
    let heartbeatTimer: NodeJS.Timeout | null = null;
    let progressPulseTimer: NodeJS.Timeout | null = null;
    let sweepBusy = false;
    let autoGeminiBusy = false;

    const runLane3UnverifiedSweep = async () => {
      if (!verifierPool || sweepBusy || controller.signal.aborted || rt.state !== 'RUNNING') {
        return;
      }
      sweepBusy = true;
      try {
        const unverifiedRows = await prisma.businessGmail.findMany({
          where: { verifyStatus: 'UNVERIFIED' },
          orderBy: { createdAt: 'desc' },
          take: 80,
          select: {
            id: true,
            email: true,
            emailType: true,
            emailDomain: true,
          },
        });
        const freshTargets = unverifiedRows
          .filter((r) => !verifierPool.isEnqueued(r.id))
          .slice(0, 30);
        if (freshTargets.length > 0) {
          verifierPool.pushMany(
            freshTargets.map((r) => ({
              id: r.id,
              email: r.email,
              emailType:
                r.emailType === 'CORPORATE' || r.emailType === 'OTHER_PROVIDER'
                  ? r.emailType
                  : 'GMAIL',
              emailDomain: r.emailDomain,
            }))
          );
        }
      } catch {
        // Ignore sweep read hiccups
      } finally {
        sweepBusy = false;
      }
    };

    if (verifierPool) {
      void runLane3UnverifiedSweep();
      lane3SweepTimer = setInterval(() => {
        void runLane3UnverifiedSweep();
      }, 4000);
    }

    if (autoGeminiAudit) {
      const poolInfo = await loadGeminiKeyPool().catch(() => null);
      if (poolInfo && poolInfo.keys.length > 0 && getGlobalGeminiKeyPoolManager().getReadyCount() > 0) {
        appendTurboLog(
          rt,
          formatTimeLog(
            `[BỂ KHÓA GEMINI] Đã bật hậu kiểm tự động email nghi vấn nền (${poolInfo.keys.length} khóa).`
          )
        );
        autoGeminiTimer = setInterval(() => {
          if (autoGeminiBusy || controller.signal.aborted || rt.state !== 'RUNNING') return;
          const vStats = verifierPool?.getStats();
          if (vStats && vStats.laneAPending + vStats.laneBPending >= 40) return;
          if (getGlobalGeminiKeyPoolManager().getReadyCount() === 0) return;
          autoGeminiBusy = true;
          void verifyAuditBatchWithGoogle({
            limit: 15,
            enableWebSearch: false,
            fallbackNoSearch: true,
          })
            .then((res) => {
              if (res.processedCount > 0) {
                rt.autoGeminiAuditedCount += res.processedCount;
                diagnosticLogger.log({
                  level: 'INFO',
                  lane: 'LANE3_SMTP',
                  source: 'GEMINI_POOL',
                  code: 'AUTO_GEMINI_AUDIT',
                  message: `Hậu kiểm nền Gemini: +${res.processedCount} email (Khớp ${res.verifiedOkCount}, Rác ${res.confirmedJunkCount}, Còn chờ ${res.remainingNeedsCheck}).`,
                });
              }
            })
            .catch(() => {
              // Non-fatal background audit failure; never slows Lane 1 / Lane 2
            })
            .finally(() => {
              autoGeminiBusy = false;
            });
        }, 12000);
      }
    }

    heartbeatTimer = setInterval(() => {
      if (rt.state !== 'RUNNING' || !rt.lane1.active) return;
      const nowMs = Date.now();
      for (const [, watcher] of activeComboWatchers) {
        const thresholdMs =
          watcher.source === 'DIACHIDOANHNGHIEP'
            ? 90_000
            : watcher.source === 'TRANGVANGVIETNAM'
              ? 65_000
              : 45_000;
        if (nowMs - watcher.lastActivityAtMs > thresholdMs) {
          appendTurboLog(
            rt,
            formatTimeLog(
              `[WATCHDOG] Luồng ${watcher.source} đứng yên quá ${Math.round(thresholdMs / 1000)}s (${watcher.label}) -> Tự bỏ qua chặng kẹt, các nguồn còn lại vẫn chạy.`
            )
          );
          watcher.lastActivityAtMs = nowMs;
          watcher.controller.abort();
        }
      }
    }, 10000);

    progressPulseTimer = setInterval(() => {
      if (rt.state !== 'RUNNING' || controller.signal.aborted) return;
      rt.heartbeatSeq += 1;
      const snap = getTurboEngineStatus();
      const liveness = diagnosticLogger.getLivenessSnapshot();
      const totalEmails = snap.lane1.directEmailsSaved + snap.lane2.newEmailsSaved;
      const pctExact = (snap.progressPctExact ?? 0).toFixed(1);
      diagnosticLogger.log({
        level: 'INFO',
        lane: 'SYSTEM',
        source: 'HEARTBEAT',
        code: 'HEARTBEAT_PROGRESS',
        message: `Đang chạy: chặng ${rt.completedCombinations}/${rt.totalCombinations} (${pctExact}%) | Đang mở ${liveness.inFlightCount} kết nối | Tổng ${liveness.totalHttpRequestsCompleted} HTTP req | Làn 2 xong ${snap.lane2.completed} web (+${totalEmails} email mới).`,
      });
    }, 5000);

    try {
      if (mode === 'FULL_PIPELINE' && batchId) {
        const knownIndex = await loadKnownEntityMemoryIndex();
        appendTurboLog(
          rt,
          formatTimeLog(
            `[RAM INDEX] Đã nạp ${knownIndex.stats.sitesCount.toLocaleString('vi-VN')} DN (${knownIndex.stats.listingIdsCount.toLocaleString('vi-VN')} TVVN ID) & ${knownIndex.stats.emailsCount.toLocaleString('vi-VN')} Email lên RAM để bỏ qua trùng lặp 0ms | Fast-Skip=${incrementalFastSkip ? 'BẬT' : 'TẮT'}.`
          )
        );
        appendTurboLog(
          rt,
          formatTimeLog(
            `[LÀN 1 SONG SONG] Khởi chạy đồng thời ${Object.keys(rt.lane1BySource).length} nguồn độc lập (${combos.length} chặng tổng).`
          )
        );

        let tv247StoppedEarly = false;
        let watcherSeq = 0;

        await runParallelSourceLanes(
          combos,
          async (combo, indexInSource, totalInSource) => {
            if (controller.signal.aborted) return;
            const srcProg = rt.lane1BySource[combo.source];
            if (srcProg) {
              srcProg.state = 'RUNNING';
              srcProg.currentLabel = `${combo.label} (${indexInSource + 1}/${totalInSource})`;
            }
            if (combo.source === 'TRANGVANG247' && tv247StoppedEarly) {
              rt.completedCombinations += 1;
              if (srcProg) srcProg.completedCombos += 1;
              return;
            }

            watcherSeq += 1;
            const watcherKey = `${combo.source}#${watcherSeq}`;
            const comboController = new AbortController();
            const watcher = {
              source: combo.source,
              label: combo.label,
              controller: comboController,
              lastActivityAtMs: Date.now(),
            };
            activeComboWatchers.set(watcherKey, watcher);
            const onMasterAbort = () => comboController.abort();
            controller.signal.addEventListener('abort', onMasterAbort, { once: true });

            const touchActivity = () => {
              const now = Date.now();
              rt.lastActivityAtMs = now;
              watcher.lastActivityAtMs = now;
            };

            rt.currentScopeLabel = `${Object.values(rt.lane1BySource)
              .filter((p) => p.state === 'RUNNING')
              .map((p) => `${p.source} (${p.completedCombos}/${p.totalCombos})`)
              .join(' | ')}`;
            rt.currentActionDetail = `[${combo.source}] Đang mở chặng ${indexInSource + 1}/${totalInSource}: ${combo.label}`;
            appendTurboLog(
              rt,
              formatTimeLog(
                `[LÀN 1 - ${combo.source}] Bắt đầu chặng ${indexInSource + 1}/${totalInSource}: ${combo.label}`
              )
            );

            let comboPagesScanned = 0;
            let comboCompaniesSaved = 0;
            let comboSkippedOld = 0;

            try {
              const handlePageDone = (
                labelWithPage: string,
                pageCompaniesSaved?: number,
                pageSkippedOld?: number,
                pageNum?: number,
                totalPagesNum?: number
              ) => {
                touchActivity();
                const savedDelta = pageCompaniesSaved ?? 0;
                const skippedDelta = pageSkippedOld ?? 0;
                comboPagesScanned += 1;
                comboCompaniesSaved += savedDelta;
                comboSkippedOld += skippedDelta;
                rt.lane1.pagesScanned += 1;
                rt.lane1.companiesSaved += savedDelta;
                rt.lane1.skippedOldCount += skippedDelta;
                if (typeof pageNum === 'number' && typeof totalPagesNum === 'number' && totalPagesNum > 0) {
                  rt.currentComboPageRatio = Math.min(0.95, Math.max(0, pageNum / totalPagesNum));
                }
                rt.currentActionDetail = `${labelWithPage}: +${savedDelta} DN mới, bỏ qua ${skippedDelta} trùng`;
                if (srcProg) {
                  srcProg.pagesScanned += 1;
                  srcProg.companiesSaved += savedDelta;
                  srcProg.skippedOldCount += skippedDelta;
                  srcProg.currentLabel = labelWithPage;
                }
              };

              if (combo.source === 'ONLINEGOV') {
                if (
                  combo.onlineGovMode === 'INDEX_TIMKIEM_ALL' ||
                  combo.onlineGovMode === 'INDEX_TIMKIEM_SEARCH'
                ) {
                  const resIdx = await streamHarvestOnlineGovIndexTimKiemForTurbo({
                    batchId,
                    keySearch: combo.onlineGovKeySearch || '',
                    btnRadioSearch: combo.onlineGovRadioSearch || 'opt-domain-web-name-app',
                    startPage: combo.onlineGovStartPage || 1,
                    endPage: combo.onlineGovEndPage || maxPages,
                    incrementalFastSkip,
                    knownIndex,
                    tv247PaceMode,
                    signal: comboController.signal,
                    isPaused: isPausedFn,
                    onLog: (line) => {
                      touchActivity();
                      appendTurboLog(rt, line);
                    },
                    onPageDone: ({ page, totalPages, pageCompaniesSaved, pageSkippedOld }) => {
                      handlePageDone(`${combo.label} (${page}/${totalPages})`, pageCompaniesSaved, pageSkippedOld, page, totalPages);
                    },
                    onSitesDiscovered: (sites) => pushUniqueSitesToLane2(sites),
                    onDirectEmailsSaved: pushDirectEmailsToLane3,
                  });
                  appendTurboLog(
                    rt,
                    formatTimeLog(
                      `[LÀN 1 XONG] ${combo.label}: ${resIdx.pagesScanned} trang, +${resIdx.companiesSaved} Web mới đẩy Làn 2, bỏ qua cũ ${resIdx.skippedOldCount}, bỏ qua ${resIdx.skippedPlatformCount} nền tảng chung.`
                    )
                  );
                } else {
                  const resOgov = await streamHarvestOnlineGovForTurbo({
                    batchId,
                    provinceSlug: combo.provinceSlug,
                    categorySlug: combo.categorySlug,
                    directUrl: combo.directUrl,
                    maxPages,
                    incrementalFastSkip,
                    knownIndex,
                    tv247PaceMode,
                    signal: comboController.signal,
                    isPaused: isPausedFn,
                    onLog: (line) => {
                      touchActivity();
                      appendTurboLog(rt, line);
                    },
                    onPageDone: ({ page, totalPages, pageCompaniesSaved, pageSkippedOld }) => {
                      handlePageDone(
                        `${combo.label} (Trang ${page}/${totalPages})`,
                        pageCompaniesSaved,
                        pageSkippedOld,
                        page,
                        totalPages
                      );
                    },
                    onSitesDiscovered: (sites) => pushUniqueSitesToLane2(sites),
                    onDirectEmailsSaved: pushDirectEmailsToLane3,
                  });
                  appendTurboLog(
                    rt,
                    formatTimeLog(
                      `[LÀN 1 XONG] ${combo.label}: ${resOgov.pagesScanned} trang, +${resOgov.companiesSaved} DN mới, bỏ qua cũ ${resOgov.skippedOldCount}, +${resOgov.websitesQueued} Web sang Làn 2.`
                    )
                  );
                }
              } else if (combo.source === 'TRANGVANGVIETNAM') {
                const resTvvn = await streamHarvestTrangVangVietNamForTurbo({
                  batchId,
                  provinceSlug: combo.provinceSlug,
                  categorySlug: combo.categorySlug,
                  tvvnProvinceCodes: combo.tvvnProvinceCodes,
                  tvvnFindexAutoSweep: combo.tvvnFindexAutoSweep,
                  keyword: input.keyword?.trim() || undefined,
                  directUrl: combo.directUrl,
                  maxPages,
                  deepFetchListingDetail: input.deepFetchTvvnDetail !== false,
                  incrementalFastSkip,
                  knownIndex,
                  tv247PaceMode,
                  useChrome9222: Boolean(input.useChrome9222),
                  allowTvvnCfBridge: input.allowTvvnCfBridge !== false,
                  signal: comboController.signal,
                  isPaused: isPausedFn,
                  onLog: (line) => {
                    touchActivity();
                    appendTurboLog(rt, line);
                  },
                  onPageDone: ({ page, totalPages, pageCompaniesSaved, pageSkippedOld }) => {
                    handlePageDone(
                      `${combo.label} (Trang ${page}/${totalPages})`,
                      pageCompaniesSaved,
                      pageSkippedOld
                    );
                  },
                  onSitesDiscovered: (sites) => pushUniqueSitesToLane2(sites),
                  onDirectEmailsSaved: pushDirectEmailsToLane3,
                });
                appendTurboLog(
                  rt,
                  formatTimeLog(
                    `[LÀN 1 XONG] ${combo.label}: ${resTvvn.pagesScanned} trang, +${resTvvn.companiesSaved} DN mới, bỏ qua cũ ${resTvvn.skippedOldCount}, +${resTvvn.websitesQueued} Web sang Làn 2, +${resTvvn.directGmailsSaved} Email trực tiếp.`
                  )
                );
              } else if (combo.source === 'DIACHIDOANHNGHIEP') {
                const resDcdn = await streamHarvestDcdnForTurbo({
                  batchId,
                  provinceSlug: combo.provinceSlug,
                  categorySlug: combo.categorySlug,
                  directUrl: combo.directUrl,
                  maxPages,
                  deepFetchDetail: Boolean(input.deepFetchDcdnDetail),
                  useChrome9222,
                  getHudStatsLine: () => {
                    const snap = getTurboEngineStatus();
                    return `Web/phút: ${snap.websitesPerMin} | Email/phút: ${snap.emailsPerMin} | DN mới: ${snap.lane1.companiesSaved} | Email mới: ${snap.lane1.directEmailsSaved + snap.lane2.newEmailsSaved}`;
                  },
                  incrementalFastSkip,
                  knownIndex,
                  tv247PaceMode,
                  signal: comboController.signal,
                  isPaused: isPausedFn,
                  onLog: (line) => {
                    touchActivity();
                    appendTurboLog(rt, line);
                  },
                  onPageDone: ({ page, totalPages, pageCompaniesSaved, pageSkippedOld }) => {
                    handlePageDone(
                      `${combo.label} (Trang ${page}/${totalPages})`,
                      pageCompaniesSaved,
                      pageSkippedOld
                    );
                  },
                  onSitesDiscovered: (sites) => pushUniqueSitesToLane2(sites),
                  onDirectEmailsSaved: pushDirectEmailsToLane3,
                });
                appendTurboLog(
                  rt,
                  formatTimeLog(
                    `[LÀN 1 XONG] ${combo.label}: ${resDcdn.pagesScanned} trang, +${resDcdn.companiesSaved} DN mới, bỏ qua cũ ${resDcdn.skippedOldCount}, +${resDcdn.websitesQueued} Web sang Làn 2, +${resDcdn.directEmailsSaved} Email trực tiếp.`
                  )
                );
              } else if (combo.source === 'CONGDONGDOANHNGHIEP') {
                const resCddn = await streamHarvestCddnForTurbo({
                  batchId,
                  provinceSlug: combo.provinceSlug,
                  categorySlug: combo.categorySlug,
                  keyword: input.keyword?.trim() || undefined,
                  directUrl: combo.directUrl,
                  maxPages,
                  scanSitemap: Boolean(input.cddnScanSitemap),
                  gmailOnlyUnlock: Boolean(input.cddnGmailOnlyUnlock),
                  incrementalFastSkip,
                  knownIndex,
                  tv247PaceMode,
                  signal: comboController.signal,
                  isPaused: isPausedFn,
                  onLog: (line) => {
                    touchActivity();
                    appendTurboLog(rt, line);
                  },
                  onPageDone: ({ page, totalPages, pageCompaniesSaved, pageSkippedOld }) => {
                    handlePageDone(
                      `${combo.label} (Trang ${page}/${totalPages})`,
                      pageCompaniesSaved,
                      pageSkippedOld
                    );
                  },
                  onSitesDiscovered: (sites) => pushUniqueSitesToLane2(sites),
                  onDirectEmailsSaved: pushDirectEmailsToLane3,
                });
                appendTurboLog(
                  rt,
                  formatTimeLog(
                    `[LÀN 1 XONG] ${combo.label}: ${resCddn.pagesScanned} trang, +${resCddn.companiesSaved} DN mới, bỏ qua cũ ${resCddn.skippedOldCount}, +${resCddn.websitesQueued} Web sang Làn 2.`
                  )
                );
              } else {
                const res1 = await streamHarvestTrangVang247ForTurbo({
                  batchId,
                  provinceSlug: combo.provinceSlug,
                  categorySlug: combo.categorySlug,
                  keyword: input.keyword?.trim() || undefined,
                  directUrl: combo.directUrl,
                  startPage: 1,
                  maxPages,
                  incrementalFastSkip,
                  knownIndex,
                  tv247PaceMode,
                  useChrome9222: Boolean(input.useChrome9222),
                  signal: comboController.signal,
                  isPaused: isPausedFn,
                  onLog: (line) => {
                    touchActivity();
                    appendTurboLog(rt, line);
                  },
                  onPageDone: ({ page, totalPages, pageCompaniesSaved, pageSkippedOld }) => {
                    rt.tv247CooldownActive = false;
                    rt.tv247CooldownMessage = null;
                    handlePageDone(
                      `${combo.label} (Trang ${page}/${totalPages})`,
                      pageCompaniesSaved,
                      pageSkippedOld,
                      page,
                      totalPages
                    );
                  },
                  onSitesDiscovered: (sites) => {
                    pushUniqueSitesToLane2(sites);
                  },
                  onUpstreamCooldown: ({ cycle, maxCycles, page, status }) => {
                    touchActivity();
                    rt.tv247CooldownActive = true;
                    rt.tv247CooldownMessage = `TV247 trả HTTP ${status} ở trang ${page} - Đang nghỉ hồi phục (${cycle}/${maxCycles}). Làn 2 vẫn chạy ${profile.websiteConcurrency} luồng.`;
                    diagnosticLogger.log({
                      level: 'WARN',
                      lane: 'LANE1_DIR',
                      source: 'TRANGVANG247',
                      code: 'TV247_COOLDOWN',
                      message: rt.tv247CooldownMessage,
                      httpStatus: status,
                    });
                    void backfillPendingSitesIntoLane2();
                  },
                  onDirectEmailsSaved: pushDirectEmailsToLane3,
                });
                appendTurboLog(
                  rt,
                  formatTimeLog(
                    `[LÀN 1 XONG] ${combo.label}: ${res1.pagesScanned} trang, +${res1.companiesSaved} DN mới, bỏ qua cũ ${res1.skippedOldCount}, +${res1.websitesQueued} Web đẩy sang Làn 2.`
                  )
                );
                if (res1.endedEarlyDueToUpstream502) {
                  tv247StoppedEarly = true;
                }
              }

              if (comboPagesScanned === 0 || (comboCompaniesSaved === 0 && comboSkippedOld === 0)) {
                rt.emptyCombosSkipped += 1;
                rt.currentActionDetail = `${combo.label}: 0 DN -> lướt nhanh sang chặng kế`;
              }
              rt.currentComboPageRatio = 0;
              rt.completedCombinations += 1;
              if (srcProg) {
                srcProg.completedCombos += 1;
                if (srcProg.completedCombos >= srcProg.totalCombos) {
                  srcProg.state = controller.signal.aborted ? 'STOPPED' : 'DONE';
                  srcProg.currentLabel = controller.signal.aborted ? 'Đã dừng' : 'Hoàn tất';
                  diagnosticLogger.log({
                    level: 'SUCCESS',
                    lane: 'LANE1_DIR',
                    source: combo.source,
                    code: 'SOURCE_LANE_DONE',
                    message: `Nguồn ${combo.source} hoàn tất ${srcProg.completedCombos}/${srcProg.totalCombos} chặng (+${srcProg.companiesSaved} DN mới, bỏ qua ${srcProg.skippedOldCount} cũ).`,
                  });
                }
              }
            } finally {
              controller.signal.removeEventListener('abort', onMasterAbort);
              activeComboWatchers.delete(watcherKey);
            }
          },
          {
            concurrencyBySource: {
              TRANGVANG247: tv247PaceMode === 'SINGLE_MACHINE' ? 2 : 1,
              TRANGVANGVIETNAM: 1,
              CONGDONGDOANHNGHIEP: 1,
              ONLINEGOV: 1,
              DIACHIDOANHNGHIEP: 1,
            },
            signal: controller.signal,
          }
        );

        for (const srcProg of Object.values(rt.lane1BySource)) {
          if (srcProg.state === 'RUNNING' || srcProg.state === 'QUEUED') {
            srcProg.state = controller.signal.aborted ? 'STOPPED' : 'DONE';
          }
        }
      } else {
        // PENDING_ONLY mode
        const pendingSites = await prisma.businessSite.findMany({
          where: {
            webCrawlStatus: 'PENDING',
            websiteUrl: { not: null },
          },
          orderBy: { createdAt: 'asc' },
          take: 5000,
        });

        const queuedItems: TurboDiscoveredWebsiteItem[] = pendingSites
          .filter((s): s is typeof s & { websiteUrl: string } => Boolean(s.websiteUrl))
          .map((s) => ({
            id: s.id,
            batchId: s.batchId,
            companyName: s.companyName,
            regionName: s.regionName,
            categoryName: s.categoryName,
            phone: s.phone,
            address: s.address,
            websiteUrl: s.websiteUrl,
            cleanDomain: s.cleanDomain,
            workEmailsNote: s.workEmailsNote,
          }));

        rt.completedCombinations = 1;
        appendTurboLog(
          rt,
          formatTimeLog(
            `[CÀO PENDING] Nạp ${queuedItems.length} Website đang chờ vào Worker Pool (${profile.websiteConcurrency} luồng).`
          )
        );
        pushUniqueSitesToLane2(queuedItems);
      }

      rt.tv247CooldownActive = false;
      rt.tv247CooldownMessage = null;
      rt.lane1.active = false;
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      if (progressPulseTimer) {
        clearInterval(progressPulseTimer);
        progressPulseTimer = null;
      }
      lane2Queue.markProducerDone();
      await lane2Queue.waitIdle();
      await crawlWriter.flushAllAndUpdateBatches();

      if (verifierPool) {
        if (lane3SweepTimer) {
          clearInterval(lane3SweepTimer);
          lane3SweepTimer = null;
        }
        verifierPool.markProducerDone();
        await verifierPool.waitIdle();
      }

      const stoppedByUser = controller.signal.aborted;
      rt.state = stoppedByUser ? 'STOPPED' : 'COMPLETED';
      rt.finishedAtMs = Date.now();

      if (batchId) {
        const [companiesFound, websitesFound, gmailsFound] = await Promise.all([
          prisma.businessSite.count({ where: { batchId } }),
          prisma.businessSite.count({ where: { batchId, websiteUrl: { not: null } } }),
          prisma.businessGmail.count({ where: { batchId } }),
        ]);
        await prisma.scrapeBatch
          .update({
            where: { id: batchId },
            data: {
              status: stoppedByUser ? 'STOPPED' : 'COMPLETED',
              companiesFound,
              websitesFound,
              gmailsFound,
            },
          })
          .catch(() => {});
      }

      const finalStats = getTurboEngineStatus();
      appendTurboLog(
        rt,
        formatTimeLog(
          `[TURBO ${stoppedByUser ? 'ĐÃ DỪNG' : 'HOÀN TẤT'}] Quét ${finalStats.lane2.completed} Web (${finalStats.websitesPerMin} web/phút), bắt ${finalStats.lane1.directEmailsSaved + finalStats.lane2.newEmailsSaved} Email mới (${finalStats.emailsPerMin} email/phút)${finalStats.lane3.enabled ? `, xác thực ${finalStats.lane3.checkedCount} Email` : ' (Thu thập 2 làn thuần túy - chưa chạy kiểm tra SMTP)'}.`
        )
      );
    } catch (err) {
      rt.state = 'ERROR';
      rt.finishedAtMs = Date.now();
      rt.errorMessage = err instanceof Error ? err.message : 'Lỗi không xác định khi chạy Turbo';
      appendTurboLog(rt, formatTimeLog(`[LỖI TURBO] ${rt.errorMessage}`));

      if (batchId) {
        await prisma.scrapeBatch
          .update({
            where: { id: batchId },
            data: { status: 'STOPPED' },
          })
          .catch(() => {});
      }
    } finally {
      if (lane3SweepTimer) clearInterval(lane3SweepTimer);
      if (autoGeminiTimer) clearInterval(autoGeminiTimer);
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      if (progressPulseTimer) clearInterval(progressPulseTimer);
      activeComboWatchers.clear();
      rt.lane1.active = false;
      crawlWriter.dispose();
      verifierPool?.dispose();
    }
  })();

  return {
    started: true,
    status: getTurboEngineStatus(),
  };
}
