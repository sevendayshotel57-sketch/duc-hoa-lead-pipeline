import type { Page } from 'puppeteer-core';
import { prisma } from '@/lib/prisma';
import { formatTimeLog } from '@/lib/rate-limiter';
import { getZoneByCode } from '@/config/duc-hoa-zones';
import type { VisualChromeTask } from '@/config/recruitment-sources';
import {
  consumeSkipFlag,
  dwellAfterPage,
  ENGINE_DISPLAY_BADGES,
  fastOpenAndReadSerp,
  fastRevealDetailPage,
  getChromeObserverStatus,
  getChromeParallelTabs,
  getChromeSearchMode,
  highlightGmailsInDom,
  incrementJunkPagesBailed,
  incrementSessionGmails,
  incrementValidPagesScanned,
  isBlockedLinkedinUrl,
  isGoogleWebInCooldown,
  launchOrConnectChrome,
  markGoogleWebBlockedCooldown,
  nextPrimaryWebEngine,
  runWithWorkerPool,
  safeNavigate,
  setActiveEngineBadge,
  updateObserverHud,
  type ChromeObserverStatus,
  type ParallelTabCount,
  type SearchEngineMode,
  type SearchSerpCard,
  type WebSearchEngine,
} from '@/lib/chrome-observer';
import { detectCategoryTag } from '@/lib/gmail-policy';
import {
  extractDomain,
  isDucHoaLocationMatch,
  isValidCorporateDomain,
  removeVietnameseDiacritics,
} from '@/lib/normalizer';
import { deepExtractGmailsFromHtml, isCrawlablePublicUrl } from '@/lib/website-scanner';
import { upsertGmailContact, type GmailSourceEngine } from '@/services/gmail-store.service';
import {
  enforceFlatQuery,
  extractGmailsFromSnippetText,
  isQueryCached,
  saveQueryCacheEntry,
  serperSafeSearch,
} from '@/services/serper.service';

export interface VisualBatchRunResult {
  taskId: string;
  sourceGroup: string;
  zoneCode: string;
  newGmails: number;
  duplicateGmails: number;
  foundEmails: string[];
  urlsVisited: number;
  validPagesScanned: number;
  junkPagesBailed: number;
  skippedCached: boolean;
  logs: string[];
  chromeStatus: ChromeObserverStatus;
}

export const HARD_JUNK_DOMAINS: string[] = [
  'google.com',
  'support.google.com',
  'workspace.google.com',
  'accounts.google.com',
  'mail.google.com',
  'play.google.com',
  'microsoft.com',
  'support.microsoft.com',
  'live.com',
  'office.com',
  'bing.com',
  'yahoo.com',
  'help.yahoo.com',
  'apple.com',
  'support.apple.com',
  'wikipedia.org',
  'wikihow.com',
  'youtube.com',
  'mozilla.org',
  'cloudflare.com',
  'pinterest.com',
  'amazon.com',
  'github.com',
  'stackoverflow.com',
];

const DUC_HOA_BAILOUT_GEO_TERMS = [
  'duc hoa',
  'my hanh',
  'huu thanh',
  'tan duc',
  'hai son',
  'xuyen a',
  'tan do',
  'hoang gia',
  'nam thuan',
  'nhi xuan',
  'lien hung',
  'loc giang',
  'hau nghia',
  'long an',
  'tay ninh',
  'dt825',
  'dt824',
  'anh hong',
  'thai hoa',
  'viet hoa',
  'hong dat',
  'slico',
  'resco',
  'duc thuan',
  'tran anh',
];

const RELEVANCE_JOB_ENTERPRISE_TERMS = [
  'tuyen dung',
  'viec lam',
  'nhan su',
  'ung tuyen',
  'gui cv',
  'cong ty tnhh',
  'co phan',
  'nha may',
  'kcn',
  'khu cong nghiep',
  'thu mua',
  'ke toan',
  'tong vu',
];

const HIGH_YIELD_VN_PORTAL_DOMAINS = [
  'vieclamlongan.vn',
  'trangvangvietnam.com',
  'yellowpages.vn',
  '123job.vn',
  'jobsgo.vn',
  'vieclam24h.vn',
  'careerlink.vn',
  'careerviet.vn',
  'timviec365.vn',
  'vieclamtot.com',
  'joboko.com',
  'hosocongty.vn',
  'topcv.vn',
  'mywork.com.vn',
  'glints.com',
  'vieclamnhamay.vn',
  'khucongnghiep.com.vn',
  'ybox.vn',
  'hoteljob.vn',
  'thongtindoanhnghiep.co',
  'masothue.com',
];

const globalForVisited = globalThis as unknown as {
  __dhVisitedVisualUrls?: Set<string>;
};

export function getVisitedVisualUrlsSet(): Set<string> {
  if (!globalForVisited.__dhVisitedVisualUrls) {
    globalForVisited.__dhVisitedVisualUrls = new Set<string>();
  }
  return globalForVisited.__dhVisitedVisualUrls;
}

export function clearVisitedVisualUrls(): void {
  globalForVisited.__dhVisitedVisualUrls?.clear();
}

