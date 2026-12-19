import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import * as cheerio from 'cheerio';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';
import {
  resolveGroupForKeyword,
  slugifyKeyword,
} from '@/config/pinterest-keywords';
import {
  computeBufferSha256,
  matchesAspectFilter,
  readImageDimensionsFromBuffer,
} from '@/lib/image-dimensions';
import type {
  PinterestAspectFilter,
  PinterestFolderMode,
  PinterestGalleryResponse,
  PinterestJobStatusState,
  PinterestManifestFile,
  PinterestManifestItem,
  PinterestStartRequest,
  PinterestStatusResponse,
} from '@/types/pinterest';

export const PINTEREST_CDP_PORT = 9223;
const PINTEREST_PROFILE_DIR = path.join(os.tmpdir(), 'pinterest-hd-chrome-9223');
const MANIFEST_FILENAME = 'manifest.json';
const MAX_LOGS = 150;
const MIN_IMAGE_BYTES = 8 * 1024;
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 10_000;

const ALLOWED_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const AVATAR_PATH_RE = /\/(?:75x75_RS|30x30_RS|140x140_RS|60x60|avatars|user)\//i;
const PINIMG_PARTS_RE =
  /\/(?:originals|1200x|736x|564x|474x|236x|600x315|474x_RS)\/([0-9a-f]{2})\/([0-9a-f]{2})\/([0-9a-f]{2})\/([0-9a-fA-Z_-]+)\.(jpg|jpeg|png|webp|gif)(?:\?.*)?$/i;

const SHARED_HTTP_AGENT = new http.Agent({ keepAlive: true, maxSockets: 12 });
const SHARED_HTTPS_AGENT = new https.Agent({ keepAlive: true, maxSockets: 12 });

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface PinimgParts {
  p1: string;
  p2: string;
  p3: string;
  hash: string;
  ext: string;
}

interface DiscoveredPin {
  rawUrl: string;
  pinHash: string;
  pinId?: string;
  pinUrl?: string;
  title?: string;
  sourceLayer: 'JSON' | 'PWS_DATA' | 'DOM' | 'BING_FALLBACK';
}

interface PinterestRunnerState {
  status: PinterestJobStatusState;
  stopRequested: boolean;
  activeOutputRootDir: string;
  allowedOutputRoots: Set<string>;
  currentKeyword: string;
  currentKeywordIndex: number;
  totalKeywords: number;
  totalDiscovered: number;
  totalDownloaded: number;
  totalSkippedDup: number;
  totalSkippedLowRes: number;
  totalSkippedAspect: number;
  totalFailed: number;
  startedAt: string | null;
  finishedAt: string | null;
  lastError: string | null;
  chromeLoginOpen: boolean;
  logs: string[];
  activePromise: Promise<void> | null;
}

const globalPinterest = globalThis as unknown as {
  __pinterestHdRunner?: PinterestRunnerState;
};

export function getDefaultPinterestOutputDir(): string {
  return path.join(os.homedir(), 'Downloads', 'Pinterest-Hotel-HD');
}

function getRunnerState(): PinterestRunnerState {
  if (!globalPinterest.__pinterestHdRunner) {
    const defDir = path.resolve(getDefaultPinterestOutputDir());
    globalPinterest.__pinterestHdRunner = {
      status: 'IDLE',
      stopRequested: false,
      activeOutputRootDir: defDir,
      allowedOutputRoots: new Set<string>([normalizeRootKey(defDir)]),
      currentKeyword: '',
      currentKeywordIndex: 0,
      totalKeywords: 0,
      totalDiscovered: 0,
      totalDownloaded: 0,
      totalSkippedDup: 0,
      totalSkippedLowRes: 0,
      totalSkippedAspect: 0,
      totalFailed: 0,
      startedAt: null,
      finishedAt: null,
      lastError: null,
      chromeLoginOpen: false,
      logs: [],
      activePromise: null,
    };
  }
  return globalPinterest.__pinterestHdRunner;
}

