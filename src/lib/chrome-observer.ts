import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer, { type Browser, type CDPSession, type Page } from 'puppeteer-core';

export type ObserverSpeed = 'TURBO' | 'FAST' | 'OBSERVE';
export type ParallelTabCount = 1 | 3 | 5;
export type SearchEngineMode = 'ANTI_403_AUTO' | 'GOOGLE_FIRST_FALLBACK';
export type WebSearchEngine = 'BING' | 'YAHOO' | 'DUCKDUCKGO' | 'GOOGLE';

export const SPEED_DWELL_MS: Record<ObserverSpeed, number> = {
  TURBO: 0,
  FAST: 150,
  OBSERVE: 800,
};

export const ENGINE_DISPLAY_BADGES: Record<WebSearchEngine, string> = {
  BING: '[Bing Search]',
  YAHOO: '[Yahoo Search]',
  DUCKDUCKGO: '[DuckDuckGo]',
  GOOGLE: '[Google Search]',
};

const CDP_BLOCKED_URL_PATTERNS: string[] = [
  '*://*.linkedin.com/*',
  '*://linkedin.com/*',
  '*://*.licdn.com/*',
  '*://licdn.com/*',
  '*://*.google-analytics.com/*',
  '*://*.googletagmanager.com/*',
  '*://*.doubleclick.net/*',
  '*://*.googlesyndication.com/*',
  '*://connect.facebook.net/*',
  '*://*.hotjar.com/*',
  '*://*.tiktok.com/*',
  '*.mp4',
  '*.webm',
  '*.avi',
  '*.woff2',
  '*.ttf',
];

export interface ChromeObserverStatus {
  isOpen: boolean;
  port: number;
  executablePath: string | null;
  profileDir: string;
  currentUrl: string;
  currentSourceLabel: string;
  currentActionText: string;
  activeEngineBadge: string;
  searchMode: SearchEngineMode;
  googleWebCooldownUntil: number;
  waitingForCaptcha: boolean;
  captchaMessage: string;
  paused: boolean;
  skipRequested: boolean;
  speedMode: ObserverSpeed;
  parallelTabs: ParallelTabCount;
  sessionGmailsFound: number;
  sessionPagesVisited: number;
  sessionValidPagesScanned: number;
  sessionJunkPagesBailed: number;
  linkedinBlockedRequestsCount: number;
  lastUpdatedAt: string;
}

interface ChromeObserverState {
  browser: Browser | null;
  page: Page | null;
  workerPages: Page[];
  childPid: number | null;
  cdpAttachedPages: WeakSet<Page>;
  cdpSessions: WeakMap<Page, CDPSession>;
  engineRotationCounter: number;
  status: ChromeObserverStatus;
}

const DEFAULT_PROFILE_DIR = path.join(process.cwd(), '.chrome-observer-profile');

const globalForChrome = globalThis as unknown as {
  __dhChromeObserver?: ChromeObserverState;
};

function getState(): ChromeObserverState {
  if (!globalForChrome.__dhChromeObserver) {
    globalForChrome.__dhChromeObserver = {
      browser: null,
      page: null,
      workerPages: [],
      childPid: null,
      cdpAttachedPages: new WeakSet<Page>(),
      cdpSessions: new WeakMap<Page, CDPSession>(),
      engineRotationCounter: 0,
      status: {
        isOpen: false,
        port: 9222,
        executablePath: null,
        profileDir: DEFAULT_PROFILE_DIR,
        currentUrl: '',
        currentSourceLabel: 'Sẵn sàng',
        currentActionText: 'Chưa mở cửa sổ Chrome',
        activeEngineBadge: 'Sẵn sàng',
        searchMode: 'ANTI_403_AUTO',
        googleWebCooldownUntil: 0,
        waitingForCaptcha: false,
        captchaMessage: '',
        paused: false,
        skipRequested: false,
        speedMode: 'TURBO',
        parallelTabs: 3,
        sessionGmailsFound: 0,
        sessionPagesVisited: 0,
        sessionValidPagesScanned: 0,
        sessionJunkPagesBailed: 0,
        linkedinBlockedRequestsCount: 0,
        lastUpdatedAt: new Date().toISOString(),
      },
    };
  }
  return globalForChrome.__dhChromeObserver;
}

function touchStatus(patch: Partial<ChromeObserverStatus>): ChromeObserverStatus {
  const st = getState();
  st.status = {
    ...st.status,
    ...patch,
    lastUpdatedAt: new Date().toISOString(),
  };
  return st.status;
}

/**
 * Zero-Touch LinkedIn Firewall:
 * Strictly blocks any navigation or network request whose hostname belongs to
 * linkedin.com or licdn.com.
 */