export function isHardJunkDomain(rawUrl: string): boolean {
  const dom = extractDomain(rawUrl);
  if (!dom) return false;
  return HARD_JUNK_DOMAINS.some((junk) => dom === junk || dom.endsWith(`.${junk}`));
}

export function extractExpectedSiteDomain(queryText: string, explicitDomain?: string): string | null {
  if (explicitDomain) {
    return explicitDomain.toLowerCase().replace(/^www\./, '');
  }
  const m = queryText.match(/site:([a-z0-9.-]+)/i);
  if (!m?.[1]) return null;
  return m[1].toLowerCase().replace(/^www\./, '');
}

export function scoreSerpCard(card: SearchSerpCard): number {
  if (!card.link || isHardJunkDomain(card.link)) {
    return -100;
  }

  let score = 0;
  const combinedRaw = `${card.title} ${card.snippet}`;
  if (/[a-z0-9][a-z0-9._+-]{1,62}@(?:gmail|googlemail)\.com/i.test(combinedRaw)) {
    score += 5;
  }

  const normalized = removeVietnameseDiacritics(`${combinedRaw} ${card.link}`).toLowerCase();
  if (DUC_HOA_BAILOUT_GEO_TERMS.some((term) => normalized.includes(term))) {
    score += 3;
  }

  const dom = extractDomain(card.link) || '';
  const isVnPortal = HIGH_YIELD_VN_PORTAL_DOMAINS.some(
    (p) => dom === p || dom.endsWith(`.${p}`)
  );
  if (isVnPortal || RELEVANCE_JOB_ENTERPRISE_TERMS.some((term) => normalized.includes(term))) {
    score += 2;
  }

  return score;
}

export interface EarlyBailoutDecision {
  bailout: boolean;
  reason:
    | 'OK'
    | 'EMPTY_OR_REWRITTEN_SERP'
    | 'SITE_DOMAIN_MISMATCH'
    | 'TOP4_IRRELEVANT';
  elapsedMs: number;
  scoredCards: Array<{ card: SearchSerpCard; score: number }>;
  detailCandidates: SearchSerpCard[];
}

/**
 * Early-Bailout Gatekeeper (< 20ms):
 * 4 deterministic rules to abort irrelevant Bing/Yahoo SERPs immediately
 * and prevent opening garbage domains such as support.google.com or workspace.google.com.
 */
export function inspectSerpAndBailoutIfIrrelevant(input: {
  query: string;
  expectedDomain?: string;
  hasNoResultsBanner?: boolean;
  bannerText?: string;
  cards: SearchSerpCard[];
}): EarlyBailoutDecision {
  const startNs = performance.now();

  // Rule 1: Empty SERP or search engine auto-rewrite banner
  const banner = removeVietnameseDiacritics(input.bannerText || '').toLowerCase();
  const emptyPhrases = [
    'khong co ket qua nao cho',
    'there are no results for',
    'bao gom ket qua cho',
    'including results for',
    'do you want results only for',
  ];
  if (input.hasNoResultsBanner || emptyPhrases.some((p) => banner.includes(p))) {
    return {
      bailout: true,
      reason: 'EMPTY_OR_REWRITTEN_SERP',
      elapsedMs: Number((performance.now() - startNs).toFixed(2)),
      scoredCards: [],
      detailCandidates: [],
    };
  }

  const scoredCards = input.cards.map((card) => ({
    card,
    score: scoreSerpCard(card),
  }));

  // Rule 2: Explicit site:<domain> must match at least 1 of top 5 results
  const expectedDom = extractExpectedSiteDomain(input.query, input.expectedDomain);
  if (expectedDom) {
    const top5 = input.cards.slice(0, 5);
    const hasSiteMatch = top5.some((c) => {
      const dom = extractDomain(c.link) || '';
      return dom === expectedDom || dom.endsWith(`.${expectedDom}`);
    });
    if (!hasSiteMatch) {
      return {
        bailout: true,
        reason: 'SITE_DOMAIN_MISMATCH',
        elapsedMs: Number((performance.now() - startNs).toFixed(2)),
        scoredCards,
        detailCandidates: [],
      };
    }
  }

  // Rule 3: Top 4 results all scored <= 0 -> off-topic SERP, bail immediately
  const top4 = scoredCards.slice(0, 4);
  if (top4.length === 0 || top4.every((item) => item.score <= 0)) {
    return {
      bailout: true,
      reason: 'TOP4_IRRELEVANT',
      elapsedMs: Number((performance.now() - startNs).toFixed(2)),
      scoredCards,
      detailCandidates: [],
    };
  }

  // Rule 4: Only queue detail URLs scoring >= 3, non-junk, non-LinkedIn/Facebook, crawlable
  const visited = getVisitedVisualUrlsSet();
  const detailCandidates = scoredCards
    .filter(
      (item) =>
        item.score >= 3 &&
        item.card.link &&
        !visited.has(item.card.link) &&
        !isHardJunkDomain(item.card.link) &&
        !isBlockedLinkedinUrl(item.card.link) &&
        !isFacebookUrl(item.card.link) &&
        isCrawlablePublicUrl(item.card.link)
    )
    .sort((a, b) => b.score - a.score)
    .map((item) => item.card);

  return {
    bailout: false,
    reason: 'OK',
    elapsedMs: Number((performance.now() - startNs).toFixed(2)),
    scoredCards,
    detailCandidates,
  };
}

