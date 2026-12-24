import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';
import { sleep, withHardTimeout } from '@/lib/async-queue';
import { diagnosticLogger } from '@/lib/diagnostic-logger';

export const TVVN_PERSISTENT_PROFILE_DIR = path.join(
  os.tmpdir(),
  'duc-hoa-tvvn-cf-persistent-9222'
);
const TEMP_CHROME_PROFILE_DIR = TVVN_PERSISTENT_PROFILE_DIR;

export function isCloudflareChallengeHtml(status: number, html: string): boolean {
  const text = html || '';
  if (
    /Attention Required!\s*\|\s*Cloudflare|Sorry,\s*you have been blocked|cf-error-details|Enable JavaScript and cookies to continue|Just a moment\.\.\.|cf-turnstile|challenges\.cloudflare\.com|checking your browser/i.test(
      text
    )
  ) {
    return true;
  }
  return status === 403 && /cloudflare|__cf_chl/i.test(text);
}

export interface TempChromeStatus {
  isOpen: boolean;
  port: number;
  profileDir: string;
  currentUrl: string;
  lastAction: string;
}

interface TempChromeState {
  browser: Browser | null;
  page: Page | null;
  childPid: number | null;
  launchLock: Promise<{ browser: Browser; page: Page }> | null;
  navLock: Promise<void>;
  observerKeepOpen: boolean;
  lastMirrorAtMs: number;
  mirrorBusy: boolean;
  status: TempChromeStatus;
}

const globalChrome = globalThis as unknown as {
  __tv247TempChrome?: TempChromeState;
};

function getChromeState(): TempChromeState {
  if (!globalChrome.__tv247TempChrome) {
    globalChrome.__tv247TempChrome = {
      browser: null,
      page: null,
      childPid: null,
      launchLock: null,
      navLock: Promise.resolve(),
      observerKeepOpen: false,
      lastMirrorAtMs: 0,
      mirrorBusy: false,
      status: {
        isOpen: false,
        port: 9222,
        profileDir: TEMP_CHROME_PROFILE_DIR,
        currentUrl: '',
        lastAction: 'Đang dùng HTTP Fetch siêu nhẹ (chưa mở Chrome)',
      },
    };
  }
  return globalChrome.__tv247TempChrome;
}

export function isChromeObserverKeepOpen(): boolean {
  return Boolean(getChromeState().observerKeepOpen);
}

export function setChromeObserverKeepOpen(val: boolean): void {
  getChromeState().observerKeepOpen = Boolean(val);
}

function detectWindowsChromePath(): string | null {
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

  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {
      // Ignore permission probes
    }
  }
  return null;
}

async function isPort9222Open(): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200);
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

export async function getTempChromeStatus(): Promise<TempChromeStatus> {
  const st = getChromeState();
  const open = await isPort9222Open();
  if (!open && st.status.isOpen) {
    st.browser = null;
    st.page = null;
    st.status.isOpen = false;
    st.status.lastAction = 'Chrome 9222 đã đóng';
  }
  return { ...st.status, isOpen: open || Boolean(st.browser?.connected) };
}

export async function launchOrConnectTempChrome(preferredHostSuffix?: string): Promise<{
  browser: Browser;
  page: Page;
}> {
  const st = getChromeState();
  if (st.launchLock) return st.launchLock;

  const pickPreferredPage = (pages: Page[]): Page | undefined => {
    if (pages.length === 0) return undefined;
    if (preferredHostSuffix) {
      const cleanSuffix = preferredHostSuffix.toLowerCase().replace(/^www\./, '');
      const matched = pages.find((p) => {
        try {
          const host = new URL(p.url()).hostname.toLowerCase().replace(/^www\./, '');
          return host === cleanSuffix || host.endsWith(`.${cleanSuffix}`);
        } catch {
          return false;
        }
      });
      if (matched) return matched;
    }
    return pages[0];
  };

  const start = async () => {
    if (st.browser && st.browser.connected && st.page && !st.page.isClosed()) {
      const openPages = (await st.browser.pages().catch(() => [])).filter((p) => !p.isClosed());
      const preferred = pickPreferredPage(openPages);
      if (preferred) st.page = preferred;
      st.status.isOpen = true;
      return { browser: st.browser, page: st.page };
    }

    let reachable = await isPort9222Open();
    if (!reachable) {
      const exePath = detectWindowsChromePath();
      if (!exePath) {
        throw new Error(
          'Không tìm thấy Chrome/Edge trên Windows. Hãy cấu hình CHROME_EXECUTABLE_PATH trong .env.'
        );
      }
      fs.mkdirSync(TEMP_CHROME_PROFILE_DIR, { recursive: true });

      const child = spawn(
        exePath,
        [
          '--remote-debugging-port=9222',
          `--user-data-dir=${TVVN_PERSISTENT_PROFILE_DIR}`,
          '--disk-cache-size=1',
          '--media-cache-size=1',
          '--no-first-run',
          '--no-default-browser-check',
          '--start-maximized',
          'about:blank',
        ],
        { detached: true, stdio: 'ignore' }
      );
      st.childPid = child.pid ?? null;
      child.unref();

      for (let i = 0; i < 20; i += 1) {
        await new Promise((r) => setTimeout(r, 500));
        reachable = await isPort9222Open();
        if (reachable) break;
      }
      if (!reachable) {
        throw new Error('Cổng Chrome 9222 không phản hồi sau 10 giây.');
      }
    }

    const browser = await puppeteer.connect({
      browserURL: 'http://127.0.0.1:9222',
      defaultViewport: null,
      acceptInsecureCerts: true,
    });

    browser.on('disconnected', () => {
      st.browser = null;
      st.page = null;
      st.status.isOpen = false;
      st.status.lastAction = 'Cửa sổ Chrome 9222 đã đóng';
    });

    const pages = (await browser.pages()).filter((p) => !p.isClosed());
    const page = pickPreferredPage(pages) || (await browser.newPage());

    st.browser = browser;
    st.page = page;
    st.status.isOpen = true;
    st.status.lastAction = 'Đã kết nối Chrome 9222 (Profile tạm ngoài dự án)';
    return { browser, page };
  };

  st.launchLock = start().finally(() => {
    st.launchLock = null;
  });

  return st.launchLock;
}