export function isBlockedLinkedinUrl(rawUrl: string): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'linkedin.com' ||
      host.endsWith('.linkedin.com') ||
      host === 'licdn.com' ||
      host.endsWith('.licdn.com')
    );
  } catch {
    return /^https?:\/\/(?:[^/]+\.)?(?:linkedin|licdn)\.com/i.test(rawUrl);
  }
}

export function detectChromeExecutablePath(): string | null {
  const candidates = [
    process.env.CHROME_EXECUTABLE_PATH?.trim() || '',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'Google\\Chrome\\Application\\chrome.exe')
      : '',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // Ignore permission errors on probe
    }
  }
  return null;
}

async function isPort9222Reachable(): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch('http://127.0.0.1:9222/json/version', {
      method: 'GET',
      signal: controller.signal,
      cache: 'no-store',
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Native CDP Zero-Touch Firewall & Bandwidth Blocker:
 * Blocks 100% of linkedin.com/licdn.com plus heavy analytics/ads/video/fonts
 * directly inside Chrome CDP Network layer.
 */
async function attachZeroTouchFirewall(page: Page): Promise<void> {
  const state = getState();
  if (state.cdpAttachedPages.has(page)) return;
  state.cdpAttachedPages.add(page);

  try {
    const cdp = await page.createCDPSession();
    state.cdpSessions.set(page, cdp);

    const requestUrlMap = new Map<string, string>();
    cdp.on(
      'Network.requestWillBeSent',
      (event: { requestId?: string; request?: { url?: string } }) => {
        const reqId = event.requestId;
        const url = event.request?.url || '';
        if (!reqId || !url) return;
        if (requestUrlMap.size >= 500) {
          const firstKey = requestUrlMap.keys().next().value;
          if (firstKey) requestUrlMap.delete(firstKey);
        }
        requestUrlMap.set(reqId, url);
      }
    );

    cdp.on('Network.loadingFailed', (event: { requestId?: string; blockedReason?: string }) => {
      const reqId = event.requestId;
      if (!reqId) return;
      const url = requestUrlMap.get(reqId) || '';
      requestUrlMap.delete(reqId);
      if (isBlockedLinkedinUrl(url)) {
        touchStatus({
          linkedinBlockedRequestsCount: getState().status.linkedinBlockedRequestsCount + 1,
        });
      }
    });

    cdp.on('Network.loadingFinished', (event: { requestId?: string }) => {
      if (event.requestId) {
        requestUrlMap.delete(event.requestId);
      }
    });

    await cdp.send('Network.enable');
    await cdp.send('Network.setBlockedURLs', {
      urls: CDP_BLOCKED_URL_PATTERNS,
    });
  } catch {
    // Fallback navigation guard inside safeNavigate still remains active
  }
}

async function ensureActivePage(browser: Browser): Promise<Page> {
  const state = getState();
  if (state.page && !state.page.isClosed()) {
    await attachZeroTouchFirewall(state.page);
    return state.page;
  }
  const pages = await browser.pages();
  const page = pages.find((p) => !p.isClosed()) || (await browser.newPage());
  state.page = page;
  await attachZeroTouchFirewall(page);
  return page;
}

export async function ensureWorkerPages(desiredCount?: ParallelTabCount): Promise<Page[]> {
  const { browser, page } = await launchOrConnectChrome();
  const state = getState();
  const count = desiredCount ?? state.status.parallelTabs ?? 3;

  const existingOpen = (await browser.pages()).filter((p) => !p.isClosed());
  const pool: Page[] = [];

  if (!page.isClosed()) {
    pool.push(page);
  }
  for (const p of existingOpen) {
    if (pool.length >= count) break;
    if (!pool.includes(p)) {
      pool.push(p);
    }
  }
  while (pool.length < count) {
    const extra = await browser.newPage();
    pool.push(extra);
  }

  await Promise.all(pool.map((p) => attachZeroTouchFirewall(p)));
  state.workerPages = pool;
  return pool;
}

export async function runWithWorkerPool<T>(
  items: T[],
  workerFn: (item: T, page: Page, tabIndex: number) => Promise<void>,
  desiredTabs?: ParallelTabCount
): Promise<void> {
  if (items.length === 0) return;
  const pages = await ensureWorkerPages(desiredTabs);
  const workerCount = Math.min(pages.length, items.length);
  let cursor = 0;

  await Promise.all(
    Array.from({ length: workerCount }, async (_, workerIdx) => {
      const workerPage = pages[workerIdx];
      while (true) {
        const state = getState();
        if (!state.browser?.connected || state.status.skipRequested) break;
        while (getState().status.paused) {
          if (getState().status.skipRequested) break;
          await sleepMs(250);
        }
        const currentIdx = cursor;
        cursor += 1;
        if (currentIdx >= items.length) break;
        await workerFn(items[currentIdx], workerPage, workerIdx);
      }
    })
  );
}

export async function launchOrConnectChrome(): Promise<{
  browser: Browser;
  page: Page;
  status: ChromeObserverStatus;
}> {
  const state = getState();

  if (state.browser && state.browser.connected) {
    const page = await ensureActivePage(state.browser);
    const status = touchStatus({ isOpen: true });
    return { browser: state.browser, page, status };
  }

  let reachable = await isPort9222Reachable();
  const exePath = state.status.executablePath || detectChromeExecutablePath();

  if (!reachable) {
    if (!exePath) {
      throw new Error(
        'Không tìm thấy Chrome hoặc Edge trên Windows. Hãy cấu hình CHROME_EXECUTABLE_PATH trong .env.'
      );
    }
    fs.mkdirSync(DEFAULT_PROFILE_DIR, { recursive: true });

    const child = spawn(
      exePath,
      [
        '--remote-debugging-port=9222',
        `--user-data-dir=${DEFAULT_PROFILE_DIR}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--start-maximized',
        'about:blank',
      ],
      {
        detached: true,
        stdio: 'ignore',
      }
    );
    state.childPid = child.pid ?? null;
    child.unref();

    for (let i = 0; i < 24; i += 1) {
      await sleepMs(500);
      reachable = await isPort9222Reachable();
      if (reachable) break;
    }
    if (!reachable) {
      throw new Error(
        'Đã khởi chạy Chrome nhưng cổng Remote Debugging 9222 chưa phản hồi sau 12 giây.'
      );
    }
  }

  const browser = await puppeteer.connect({
    browserURL: 'http://127.0.0.1:9222',
    defaultViewport: null,
  });

  state.browser = browser;
  browser.on('disconnected', () => {
    state.browser = null;
    state.page = null;
    state.workerPages = [];
    touchStatus({
      isOpen: false,
      waitingForCaptcha: false,
      captchaMessage: '',
      currentActionText: 'Cửa sổ Chrome đã đóng',
    });
  });

  browser.on('targetcreated', (target) => {
    if (target.type() === 'page') {
      void target
        .page()
        .then((p) => {
          if (p) return attachZeroTouchFirewall(p);
        })
        .catch(() => {});
    }
  });

  const page = await ensureActivePage(browser);
  const status = touchStatus({
    isOpen: true,
    executablePath: exePath,
    profileDir: DEFAULT_PROFILE_DIR,
    paused: false,
    skipRequested: false,
    waitingForCaptcha: false,
    captchaMessage: '',
    activeEngineBadge: 'TURBO Sẵn sàng',
    currentSourceLabel: 'Chrome Cổng 9222 (Chế độ TURBO)',
    currentActionText: 'Đã bật CDP Network.setBlockedURLs chặn LinkedIn & quảng cáo',
  });

  await updateObserverHud(
    page,
    status.currentSourceLabel,
    status.currentActionText,
    `Tab song song: ${status.parallelTabs}`
  );

  return { browser, page, status };
}

export async function getChromeObserverStatus(): Promise<ChromeObserverStatus> {
  const state = getState();
  const reachable = await isPort9222Reachable();
  if (!reachable && state.status.isOpen) {
    state.browser = null;
    state.page = null;
    state.workerPages = [];
    return touchStatus({
      isOpen: false,
      waitingForCaptcha: false,
      captchaMessage: '',
    });
  }
  return { ...state.status, isOpen: reachable || Boolean(state.browser?.connected) };
}

export async function closeChromeObserver(): Promise<ChromeObserverStatus> {
  const state = getState();
  try {
    if (state.browser && state.browser.connected) {
      await state.browser.close();
    }
  } catch {
    if (state.childPid) {
      try {
        process.kill(state.childPid);
      } catch {
        // Ignore already-exited PID
      }
    }
  }
  state.browser = null;
  state.page = null;
  state.workerPages = [];
  state.childPid = null;
  return touchStatus({
    isOpen: false,
    paused: false,
    skipRequested: false,
    waitingForCaptcha: false,
    captchaMessage: '',
    currentUrl: '',
    activeEngineBadge: 'Đang đóng',
    currentActionText: 'Đã đóng cửa sổ Chrome 9222',
  });
}

export async function resetChromeProfile(): Promise<ChromeObserverStatus> {
  await closeChromeObserver();
  await sleepMs(1000);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      fs.rmSync(DEFAULT_PROFILE_DIR, { recursive: true, force: true });
      break;
    } catch {
      await sleepMs(400);
    }
  }

  touchStatus({
    googleWebCooldownUntil: 0,
    waitingForCaptcha: false,
    captchaMessage: '',
    activeEngineBadge: 'Hồ sơ mới',
  });

  const { status } = await launchOrConnectChrome();
  return touchStatus({
    ...status,
    currentActionText: 'Đã xóa Cookie/Profile cũ bị 403 và mở lại Chrome 9222 sạch sẽ.',
  });
}

export function setChromePaused(paused: boolean): ChromeObserverStatus {
  return touchStatus({
    paused,
    currentActionText: paused
      ? 'Đang tạm dừng quan sát trên Chrome'
      : 'Tiếp tục quét trực quan',
  });
}

export function requestSkipCurrentPage(): ChromeObserverStatus {
  return touchStatus({
    skipRequested: true,
    currentActionText: 'Đang bỏ qua trang hiện tại để chuyển tiếp...',
  });
}

export function consumeSkipFlag(): boolean {
  const state = getState();
  if (!state.status.skipRequested) return false;
  touchStatus({ skipRequested: false });
  return true;
}

export function isSkipRequested(): boolean {
  return getState().status.skipRequested;
}

export function setChromeSpeed(speedMode: ObserverSpeed): ChromeObserverStatus {
  return touchStatus({ speedMode });
}

export function setChromeParallelTabs(parallelTabs: ParallelTabCount): ChromeObserverStatus {
  return touchStatus({ parallelTabs });
}

export function getChromeParallelTabs(): ParallelTabCount {
  return getState().status.parallelTabs;
}

export function setChromeSearchMode(searchMode: SearchEngineMode): ChromeObserverStatus {
  return touchStatus({ searchMode });
}

export function getChromeSearchMode(): SearchEngineMode {
  return getState().status.searchMode;
}

export function setActiveEngineBadge(activeEngineBadge: string): ChromeObserverStatus {
  return touchStatus({ activeEngineBadge });
}

export function markGoogleWebBlockedCooldown(
  durationMs = 30 * 60 * 1000
): ChromeObserverStatus {
  return touchStatus({
    googleWebCooldownUntil: Date.now() + durationMs,
    waitingForCaptcha: false,
    captchaMessage: '',
    activeEngineBadge: '[Bing + Yahoo + Serper]',
    currentActionText:
      'Google Web chặn 403 -> Đã tự chuyển sang Bing + Yahoo + DuckDuckGo + Serper',
  });
}

export function clearGoogleWebCooldown(): ChromeObserverStatus {
  return touchStatus({ googleWebCooldownUntil: 0 });
}

export function isGoogleWebInCooldown(): boolean {
  return getState().status.googleWebCooldownUntil > Date.now();
}

export function nextPrimaryWebEngine(): 'BING' | 'YAHOO' {
  const st = getState();
  st.engineRotationCounter += 1;
  return st.engineRotationCounter % 2 === 1 ? 'BING' : 'YAHOO';
}

export function incrementSessionGmails(addedCount: number): ChromeObserverStatus {
  const state = getState();
  return touchStatus({
    sessionGmailsFound: state.status.sessionGmailsFound + Math.max(0, addedCount),
  });
}

export function incrementValidPagesScanned(delta = 1): ChromeObserverStatus {
  const state = getState();
  return touchStatus({
    sessionValidPagesScanned: state.status.sessionValidPagesScanned + Math.max(0, delta),
  });
}

export function incrementJunkPagesBailed(delta = 1): ChromeObserverStatus {
  const state = getState();
  return touchStatus({
    sessionJunkPagesBailed: state.status.sessionJunkPagesBailed + Math.max(0, delta),
  });
}

export async function waitWithControls(ms: number): Promise<'ok' | 'skip' | 'closed'> {
  if (ms <= 0) {
    const state = getState();
    if (!state.status.isOpen && !state.browser?.connected) return 'closed';
    if (state.status.skipRequested) return 'skip';
    while (getState().status.paused) {
      if (getState().status.skipRequested) return 'skip';
      await sleepMs(200);
    }
    return 'ok';
  }

  const step = 150;
  let elapsed = 0;
  while (elapsed < ms) {
    const state = getState();
    if (!state.status.isOpen && !state.browser?.connected) return 'closed';
    if (state.status.skipRequested) return 'skip';
    if (state.status.paused) {
      await sleepMs(200);
      continue;
    }
    const chunk = Math.min(step, ms - elapsed);
    await sleepMs(chunk);
    elapsed += chunk;
  }
  return getState().status.skipRequested ? 'skip' : 'ok';
}

export async function dwellAfterPage(foundNewGmail = false): Promise<'ok' | 'skip' | 'closed'> {
  const mode = getState().status.speedMode;
  if (mode === 'TURBO') {
    return waitWithControls(0);
  }
  if (mode === 'FAST') {
    return waitWithControls(foundNewGmail ? SPEED_DWELL_MS.FAST : 0);
  }
  return waitWithControls(SPEED_DWELL_MS.OBSERVE);
}

export const dwellAccordingToSpeed = dwellAfterPage;

export async function updateObserverHud(
  page: Page,
  sourceLabel: string,
  actionText: string,
  extraNote?: string,
  engineBadgeOverride?: string
): Promise<void> {
  const state = getState();
  const badge = engineBadgeOverride || state.status.activeEngineBadge || 'TURBO';
  touchStatus({
    currentSourceLabel: sourceLabel,
    currentActionText: actionText,
    ...(engineBadgeOverride ? { activeEngineBadge: engineBadgeOverride } : {}),
  });

  if (page.isClosed()) return;
  const totalSession = state.status.sessionGmailsFound;
  const validPages = state.status.sessionValidPagesScanned;
  const junkBailed = state.status.sessionJunkPagesBailed;
  const blockedCount = state.status.linkedinBlockedRequestsCount;
  const parallelTabs = state.status.parallelTabs;

  try {
    await page.evaluate(
      (payload) => {
        const HUD_ID = '__dh_visual_hud__';
        let el = document.getElementById(HUD_ID);
        if (!el) {
          el = document.createElement('div');
          el.id = HUD_ID;
          el.style.position = 'fixed';
          el.style.top = '10px';
          el.style.right = '10px';
          el.style.zIndex = '2147483647';
          el.style.maxWidth = '420px';
          el.style.backgroundColor = '#FFFFFF';
          el.style.border = '2px solid #1D4ED8';
          el.style.borderRadius = '8px';
          el.style.padding = '8px 12px';
          el.style.boxShadow = '0 4px 16px rgba(15, 23, 42, 0.16)';
          el.style.fontFamily = 'Segoe UI, Arial, sans-serif';
          el.style.fontSize = '12px';
          el.style.lineHeight = '1.4';
          el.style.color = '#0F172A';
          el.style.pointerEvents = 'none';
          document.documentElement.appendChild(el);
        }
        el.textContent = '';

        const header = document.createElement('div');
        header.style.fontWeight = '700';
        header.style.color = '#1D4ED8';
        header.style.marginBottom = '3px';
        header.textContent = `${payload.badge} ${payload.sourceLabel}`.trim();
        el.appendChild(header);

        const body = document.createElement('div');
        body.style.fontWeight = '500';
        body.style.color = '#0F172A';
        body.textContent = payload.actionText;
        el.appendChild(body);

        const meta = document.createElement('div');
        meta.style.marginTop = '4px';
        meta.style.fontSize = '11px';
        meta.style.color = '#475569';
        meta.textContent =
          `Tổng Gmail: ${payload.totalSession} | Trang hợp lệ: ${payload.validPages} | Cắt rác <20ms: ${payload.junkBailed} | Tab: ${payload.parallelTabs} | Chặn LinkedIn: ${payload.blockedCount}` +
          (payload.extraNote ? ` | ${payload.extraNote}` : '');
        el.appendChild(meta);
      },
      {
        badge,
        sourceLabel,
        actionText,
        totalSession,
        validPages,
        junkBailed,
        parallelTabs,
        blockedCount,
        extraNote: extraNote || '',
      }
    );
  } catch {
    // Ignore evaluation errors during rapid page transitions
  }
}

export async function safeNavigate(
  page: Page,
  url: string,
  sourceLabel: string,
  engineBadge?: string,
  timeoutMs = 5500
): Promise<{ ok: boolean; status: number }> {
  if (isBlockedLinkedinUrl(url)) {
    touchStatus({
      linkedinBlockedRequestsCount: getState().status.linkedinBlockedRequestsCount + 1,
      currentActionText: 'Tường lửa đã chặn điều hướng tới linkedin.com',
    });
    return { ok: false, status: 403 };
  }

  await attachZeroTouchFirewall(page);
  touchStatus({
    currentUrl: url,
    currentSourceLabel: sourceLabel,
    ...(engineBadge ? { activeEngineBadge: engineBadge } : {}),
    currentActionText: `Đang tải nhanh: ${url.slice(0, 75)}`,
  });

  try {
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    const status = response?.status() ?? 0;
    const landedUrl = page.url();

    if (isBlockedLinkedinUrl(landedUrl)) {
      touchStatus({
        linkedinBlockedRequestsCount: getState().status.linkedinBlockedRequestsCount + 1,
        currentActionText: 'Phát hiện chuyển hướng sang linkedin.com - đã hủy ngay',
      });
      await page.goto('about:blank').catch(() => {});
      return { ok: false, status: 403 };
    }

    touchStatus({
      currentUrl: landedUrl,
      sessionPagesVisited: getState().status.sessionPagesVisited + 1,
    });
    return { ok: status === 0 || status < 400, status };
  } catch {
    return { ok: false, status: 0 };
  }
}

export const safeGoto = safeNavigate;

export function detectBlockedSignal(input: {
  httpStatus: number;
  url: string;
  bodyText: string;
}): boolean {
  if (input.httpStatus === 403 || input.httpStatus === 429) {
    return true;
  }
  const urlLower = (input.url || '').toLowerCase();
  if (/\/sorry(?:\/|\?|$)/i.test(urlLower)) {
    return true;
  }
  const lower = (input.bodyText || '').toLowerCase();
  const blockPhrases = [
    "403. that's an error",
    '403. that’s an error',
    'does not have permission to get url',
    'our systems have detected unusual traffic',
    'unusual traffic from your computer network',
    'lưu lượng truy cập bất thường',
  ];
  return blockPhrases.some((phrase) => lower.includes(phrase));
}

export async function isSearchEngineBlocked(page: Page, httpStatus: number): Promise<boolean> {
  if (httpStatus === 403 || httpStatus === 429) return true;
  try {
    const url = page.url();
    const diag = await page.evaluate(() => {
      const hasCaptchaDom =
        Boolean(document.querySelector('#captcha-form')) ||
        Boolean(document.querySelector('iframe[src*="recaptcha"]')) ||
        Boolean(document.querySelector('iframe[title*="reCAPTCHA"]'));
      const bodyText = (document.body?.innerText || '').slice(0, 2500);
      return { hasCaptchaDom, bodyText };
    });
    if (diag.hasCaptchaDom) return true;
    return detectBlockedSignal({ httpStatus, url, bodyText: diag.bodyText });
  } catch {
    return false;
  }
}

export interface SearchSerpCard {
  title: string;
  link: string;
  snippet: string;
}

export interface FastSerpReadResult {
  ok: boolean;
  status: number;
  blocked: boolean;
  engineUsed: WebSearchEngine;
  currentUrl: string;
  hasNoResultsBanner: boolean;
  bannerText: string;
  cards: SearchSerpCard[];
  html: string;
}

export function unwrapSearchRedirectUrl(rawUrl: string): string {
  if (!rawUrl) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();

    // Bing click wrapper: bing.com/ck/a?...&u=a1<base64url>
    if (host.endsWith('bing.com') && parsed.pathname.startsWith('/ck/')) {
      const uParam = parsed.searchParams.get('u') || '';
      if (uParam.startsWith('a1') && uParam.length > 4) {
        const b64 = uParam.slice(2).replace(/-/g, '+').replace(/_/g, '/');
        const decoded = Buffer.from(b64, 'base64').toString('utf8');
        if (/^https?:\/\//i.test(decoded)) {
          return decoded;
        }
      }
    }

    // Yahoo redirect wrapper: r.search.yahoo.com/.../RU=<encoded>/RK=...
    if (host.includes('search.yahoo.com') && parsed.pathname.includes('/RU=')) {
      const ruMatch = parsed.pathname.match(/\/RU=([^/]+)/);
      if (ruMatch?.[1]) {
        const decoded = decodeURIComponent(ruMatch[1]);
        if (/^https?:\/\//i.test(decoded)) {
          return decoded;
        }
      }
    }

    // DuckDuckGo redirect wrapper: /l/?uddg=<encoded>
    if (host.includes('duckduckgo.com') && parsed.searchParams.has('uddg')) {
      const decoded = parsed.searchParams.get('uddg') || '';
      if (/^https?:\/\//i.test(decoded)) {
        return decoded;
      }
    }
  } catch {
    // Keep original URL on parse failure
  }
  return rawUrl;
}

function buildDirectSerpUrl(
  engine: Exclude<WebSearchEngine, 'GOOGLE'>,
  queryText: string,
  pageNumber: number
): string {
  const offset = Math.max(0, pageNumber - 1) * 10;
  if (engine === 'BING') {
    return `https://www.bing.com/search?q=${encodeURIComponent(queryText)}&setlang=vi&cc=VN${
      offset > 0 ? `&first=${offset + 1}` : ''
    }`;
  }
  if (engine === 'YAHOO') {
    return `https://vn.search.yahoo.com/search?p=${encodeURIComponent(queryText)}${
      offset > 0 ? `&b=${offset + 1}` : ''
    }`;
  }
  return `https://html.duckduckgo.com/html/?q=${encodeURIComponent(queryText)}`;
}

const SERP_READY_SELECTOR: Record<WebSearchEngine, string> = {
  BING: '#b_results, .b_no',
  YAHOO: '#web, .compPagination, .algo',
  DUCKDUCKGO: '#links, .result',
  GOOGLE: '#search, #rso',
};

/**
 * TURBO SERP Reader:
 * Navigates directly via domcontentloaded (5500ms timeout), NEVER scrolls on SERP,
 * NEVER types character-by-character, and extracts all SERP diagnostics in 1 evaluate (<15ms).
 */
export async function fastOpenAndReadSerp(
  page: Page,
  engine: WebSearchEngine,
  queryText: string,
  options: { pageNumber?: number; sourceLabel: string }
): Promise<FastSerpReadResult> {
  const badge = ENGINE_DISPLAY_BADGES[engine];
  const pageNumber = Math.max(1, options.pageNumber ?? 1);
  setActiveEngineBadge(badge);

  let status = 200;
  if (engine === 'GOOGLE') {
    // Only navigate to homepage when Google fallback is explicitly tried, fill DOM input instantly
    if (pageNumber === 1) {
      const nav = await safeNavigate(
        page,
        'https://www.google.com/?hl=vi',
        options.sourceLabel,
        badge,
        5500
      );
      status = nav.status;
      if (await isSearchEngineBlocked(page, status)) {
        return {
          ok: false,
          status: status || 403,
          blocked: true,
          engineUsed: engine,
          currentUrl: page.url(),
          hasNoResultsBanner: false,
          bannerText: '',
          cards: [],
          html: '',
        };
      }
      const submitted = await page
        .evaluate((q) => {
          const input = document.querySelector('textarea[name="q"], input[name="q"]') as
            | HTMLInputElement
            | HTMLTextAreaElement
            | null;
          if (!input || !input.form) return false;
          input.value = q;
          input.form.submit();
          return true;
        }, queryText)
        .catch(() => false);
      if (submitted) {
        await page
          .waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 5500 })
          .catch(() => null);
      }
    } else {
      const nextBtn = await page.$('#pnnext');
      if (!nextBtn) {
        return {
          ok: false,
          status: 0,
          blocked: false,
          engineUsed: engine,
          currentUrl: page.url(),
          hasNoResultsBanner: true,
          bannerText: '',
          cards: [],
          html: '',
        };
      }
      await Promise.all([
        page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 5500 }).catch(() => null),
        nextBtn.click(),
      ]);
    }
  } else {
    const targetUrl = buildDirectSerpUrl(engine, queryText, pageNumber);
    const nav = await safeNavigate(page, targetUrl, options.sourceLabel, badge, 5500);
    status = nav.status;
  }

  await page.waitForSelector(SERP_READY_SELECTOR[engine], { timeout: 2000 }).catch(() => null);

  if (await isSearchEngineBlocked(page, status)) {
    return {
      ok: false,
      status: status || 403,
      blocked: true,
      engineUsed: engine,
      currentUrl: page.url(),
      hasNoResultsBanner: false,
      bannerText: '',
      cards: [],
      html: '',
    };
  }

  // Single-shot fast DOM read (< 15ms), NO scrolling on SERP
  const [domSnap, html] = await Promise.all([
    page
      .evaluate((eng) => {
        const cards: Array<{ title: string; link: string; snippet: string }> = [];
        const noEl = document.querySelector('.b_no, #sp_requery, .msg.error, .no-results');
        const bannerNodes = Array.from(
          document.querySelectorAll('.b_no, .b_ans.b_top, #sp_requery, .sc_error, .compText')
        );
        const bannerText = bannerNodes
          .map((n) => (n.textContent || '').trim())
          .join(' | ')
          .slice(0, 600);

        if (eng === 'BING') {
          const containers = Array.from(document.querySelectorAll('li.b_algo'));
          for (const box of containers) {
            const linkEl = box.querySelector('h2 a[href]') as HTMLAnchorElement | null;
            if (!linkEl) continue;
            const snippetEl = box.querySelector('.b_caption p, .b_caption, p');
            cards.push({
              title: (linkEl.textContent || '').trim(),
              link: linkEl.href,
              snippet: (snippetEl?.textContent || box.textContent || '').trim().slice(0, 450),
            });
          }
        } else if (eng === 'YAHOO') {
          const containers = Array.from(
            document.querySelectorAll('div.algo, div.Sr, li div.dd.algo')
          );
          for (const box of containers) {
            const linkEl = box.querySelector('h3 a[href], a.ac-algo[href], a[href^="http"]') as
              | HTMLAnchorElement
              | null;
            const titleEl = box.querySelector('h3, h2');
            if (!linkEl) continue;
            const snippetEl = box.querySelector('.compText, p');
            cards.push({
              title: (titleEl?.textContent || linkEl.textContent || '').trim(),
              link: linkEl.href,
              snippet: (snippetEl?.textContent || box.textContent || '').trim().slice(0, 450),
            });
          }
        } else if (eng === 'DUCKDUCKGO') {
          const containers = Array.from(
            document.querySelectorAll('div.result, article[data-testid="result"]')
          );
          for (const box of containers) {
            const linkEl = box.querySelector('a.result__a[href], a[data-testid="result-title-a"]') as
              | HTMLAnchorElement
              | null;
            if (!linkEl) continue;
            const snippetEl = box.querySelector('.result__snippet, [data-result="snippet"]');
            cards.push({
              title: (linkEl.textContent || '').trim(),
              link: linkEl.href,
              snippet: (snippetEl?.textContent || box.textContent || '').trim().slice(0, 450),
            });
          }
        } else {
          const containers = Array.from(document.querySelectorAll('div.g, div.MjjYud'));
          for (const box of containers) {
            const linkEl = box.querySelector('a[href^="http"]') as HTMLAnchorElement | null;
            const titleEl = box.querySelector('h3');
            if (!linkEl || !titleEl) continue;
            const href = linkEl.href;
            if (!href || href.includes('google.com')) continue;
            const snippetEl = box.querySelector('div.VwiC3b, span.aCOpRe, div[data-sncf]');
            cards.push({
              title: (titleEl.textContent || '').trim(),
              link: href,
              snippet: (snippetEl?.textContent || box.textContent || '').trim().slice(0, 450),
            });
          }
        }

        return {
          hasNoResultsBanner: Boolean(noEl),
          bannerText,
          cards,
        };
      }, engine)
      .catch(() => ({ hasNoResultsBanner: false, bannerText: '', cards: [] })),
    page.content().catch(() => ''),
  ]);

  const cards: SearchSerpCard[] = domSnap.cards.map((c) => ({
    title: c.title,
    link: unwrapSearchRedirectUrl(c.link),
    snippet: c.snippet,
  }));

  return {
    ok: true,
    status,
    blocked: false,
    engineUsed: engine,
    currentUrl: page.url(),
    hasNoResultsBanner: domSnap.hasNoResultsBanner,
    bannerText: domSnap.bannerText,
    cards,
    html,
  };
}