export function resolveVisualEngineOrder(
  searchMode: SearchEngineMode,
  primaryEngine: 'BING' | 'YAHOO',
  googleBlocked: boolean
): WebSearchEngine[] {
  const secondaryEngine: 'BING' | 'YAHOO' = primaryEngine === 'BING' ? 'YAHOO' : 'BING';
  if (searchMode === 'GOOGLE_FIRST_FALLBACK' && !googleBlocked) {
    return ['GOOGLE', primaryEngine, secondaryEngine, 'DUCKDUCKGO'];
  }
  return [primaryEngine, secondaryEngine, 'DUCKDUCKGO'];
}

function isFacebookUrl(url: string): boolean {
  const domain = extractDomain(url) || '';
  return domain === 'facebook.com' || domain.endsWith('.facebook.com') || domain === 'fb.com';
}

function toOneBasedPageNumber(rawPage: number, arrayIdx: number): number {
  if (rawPage === 0) return 1;
  if (rawPage >= 20 && rawPage % 20 === 0) return Math.floor(rawPage / 20) + 1;
  if (rawPage >= 1) return rawPage;
  return arrayIdx + 1;
}

async function extractAndSaveFromPageDom(params: {
  page: Page;
  pageUrl: string;
  task: VisualChromeTask;
  isCompanyOwnSite: boolean;
  companyId?: string | null;
  companyName?: string | null;
  requireDucHoaGeo: boolean;
  runId: string;
}): Promise<{
  savedEmails: string[];
  newCount: number;
  dupCount: number;
}> {
  const html = await params.page.content().catch(() => '');
  if (!html) return { savedEmails: [], newCount: 0, dupCount: 0 };

  const ext = deepExtractGmailsFromHtml(html, params.pageUrl, {
    isCompanyOwnSite: params.isCompanyOwnSite,
  });

  const savedEmails: string[] = [];
  let newCount = 0;
  let dupCount = 0;
  const zoneShort = getZoneByCode(params.task.zoneCode)?.shortQueryName || params.task.zoneCode;

  for (const gm of ext.gmails) {
    if (
      params.requireDucHoaGeo &&
      !isDucHoaLocationMatch(ext.plainText, params.task.zoneCode, gm.wideContext)
    ) {
      continue;
    }

    const res = await upsertGmailContact({
      email: gm.email,
      zoneCode: params.task.zoneCode,
      companyId: params.companyId ?? null,
      companyName:
        params.companyName ||
        gm.inferredCompanyName ||
        ext.title?.split(/\s+[-|–]\s+/)[0]?.slice(0, 95) ||
        `Đơn vị tại ${zoneShort}`,
      categoryTag: gm.department,
      department: gm.department,
      phone: gm.phoneSnippet ?? ext.phones[0] ?? null,
      workEmailBackup: ext.workEmails[0] ?? null,
      addressSnippet: gm.addressSnippet,
      sourceType: params.task.sourceGroup as GmailSourceEngine,
      sourceEngine: params.task.sourceGroup as GmailSourceEngine,
      sourceDomain: gm.sourceDomain,
      sourceUrl: gm.sourceUrl,
      evidenceSnippet: gm.evidenceSnippet,
      runId: params.runId,
    });

    if (res) {
      savedEmails.push(gm.email);
      if (res.created) newCount += 1;
      else dupCount += 1;
    }
  }

  incrementValidPagesScanned(1);
  if (savedEmails.length > 0) {
    await highlightGmailsInDom(params.page, savedEmails);
    incrementSessionGmails(newCount);
    await updateObserverHud(
      params.page,
      params.task.label,
      `+${newCount} Gmail mới (${savedEmails.length} trên trang)`
    );
  }

  return { savedEmails, newCount, dupCount };
}