export async function updateTempChromeHud(text: string): Promise<void> {
  const st = getChromeState();
  if (!st.page || st.page.isClosed()) return;
  try {
    await st.page.evaluate((label: string) => {
      if (!document.body) return;
      let box = document.getElementById('tv247-observer-hud');
      if (!box) {
        box = document.createElement('div');
        box.id = 'tv247-observer-hud';
        box.style.position = 'fixed';
        box.style.top = '12px';
        box.style.right = '12px';
        box.style.zIndex = '2147483647';
        box.style.maxWidth = '360px';
        box.style.padding = '8px 12px';
        box.style.borderRadius = '8px';
        box.style.background = '#FFFFFF';
        box.style.color = '#0F172A';
        box.style.border = '1px solid #1D4ED8';
        box.style.boxShadow = '0 4px 12px rgba(15, 23, 42, 0.14)';
        box.style.fontFamily = 'system-ui, -apple-system, sans-serif';
        box.style.fontSize = '12px';
        box.style.fontWeight = '600';
        document.body.appendChild(box);
      }
      box.textContent = label;
    }, text);
  } catch {
    // Ignore transient frame detach errors
  }
}

export async function closeAndCleanTempChrome(): Promise<TempChromeStatus> {
  const st = getChromeState();
  try {
    if (st.browser && st.browser.connected) {
      await st.browser.close();
    }
  } catch {
    if (st.childPid) {
      try {
        process.kill(st.childPid);
      } catch {
        // Ignore already-closed PID
      }
    }
  }

  st.browser = null;
  st.page = null;
  st.childPid = null;
  st.observerKeepOpen = false;
  st.mirrorBusy = false;

  // Preserve TVVN_PERSISTENT_PROFILE_DIR in os.tmpdir() so cf_clearance survives restarts
  st.status.isOpen = false;
  st.status.currentUrl = '';
  st.status.lastAction = 'Đã đóng Chrome 9222 (giữ lại hồ sơ cookie cf_clearance tại os.tmpdir())';
  diagnosticLogger.log({
    level: 'INFO',
    lane: 'CHROME_9222',
    source: 'CHROME_9222',
    code: 'CHROME_CLOSED',
    message: 'Đã đóng cửa sổ Chrome 9222 (bảo toàn hồ sơ cookie cf_clearance tại os.tmpdir()).',
  });
  return { ...st.status };
}

export async function closeTempChrome9222IfRunning(): Promise<boolean> {
  const st = getChromeState();
  const open = await isPort9222Open();
  if (!open && !st.browser?.connected && !st.childPid) {
    return false;
  }
  await closeAndCleanTempChrome().catch(() => {});
  return true;
}