function normalizeRootKey(dir: string): string {
  const resolved = path.resolve(dir);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function resolveOutputRootDir(requestedDir?: string): string {
  const trimmed = String(requestedDir || '').trim();
  const resolved = trimmed ? path.resolve(trimmed) : path.resolve(getDefaultPinterestOutputDir());
  const st = getRunnerState();
  st.allowedOutputRoots.add(normalizeRootKey(resolved));
  return resolved;
}

function formatLogTime(): string {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function appendLog(message: string): void {
  const st = getRunnerState();
  const line = `[${formatLogTime()}] ${message}`;
  st.logs.push(line);
  if (st.logs.length > MAX_LOGS) {
    st.logs.splice(0, st.logs.length - MAX_LOGS);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function extractPinimgParts(rawUrl: string): PinimgParts | null {
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.hostname.toLowerCase().endsWith('pinimg.com')) {
      return null;
    }
    if (AVATAR_PATH_RE.test(parsed.pathname)) {
      return null;
    }
    const match = parsed.pathname.match(PINIMG_PARTS_RE);
    if (!match) {
      return null;
    }
    return {
      p1: match[1].toLowerCase(),
      p2: match[2].toLowerCase(),
      p3: match[3].toLowerCase(),
      hash: match[4],
      ext: match[5].toLowerCase(),
    };
  } catch {
    return null;
  }
}

export function buildPinimgUpgradeCandidates(rawUrl: string): string[] {
  const cleanUrl = String(rawUrl || '').trim();
  if (!cleanUrl) return [];

  try {
    const parsed = new URL(cleanUrl);
    if (!parsed.hostname.toLowerCase().endsWith('pinimg.com')) {
      return [];
    }
    if (AVATAR_PATH_RE.test(parsed.pathname)) {
      return [];
    }
  } catch {
    return [];
  }

  const parts = extractPinimgParts(cleanUrl);
  if (parts) {
    const { p1, p2, p3, hash } = parts;
    const candidates = [
      `https://i.pinimg.com/originals/${p1}/${p2}/${p3}/${hash}.jpg`,
      `https://i.pinimg.com/originals/${p1}/${p2}/${p3}/${hash}.png`,
      `https://i.pinimg.com/originals/${p1}/${p2}/${p3}/${hash}.webp`,
      `https://i.pinimg.com/1200x/${p1}/${p2}/${p3}/${hash}.jpg`,
      `https://i.pinimg.com/736x/${p1}/${p2}/${p3}/${hash}.jpg`,
    ];
    return Array.from(new Set(candidates));
  }

  return [cleanUrl];
}

export function extractPinHashFromUrl(rawUrl: string): string {
  const parts = extractPinimgParts(rawUrl);
  if (parts) {
    return parts.hash.toLowerCase();
  }
  return crypto.createHash('sha1').update(String(rawUrl || '')).digest('hex').slice(0, 16);
}

export function resolveSafeImagePath(outputRootDir: string, relativePath: string): string | null {
  const cleanRel = String(relativePath || '').trim();
  if (!cleanRel) return null;

  const rootResolved = path.resolve(outputRootDir);
  const fullResolved = path.resolve(rootResolved, cleanRel);

  const rootCmp = process.platform === 'win32' ? rootResolved.toLowerCase() : rootResolved;
  const fullCmp = process.platform === 'win32' ? fullResolved.toLowerCase() : fullResolved;
  const rootPrefix = rootCmp.endsWith(path.sep) ? rootCmp : `${rootCmp}${path.sep}`;

  if (!fullCmp.startsWith(rootPrefix)) {
    return null;
  }

  const ext = path.extname(fullResolved).toLowerCase();
  if (!ALLOWED_IMAGE_EXTS.has(ext)) {
    return null;
  }

  return fullResolved;
}

function getManifestPath(outputRootDir: string): string {
  return path.join(path.resolve(outputRootDir), MANIFEST_FILENAME);
}

function createEmptyManifest(): PinterestManifestFile {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    items: [],
  };
}

function loadManifest(outputRootDir: string): PinterestManifestFile {
  const manifestPath = getManifestPath(outputRootDir);
  try {
    if (!fs.existsSync(manifestPath)) {
      return createEmptyManifest();
    }
    const raw = fs.readFileSync(manifestPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PinterestManifestFile>;
    if (!parsed || !Array.isArray(parsed.items)) {
      return createEmptyManifest();
    }
    return {
      version: 1,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
      items: parsed.items.filter(
        (item): item is PinterestManifestItem =>
          Boolean(item && typeof item.relativePath === 'string' && typeof item.sha256 === 'string')
      ),
    };
  } catch {
    return createEmptyManifest();
  }
}

function saveManifestAtomic(outputRootDir: string, manifest: PinterestManifestFile): void {
  const resolvedDir = path.resolve(outputRootDir);
  fs.mkdirSync(resolvedDir, { recursive: true });
  const manifestPath = getManifestPath(resolvedDir);
  const tmpPath = `${manifestPath}.tmp`;
  manifest.updatedAt = new Date().toISOString();
  fs.writeFileSync(tmpPath, JSON.stringify(manifest, null, 2), 'utf8');
  fs.renameSync(tmpPath, manifestPath);
}

function computeManifestCounts(outputRootDir: string): {
  keywordCounts: Record<string, number>;
  groupCounts: Record<string, number>;
} {
  const manifest = loadManifest(outputRootDir);
  const keywordCounts: Record<string, number> = {};
  const groupCounts: Record<string, number> = {};

  for (const item of manifest.items) {
    const safePath = resolveSafeImagePath(outputRootDir, item.relativePath);
    if (!safePath || !fs.existsSync(safePath)) continue;
    keywordCounts[item.keyword] = (keywordCounts[item.keyword] || 0) + 1;
    groupCounts[item.groupId] = (groupCounts[item.groupId] || 0) + 1;
  }

  return { keywordCounts, groupCounts };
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

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // Ignore permission errors while probing candidate paths
    }
  }
  return null;
}

async function isCdpPortOpen(port: number): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, {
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

async function waitForCdpPort(port: number, maxWaitMs: number): Promise<boolean> {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    if (await isCdpPortOpen(port)) {
      return true;
    }
    await sleep(300);
  }
  return false;
}