/**
 * TURBO Detail Page Reveal:
 * Instant jump to bottom (0ms smooth delay) + synchronous click on public contact buttons,
 * waits max 120ms only when buttons were clicked.
 */
export async function fastRevealDetailPage(page: Page): Promise<void> {
  if (page.isClosed()) return;
  try {
    const clickedCount = await page.evaluate(() => {
      window.scrollTo(0, document.body?.scrollHeight || 2000);
      const revealPatterns = [
        'hiện email',
        'xem email',
        'xem liên hệ',
        'xem thông tin liên hệ',
        'hiện thông tin',
      ];
      const forbidPatterns = ['đăng nhập', 'login', 'đăng ký', 'register', 'linkedin'];
      const candidates = Array.from(
        document.querySelectorAll('button, a[role="button"], span[role="button"], .btn')
      );
      let clicked = 0;
      for (const el of candidates) {
        if (clicked >= 3) break;
        const text = (el.textContent || '').trim().toLowerCase();
        if (!text || text.length > 45) continue;
        if (forbidPatterns.some((f) => text.includes(f))) continue;
        if (revealPatterns.some((r) => text.includes(r))) {
          const href = el.getAttribute('href') || '';
          if (href && /^https?:\/\//i.test(href) && !href.startsWith(window.location.origin)) {
            continue;
          }
          (el as HTMLElement).click();
          clicked += 1;
        }
      }
      return clicked;
    });

    if (clickedCount > 0) {
      await sleepMs(120);
    }
  } catch {
    // Ignore transient DOM detachment
  }
}