export async function fetchHtmlViaTempChrome(
  url: string,
  options: { timeoutMs?: number; actionLabel?: string; preferredHostSuffix?: string } = {}
): Promise<{ ok: boolean; status: number; finalUrl: string; body: string; error?: string }> {
  const st = getChromeState();
  const prevLock = st.navLock || Promise.resolve();
  let releaseLock!: () => void;
  st.navLock = new Promise<void>((res) => {
    releaseLock = res;
  });

  await prevLock.catch(() => {});

  try {
    const { page } = await launchOrConnectTempChrome(options.preferredHostSuffix);
    const navTimeout = Math.min(Math.max(3000, options.timeoutMs ?? 15000), 25000);

    st.status.currentUrl = url;
    st.status.lastAction = options.actionLabel || `Đang mở ${url.slice(0, 70)}`;

    const resetErrorTab = async () => {
      try {
        await page.evaluate(() => window.stop()).catch(() => {});
        await withHardTimeout(
          page.goto('about:blank', { waitUntil: 'domcontentloaded', timeout: 1000 }),
          1000
        ).catch(() => {});
        st.status.currentUrl = 'about:blank';
        st.status.lastAction = 'Đã cắt tab lỗi và đưa về trạng thái chờ';
      } catch {
        // ignore tab reset errors
      }
    };

    try {
      const navResult = await withHardTimeout(
        (async () => {
          const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: navTimeout });
          const status = res?.status() ?? 200;
          const finalUrl = page.url();
          if (finalUrl.startsWith('chrome-error://')) {
            await resetErrorTab();
            return {
              ok: false,
              status: 0,
              finalUrl: url,
              body: '',
              error: 'CHROME_ERROR_PAGE',
            };
          }
          await updateTempChromeHud(options.actionLabel || finalUrl.slice(0, 70));
          const html = await page.content().catch(() => '');
          st.status.currentUrl = finalUrl;
          return {
            ok: status >= 200 && status < 400 && html.length > 0,
            status,
            finalUrl,
            body: html,
          };
        })(),
        navTimeout + 1000,
        () => {
          void page.evaluate(() => window.stop()).catch(() => {});
        }
      );
      return navResult;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Lỗi tải trang Chrome';
      const curUrl = page.url();
      const isHardError =
        curUrl.startsWith('chrome-error://') ||
        /ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_|ERR_ADDRESS_UNREACHABLE/i.test(errMsg);

      if (!isHardError) {
        await page.evaluate(() => window.stop()).catch(() => {});
        const rescuedHtml = await withHardTimeout(
          page.content().catch(() => ''),
          1500,
          undefined,
          ''
        ).catch(() => '');
        if (rescuedHtml.length > 1500) {
          await updateTempChromeHud(options.actionLabel || curUrl || url.slice(0, 70));
          st.status.currentUrl = curUrl || url;
          return { ok: true, status: 200, finalUrl: curUrl || url, body: rescuedHtml };
        }
      }

      if (isHardError || /HARD_TIMEOUT/i.test(errMsg)) {
        await resetErrorTab();
        return {
          ok: false,
          status: 0,
          finalUrl: url,
          body: '',
          error: errMsg,
        };
      }

      const html = await withHardTimeout(
        page.content().catch(() => ''),
        1000,
        undefined,
        ''
      ).catch(() => '');
      if (html.length > 500) {
        return { ok: true, status: 200, finalUrl: curUrl, body: html };
      }
      return {
        ok: false,
        status: 0,
        finalUrl: curUrl || url,
        body: '',
        error: errMsg,
      };
    }
  } finally {
    releaseLock();
  }
}

export async function openUrlInTempChrome(
  url: string,
  actionLabel?: string
): Promise<TempChromeStatus> {
  const { page } = await launchOrConnectTempChrome();
  const st = getChromeState();
  st.status.currentUrl = url;
  st.status.lastAction = actionLabel || `Đang mở trang đăng nhập ${url}`;
  try {
    await page.bringToFront().catch(() => {});
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15000 });
    st.status.currentUrl = page.url();
  } catch {
    st.status.currentUrl = page.url() || url;
  }
  return { ...st.status, isOpen: true };
}

export async function captureCookiesFromTempChromeAndClose(
  domainUrl: string,
  hostSuffix: string
): Promise<{
  cookieHeader: string;
  userAgent: string;
  cookieCount: number;
  cookieNames: string[];
}> {
  const open = await isPort9222Open();
  if (!open) {
    throw new Error(
      'Cổng Chrome 9222 chưa mở. Hãy bấm "1. Mở Chrome 9222 Đăng Nhập VBC" và hoàn tất đăng nhập trước.'
    );
  }

  const { page } = await launchOrConnectTempChrome();
  const cdp = await page.createCDPSession();
  let cookieHeader = '';
  let cookieCount = 0;
  let cookieNames: string[] = [];
  let userAgent = '';

  try {
    const res = (await cdp.send('Network.getCookies', {
      urls: [domainUrl],
    })) as {
      cookies?: Array<{ name: string; value: string; domain?: string }>;
    };

    const suffix = hostSuffix.toLowerCase().replace(/^\./, '');
    const matched = (res.cookies || []).filter((c) => {
      const dom = (c.domain || '').toLowerCase().replace(/^\./, '');
      return !dom || dom === suffix || dom.endsWith(`.${suffix}`);
    });

    cookieCount = matched.length;
    cookieNames = matched.map((c) => c.name);
    cookieHeader = matched.map((c) => `${c.name}=${c.value}`).join('; ');
    userAgent = await page.evaluate(() => navigator.userAgent).catch(() => '');
  } finally {
    await cdp.detach().catch(() => {});
    const st = getChromeState();
    let closedOnlyAuthTab = false;
    if (st.browser && st.browser.connected) {
      const openPages = (await st.browser.pages().catch(() => [])).filter((p) => !p.isClosed());
      const suffix = hostSuffix.toLowerCase().replace(/^\./, '');
      const otherPages = openPages.filter((p) => {
        try {
          const h = new URL(p.url()).hostname.toLowerCase().replace(/^www\./, '');
          return h !== suffix && !h.endsWith(`.${suffix}`) && !p.url().startsWith('about:blank');
        } catch {
          return false;
        }
      });
      if (otherPages.length > 0) {
        const authPages = openPages.filter((p) => !otherPages.includes(p));
        for (const ap of authPages) {
          await ap.close().catch(() => {});
        }
        st.page = otherPages[0];
        st.status.currentUrl = otherPages[0].url();
        st.status.lastAction = 'Đã đóng tab VBC và giữ lại tab Chrome 9222 đang mở';
        closedOnlyAuthTab = true;
      }
    }
    if (!closedOnlyAuthTab) {
      await closeAndCleanTempChrome();
    }
  }

  return {
    cookieHeader,
    userAgent,
    cookieCount,
    cookieNames,
  };
}

