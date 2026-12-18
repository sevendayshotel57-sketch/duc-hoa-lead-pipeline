import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';
import { withHardTimeout } from '@/lib/async-queue';

const TEMP_CHROME_PROFILE_DIR = path.join(os.tmpdir(), 'tv247-light-chrome');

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
          `--user-data-dir=${TEMP_CHROME_PROFILE_DIR}`,
          '--disk-cache-size=1',
          '--media-cache-size=1',
          '--disable-component-update',
          '--disable-background-networking',
          '--disable-sync',
          '--disable-extensions',
          '--test-type',
          '--no-first-run',
          '--no-default-browser-check',
          '--ignore-certificate-errors',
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

  await new Promise((r) => setTimeout(r, 400));
  for (let i = 0; i < 3; i += 1) {
    try {
      fs.rmSync(TEMP_CHROME_PROFILE_DIR, { recursive: true, force: true });
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  st.status.isOpen = false;
  st.status.currentUrl = '';
  st.status.lastAction = 'Đã đóng Chrome 9222 và xóa sạch thư mục tạm os.tmpdir()';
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
    const navTimeout = Math.min(options.timeoutMs ?? 8000, 8000);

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
      const isDeadNavError =
        curUrl.startsWith('chrome-error://') ||
        /ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_|ERR_ADDRESS_UNREACHABLE|HARD_TIMEOUT/i.test(errMsg);

      if (isDeadNavError) {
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