function spawnPinterestChrome(options: {
  headless: boolean;
  initialUrl: string;
}): number | null {
  const chromePath = detectWindowsChromePath();
  if (!chromePath) {
    throw new Error(
      'Không tìm thấy Google Chrome hoặc Microsoft Edge trên máy tính. Vui lòng cài Chrome hoặc cấu hình biến CHROME_EXECUTABLE_PATH.'
    );
  }

  fs.mkdirSync(PINTEREST_PROFILE_DIR, { recursive: true });

  const args = [
    `--remote-debugging-port=${PINTEREST_CDP_PORT}`,
    `--user-data-dir=${PINTEREST_PROFILE_DIR}`,
    '--disk-cache-size=1',
    '--media-cache-size=1',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1366,900',
  ];

  if (options.headless) {
    args.push('--headless=new');
  }

  args.push(options.initialUrl);

  const child = spawn(chromePath, args, {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  return child.pid ?? null;
}

async function connectOrLaunchPinterestBrowser(useHeadless: boolean): Promise<{
  browser: Browser;
  ownedByJob: boolean;
}> {
  const alreadyOpen = await isCdpPortOpen(PINTEREST_CDP_PORT);
  if (alreadyOpen) {
    const browser = await puppeteer.connect({
      browserURL: `http://127.0.0.1:${PINTEREST_CDP_PORT}`,
      defaultViewport: null,
    });
    return { browser, ownedByJob: false };
  }

  spawnPinterestChrome({
    headless: useHeadless,
    initialUrl: 'about:blank',
  });

  const ready = await waitForCdpPort(PINTEREST_CDP_PORT, 15_000);
  if (!ready) {
    throw new Error(
      `Không thể kết nối tới Chrome tạm cổng ${PINTEREST_CDP_PORT} sau 15 giây.`
    );
  }

  const browser = await puppeteer.connect({
    browserURL: `http://127.0.0.1:${PINTEREST_CDP_PORT}`,
    defaultViewport: null,
  });
  return { browser, ownedByJob: true };
}

export async function openChromeForPinterestLogin(): Promise<{
  ok: boolean;
  port: number;
  message: string;
}> {
  const st = getRunnerState();
  const alreadyOpen = await isCdpPortOpen(PINTEREST_CDP_PORT);
  if (alreadyOpen) {
    try {
      const browser = await puppeteer.connect({
        browserURL: `http://127.0.0.1:${PINTEREST_CDP_PORT}`,
        defaultViewport: null,
      });
      const pages = await browser.pages();
      const targetPage = pages[0] || (await browser.newPage());
      await targetPage.goto('https://www.pinterest.com/login/', {
        waitUntil: 'domcontentloaded',
        timeout: 20_000,
      });
      await targetPage.bringToFront();
      browser.disconnect();
    } catch {
      // Keep existing browser alive even if navigation races
    }
    st.chromeLoginOpen = true;
    return {
      ok: true,
      port: PINTEREST_CDP_PORT,
      message: `Đã đưa cửa sổ Chrome đăng nhập Pinterest (cổng ${PINTEREST_CDP_PORT}) lên trước màn hình.`,
    };
  }

  spawnPinterestChrome({
    headless: false,
    initialUrl: 'https://www.pinterest.com/login/',
  });
  const ready = await waitForCdpPort(PINTEREST_CDP_PORT, 12_000);
  st.chromeLoginOpen = ready;
  if (!ready) {
    return {
      ok: false,
      port: PINTEREST_CDP_PORT,
      message: `Đã gọi mở Chrome nhưng cổng ${PINTEREST_CDP_PORT} chưa phản hồi. Vui lòng thử lại.`,
    };
  }
  appendLog(`Đã mở cửa sổ Chrome đăng nhập Pinterest trên cổng ${PINTEREST_CDP_PORT}.`);
  return {
    ok: true,
    port: PINTEREST_CDP_PORT,
    message: `Đã mở Chrome đăng nhập Pinterest trên cổng ${PINTEREST_CDP_PORT}. Sau khi đăng nhập xong, bạn có thể giữ cửa sổ đó mở và bấm Bắt Đầu Tải Ảnh Nét.`,
  };
}

function collectPinsFromJsonObject(
  node: unknown,
  out: Map<string, DiscoveredPin>,
  sourceLayer: 'JSON' | 'PWS_DATA',
  depth = 0
): void {
  if (depth > 16 || node === null || typeof node !== 'object') {
    return;
  }

  if (Array.isArray(node)) {
    for (const item of node) {
      collectPinsFromJsonObject(item, out, sourceLayer, depth + 1);
    }
    return;
  }

  const obj = node as Record<string, unknown>;

  if (
    obj.is_promoted === true ||
    obj.promoted_is_removable === true ||
    obj.type === 'story'
  ) {
    return;
  }

  const images = obj.images;
  if (images && typeof images === 'object' && !Array.isArray(images)) {
    const imgs = images as Record<string, { url?: unknown } | undefined>;
    const candidateUrl =
      (typeof imgs.orig?.url === 'string' && imgs.orig.url) ||
      (typeof imgs['1200x']?.url === 'string' && imgs['1200x'].url) ||
      (typeof imgs['736x']?.url === 'string' && imgs['736x'].url) ||
      (typeof imgs['564x']?.url === 'string' && imgs['564x'].url) ||
      (typeof imgs['474x']?.url === 'string' && imgs['474x'].url) ||
      '';

    if (
      candidateUrl &&
      candidateUrl.includes('pinimg.com') &&
      !AVATAR_PATH_RE.test(candidateUrl)
    ) {
      const pinHash = extractPinHashFromUrl(candidateUrl);
      if (!out.has(pinHash)) {
        const rawId =
          typeof obj.id === 'string' || typeof obj.id === 'number'
            ? String(obj.id).trim()
            : '';
        const isNumericPinId = /^\d{6,}$/.test(rawId);
        const titleCandidate =
          (typeof obj.grid_title === 'string' && obj.grid_title.trim()) ||
          (typeof obj.title === 'string' && obj.title.trim()) ||
          (typeof obj.description === 'string' && obj.description.trim().slice(0, 120)) ||
          '';

        out.set(pinHash, {
          rawUrl: candidateUrl,
          pinHash,
          pinId: isNumericPinId ? rawId : undefined,
          pinUrl: isNumericPinId ? `https://www.pinterest.com/pin/${rawId}/` : undefined,
          title: titleCandidate || undefined,
          sourceLayer,
        });
      }
    }
  }

  for (const key of Object.keys(obj)) {
    if (key === 'images' || key === 'videos' || key === 'video_list' || key === 'story_pin_data') {
      continue;
    }
    const child = obj[key];
    if (child && typeof child === 'object') {
      collectPinsFromJsonObject(child, out, sourceLayer, depth + 1);
    }
  }
}

async function discoverPinsFromPinterestPage(
  browser: Browser,
  keyword: string,
  maxImagesPerKeyword: number,
  shouldStop: () => boolean
): Promise<DiscoveredPin[]> {
  const discovered = new Map<string, DiscoveredPin>();
  const targetDiscoverCount = Math.max(12, Math.ceil(maxImagesPerKeyword * 1.8));
  const maxScrolls = Math.min(28, Math.max(8, Math.ceil(maxImagesPerKeyword / 6) + 5));

  const page: Page = await browser.newPage();
  const responseTasks: Array<Promise<void>> = [];

  const handleResponse = (res: import('puppeteer-core').HTTPResponse) => {
    const url = res.url();
    if (
      !url.includes('BaseSearchResource') &&
      !url.includes('/resource/SearchResource') &&
      !url.includes('/resource/')
    ) {
      return;
    }
    const status = res.status();
    if (status < 200 || status >= 300) return;

    const ct = (res.headers()['content-type'] || '').toLowerCase();
    if (!ct.includes('json')) return;

    const task = (async () => {
      try {
        const json = await res.json();
        collectPinsFromJsonObject(json, discovered, 'JSON');
      } catch {
        // Ignore truncated or closed-page responses
      }
    })();
    responseTasks.push(task);
  };

  page.on('response', handleResponse);

  try {
    await page.setUserAgent(BROWSER_UA);
    await page.setViewport({ width: 1366, height: 900 });

    const searchUrl = `https://www.pinterest.com/search/pins/?q=${encodeURIComponent(keyword)}`;
    await page.goto(searchUrl, {
      waitUntil: 'domcontentloaded',
      timeout: 25_000,
    });

    await sleep(1600);

    // Layer 1b: Parse initial SSR __PWS_DATA__ script
    try {
      const pwsRaw = await page.evaluate(() => {
        const el = document.getElementById('__PWS_DATA__');
        return el ? el.textContent || '' : '';
      });
      if (pwsRaw) {
        const parsed = JSON.parse(pwsRaw) as unknown;
        collectPinsFromJsonObject(parsed, discovered, 'PWS_DATA');
      }
    } catch {
      // Ignore missing or unparseable __PWS_DATA__
    }

    let stagnantScrolls = 0;

    for (let scrollIdx = 0; scrollIdx < maxScrolls; scrollIdx += 1) {
      if (shouldStop()) break;

      const countBefore = discovered.size;

      // Dismiss non-CAPTCHA guest signup overlay modals if shown
      try {
        await page.evaluate(() => {
          const selectors = [
            '[data-test-id="giftWrap"]',
            '[data-test-id="fullPageSignupModal"]',
            '[data-test-id="signup-wall"]',
          ];
          for (const sel of selectors) {
            const nodes = document.querySelectorAll(sel);
            nodes.forEach((node) => {
              const htmlEl = node as HTMLElement;
              htmlEl.style.display = 'none';
            });
          }
          if (document.body) {
            document.body.style.overflow = 'auto';
          }
        });
      } catch {
        // Ignore overlay dismissal errors
      }

      // Layer 2: Extract DOM img[srcset] and img[src]
      try {
        const domPins = await page.evaluate(() => {
          const results: Array<{ url: string; pinUrl: string; title: string }> = [];
          const imgs = Array.from(document.querySelectorAll('img'));

          for (const img of imgs) {
            let bestUrl = '';
            let bestWidth = 0;

            const srcset = img.getAttribute('srcset') || '';
            if (srcset) {
              const entries = srcset.split(',');
              for (const entry of entries) {
                const parts = entry.trim().split(/\s+/);
                const candidate = parts[0] || '';
                const widthMatch = (parts[1] || '').match(/^(\d+)w$/i);
                const w = widthMatch ? parseInt(widthMatch[1], 10) : 0;
                if (candidate.includes('pinimg.com') && w >= bestWidth) {
                  bestWidth = w;
                  bestUrl = candidate;
                }
              }
            }

            if (!bestUrl) {
              const src = img.getAttribute('src') || '';
              if (src.includes('pinimg.com')) {
                bestUrl = src;
              }
            }

            if (!bestUrl) continue;

            const anchor = img.closest('a[href*="/pin/"]') as HTMLAnchorElement | null;
            const pinUrl = anchor?.href || '';
            const title = (img.getAttribute('alt') || '').trim().slice(0, 120);

            results.push({ url: bestUrl, pinUrl, title });
          }
          return results;
        });

        for (const dp of domPins) {
          if (AVATAR_PATH_RE.test(dp.url)) continue;
          const pinHash = extractPinHashFromUrl(dp.url);
          if (!discovered.has(pinHash)) {
            const idMatch = dp.pinUrl.match(/\/pin\/(\d+)/);
            discovered.set(pinHash, {
              rawUrl: dp.url,
              pinHash,
              pinId: idMatch ? idMatch[1] : undefined,
              pinUrl: dp.pinUrl || undefined,
              title: dp.title || undefined,
              sourceLayer: 'DOM',
            });
          }
        }
      } catch {
        // Ignore transient evaluate failures during navigation
      }

      if (discovered.size >= targetDiscoverCount) {
        break;
      }

      if (discovered.size === countBefore) {
        stagnantScrolls += 1;
      } else {
        stagnantScrolls = 0;
      }

      if (stagnantScrolls >= 4) {
        break;
      }

      try {
        await page.evaluate(() => {
          window.scrollBy(0, 900);
        });
      } catch {
        break;
      }

      const jitterMs = 900 + Math.floor(Math.random() * 400);
      await sleep(jitterMs);
    }

    await Promise.allSettled(responseTasks);
  } finally {
    page.off('response', handleResponse);
    try {
      await page.close();
    } catch {
      // Ignore already-closed page
    }
  }

  return Array.from(discovered.values());
}

function fetchTextWithTimeout(url: string, timeoutMs = 12_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const lib = parsed.protocol === 'http:' ? http : https;
    const req = lib.request(
      parsed,
      {
        method: 'GET',
        agent: parsed.protocol === 'http:' ? SHARED_HTTP_AGENT : SHARED_HTTPS_AGENT,
        timeout: timeoutMs,
        headers: {
          'User-Agent': BROWSER_UA,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`HTTP_${status}`));
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total <= 4 * 1024 * 1024) {
            chunks.push(chunk);
          }
        });
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        res.on('error', reject);
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('TIMEOUT'));
    });
    req.on('error', reject);
    req.end();
  });
}