export async function highlightGmailsOnTempChrome(emails: string[]): Promise<void> {
  const st = getChromeState();
  if (!st.page || st.page.isClosed() || emails.length === 0) return;
  const targets = emails.map((e) => e.toLowerCase());
  try {
    await st.page.evaluate((list) => {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let node: Node | null;
      while ((node = walker.nextNode()) !== null) {
        const text = (node.textContent || '').toLowerCase();
        if (text.includes('@') && list.some((em) => text.includes(em))) {
          const parent = node.parentElement;
          if (parent) {
            parent.style.outline = '3px solid #16A34A';
            parent.style.backgroundColor = '#DCFCE7';
            parent.style.color = '#0F172A';
            parent.style.borderRadius = '4px';
          }
        }
      }
    }, targets);
  } catch {
    // Ignore transient DOM detachment
  }
}

export async function isTvvnChromeBridgeReady(): Promise<{
  open: boolean;
  hasTvvnTab: boolean;
  currentUrl: string;
  profileDir: string;
}> {
  const open = await isPort9222Open();
  if (!open) {
    return {
      open: false,
      hasTvvnTab: false,
      currentUrl: '',
      profileDir: TVVN_PERSISTENT_PROFILE_DIR,
    };
  }
  try {
    const res = await fetch('http://127.0.0.1:9222/json/list', {
      method: 'GET',
      cache: 'no-store',
    });
    if (!res.ok) {
      return {
        open: true,
        hasTvvnTab: false,
        currentUrl: '',
        profileDir: TVVN_PERSISTENT_PROFILE_DIR,
      };
    }
    const tabs = (await res.json()) as Array<{ type?: string; url?: string }>;
    const tvvnTab = tabs.find(
      (t) =>
        t.type === 'page' &&
        typeof t.url === 'string' &&
        /(?:trangvangvietnam\.com|yellowpages\.vn)/i.test(t.url)
    );
    return {
      open: true,
      hasTvvnTab: Boolean(tvvnTab),
      currentUrl: tvvnTab?.url || '',
      profileDir: TVVN_PERSISTENT_PROFILE_DIR,
    };
  } catch {
    return {
      open: true,
      hasTvvnTab: false,
      currentUrl: '',
      profileDir: TVVN_PERSISTENT_PROFILE_DIR,
    };
  }
}

export async function isTvvnBridgeOpen(): Promise<boolean> {
  const ready = await isTvvnChromeBridgeReady();
  return ready.open;
}

export function shouldCloseChrome9222OnStart(params: {
  useChrome9222?: boolean;
  observerKeepOpen?: boolean;
  sources?: string[];
  allowTvvnCfBridge?: boolean;
  tvvnBridgeAlreadyOpen?: boolean;
}): boolean {
  if (params.useChrome9222 === true) return false;
  if (params.observerKeepOpen === true) return false;
  const includesTvvn = Array.isArray(params.sources) && params.sources.includes('TRANGVANGVIETNAM');
  if (includesTvvn && params.allowTvvnCfBridge !== false) return false;
  if (includesTvvn && params.tvvnBridgeAlreadyOpen === true) return false;
  return true;
}

export async function openObserverChrome(
  url = 'https://diachidoanhnghiep.com/',
  hudText = 'Chrome 9222 đã mở sẵn sàng quan sát trực tiếp'
): Promise<TempChromeStatus> {
  const st = getChromeState();
  st.observerKeepOpen = true;
  const status = await openUrlInTempChrome(url, hudText);
  await updateTempChromeHud(hudText);
  return { ...status, isOpen: true };
}