async function saveSerpCardsAndHtml(params: {
  cards: SearchSerpCard[];
  html: string;
  sourceUrlForFallback: string;
  task: VisualChromeTask;
  runId: string;
  foundEmailsSet: Set<string>;
  labelSuffix: string;
}): Promise<{
  highlightedEmails: string[];
  newCount: number;
  dupCount: number;
}> {
  const zoneShort = getZoneByCode(params.task.zoneCode)?.shortQueryName || params.task.zoneCode;
  const highlightedEmails: string[] = [];
  let newCount = 0;
  let dupCount = 0;

  for (const card of params.cards) {
    if (isHardJunkDomain(card.link)) continue;
    const combined = `${card.title} ${card.snippet}`;
    const cardEmails = extractGmailsFromSnippetText(combined);
    if (cardEmails.length === 0) continue;

    const hasGeo =
      isDucHoaLocationMatch(combined, params.task.zoneCode) ||
      isDucHoaLocationMatch(params.task.queryOrUrl, params.task.zoneCode);
    if (!hasGeo) continue;

    for (const em of cardEmails) {
      const cat = detectCategoryTag(combined, em);
      const res = await upsertGmailContact({
        email: em,
        zoneCode: params.task.zoneCode,
        companyName:
          card.title.split(/\s+[-|–]\s+/)[0]?.slice(0, 95) || `Đơn vị tại ${zoneShort}`,
        categoryTag: cat,
        department: cat,
        sourceType: params.task.sourceGroup as GmailSourceEngine,
        sourceEngine: params.task.sourceGroup as GmailSourceEngine,
        sourceUrl: card.link || params.sourceUrlForFallback,
        evidenceSnippet: `[${params.labelSuffix}] ${combined}`.slice(0, 240),
        runId: params.runId,
      });
      if (res) {
        highlightedEmails.push(em);
        params.foundEmailsSet.add(em);
        if (res.created) newCount += 1;
        else dupCount += 1;
      }
    }
  }

  if (params.html) {
    const domExt = deepExtractGmailsFromHtml(params.html, params.sourceUrlForFallback, {
      isCompanyOwnSite: false,
    });
    for (const item of domExt.gmails) {
      if (params.foundEmailsSet.has(item.email)) continue;
      const hasGeo =
        isDucHoaLocationMatch(item.wideContext, params.task.zoneCode) ||
        isDucHoaLocationMatch(params.task.queryOrUrl, params.task.zoneCode);
      if (!hasGeo) continue;

      const res = await upsertGmailContact({
        email: item.email,
        zoneCode: params.task.zoneCode,
        companyName: item.inferredCompanyName || `Đơn vị tại ${zoneShort}`,
        categoryTag: item.department,
        department: item.department,
        phone: item.phoneSnippet,
        sourceType: params.task.sourceGroup as GmailSourceEngine,
        sourceEngine: params.task.sourceGroup as GmailSourceEngine,
        sourceUrl: params.sourceUrlForFallback,
        evidenceSnippet: item.evidenceSnippet,
        runId: params.runId,
      });
      if (res) {
        highlightedEmails.push(item.email);
        params.foundEmailsSet.add(item.email);
        if (res.created) newCount += 1;
        else dupCount += 1;
      }
    }
  }

  return { highlightedEmails, newCount, dupCount };
}

async function openDetailUrlsInPool(params: {
  candidates: SearchSerpCard[];
  task: VisualChromeTask;
  runId: string;
  foundEmailsSet: Set<string>;
  badge: string;
  parallelTabs: ParallelTabCount;
}): Promise<{
  urlsVisited: number;
  newGmails: number;
  duplicateGmails: number;
}> {
  const visited = getVisitedVisualUrlsSet();
  const filtered: SearchSerpCard[] = [];
  for (const cand of params.candidates) {
    if (!cand.link || visited.has(cand.link)) continue;
    if (
      isHardJunkDomain(cand.link) ||
      isBlockedLinkedinUrl(cand.link) ||
      isFacebookUrl(cand.link) ||
      !isCrawlablePublicUrl(cand.link)
    ) {
      continue;
    }
    visited.add(cand.link);
    filtered.push(cand);
  }

  if (filtered.length === 0) {
    return { urlsVisited: 0, newGmails: 0, duplicateGmails: 0 };
  }

  let urlsVisited = 0;
  let newGmails = 0;
  let duplicateGmails = 0;

  setActiveEngineBadge(params.badge);

  await runWithWorkerPool(
    filtered,
    async (card, workerPage) => {
      if (consumeSkipFlag()) return;
      const nav = await safeNavigate(workerPage, card.link, params.task.label, params.badge, 5500);
      if (!nav.ok) return;
      urlsVisited += 1;

      await fastRevealDetailPage(workerPage);
      const domain = extractDomain(card.link);
      const isOwnSite = Boolean(domain && isValidCorporateDomain(domain));
      const res = await extractAndSaveFromPageDom({
        page: workerPage,
        pageUrl: workerPage.url(),
        task: params.task,
        isCompanyOwnSite: isOwnSite,
        companyName: card.title.split(/\s+[-|–]\s+/)[0]?.slice(0, 95) || null,
        requireDucHoaGeo: true,
        runId: params.runId,
      });

      for (const em of res.savedEmails) params.foundEmailsSet.add(em);
      newGmails += res.newCount;
      duplicateGmails += res.dupCount;
      await dwellAfterPage(res.newCount > 0);
    },
    params.parallelTabs
  );

  return { urlsVisited, newGmails, duplicateGmails };
}

/**
 * Self-healing TURBO SERP Search + <20ms Early-Bailout Gatekeeper:
 * Never scrolls on SERP, aborts pagination immediately when top results are junk/off-domain.
 */