async function discoverPinsFromBingFallback(keyword: string): Promise<DiscoveredPin[]> {
  const discovered = new Map<string, DiscoveredPin>();
  const bingUrl = `https://www.bing.com/images/search?q=${encodeURIComponent(
    `site:pinterest.com ${keyword}`
  )}&qft=+filterui:imagesize-large&first=1`;

  try {
    const html = await fetchTextWithTimeout(bingUrl, 12_000);
    const $ = cheerio.load(html);

    $('a.iusc').each((_idx, el) => {
      const mRaw = $(el).attr('m');
      if (!mRaw) return;
      try {
        const meta = JSON.parse(mRaw) as {
          murl?: string;
          turl?: string;
          purl?: string;
          t?: string;
        };
        const candidateUrl =
          (meta.murl && meta.murl.includes('pinimg.com') ? meta.murl : '') ||
          (meta.turl && meta.turl.includes('pinimg.com') ? meta.turl : '');
        if (!candidateUrl || AVATAR_PATH_RE.test(candidateUrl)) return;

        const pinHash = extractPinHashFromUrl(candidateUrl);
        if (!discovered.has(pinHash)) {
          const pinUrl =
            meta.purl && meta.purl.includes('pinterest.com/pin/') ? meta.purl : undefined;
          const idMatch = pinUrl?.match(/\/pin\/(\d+)/);
          discovered.set(pinHash, {
            rawUrl: candidateUrl,
            pinHash,
            pinId: idMatch ? idMatch[1] : undefined,
            pinUrl,
            title: meta.t ? meta.t.trim().slice(0, 120) : undefined,
            sourceLayer: 'BING_FALLBACK',
          });
        }
      } catch {
        // Ignore malformed JSON attribute
      }
    });
  } catch {
    // Fallback quietly returns empty if Bing request fails
  }

  return Array.from(discovered.values());
}