export function mirrorObserverUrlNonBlocking(params: {
  url?: string;
  hudTitle: string;
  statsLine: string;
  recentEmails?: string[];
}): void {
  const st = getChromeState();
  if (st.mirrorBusy) return;
  st.mirrorBusy = true;

  void (async () => {
    try {
      const open = await isPort9222Open();
      if (!open) return;

      const { page } = await launchOrConnectTempChrome();
      if (!page || page.isClosed()) return;

      const curUrl = page.url() || '';
      const isHoldingTvvnBridge = /(?:trangvangvietnam\.com|yellowpages\.vn)/i.test(curUrl);
      const now = Date.now();
      const canNavigate =
        Boolean(params.url) &&
        !isHoldingTvvnBridge &&
        now - st.lastMirrorAtMs >= 2500 &&
        params.url !== curUrl;

      if (canNavigate && params.url) {
        st.lastMirrorAtMs = now;
        st.status.currentUrl = params.url;
        st.status.lastAction = params.hudTitle;
        await page
          .goto(params.url, { waitUntil: 'domcontentloaded', timeout: 10000 })
          .catch(() => {});
      }

      const emails = (params.recentEmails || []).filter(Boolean).slice(0, 4);
      const hudLines = [
        params.hudTitle,
        params.statsLine,
        ...(emails.length > 0 ? [`Email mới: ${emails.join(' | ')}`] : []),
      ];
      await page
        .evaluate((lines: string[]) => {
          if (!document.body) return;
          let box = document.getElementById('tv247-observer-hud');
          if (!box) {
            box = document.createElement('div');
            box.id = 'tv247-observer-hud';
            box.style.position = 'fixed';
            box.style.top = '12px';
            box.style.right = '12px';
            box.style.zIndex = '2147483647';
            box.style.maxWidth = '380px';
            box.style.padding = '10px 14px';
            box.style.borderRadius = '10px';
            box.style.background = 'rgba(255, 255, 255, 0.96)';
            box.style.color = '#0F172A';
            box.style.border = '1.5px solid #1D4ED8';
            box.style.boxShadow = '0 6px 18px rgba(15, 23, 42, 0.16)';
            box.style.fontFamily = 'system-ui, -apple-system, sans-serif';
            box.style.fontSize = '12px';
            box.style.lineHeight = '1.45';
            document.body.appendChild(box);
          }
          box.textContent = '';
          lines.forEach((line, idx) => {
            const row = document.createElement('div');
            row.style.fontWeight = idx === 0 ? '700' : '500';
            row.style.color = idx === 0 ? '#1D4ED8' : idx === 1 ? '#0F172A' : '#15803D';
            row.style.wordBreak = 'break-word';
            row.textContent = line;
            box.appendChild(row);
          });
        }, hudLines)
        .catch(() => {});

      if (emails.length > 0 && !isHoldingTvvnBridge) {
        await highlightGmailsOnTempChrome(emails);
      }
    } catch {
      // Never block or throw from observer mirroring
    } finally {
      st.mirrorBusy = false;
    }
  })();
}

export async function openTvvnCloudflareBridge(
  targetUrl = 'https://www.trangvangvietnam.com/'
): Promise<TempChromeStatus> {
  const st = getChromeState();
  const { page } = await launchOrConnectTempChrome('trangvangvietnam.com');
  st.status.currentUrl = targetUrl;
  st.status.lastAction = 'Đang mở Cầu nối Chrome 9222 cho Trang Vàng Việt Nam';
  diagnosticLogger.log({
    level: 'INFO',
    lane: 'CHROME_9222',
    source: 'TRANGVANGVIETNAM',
    code: 'CF_BRIDGE_OPEN',
    message: `Đã mở/kết nối Cầu nối Chrome 9222 (profile bền tại os.tmpdir()) tới ${targetUrl}`,
    url: targetUrl,
  });
  try {
    await page.bringToFront().catch(() => {});
    const curHost = (() => {
      try {
        return new URL(page.url()).hostname.toLowerCase();
      } catch {
        return '';
      }
    })();
    if (
      !curHost.includes('trangvangvietnam.com') &&
      !curHost.includes('yellowpages.vn')
    ) {
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 20000 });
    }
    st.status.currentUrl = page.url();
  } catch {
    st.status.currentUrl = page.url() || targetUrl;
  }
  return { ...st.status, isOpen: true };
}

function normalizeUrlToTabOrigin(targetUrl: string, tabUrl: string): string {
  try {
    const t = new URL(targetUrl);
    if (!tabUrl || !/^https?:/i.test(tabUrl)) return t.toString();
    const cur = new URL(tabUrl);
    if (
      cur.hostname.includes('trangvangvietnam.com') &&
      t.hostname.includes('trangvangvietnam.com')
    ) {
      return `${cur.origin}${t.pathname}${t.search}`;
    }
    if (cur.hostname.includes('yellowpages.vn') && t.hostname.includes('yellowpages.vn')) {
      return `${cur.origin}${t.pathname}${t.search}`;
    }
    return t.toString();
  } catch {
    return targetUrl;
  }
}