export async function highlightGmailsInDom(page: Page, gmails: string[]): Promise<number> {
  if (gmails.length === 0 || page.isClosed()) return 0;
  const targets = Array.from(new Set(gmails.map((g) => g.toLowerCase().trim())));

  try {
    return await page.evaluate((emailList) => {
      let count = 0;
      const seen = new Set<HTMLElement>();

      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let node: Node | null;
      while ((node = walker.nextNode()) !== null) {
        const text = (node.textContent || '').toLowerCase();
        if (!text.includes('@')) continue;
        if (emailList.some((em) => text.includes(em))) {
          const parent = node.parentElement;
          if (parent && parent.id !== '__dh_visual_hud__' && !seen.has(parent)) {
            seen.add(parent);
            parent.style.outline = '3px solid #16A34A';
            parent.style.backgroundColor = '#DCFCE7';
            parent.style.color = '#0F172A';
            parent.style.borderRadius = '4px';
            parent.style.padding = '1px 4px';
            count += 1;
          }
        }
      }

      const mailLinks = Array.from(document.querySelectorAll('a[href^="mailto:"]'));
      for (const a of mailLinks) {
        const href = (a.getAttribute('href') || '').toLowerCase();
        if (emailList.some((em) => href.includes(em))) {
          const el = a as HTMLElement;
          if (!seen.has(el)) {
            seen.add(el);
            el.style.outline = '3px solid #16A34A';
            el.style.backgroundColor = '#DCFCE7';
            el.style.color = '#0F172A';
            el.style.borderRadius = '4px';
            count += 1;
          }
        }
      }

      return count;
    }, targets);
  } catch {
    return 0;
  }
}

export async function waitIfGoogleCaptcha(page: Page, sourceLabel: string): Promise<boolean> {
  const blocked = await isSearchEngineBlocked(page, 200);
  if (!blocked) return true;
  await updateObserverHud(
    page,
    sourceLabel,
    'Phát hiện chặn/CAPTCHA -> Bỏ qua nguồn này để chuyển tiếp tức thì...'
  );
  return false;
}