async function executeTurboVisualSearch(params: {
  page: Page;
  task: VisualChromeTask;
  pageNum: number;
  searchMode: SearchEngineMode;
  runId: string;
  foundEmailsSet: Set<string>;
  logs: string[];
}): Promise<{
  bailedOut: boolean;
  engineUsed: WebSearchEngine | null;
  detailCandidates: SearchSerpCard[];
  urlsVisited: number;
  newGmails: number;
  duplicateGmails: number;
}> {
  const { page, task, pageNum, searchMode, runId, foundEmailsSet, logs } = params;
  const primaryEngine = nextPrimaryWebEngine();
  const engineOrder = resolveVisualEngineOrder(
    searchMode,
    primaryEngine,
    isGoogleWebInCooldown()
  );

  let bailedOut = false;
  let engineUsed: WebSearchEngine | null = null;
  let detailCandidates: SearchSerpCard[] = [];
  let urlsVisited = 0;
  let newGmails = 0;
  let duplicateGmails = 0;

  for (const engine of engineOrder) {
    if (consumeSkipFlag()) break;

    const serp = await fastOpenAndReadSerp(page, engine, task.queryOrUrl, {
      pageNumber: pageNum,
      sourceLabel: task.label,
    });

    if (serp.blocked) {
      if (engine === 'GOOGLE') {
        markGoogleWebBlockedCooldown(30 * 60 * 1000);
        const notice = 'Google Web chặn 403 -> Tự chuyển sang Bing + Yahoo + DuckDuckGo + Serper';
        await updateObserverHud(page, task.label, notice, undefined, '[Bing + Yahoo + Serper]');
        logs.push(formatTimeLog(`[Chống chặn 403] ${notice}`));
      } else {
        logs.push(formatTimeLog(`[Chuyển nguồn] ${engine} tạm chặn -> thử công cụ kế tiếp.`));
      }
      continue;
    }

    if (!serp.ok) continue;

    urlsVisited += 1;

    // Early-Bailout Gatekeeper (< 20ms) BEFORE touching anything else
    const decision = inspectSerpAndBailoutIfIrrelevant({
      query: task.queryOrUrl,
      expectedDomain: task.portalDomain,
      hasNoResultsBanner: serp.hasNoResultsBanner,
      bannerText: serp.bannerText,
      cards: serp.cards,
    });

    if (decision.bailout) {
      bailedOut = true;
      incrementJunkPagesBailed(1);
      await updateObserverHud(
        page,
        task.label,
        `Cắt sớm <20ms (${decision.elapsedMs}ms): ${decision.reason} - Bỏ qua trang 2/3`
      );
      logs.push(
        formatTimeLog(
          `[Cắt sớm ${decision.elapsedMs}ms] ${task.label} (${engine}): ${decision.reason}`
        )
      );
      break;
    }

    incrementValidPagesScanned(1);
    engineUsed = engine;
    detailCandidates = decision.detailCandidates;

    const validCards = decision.scoredCards.filter((s) => s.score > 0).map((s) => s.card);
    const saved = await saveSerpCardsAndHtml({
      cards: validCards,
      html: '',
      sourceUrlForFallback: serp.currentUrl || `https://${engine.toLowerCase()}`,
      task,
      runId,
      foundEmailsSet,
      labelSuffix: engine,
    });

    newGmails += saved.newCount;
    duplicateGmails += saved.dupCount;

    if (saved.highlightedEmails.length > 0) {
      await highlightGmailsInDom(page, saved.highlightedEmails);
      incrementSessionGmails(saved.newCount);
      await updateObserverHud(
        page,
        task.label,
        `Bắt được ${saved.highlightedEmails.length} Gmail (+${saved.newCount} mới) trên ${engine}`,
        undefined,
        ENGINE_DISPLAY_BADGES[engine]
      );
    }

    break;
  }

  return {
    bailedOut,
    engineUsed,
    detailCandidates,
    urlsVisited,
    newGmails,
    duplicateGmails,
  };
}