function downloadImageBuffer(
  url: string,
  timeoutMs = DOWNLOAD_TIMEOUT_MS,
  redirectDepth = 0
): Promise<{ buffer: Buffer; finalUrl: string } | null> {
  if (redirectDepth > 3) return Promise.resolve(null);

  return new Promise((resolve) => {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      resolve(null);
      return;
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      resolve(null);
      return;
    }

    const lib = parsed.protocol === 'http:' ? http : https;
    let settled = false;
    const finish = (val: { buffer: Buffer; finalUrl: string } | null) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    const req = lib.request(
      parsed,
      {
        method: 'GET',
        agent: parsed.protocol === 'http:' ? SHARED_HTTP_AGENT : SHARED_HTTPS_AGENT,
        timeout: timeoutMs,
        headers: {
          'User-Agent': BROWSER_UA,
          Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.9,*/*;q=0.5',
          Referer: 'https://www.pinterest.com/',
        },
      },
      (res) => {
        const status = res.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.resume();
          const nextUrl = new URL(res.headers.location, parsed).toString();
          void downloadImageBuffer(nextUrl, timeoutMs, redirectDepth + 1).then(finish);
          return;
        }

        if (status !== 200) {
          res.resume();
          finish(null);
          return;
        }

        const ct = String(res.headers['content-type'] || '').toLowerCase();
        if (!ct.startsWith('image/')) {
          res.resume();
          finish(null);
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;

        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > MAX_IMAGE_BYTES) {
            req.destroy();
            finish(null);
            return;
          }
          chunks.push(chunk);
        });

        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          if (buf.length < MIN_IMAGE_BYTES) {
            finish(null);
            return;
          }
          finish({ buffer: buf, finalUrl: parsed.toString() });
        });

        res.on('error', () => finish(null));
      }
    );

    req.on('timeout', () => {
      req.destroy();
      finish(null);
    });
    req.on('error', () => finish(null));
    req.end();
  });
}

async function downloadHighestResPinImage(
  candidate: DiscoveredPin
): Promise<{
  buffer: Buffer;
  width: number;
  height: number;
  format: 'jpg' | 'png' | 'webp';
  finalUrl: string;
} | null> {
  const upgradeUrls = buildPinimgUpgradeCandidates(candidate.rawUrl);
  for (const url of upgradeUrls) {
    const res = await downloadImageBuffer(url, DOWNLOAD_TIMEOUT_MS);
    if (!res) continue;

    const dims = readImageDimensionsFromBuffer(res.buffer);
    if (!dims) continue;

    return {
      buffer: res.buffer,
      width: dims.width,
      height: dims.height,
      format: dims.format,
      finalUrl: res.finalUrl,
    };
  }
  return null;
}

function buildStatusSnapshot(requestedOutputDir?: string): PinterestStatusResponse {
  const st = getRunnerState();
  const effectiveDir =
    st.status === 'RUNNING' || st.status === 'STOPPING'
      ? st.activeOutputRootDir
      : resolveOutputRootDir(requestedOutputDir || st.activeOutputRootDir);

  const { keywordCounts, groupCounts } = computeManifestCounts(effectiveDir);

  return {
    status: st.status,
    outputRootDir: effectiveDir,
    defaultOutputRootDir: path.resolve(getDefaultPinterestOutputDir()),
    currentKeyword: st.currentKeyword,
    currentKeywordIndex: st.currentKeywordIndex,
    totalKeywords: st.totalKeywords,
    totalDiscovered: st.totalDiscovered,
    totalDownloaded: st.totalDownloaded,
    totalSkippedDup: st.totalSkippedDup,
    totalSkippedLowRes: st.totalSkippedLowRes,
    totalSkippedAspect: st.totalSkippedAspect,
    totalFailed: st.totalFailed,
    keywordCounts,
    groupCounts,
    startedAt: st.startedAt,
    finishedAt: st.finishedAt,
    lastError: st.lastError,
    chromeLoginOpen: st.chromeLoginOpen,
    logs: [...st.logs],
  };
}

export function getPinterestStatus(requestedOutputDir?: string): PinterestStatusResponse {
  return buildStatusSnapshot(requestedOutputDir);
}

export async function stopPinterestJob(): Promise<PinterestStatusResponse> {
  const st = getRunnerState();
  if (st.status === 'RUNNING') {
    st.stopRequested = true;
    st.status = 'STOPPING';
    appendLog('Đã nhận yêu cầu dừng. Đang chờ các tác vụ tải hiện tại hoàn tất...');
  }
  return buildStatusSnapshot();
}

export async function startPinterestJob(
  req: PinterestStartRequest
): Promise<PinterestStatusResponse> {
  const st = getRunnerState();
  if (st.status === 'RUNNING' || st.status === 'STOPPING') {
    throw new Error('Tiến trình tải ảnh Pinterest đang chạy. Vui lòng dừng trước khi chạy lại.');
  }

  const outputRootDir = resolveOutputRootDir(req.outputRootDir);
  fs.mkdirSync(outputRootDir, { recursive: true });

  const combinedKeywords: string[] = [];
  const seenKwLower = new Set<string>();
  const addKw = (raw: string) => {
    const clean = String(raw || '').trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seenKwLower.has(key)) return;
    seenKwLower.add(key);
    combinedKeywords.push(clean);
  };

  for (const kw of Array.isArray(req.selectedKeywords) ? req.selectedKeywords : []) {
    addKw(kw);
  }
  for (const kw of Array.isArray(req.customKeywords) ? req.customKeywords : []) {
    addKw(kw);
  }

  if (combinedKeywords.length === 0) {
    throw new Error('Vui lòng chọn ít nhất 1 từ khóa hoặc nhập từ khóa tùy chỉnh.');
  }

  const maxImagesPerKeyword = Math.min(
    150,
    Math.max(1, Math.floor(Number(req.maxImagesPerKeyword) || 25))
  );
  const minWidth = Math.min(4000, Math.max(200, Math.floor(Number(req.minWidth) || 800)));
  const minHeight = Math.min(4000, Math.max(150, Math.floor(Number(req.minHeight) || 400)));
  const concurrency = Math.min(8, Math.max(1, Math.floor(Number(req.concurrency) || 4)));
  const aspectFilter: PinterestAspectFilter = ['ALL', 'PORTRAIT', 'LANDSCAPE', 'SQUARE'].includes(
    req.aspectFilter
  )
    ? req.aspectFilter
    : 'ALL';
  const folderMode: PinterestFolderMode =
    req.folderMode === 'KEYWORD_SUBFOLDERS' ? 'KEYWORD_SUBFOLDERS' : 'GROUP_FOLDERS';
  const useHeadless = req.useHeadless !== false;

  st.status = 'RUNNING';
  st.stopRequested = false;
  st.activeOutputRootDir = outputRootDir;
  st.currentKeyword = combinedKeywords[0];
  st.currentKeywordIndex = 0;
  st.totalKeywords = combinedKeywords.length;
  st.totalDiscovered = 0;
  st.totalDownloaded = 0;
  st.totalSkippedDup = 0;
  st.totalSkippedLowRes = 0;
  st.totalSkippedAspect = 0;
  st.totalFailed = 0;
  st.startedAt = new Date().toISOString();
  st.finishedAt = null;
  st.lastError = null;
  st.logs = [];

  appendLog(
    `Khởi động tải ảnh gốc Pinterest: ${combinedKeywords.length} từ khóa | tối đa ${maxImagesPerKeyword} ảnh/từ khóa | minWidth=${minWidth}px | tỷ lệ=${aspectFilter} | thư mục=${outputRootDir}`
  );

  const runJob = async () => {
    let browser: Browser | null = null;
    let ownedByJob = false;

    const manifest = loadManifest(outputRootDir);
    const seenPinHashes = new Set<string>(manifest.items.map((item) => item.pinHash.toLowerCase()));
    const seenSha256 = new Set<string>(manifest.items.map((item) => item.sha256.toLowerCase()));

    try {
      const conn = await connectOrLaunchPinterestBrowser(useHeadless);
      browser = conn.browser;
      ownedByJob = conn.ownedByJob;
      appendLog(
        ownedByJob
          ? `Đã mở Chrome tạm độc lập cổng ${PINTEREST_CDP_PORT} (hồ sơ ngoài thư mục dự án).`
          : `Đã kết nối lại phiên Chrome cổng ${PINTEREST_CDP_PORT} đang mở sẵn.`
      );

      for (let i = 0; i < combinedKeywords.length; i += 1) {
        if (st.stopRequested) break;

        const keyword = combinedKeywords[i];
        const groupInfo = resolveGroupForKeyword(keyword);
        const kwSlug = slugifyKeyword(keyword);

        st.currentKeyword = keyword;
        st.currentKeywordIndex = i + 1;
        appendLog(`[${i + 1}/${combinedKeywords.length}] Đang quét từ khóa: "${keyword}"`);

        let candidates: DiscoveredPin[] = [];
        try {
          candidates = await discoverPinsFromPinterestPage(
            browser,
            keyword,
            maxImagesPerKeyword,
            () => st.stopRequested
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          appendLog(`Lỗi khi mở trang tìm kiếm Pinterest cho "${keyword}": ${msg}`);
        }

        const bingThreshold = Math.min(5, maxImagesPerKeyword);
        if (!st.stopRequested && candidates.length < bingThreshold) {
          appendLog(
            `Pinterest chỉ trả về ${candidates.length} Pin cho "${keyword}". Đang bổ sung từ nguồn Bing Images (site:pinterest.com)...`
          );
          const bingCandidates = await discoverPinsFromBingFallback(keyword);
          const existingHashes = new Set(candidates.map((c) => c.pinHash));
          for (const bc of bingCandidates) {
            if (!existingHashes.has(bc.pinHash)) {
              existingHashes.add(bc.pinHash);
              candidates.push(bc);
            }
          }
          appendLog(`Tổng ứng viên sau khi bổ sung Bing: ${candidates.length} Pin.`);
        } else {
          appendLog(`Phát hiện ${candidates.length} Pin cho "${keyword}".`);
        }

        st.totalDiscovered += candidates.length;

        const targetDir =
          folderMode === 'KEYWORD_SUBFOLDERS'
            ? path.join(outputRootDir, groupInfo.folderName, kwSlug)
            : path.join(outputRootDir, groupInfo.folderName);

        let savedForKeyword = 0;
        let cursor = 0;
        let unsavedManifestWrites = 0;

        const worker = async () => {
          while (!st.stopRequested && savedForKeyword < maxImagesPerKeyword) {
            const idx = cursor;
            cursor += 1;
            if (idx >= candidates.length) break;

            const candidate = candidates[idx];
            const hashKey = candidate.pinHash.toLowerCase();

            // Layer 1 dedup: pinHash before downloading
            if (seenPinHashes.has(hashKey)) {
              st.totalSkippedDup += 1;
              continue;
            }
            seenPinHashes.add(hashKey);

            const downloaded = await downloadHighestResPinImage(candidate);
            if (!downloaded) {
              st.totalFailed += 1;
              continue;
            }

            if (downloaded.width < minWidth || downloaded.height < minHeight) {
              st.totalSkippedLowRes += 1;
              continue;
            }

            if (!matchesAspectFilter(downloaded.width, downloaded.height, aspectFilter)) {
              st.totalSkippedAspect += 1;
              continue;
            }

            const sha256 = computeBufferSha256(downloaded.buffer);
            if (seenSha256.has(sha256)) {
              st.totalSkippedDup += 1;
              continue;
            }

            if (savedForKeyword >= maxImagesPerKeyword) {
              break;
            }

            seenSha256.add(sha256);
            savedForKeyword += 1;

            const shortHash = sha256.slice(0, 8);
            const fileName = `${kwSlug}__${downloaded.width}x${downloaded.height}__${shortHash}.${downloaded.format}`;
            fs.mkdirSync(targetDir, { recursive: true });
            const fullPath = path.join(targetDir, fileName);
            fs.writeFileSync(fullPath, downloaded.buffer);

            const relativePath = path.relative(outputRootDir, fullPath).replace(/\\/g, '/');

            manifest.items.unshift({
              id: sha256.slice(0, 16),
              pinHash: hashKey,
              pinId: candidate.pinId,
              sha256,
              keyword,
              groupId: groupInfo.groupId,
              folderName: groupInfo.folderName,
              relativePath,
              fileName,
              width: downloaded.width,
              height: downloaded.height,
              format: downloaded.format,
              bytes: downloaded.buffer.length,
              sourceUrl: downloaded.finalUrl,
              pinUrl: candidate.pinUrl,
              title: candidate.title,
              downloadedAt: new Date().toISOString(),
            });

            st.totalDownloaded += 1;
            unsavedManifestWrites += 1;

            if (unsavedManifestWrites >= 3) {
              saveManifestAtomic(outputRootDir, manifest);
              unsavedManifestWrites = 0;
            }
          }
        };

        await Promise.all(Array.from({ length: concurrency }, () => worker()));

        if (unsavedManifestWrites > 0) {
          saveManifestAtomic(outputRootDir, manifest);
        }

        appendLog(
          `Hoàn tất "${keyword}": đã lưu +${savedForKeyword} ảnh nét (tổng phiên: ${st.totalDownloaded}).`
        );
      }

      saveManifestAtomic(outputRootDir, manifest);
      st.status = st.stopRequested ? 'STOPPED' : 'COMPLETED';
      st.finishedAt = new Date().toISOString();
      appendLog(
        st.stopRequested
          ? `Đã dừng tiến trình. Tổng tải mới: ${st.totalDownloaded} | Trùng: ${st.totalSkippedDup} | Ảnh nhỏ: ${st.totalSkippedLowRes}.`
          : `Hoàn tất toàn bộ ${st.totalKeywords} từ khóa. Tổng tải mới: ${st.totalDownloaded} | Trùng: ${st.totalSkippedDup} | Ảnh nhỏ: ${st.totalSkippedLowRes} | Sai tỷ lệ: ${st.totalSkippedAspect}.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      st.status = 'ERROR';
      st.lastError = msg;
      st.finishedAt = new Date().toISOString();
      appendLog(`LỖI TIẾN TRÌNH: ${msg}`);
    } finally {
      st.stopRequested = false;
      st.activePromise = null;
      if (browser) {
        try {
          if (ownedByJob) {
            await browser.close();
          } else {
            browser.disconnect();
          }
        } catch {
          // Ignore browser cleanup error
        }
      }
    }
  };

  st.activePromise = runJob();
  return buildStatusSnapshot(outputRootDir);
}

export function listPinterestGallery(params: {
  outputRootDir?: string;
  groupId?: string;
  search?: string;
  aspectFilter?: PinterestAspectFilter;
}): PinterestGalleryResponse {
  const outputRootDir = resolveOutputRootDir(params.outputRootDir);
  const manifest = loadManifest(outputRootDir);

  const groupCounts: Record<string, number> = {};
  const keywordCounts: Record<string, number> = {};
  const existingItems: PinterestManifestItem[] = [];

  for (const item of manifest.items) {
    const safePath = resolveSafeImagePath(outputRootDir, item.relativePath);
    if (!safePath || !fs.existsSync(safePath)) continue;
    existingItems.push(item);
    groupCounts[item.groupId] = (groupCounts[item.groupId] || 0) + 1;
    keywordCounts[item.keyword] = (keywordCounts[item.keyword] || 0) + 1;
  }

  const groupFilter = String(params.groupId || 'ALL').trim().toUpperCase();
  const searchLower = String(params.search || '').trim().toLowerCase();
  const aspectFilter: PinterestAspectFilter = ['ALL', 'PORTRAIT', 'LANDSCAPE', 'SQUARE'].includes(
    params.aspectFilter || 'ALL'
  )
    ? (params.aspectFilter as PinterestAspectFilter)
    : 'ALL';

  const filtered = existingItems.filter((item) => {
    if (groupFilter && groupFilter !== 'ALL' && item.groupId !== groupFilter) {
      return false;
    }
    if (searchLower) {
      const haystack = `${item.keyword} ${item.fileName} ${item.title || ''}`.toLowerCase();
      if (!haystack.includes(searchLower)) {
        return false;
      }
    }
    if (!matchesAspectFilter(item.width, item.height, aspectFilter)) {
      return false;
    }
    return true;
  });

  return {
    outputRootDir,
    total: existingItems.length,
    groupCounts,
    keywordCounts,
    items: filtered,
  };
}

export function deletePinterestImage(params: {
  outputRootDir?: string;
  id?: string;
  relativePath?: string;
}): { deleted: boolean; remaining: number } {
  const outputRootDir = resolveOutputRootDir(params.outputRootDir);
  const manifest = loadManifest(outputRootDir);

  const targetIndex = manifest.items.findIndex((item) => {
    if (params.id && item.id === params.id) return true;
    if (params.relativePath && item.relativePath === params.relativePath) return true;
    return false;
  });

  if (targetIndex === -1) {
    return { deleted: false, remaining: manifest.items.length };
  }

  const [removed] = manifest.items.splice(targetIndex, 1);
  const safePath = resolveSafeImagePath(outputRootDir, removed.relativePath);
  if (safePath && fs.existsSync(safePath)) {
    fs.unlinkSync(safePath);
  }

  saveManifestAtomic(outputRootDir, manifest);
  return { deleted: true, remaining: manifest.items.length };
}

export function resolveImageFileForServing(params: {
  outputRootDir?: string;
  relativePath: string;
}): { fullPath: string; contentType: string; fileName: string } | null {
  const st = getRunnerState();
  const rootDir = params.outputRootDir
    ? path.resolve(params.outputRootDir)
    : st.activeOutputRootDir;

  // Allow any previously resolved or configured root directory while enforcing strict traversal check inside it
  const rootKey = normalizeRootKey(rootDir);
  if (!st.allowedOutputRoots.has(rootKey)) {
    // Permit only if directory actually contains our manifest.json to avoid arbitrary filesystem reads
    if (!fs.existsSync(getManifestPath(rootDir))) {
      return null;
    }
    st.allowedOutputRoots.add(rootKey);
  }

  const fullPath = resolveSafeImagePath(rootDir, params.relativePath);
  if (!fullPath || !fs.existsSync(fullPath)) {
    return null;
  }

  const ext = path.extname(fullPath).toLowerCase();
  const contentType =
    ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';

  return {
    fullPath,
    contentType,
    fileName: path.basename(fullPath),
  };
}

export function openPinterestOutputFolder(outputRootDir?: string): {
  ok: boolean;
  path: string;
  message: string;
} {
  const resolvedDir = resolveOutputRootDir(outputRootDir);
  fs.mkdirSync(resolvedDir, { recursive: true });

  const cmd =
    process.platform === 'win32'
      ? 'explorer.exe'
      : process.platform === 'darwin'
      ? 'open'
      : 'xdg-open';

  const child = spawn(cmd, [resolvedDir], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();

  return {
    ok: true,
    path: resolvedDir,
    message: `Đã mở thư mục lưu ảnh: ${resolvedDir}`,
  };
}