export async function fetchTvvnViaChromeBridge(
  url: string,
  options: {
    mode: 'LIST_NAV' | 'DETAIL_FETCH';
    actionLabel?: string;
    waitChallengeMs?: number;
  }
): Promise<{
  ok: boolean;
  status: number;
  finalUrl: string;
  body: string;
  challengeBlocked?: boolean;
  error?: string;
}> {
  const st = getChromeState();
  const prevLock = st.navLock || Promise.resolve();
  let releaseLock!: () => void;
  st.navLock = new Promise<void>((res) => {
    releaseLock = res;
  });
  await prevLock.catch(() => {});

  const startedAt = Date.now();
  try {
    const { page } = await launchOrConnectTempChrome('trangvangvietnam.com');
    const waitChallengeMs = options.waitChallengeMs ?? 45_000;
    const targetUrl = normalizeUrlToTabOrigin(url, page.url());

    // Helper: passively wait if Cloudflare challenge/Turnstile screen is active
    const waitForChallengeClear = async (
      initialStatus: number,
      initialHtml: string
    ): Promise<{ status: number; html: string; cleared: boolean }> => {
      if (!isCloudflareChallengeHtml(initialStatus, initialHtml)) {
        return { status: initialStatus, html: initialHtml, cleared: true };
      }

      const challengeStartedAt = Date.now();
      diagnosticLogger.log({
        level: 'WARN',
        lane: 'CHROME_9222',
        source: 'TRANGVANGVIETNAM',
        code: 'CF_TURNSTILE_CHALLENGE',
        message:
          'Cloudflare đang kiểm tra phiên trên cửa sổ Chrome 9222. Hệ thống đang tạm đợi (nếu thấy ô xác nhận trên cửa sổ Chrome, hãy nhấp 1 lần).',
        url: targetUrl,
        httpStatus: initialStatus || 403,
        autoAction: `Tự động kiểm tra mỗi 1 giây trong tối đa ${Math.round(waitChallengeMs / 1000)}s.`,
      });
      await page.bringToFront().catch(() => {});

      const deadline = Date.now() + waitChallengeMs;
      while (Date.now() < deadline) {
        await sleep(1000);
        const htmlNow = await page.content().catch(() => '');
        if (!isCloudflareChallengeHtml(200, htmlNow) && htmlNow.length > 2000) {
          diagnosticLogger.acknowledgeChallengePassed({
            source: 'TRANGVANGVIETNAM',
            url: targetUrl,
            durationMs: Date.now() - challengeStartedAt,
            htmlBytes: htmlNow.length,
          });
          return { status: 200, html: htmlNow, cleared: true };
        }
      }
      return { status: 403, html: initialHtml, cleared: false };
    };

    // DETAIL_FETCH uses in-page same-origin fetch sequentially (jitter 350-750ms)
    if (options.mode === 'DETAIL_FETCH') {
      const curUrl = page.url();
      let sameOrigin = false;
      let relPath = '';
      try {
        const cur = new URL(curUrl);
        const tgt = new URL(targetUrl);
        if (cur.origin === tgt.origin) {
          sameOrigin = true;
          relPath = `${tgt.pathname}${tgt.search}`;
        }
      } catch {
        sameOrigin = false;
      }

      if (sameOrigin && relPath) {
        await sleep(350 + Math.floor(Math.random() * 400));
        const fetched = await page
          .evaluate(async (p: string) => {
            try {
              const r = await window.fetch(p, {
                credentials: 'include',
                headers: { Accept: 'text/html,application/xhtml+xml' },
              });
              const text = await r.text();
              return { status: r.status, text };
            } catch (e) {
              return { status: 0, text: String(e) };
            }
          }, relPath)
          .catch(() => ({ status: 0, text: '' }));

        if (
          fetched.status >= 200 &&
          fetched.status < 300 &&
          fetched.text.length > 500 &&
          !isCloudflareChallengeHtml(fetched.status, fetched.text)
        ) {
          if (diagnosticLogger.hasUnresolvedIssue('TRANGVANGVIETNAM', 'CF_TURNSTILE_CHALLENGE')) {
            diagnosticLogger.acknowledgeChallengePassed({
              source: 'TRANGVANGVIETNAM',
              url: targetUrl,
              durationMs: Date.now() - startedAt,
              htmlBytes: fetched.text.length,
            });
          }
          diagnosticLogger.recordRequestMetric('TRANGVANGVIETNAM', {
            ok: true,
            httpStatus: fetched.status,
            latencyMs: Date.now() - startedAt,
            statusLabel: 'BRIDGE 200',
          });
          return {
            ok: true,
            status: fetched.status,
            finalUrl: targetUrl,
            body: fetched.text,
          };
        }
      }
    }

    // LIST_NAV (or DETAIL_FETCH fallback): navigate directly with timeout DOM rescue + 1 retry
    await sleep(1200 + Math.floor(Math.random() * 1000));
    st.status.currentUrl = targetUrl;
    st.status.lastAction = options.actionLabel || `[Chrome 9222] ${targetUrl.slice(0, 70)}`;

    let status = 200;
    let html = '';
    let navSucceeded = false;
    let lastNavError: unknown = null;

    for (let navAttempt = 0; navAttempt < 2; navAttempt += 1) {
      try {
        const navRes = await page.goto(targetUrl, {
          waitUntil: 'domcontentloaded',
          timeout: 20000,
        });
        status = navRes?.status() ?? 200;
        html = await page.content().catch(() => '');
        navSucceeded = true;
        break;
      } catch (navErr) {
        lastNavError = navErr;
        const navErrMsg = navErr instanceof Error ? navErr.message : String(navErr);
        if (/Navigation timeout|Timeout/i.test(navErrMsg)) {
          await page
            .evaluate(() => {
              try {
                window.stop();
              } catch {
                // ignore stop error
              }
            })
            .catch(() => {});
          const rescuedHtml = await page
            .evaluate(() => document.documentElement?.outerHTML || '')
            .catch(() => '');
          const fallbackHtml = rescuedHtml || (await page.content().catch(() => ''));
          if (
            /(?:\/listings\/|\/lgs\/|\/categories\/|\/cateprovinces\/|\/cls\/|\/class\/|\/findex)/i.test(
              fallbackHtml
            ) &&
            fallbackHtml.length > 500 &&
            !isCloudflareChallengeHtml(200, fallbackHtml)
          ) {
            status = 200;
            html = fallbackHtml;
            navSucceeded = true;
            diagnosticLogger.log({
              level: 'INFO',
              lane: 'CHROME_9222',
              source: 'CHROME_9222',
              code: 'CHROME_TIMEOUT_DOM_RESCUED',
              message: `Quá 20s tải trang nhưng đã gọi window.stop() và cứu thành công DOM danh sách (${fallbackHtml.length} bytes).`,
              url: targetUrl,
              httpStatus: 200,
            });
            break;
          }
          if (navAttempt === 0) {
            diagnosticLogger.log({
              level: 'INFO',
              lane: 'CHROME_9222',
              source: 'CHROME_9222',
              code: 'CHROME_TIMEOUT_RETRY',
              message: 'Hết 20s tải trang chưa thấy thẻ /listings/ -> Nghỉ 2s và thử lại lần 2.',
              url: targetUrl,
            });
            await sleep(2000);
            continue;
          }
        }
        throw navErr;
      }
    }

    if (!navSucceeded) {
      throw lastNavError instanceof Error
        ? lastNavError
        : new Error('Lỗi tải trang trên Cầu nối Chrome 9222');
    }

    const challengeRes = await waitForChallengeClear(status, html);
    html = challengeRes.html;
    const finalUrl = page.url() || targetUrl;
    st.status.currentUrl = finalUrl;

    if (!challengeRes.cleared) {
      diagnosticLogger.recordRequestMetric('TRANGVANGVIETNAM', {
        ok: false,
        httpStatus: 403,
        latencyMs: Date.now() - startedAt,
        errorKind: '403',
        statusLabel: 'CF CHALLENGE',
      });
      return {
        ok: false,
        status: 403,
        finalUrl,
        body: html,
        challengeBlocked: true,
        error: 'Cloudflare chưa hoàn tất xác nhận trong thời gian chờ 45s.',
      };
    }

    if (diagnosticLogger.hasUnresolvedIssue('TRANGVANGVIETNAM', 'CF_TURNSTILE_CHALLENGE')) {
      diagnosticLogger.acknowledgeChallengePassed({
        source: 'TRANGVANGVIETNAM',
        url: finalUrl,
        durationMs: Date.now() - startedAt,
        htmlBytes: html.length,
      });
    } else {
      diagnosticLogger.resolveIssue('TRANGVANGVIETNAM', 'CF_403_BLOCKED');
    }
    diagnosticLogger.recordRequestMetric('TRANGVANGVIETNAM', {
      ok: true,
      httpStatus: 200,
      latencyMs: Date.now() - startedAt,
      statusLabel: 'BRIDGE 200',
    });
    await updateTempChromeHud(options.actionLabel || finalUrl.slice(0, 70));

    return {
      ok: html.length > 500,
      status: status >= 200 && status < 400 ? status : 200,
      finalUrl,
      body: html,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Lỗi Cầu nối Chrome 9222';
    diagnosticLogger.log({
      level: 'ERROR',
      lane: 'CHROME_9222',
      source: 'CHROME_9222',
      code: 'CHROME_BRIDGE_ERROR',
      message: `Lỗi kết nối/tải trên Cầu nối Chrome 9222: ${msg}`,
      url,
    });
    return {
      ok: false,
      status: 0,
      finalUrl: url,
      body: '',
      error: msg,
    };
  } finally {
    releaseLock();
  }
}

export interface TvvnDetailBatchItemResult {
  url: string;
  ok: boolean;
  status: number;
  finalUrl: string;
  body: string;
  challengeBlocked?: boolean;
  error?: string;
}

/**
 * Fetches multiple Trang Vang VN /listings/ detail pages via in-page same-origin fetch
 * inside the active Chrome 9222 tab (default concurrency=3, stagger 180-350ms).
 * Automatically throttles down to concurrency=1 if HTTP 403/429 or a Cloudflare challenge appears.
 */
export async function fetchTvvnDetailsBatchViaChromeBridge(
  urls: string[],
  options: {
    concurrency?: number;
    minJitterMs?: number;
    maxJitterMs?: number;
    signal?: AbortSignal;
  } = {}
): Promise<TvvnDetailBatchItemResult[]> {
  if (urls.length === 0) return [];
  const requestedConcurrency = Math.min(3, Math.max(1, options.concurrency ?? 3));
  const minJitterMs = Math.max(0, options.minJitterMs ?? 180);
  const maxJitterMs = Math.max(minJitterMs, options.maxJitterMs ?? 350);

  const st = getChromeState();
  const prevLock = st.navLock || Promise.resolve();
  let releaseLock!: () => void;
  st.navLock = new Promise<void>((res) => {
    releaseLock = res;
  });
  await prevLock.catch(() => {});

  const fallbackUrls: string[] = [];
  const resultsByUrl = new Map<string, TvvnDetailBatchItemResult>();
  let needSequentialFallback = false;

  try {
    const { page } = await launchOrConnectTempChrome('trangvangvietnam.com');
    const curUrl = page.url();
    let curOrigin = '';
    try {
      if (/^https?:/i.test(curUrl)) {
        curOrigin = new URL(curUrl).origin;
      }
    } catch {
      curOrigin = '';
    }

    const sameOriginJobs: Array<{ rawUrl: string; targetUrl: string; relPath: string }> = [];
    for (const rawUrl of urls) {
      const targetUrl = normalizeUrlToTabOrigin(rawUrl, curUrl);
      try {
        const tgt = new URL(targetUrl);
        if (curOrigin && curOrigin === tgt.origin) {
          sameOriginJobs.push({ rawUrl, targetUrl, relPath: `${tgt.pathname}${tgt.search}` });
          continue;
        }
      } catch {
        // Fallback below
      }
      fallbackUrls.push(rawUrl);
    }

    if (sameOriginJobs.length > 0) {
      let effectiveConcurrency = requestedConcurrency;
      let challengeStopped = false;
      let activeCount = 0;
      let nextIdx = 0;

      const runWorker = async (): Promise<void> => {
        while (!challengeStopped && !options.signal?.aborted) {
          while (activeCount >= effectiveConcurrency && !challengeStopped && !options.signal?.aborted) {
            await sleep(40);
          }
          if (challengeStopped || options.signal?.aborted) break;
          const idx = nextIdx;
          if (idx >= sameOriginJobs.length) break;
          nextIdx += 1;

          const job = sameOriginJobs[idx];
          activeCount += 1;
          const itemStarted = Date.now();
          try {
            const jitter =
              maxJitterMs <= minJitterMs
                ? minJitterMs
                : minJitterMs + Math.floor(Math.random() * (maxJitterMs - minJitterMs + 1));
            if (jitter > 0) {
              await sleep(jitter);
            }
            if (challengeStopped || options.signal?.aborted) break;

            const fetched = await page
              .evaluate(async (p: string) => {
                try {
                  const r = await window.fetch(p, {
                    credentials: 'include',
                    headers: { Accept: 'text/html,application/xhtml+xml' },
                  });
                  const text = await r.text();
                  return { status: r.status, text };
                } catch (e) {
                  return { status: 0, text: String(e) };
                }
              }, job.relPath)
              .catch(() => ({ status: 0, text: '' }));

            const cfBlocked = isCloudflareChallengeHtml(fetched.status, fetched.text);
            if (cfBlocked || fetched.status === 403 || fetched.status === 429) {
              effectiveConcurrency = 1;
              diagnosticLogger.recordRequestMetric('TRANGVANGVIETNAM', {
                ok: false,
                httpStatus: fetched.status || 403,
                latencyMs: Date.now() - itemStarted,
                errorKind: fetched.status === 429 ? '429' : '403',
                statusLabel: cfBlocked ? 'CF CHALLENGE' : `BRIDGE ${fetched.status}`,
              });
              if (cfBlocked) {
                challengeStopped = true;
                resultsByUrl.set(job.rawUrl, {
                  url: job.rawUrl,
                  ok: false,
                  status: fetched.status || 403,
                  finalUrl: job.targetUrl,
                  body: fetched.text,
                  challengeBlocked: true,
                  error: 'CF_CHALLENGE_IN_BATCH_DETAIL',
                });
              } else {
                resultsByUrl.set(job.rawUrl, {
                  url: job.rawUrl,
                  ok: false,
                  status: fetched.status,
                  finalUrl: job.targetUrl,
                  body: fetched.text,
                  error: `HTTP_${fetched.status}`,
                });
              }
            } else if (fetched.status >= 200 && fetched.status < 300 && fetched.text.length > 500) {
              diagnosticLogger.recordRequestMetric('TRANGVANGVIETNAM', {
                ok: true,
                httpStatus: fetched.status,
                latencyMs: Date.now() - itemStarted,
                statusLabel: 'BRIDGE 200',
              });
              resultsByUrl.set(job.rawUrl, {
                url: job.rawUrl,
                ok: true,
                status: fetched.status,
                finalUrl: job.targetUrl,
                body: fetched.text,
              });
            } else {
              resultsByUrl.set(job.rawUrl, {
                url: job.rawUrl,
                ok: false,
                status: fetched.status,
                finalUrl: job.targetUrl,
                body: fetched.text,
                error: fetched.status === 0 ? fetched.text || 'FETCH_ERROR' : `HTTP_${fetched.status}`,
              });
            }
          } finally {
            activeCount -= 1;
          }
        }
      };

      const workerCount = Math.min(requestedConcurrency, sameOriginJobs.length);
      await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    }

    if (fallbackUrls.length > 0) {
      needSequentialFallback = true;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Lỗi batch fetch Chrome 9222';
    for (const rawUrl of urls) {
      if (!resultsByUrl.has(rawUrl)) {
        resultsByUrl.set(rawUrl, {
          url: rawUrl,
          ok: false,
          status: 0,
          finalUrl: rawUrl,
          body: '',
          error: msg,
        });
      }
    }
  } finally {
    releaseLock();
  }

  if (needSequentialFallback && !options.signal?.aborted) {
    for (const rawUrl of fallbackUrls) {
      if (options.signal?.aborted) break;
      const single = await fetchTvvnViaChromeBridge(rawUrl, {
        mode: 'DETAIL_FETCH',
      });
      resultsByUrl.set(rawUrl, { url: rawUrl, ...single });
      if (single.challengeBlocked) break;
    }
  }

  return urls.map(
    (u) =>
      resultsByUrl.get(u) ?? {
        url: u,
        ok: false,
        status: 0,
        finalUrl: u,
        body: '',
        error: 'SKIPPED',
      }
  );
}