export async function runVisualChromeTask(
  task: VisualChromeTask,
  options: {
    forceRefresh?: boolean;
    searchMode?: SearchEngineMode;
    parallelTabs?: ParallelTabCount;
    pageOverride?: Page;
  } = {}
): Promise<VisualBatchRunResult> {
  const { page: defaultPage } = await launchOrConnectChrome();
  const page = options.pageOverride ?? defaultPage;
  const forceRefresh = Boolean(options.forceRefresh);
  const searchMode = options.searchMode ?? getChromeSearchMode();
  const parallelTabs = options.parallelTabs ?? getChromeParallelTabs();
  const zoneShort = getZoneByCode(task.zoneCode)?.shortQueryName || task.zoneCode;

  const logs: string[] = [];
  const foundEmailsSet = new Set<string>();
  let newGmails = 0;
  let duplicateGmails = 0;
  let urlsVisited = 0;
  let skippedCached = true;

  const run = await prisma.pipelineRun.create({
    data: {
      stage: `CHROME_${task.sourceGroup}`,
      zoneCodesJson: JSON.stringify([task.zoneCode]),
      status: 'RUNNING',
    },
  });

  try {
    if (task.mode === 'SERPER_TURBO_TO_CHROME') {
      const serperCandidates = (
        task.serperFlatQueries && task.serperFlatQueries.length > 0
          ? task.serperFlatQueries
          : [task.queryOrUrl]
      )
        .map(enforceFlatQuery)
        .filter((q) => q.length >= 4);

      const collectedCards: SearchSerpCard[] = [];
      for (const rawPage of task.pages) {
        if (consumeSkipFlag()) break;
        const pageNum = toOneBasedPageNumber(rawPage, 0);
        if (
          !forceRefresh &&
          (await isQueryCached(`SERPER_TURBO_${task.sourceGroup}`, task.queryOrUrl, pageNum))
        ) {
          continue;
        }
        skippedCached = false;

        const serperRes = await serperSafeSearch(serperCandidates, {
          engine: 'SERPER_TURBO_TO_CHROME',
          zoneCode: task.zoneCode,
          page: pageNum,
          num: 20,
          snippetsOnlyNoProfileAccess: true,
        });

        if (!serperRes.ok) {
          logs.push(
            formatTimeLog(
              `[Serper Turbo] ${task.label} (trang ${pageNum}): ${serperRes.error || 'Chưa sẵn sàng'}`
            )
          );
          break;
        }

        const cards: SearchSerpCard[] = serperRes.items
          .filter((it) => it.link && !isHardJunkDomain(it.link))
          .map((it) => ({
            title: it.title || '',
            link: it.link || '',
            snippet: it.snippet || '',
          }));

        const saved = await saveSerpCardsAndHtml({
          cards,
          html: '',
          sourceUrlForFallback: 'https://google.serper.dev',
          task,
          runId: run.id,
          foundEmailsSet,
          labelSuffix: 'Serper',
        });

        newGmails += saved.newCount;
        duplicateGmails += saved.dupCount;
        if (saved.newCount > 0) incrementSessionGmails(saved.newCount);

        for (const c of cards) {
          if (scoreSerpCard(c) >= 3) {
            collectedCards.push(c);
          }
        }

        await saveQueryCacheEntry({
          engine: `SERPER_TURBO_${task.sourceGroup}`,
          zoneCode: task.zoneCode,
          queryText: task.queryOrUrl,
          page: pageNum,
          urlsCrawled: cards.length,
          gmailsExtracted: saved.newCount,
        });

        if (cards.length < 12) break;
      }

      const maxOpen = task.maxDetailPagesToOpen ?? 9;
      if (collectedCards.length > 0 && !consumeSkipFlag()) {
        const poolRes = await openDetailUrlsInPool({
          candidates: collectedCards.slice(0, maxOpen),
          task,
          runId: run.id,
          foundEmailsSet,
          badge: '[Serper -> Mở Web Đích]',
          parallelTabs,
        });
        urlsVisited += poolRes.urlsVisited;
        newGmails += poolRes.newGmails;
        duplicateGmails += poolRes.duplicateGmails;
      }
    } else if (
      task.mode === 'WEB_SERP_ONLY' ||
      task.mode === 'WEB_SERP_AND_OPEN' ||
      task.mode === 'GOOGLE_SERP_ONLY' ||
      task.mode === 'GOOGLE_SERP_AND_OPEN'
    ) {
      const shouldOpenDetailPages =
        task.mode === 'WEB_SERP_AND_OPEN' || task.mode === 'GOOGLE_SERP_AND_OPEN';

      for (let idx = 0; idx < task.pages.length; idx += 1) {
        if (consumeSkipFlag()) break;
        const pageNum = toOneBasedPageNumber(task.pages[idx], idx);

        if (!forceRefresh && (await isQueryCached(task.sourceGroup, task.queryOrUrl, pageNum))) {
          continue;
        }
        skippedCached = false;

        const stepRes = await executeTurboVisualSearch({
          page,
          task,
          pageNum,
          searchMode,
          runId: run.id,
          foundEmailsSet,
          logs,
        });

        urlsVisited += stepRes.urlsVisited;
        newGmails += stepRes.newGmails;
        duplicateGmails += stepRes.duplicateGmails;

        await saveQueryCacheEntry({
          engine: task.sourceGroup,
          zoneCode: task.zoneCode,
          queryText: task.queryOrUrl,
          page: pageNum,
          urlsCrawled: stepRes.urlsVisited,
          gmailsExtracted: stepRes.newGmails,
        });

        if (stepRes.bailedOut) {
          // Immediately cancel Page 2, Page 3 of this query!
          break;
        }

        if (shouldOpenDetailPages && stepRes.detailCandidates.length > 0) {
          const maxOpen = task.maxDetailPagesToOpen ?? 4;
          const poolRes = await openDetailUrlsInPool({
            candidates: stepRes.detailCandidates.slice(0, maxOpen),
            task,
            runId: run.id,
            foundEmailsSet,
            badge: '[Web Tuyển Dụng]',
            parallelTabs,
          });
          urlsVisited += poolRes.urlsVisited;
          newGmails += poolRes.newGmails;
          duplicateGmails += poolRes.duplicateGmails;
        }

        const dwell = await dwellAfterPage(stepRes.newGmails > 0);
        if (dwell !== 'ok') {
          consumeSkipFlag();
          break;
        }

        if (stepRes.detailCandidates.length === 0) break;
      }
    } else if (task.mode === 'DIRECT_PORTAL_URL') {
      if (!forceRefresh && (await isQueryCached(task.sourceGroup, task.queryOrUrl, 1))) {
        const chromeStatus = await getChromeObserverStatus();
        await prisma.pipelineRun.update({
          where: { id: run.id },
          data: { status: 'COMPLETED', summaryJson: JSON.stringify({ skippedCached: true }) },
        });
        return {
          taskId: task.id,
          sourceGroup: task.sourceGroup,
          zoneCode: task.zoneCode,
          newGmails: 0,
          duplicateGmails: 0,
          foundEmails: [],
          urlsVisited: 0,
          validPagesScanned: chromeStatus.sessionValidPagesScanned,
          junkPagesBailed: chromeStatus.sessionJunkPagesBailed,
          skippedCached: true,
          logs: [formatTimeLog(`[Cache] Bỏ qua ${task.label}`)],
          chromeStatus,
        };
      }
      skippedCached = false;

      const directBadge = '[Sàn tuyển dụng trực tiếp]';
      setActiveEngineBadge(directBadge);
      const navList = await safeNavigate(page, task.queryOrUrl, task.label, directBadge, 5500);

      if (navList.ok) {
        urlsVisited += 1;
        await fastRevealDetailPage(page);
        const listRes = await extractAndSaveFromPageDom({
          page,
          pageUrl: page.url(),
          task,
          isCompanyOwnSite: false,
          requireDucHoaGeo: true,
          runId: run.id,
        });
        for (const em of listRes.savedEmails) foundEmailsSet.add(em);
        newGmails += listRes.newCount;
        duplicateGmails += listRes.dupCount;

        const targetDomain = task.portalDomain || extractDomain(task.queryOrUrl) || '';
        const detailLinks = await page
          .evaluate((dom) => {
            const out = new Set<string>();
            const anchors = Array.from(document.querySelectorAll('a[href]')) as HTMLAnchorElement[];
            for (const a of anchors) {
              const href = a.href;
              if (!href || !href.startsWith('http')) continue;
              if (dom && !href.toLowerCase().includes(dom)) continue;
              if (/login|register|dang-nhap|dang-ky|javascript:/i.test(href)) continue;
              if (href === window.location.href) continue;
              if (
                /viec-lam|tuyen-dung|job|chi-tiet|tin-tuc|cong-ty|hosocongty|\d{4,}/.test(
                  href.toLowerCase()
                )
              ) {
                out.add(href);
              }
              if (out.size >= 8) break;
            }
            return Array.from(out);
          }, targetDomain)
          .catch(() => []);

        const maxOpen = task.maxDetailPagesToOpen ?? 6;
        const poolCards: SearchSerpCard[] = detailLinks.slice(0, maxOpen).map((url) => ({
          title: task.label,
          link: url,
          snippet: 'Đức Hòa Long An tuyển dụng',
        }));

        const poolRes = await openDetailUrlsInPool({
          candidates: poolCards,
          task,
          runId: run.id,
          foundEmailsSet,
          badge: directBadge,
          parallelTabs,
        });
        urlsVisited += poolRes.urlsVisited;
        newGmails += poolRes.newGmails;
        duplicateGmails += poolRes.duplicateGmails;

        await saveQueryCacheEntry({
          engine: task.sourceGroup,
          zoneCode: task.zoneCode,
          queryText: task.queryOrUrl,
          page: 1,
          urlsCrawled: urlsVisited,
          gmailsExtracted: newGmails,
        });
      } else {
        logs.push(
          formatTimeLog(`[Sàn trực tiếp] Bỏ qua ${task.queryOrUrl} (HTTP ${navList.status}).`)
        );
      }
    } else if (task.mode === 'COMPANY_WEBSITES_BATCH') {
      skippedCached = false;
      const webBadge = '[Website Doanh Nghiệp]';
      setActiveEngineBadge(webBadge);

      const companies = await prisma.company.findMany({
        where: {
          zoneCode: task.zoneCode,
          website: { not: null },
          ...(forceRefresh
            ? {}
            : {
                OR: [{ lastCrawledAt: null }, { websiteStatus: { in: ['UNCHECKED', 'DEAD'] } }],
              }),
        },
        orderBy: [{ lastCrawledAt: 'asc' }, { createdAt: 'desc' }],
        take: 6,
      });

      const validCompanies = companies.filter((c) => {
        if (!c.website) return false;
        const dom = c.websiteDomain || extractDomain(c.website);
        return isValidCorporateDomain(dom) && !isBlockedLinkedinUrl(c.website) && !isHardJunkDomain(c.website);
      });

      await runWithWorkerPool(
        validCompanies,
        async (comp, workerPage) => {
          if (!comp.website || consumeSkipFlag()) return;
          let urlToOpen = comp.website.trim();
          if (!/^https?:\/\//i.test(urlToOpen)) urlToOpen = `https://${urlToOpen}`;

          const navHome = await safeNavigate(
            workerPage,
            urlToOpen,
            `${task.label} - ${comp.normalizedName}`,
            webBadge,
            5500
          );
          if (!navHome.ok) {
            await prisma.company.update({
              where: { id: comp.id },
              data: { websiteStatus: 'DEAD', lastCrawledAt: new Date() },
            });
            return;
          }
          urlsVisited += 1;
          await fastRevealDetailPage(workerPage);

          const homeRes = await extractAndSaveFromPageDom({
            page: workerPage,
            pageUrl: workerPage.url(),
            task,
            isCompanyOwnSite: true,
            companyId: comp.id,
            companyName: comp.rawName,
            requireDucHoaGeo: false,
            runId: run.id,
          });
          for (const em of homeRes.savedEmails) foundEmailsSet.add(em);
          newGmails += homeRes.newCount;
          duplicateGmails += homeRes.dupCount;

          const contactSubUrl = await workerPage
            .evaluate(() => {
              const links = Array.from(document.querySelectorAll('a[href]')) as HTMLAnchorElement[];
              for (const a of links) {
                const href = a.href || '';
                const txt = (a.textContent || '').toLowerCase();
                if (!href.startsWith(window.location.origin)) continue;
                if (
                  /lien-he|contact|tuyen-dung|career/.test(href.toLowerCase()) ||
                  /liên hệ|contact|tuyển dụng/.test(txt)
                ) {
                  return href;
                }
              }
              return null;
            })
            .catch(() => null);

          if (contactSubUrl && !consumeSkipFlag()) {
            const navSub = await safeNavigate(
              workerPage,
              contactSubUrl,
              `${task.label} - ${comp.normalizedName} (Liên hệ)`,
              webBadge,
              5500
            );
            if (navSub.ok) {
              urlsVisited += 1;
              await fastRevealDetailPage(workerPage);
              const subRes = await extractAndSaveFromPageDom({
                page: workerPage,
                pageUrl: workerPage.url(),
                task,
                isCompanyOwnSite: true,
                companyId: comp.id,
                companyName: comp.rawName,
                requireDucHoaGeo: false,
                runId: run.id,
              });
              for (const em of subRes.savedEmails) foundEmailsSet.add(em);
              newGmails += subRes.newCount;
              duplicateGmails += subRes.dupCount;
            }
          }

          await prisma.company.update({
            where: { id: comp.id },
            data: {
              websiteStatus: 'LIVE',
              lastCrawledAt: new Date(),
              publicGmail: comp.publicGmail ?? homeRes.savedEmails[0] ?? null,
            },
          });

          await dwellAfterPage(homeRes.newCount > 0);
        },
        parallelTabs
      );
    }

    const foundEmails = Array.from(foundEmailsSet);
    const chromeStatus = await getChromeObserverStatus();
    const summary = {
      taskId: task.id,
      sourceGroup: task.sourceGroup,
      zoneCode: task.zoneCode,
      newGmails,
      duplicateGmails,
      urlsVisited,
      skippedCached,
    };

    await prisma.pipelineRun.update({
      where: { id: run.id },
      data: {
        status: 'COMPLETED',
        summaryJson: JSON.stringify(summary),
      },
    });

    logs.push(
      formatTimeLog(
        skippedCached
          ? `[Cache] Bỏ qua ${task.label}`
          : `[${task.label} - ${zoneShort}] Mở ${urlsVisited} trang -> +${newGmails} Gmail mới (${duplicateGmails} trùng).`
      )
    );

    return {
      taskId: task.id,
      sourceGroup: task.sourceGroup,
      zoneCode: task.zoneCode,
      newGmails,
      duplicateGmails,
      foundEmails,
      urlsVisited,
      validPagesScanned: chromeStatus.sessionValidPagesScanned,
      junkPagesBailed: chromeStatus.sessionJunkPagesBailed,
      skippedCached,
      logs,
      chromeStatus,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Lỗi quét Chrome trực quan';
    await prisma.pipelineRun.update({
      where: { id: run.id },
      data: { status: 'FAILED', summaryJson: JSON.stringify({ error: msg }) },
    });
    throw err;
  }
}

export async function runVisualChromeTaskBatch(
  tasks: VisualChromeTask[],
  options: {
    forceRefresh?: boolean;
    searchMode?: SearchEngineMode;
    parallelTabs?: ParallelTabCount;
  } = {}
): Promise<VisualBatchRunResult> {
  const parallelTabs = options.parallelTabs ?? getChromeParallelTabs();
  const logs: string[] = [];
  const foundSet = new Set<string>();
  let newGmails = 0;
  let duplicateGmails = 0;
  let urlsVisited = 0;
  let skippedCached = true;

  await runWithWorkerPool(
    tasks,
    async (task, workerPage) => {
      const res = await runVisualChromeTask(task, {
        forceRefresh: options.forceRefresh,
        searchMode: options.searchMode,
        parallelTabs,
        pageOverride: workerPage,
      });
      newGmails += res.newGmails;
      duplicateGmails += res.duplicateGmails;
      urlsVisited += res.urlsVisited;
      if (!res.skippedCached) skippedCached = false;
      for (const em of res.foundEmails) foundSet.add(em);
      logs.push(...res.logs);
    },
    parallelTabs
  );

  const chromeStatus = await getChromeObserverStatus();
  return {
    taskId: tasks.map((t) => t.id).join(','),
    sourceGroup: tasks[0]?.sourceGroup || 'BATCH',
    zoneCode: tasks[0]?.zoneCode || 'KCN_TAN_DUC',
    newGmails,
    duplicateGmails,
    foundEmails: Array.from(foundSet),
    urlsVisited,
    validPagesScanned: chromeStatus.sessionValidPagesScanned,
    junkPagesBailed: chromeStatus.sessionJunkPagesBailed,
    skippedCached,
    logs,
    chromeStatus,
  };
}
