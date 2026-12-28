import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';
import { diagnosticLogger } from '@/lib/diagnostic-logger';

if (!process.env.UV_THREADPOOL_SIZE) {
  process.env.UV_THREADPOOL_SIZE = '16';
}

const globalStopState = globalThis as unknown as {
  __tv247StopRequested?: boolean;
};

export function requestGlobalStop(): void {
  globalStopState.__tv247StopRequested = true;
}

export function resetGlobalStop(): void {
  globalStopState.__tv247StopRequested = false;
}

export function isGlobalStopRequested(): boolean {
  return Boolean(globalStopState.__tv247StopRequested);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function withHardTimeout<T>(
  promise: Promise<T>,
  ms: number,
  onTimeoutCleanup?: () => void,
  fallbackValue?: T
): Promise<T> {
  promise.catch(() => {});
  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => {
      try {
        onTimeoutCleanup?.();
      } catch {
        // ignore cleanup error
      }
      if (fallbackValue !== undefined) {
        resolve(fallbackValue);
      } else {
        reject(new Error(`HARD_TIMEOUT_${ms}ms`));
      }
    }, Math.max(1, ms));
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function formatTimeLog(message: string): string {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  return `[${hh}:${mm}:${ss}] ${message}`;
}

export interface AsyncQueueOptions {
  concurrency: number;
  minDelayMs?: number;
  maxDelayMs?: number;
}

export class AsyncQueue {
  private readonly concurrency: number;
  private readonly minDelayMs: number;
  private readonly maxDelayMs: number;
  private activeCount = 0;
  private queue: Array<() => void> = [];
  private lastLaunchAt = 0;

  constructor(options: AsyncQueueOptions) {
    this.concurrency = Math.max(1, options.concurrency);
    this.minDelayMs = options.minDelayMs ?? 0;
    this.maxDelayMs = options.maxDelayMs ?? this.minDelayMs;
  }

  private nextDelayMs(): number {
    if (this.maxDelayMs <= 0) return 0;
    if (this.maxDelayMs <= this.minDelayMs) return this.minDelayMs;
    return (
      this.minDelayMs +
      Math.floor(Math.random() * (this.maxDelayMs - this.minDelayMs + 1))
    );
  }

  async schedule<T>(task: () => Promise<T>): Promise<T> {
    while (this.activeCount >= this.concurrency) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }

    this.activeCount += 1;
    try {
      const waitGap = this.nextDelayMs();
      if (waitGap > 0) {
        const elapsed = Date.now() - this.lastLaunchAt;
        if (elapsed < waitGap) {
          await sleep(waitGap - elapsed);
        }
      }
      this.lastLaunchAt = Date.now();
      return await task();
    } finally {
      this.activeCount -= 1;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

export async function runConcurrent<T, R>(
  items: T[],
  worker: (item: T, index: number) => Promise<R>,
  options: AsyncQueueOptions
): Promise<R[]> {
  const queue = new AsyncQueue(options);
  return Promise.all(
    items.map((item, idx) =>
      queue.schedule(async () => {
        if (isGlobalStopRequested()) {
          throw new Error('STOPPED_BY_USER');
        }
        return worker(item, idx);
      })
    )
  );
}

export interface SmartFetchResult {
  ok: boolean;
  status: number;
  finalUrl: string;
  contentType: string;
  body: string;
  locationHeader?: string;
  error?: string;
}

const DEFAULT_BROWSER_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept:
    'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7',
  'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7',
  'Accept-Encoding': 'gzip, deflate, br',
  'Cache-Control': 'no-cache',
};

function decompressBuffer(buf: Buffer, encoding?: string): Buffer {
  const enc = (encoding || '').toLowerCase().trim();
  try {
    if (enc === 'gzip' || enc === 'x-gzip') {
      return zlib.gunzipSync(buf);
    }
    if (enc === 'deflate') {
      return zlib.inflateSync(buf);
    }
    if (enc === 'br') {
      return zlib.brotliDecompressSync(buf);
    }
  } catch {
    // Return raw buffer on malformed compression
  }
  return buf;
}

function singleHttpRequest(
  rawUrl: string,
  options: {
    timeoutMs: number;
    maxBytes: number;
    allowInsecureTls: boolean;
    headers?: Record<string, string>;
  }
): Promise<SmartFetchResult> {
  return new Promise((resolve) => {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      resolve({
        ok: false,
        status: 0,
        finalUrl: rawUrl,
        contentType: '',
        body: '',
        error: 'URL không hợp lệ',
      });
      return;
    }

    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;
    let settled = false;

    const finish = (result: SmartFetchResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const req = transport.request(
      parsed,
      {
        method: 'GET',
        headers: {
          ...DEFAULT_BROWSER_HEADERS,
          ...options.headers,
        },
        ...(isHttps ? { rejectUnauthorized: !options.allowInsecureTls } : {}),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const contentType = String(res.headers['content-type'] ?? '');
        const locRaw = res.headers.location;
        const locationHeader = Array.isArray(locRaw) ? locRaw[0] : locRaw;

        if (status >= 300 && status < 400 && locationHeader) {
          res.resume();
          finish({
            ok: false,
            status,
            finalUrl: rawUrl,
            contentType,
            body: '',
            locationHeader,
          });
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;

        res.on('data', (chunk: Buffer) => {
          const sliceLen = Math.min(chunk.length, options.maxBytes - total);
          if (sliceLen > 0) {
            chunks.push(sliceLen === chunk.length ? chunk : chunk.subarray(0, sliceLen));
            total += sliceLen;
          }
          if (total >= options.maxBytes) {
            res.destroy();
          }
        });

        const assemble = () => {
          const rawBuf = Buffer.concat(chunks);
          const enc = String(res.headers['content-encoding'] ?? '');
          const decodedBuf = total < options.maxBytes ? decompressBuffer(rawBuf, enc) : rawBuf;
          const charsetIso = /charset=iso-8859-1|latin1/i.test(contentType);
          const text = decodedBuf.toString(charsetIso ? 'latin1' : 'utf8');
          finish({
            ok: status >= 200 && status < 400,
            status,
            finalUrl: rawUrl,
            contentType,
            body: text,
          });
        };

        res.on('end', assemble);
        res.on('close', assemble);
        res.on('error', (err) => {
          finish({
            ok: false,
            status,
            finalUrl: rawUrl,
            contentType,
            body: '',
            error: err.message,
          });
        });
      }
    );

    req.setTimeout(options.timeoutMs, () => {
      req.destroy(new Error(`Timeout sau ${options.timeoutMs}ms`));
    });

    req.on('error', (err) => {
      finish({
        ok: false,
        status: 0,
        finalUrl: rawUrl,
        contentType: '',
        body: '',
        error: err.message,
      });
    });

    req.end();
  });
}

export async function fetchHtmlSmart(
  url: string,
  options: {
    timeoutMs?: number;
    maxBytes?: number;
    allowInsecureTls?: boolean;
    maxRedirects?: number;
    maxRetries?: number;
    followRedirects?: boolean;
    headers?: Record<string, string>;
  } = {}
): Promise<SmartFetchResult> {
  const timeoutMs = options.timeoutMs ?? 8000;
  const maxBytes = options.maxBytes ?? 400 * 1024;
  const allowInsecureTls = options.allowInsecureTls !== false;
  const maxRedirects = options.maxRedirects ?? 5;
  const maxRetries = options.maxRetries ?? 1;
  const followRedirects = options.followRedirects !== false;

  let lastResult: SmartFetchResult = {
    ok: false,
    status: 0,
    finalUrl: url,
    contentType: '',
    body: '',
    error: 'Không phản hồi',
  };

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    let currentUrl = url;
    let redirects = 0;

    while (redirects <= maxRedirects) {
      const res = await singleHttpRequest(currentUrl, {
        timeoutMs,
        maxBytes,
        allowInsecureTls,
        headers: options.headers,
      });

      if (followRedirects && res.status >= 300 && res.status < 400 && res.locationHeader) {
        try {
          currentUrl = new URL(res.locationHeader, currentUrl).toString();
          redirects += 1;
          continue;
        } catch {
          lastResult = res;
          break;
        }
      }

      lastResult = res;
      break;
    }

    if (lastResult.ok || (lastResult.status >= 400 && lastResult.status < 500 && lastResult.status !== 429)) {
      return lastResult;
    }

    if (attempt < maxRetries) {
      await sleep(500 * Math.pow(2, attempt));
    }
  }

  return lastResult;
}

export async function fetchJsonSmart<T>(
  url: string,
  options: { timeoutMs?: number; maxRetries?: number } = {}
): Promise<{ ok: boolean; status: number; data: T | null; error?: string }> {
  const res = await fetchHtmlSmart(url, {
    timeoutMs: options.timeoutMs ?? 10000,
    maxBytes: 1500 * 1024,
    maxRetries: options.maxRetries ?? 2,
    headers: {
      Accept: 'application/json, text/plain, */*',
    },
  });

  if (!res.ok) {
    return { ok: false, status: res.status, data: null, error: res.error || `HTTP ${res.status}` };
  }

  try {
    const data = JSON.parse(res.body) as T;
    return { ok: true, status: res.status, data };
  } catch {
    return { ok: false, status: res.status, data: null, error: 'JSON không hợp lệ' };
  }
}

// =====================================================================
// TURBO STREAMING: Continuous Rolling Pool, Per-Host Limiter & Fast-Fail Fetch
// =====================================================================

export interface DynamicWorkerQueueOptions {
  concurrency: number;
  signal?: AbortSignal;
  isPaused?: () => boolean;
  onError?: (err: unknown) => void;
}

export interface DynamicWorkerQueueStats {
  pending: number;
  active: number;
  completed: number;
  failed: number;
  concurrency: number;
  producerDone: boolean;
}

/**
 * Dynamic rolling worker pool where producers keep pushing items while N
 * workers pull the next task in 0ms without batch barriers.
 */
export class DynamicWorkerQueue<T> {
  private readonly items: T[] = [];
  private concurrency: number;
  private readonly signal?: AbortSignal;
  private readonly isPaused?: () => boolean;
  private readonly onError?: (err: unknown) => void;
  private readonly worker: (item: T) => Promise<void>;

  private active = 0;
  private completed = 0;
  private failed = 0;
  private producerDone = false;
  private idleResolvers: Array<() => void> = [];
  private waiterQueue: Array<() => void> = [];
  private pumping = false;

  constructor(worker: (item: T) => Promise<void>, options: DynamicWorkerQueueOptions) {
    this.worker = worker;
    this.concurrency = Math.max(1, options.concurrency);
    this.signal = options.signal;
    this.isPaused = options.isPaused;
    this.onError = options.onError;

    if (this.signal) {
      this.signal.addEventListener('abort', () => {
        this.wakeWaiters();
        this.checkIdle();
      });
    }
  }

  setConcurrency(nextConcurrency: number): void {
    this.concurrency = Math.max(1, Math.floor(nextConcurrency));
    this.pump();
  }

  push(item: T): void {
    if (this.signal?.aborted) return;
    this.items.push(item);
    this.pump();
  }

  pushMany(batch: T[]): void {
    if (this.signal?.aborted || batch.length === 0) return;
    for (const item of batch) {
      this.items.push(item);
    }
    this.pump();
  }

  markProducerDone(): void {
    this.producerDone = true;
    this.wakeWaiters();
    this.checkIdle();
  }

  getStats(): DynamicWorkerQueueStats {
    return {
      pending: this.items.length,
      active: this.active,
      completed: this.completed,
      failed: this.failed,
      concurrency: this.concurrency,
      producerDone: this.producerDone,
    };
  }

  async waitIdle(): Promise<void> {
    if (this.isSettled()) return;
    await new Promise<void>((resolve) => {
      this.idleResolvers.push(resolve);
    });
  }

  private isSettled(): boolean {
    if (this.signal?.aborted) {
      return this.active === 0;
    }
    return this.producerDone && this.items.length === 0 && this.active === 0;
  }

  private wakeWaiters(): void {
    while (this.waiterQueue.length > 0) {
      const fn = this.waiterQueue.shift();
      if (fn) fn();
    }
  }

  private checkIdle(): void {
    if (!this.isSettled()) return;
    const resolvers = this.idleResolvers.splice(0, this.idleResolvers.length);
    for (const resolve of resolvers) resolve();
  }

  private async waitWhilePaused(): Promise<void> {
    while (this.isPaused?.() && !this.signal?.aborted) {
      await sleep(150);
    }
  }

  private pump(): void {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (
        this.active < this.concurrency &&
        this.items.length > 0 &&
        !this.signal?.aborted
      ) {
        const nextItem = this.items.shift();
        if (nextItem === undefined) break;
        this.active += 1;
        void this.runSingle(nextItem);
      }
      this.wakeWaiters();
      this.checkIdle();
    } finally {
      this.pumping = false;
    }
  }

  private async runSingle(item: T): Promise<void> {
    try {
      await this.waitWhilePaused();
      if (!this.signal?.aborted) {
        await this.worker(item);
        this.completed += 1;
      }
    } catch (err) {
      this.failed += 1;
      this.onError?.(err);
    } finally {
      this.active -= 1;
      this.pump();
      this.checkIdle();
    }
  }
}

export { DynamicWorkerQueue as ContinuousRollingPool };

/**
 * Lightweight per-hostname concurrency and delay limiter.
 */
export class PerHostLimiter {
  private readonly hostQueues = new Map<string, AsyncQueue>();
  private readonly maxPerHost: number;
  private readonly minDelayMs: number;

  constructor(maxPerHost = 2, minDelayMs = 80) {
    this.maxPerHost = Math.max(1, maxPerHost);
    this.minDelayMs = Math.max(0, minDelayMs);
  }

  async schedule<T>(urlOrHost: string, task: () => Promise<T>): Promise<T> {
    let host = urlOrHost.toLowerCase();
    try {
      if (urlOrHost.includes('://')) {
        host = new URL(urlOrHost).hostname.toLowerCase();
      }
    } catch {
      // Keep raw host string
    }

    let q = this.hostQueues.get(host);
    if (!q) {
      q = new AsyncQueue({
        concurrency: this.maxPerHost,
        minDelayMs: this.minDelayMs,
        maxDelayMs: this.minDelayMs,
      });
      this.hostQueues.set(host, q);
    }
    return q.schedule(task);
  }
}

const keepAliveHttpAgent = new http.Agent({
  keepAlive: true,
  maxSockets: 200,
  maxFreeSockets: 48,
  timeout: 15000,
});

const keepAliveHttpsAgent = new https.Agent({
  keepAlive: true,
  maxSockets: 200,
  maxFreeSockets: 48,
  timeout: 15000,
});

const keepAliveInsecureHttpsAgent = new https.Agent({
  keepAlive: true,
  maxSockets: 200,
  maxFreeSockets: 48,
  timeout: 15000,
  rejectUnauthorized: false,
});

const MAX_HOST_PROTOCOL_CACHE = 30_000;
const hostProtocolPreference = new Map<string, 'http:' | 'https:'>();

function normalizeProtocolCacheHost(rawUrlOrHost: string): string {
  const input = (rawUrlOrHost || '').trim().toLowerCase();
  if (!input) return '';
  try {
    if (input.includes('://')) {
      return new URL(input).hostname.toLowerCase().replace(/^www\./, '');
    }
  } catch {
    // Fallback to raw strip
  }
  return input.split('/')[0]?.split(':')[0]?.replace(/^www\./, '') || '';
}

export function getHostProtocolPreference(rawUrlOrHost: string): 'http:' | 'https:' | undefined {
  const host = normalizeProtocolCacheHost(rawUrlOrHost);
  if (!host) return undefined;
  return hostProtocolPreference.get(host);
}

export function setHostProtocolPreference(rawUrlOrHost: string, protocol: 'http:' | 'https:'): void {
  const host = normalizeProtocolCacheHost(rawUrlOrHost);
  if (!host) return;
  if (!hostProtocolPreference.has(host) && hostProtocolPreference.size >= MAX_HOST_PROTOCOL_CACHE) {
    const oldestKey = hostProtocolPreference.keys().next().value;
    if (oldestKey !== undefined) {
      hostProtocolPreference.delete(oldestKey);
    }
  }
  hostProtocolPreference.set(host, protocol);
}

export function applyHostProtocolPreference(rawUrl: string): string {
  if (!rawUrl || !/^https:\/\//i.test(rawUrl)) return rawUrl;
  const pref = getHostProtocolPreference(rawUrl);
  if (pref === 'http:') {
    return rawUrl.replace(/^https:\/\//i, 'http://');
  }
  return rawUrl;
}

export function clearHostProtocolPreference(): void {
  hostProtocolPreference.clear();
}

const fastDnsResolver = new dns.promises.Resolver();
try {
  fastDnsResolver.setServers(['1.1.1.1', '8.8.8.8', '1.0.0.1', '8.8.4.4']);
} catch {
  // Keep default OS resolvers if custom assignment fails
}

const DNS_ALIVE_TTL_MS = 30 * 60 * 1000;
const DNS_DEAD_TTL_MS = 20 * 60 * 1000;
const DEFINITE_DNS_DEAD_CODES = new Set([
  'ENOTFOUND',
  'ENODATA',
  'NXDOMAIN',
  'NOTFOUND',
  'EAI_NONAME',
]);

const aliveDomainCache = new Map<string, number>();
const deadDomainCache = new Map<string, { expiresAt: number; errorCode: string }>();
const dnsPendingCache = new Map<
  string,
  Promise<{ ok: boolean; errorCode?: string; confirmedDead?: boolean }>
>();

export function clearDnsAliveCache(): void {
  aliveDomainCache.clear();
  deadDomainCache.clear();
  dnsPendingCache.clear();
}

const DIRECTORY_HOST_SUFFIXES = [
  'trangvang247.com',
  'trangvangvietnam.com',
  'congdongdoanhnghiep.vn',
  'dichvucong.online.gov.vn',
  'online.gov.vn',
  'diachidoanhnghiep.com',
] as const;

export function isProtectedDirectoryHost(hostname: string): boolean {
  const cleanHost = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/^www\./, '');
  if (!cleanHost) return false;
  return DIRECTORY_HOST_SUFFIXES.some(
    (suffix) => cleanHost === suffix || cleanHost.endsWith(`.${suffix}`)
  );
}

export interface DnsCheckDeps {
  resolve4Fn?: (hostname: string) => Promise<string[]>;
  lookupFn?: (hostname: string) => Promise<unknown>;
  retryDelayMs?: number;
}

export async function checkHostnameDnsWithTimeout(
  hostname: string,
  timeoutMs = 2000,
  deps?: DnsCheckDeps
): Promise<{ ok: boolean; errorCode?: string; confirmedDead?: boolean }> {
  const cleanHost = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!cleanHost) return { ok: false, errorCode: 'INVALID_HOST', confirmedDead: true };
  if (cleanHost === 'localhost' || net.isIP(cleanHost) !== 0) {
    return { ok: true };
  }

  const protectedDir = isProtectedDirectoryHost(cleanHost);
  const useCache = !deps && !protectedDir;
  const now = Date.now();

  if (useCache) {
    const aliveUntil = aliveDomainCache.get(cleanHost);
    if (aliveUntil && aliveUntil > now) {
      return { ok: true };
    }
    const deadEntry = deadDomainCache.get(cleanHost);
    if (deadEntry && deadEntry.expiresAt > now) {
      return { ok: false, errorCode: deadEntry.errorCode, confirmedDead: true };
    }

    const inflight = dnsPendingCache.get(cleanHost);
    if (inflight) {
      return inflight;
    }
  }

  const resolve4Fn = deps?.resolve4Fn ?? ((h: string) => fastDnsResolver.resolve4(h));
  const lookupFn = deps?.lookupFn ?? ((h: string) => dns.promises.lookup(h));
  const retryDelayMs = deps?.retryDelayMs ?? 600;

  const probeResolve4 = async (h: string, ms: number): Promise<{ ok: boolean; code: string }> => {
    try {
      const ips = await withHardTimeout(resolve4Fn(h), Math.max(50, ms));
      if (Array.isArray(ips) && ips.length > 0) {
        return { ok: true, code: 'OK' };
      }
      return { ok: false, code: 'ENODATA' };
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      const msg = e?.message || '';
      if (msg.startsWith('HARD_TIMEOUT_')) {
        return { ok: false, code: 'DNS_TIMEOUT' };
      }
      return { ok: false, code: (e?.code || 'DNS_ERR').toUpperCase() };
    }
  };

  const probeLookup = async (h: string, ms: number): Promise<{ ok: boolean; code: string }> => {
    try {
      await withHardTimeout(lookupFn(h), Math.max(50, ms));
      return { ok: true, code: 'OK' };
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      const msg = e?.message || '';
      if (msg.startsWith('HARD_TIMEOUT_')) {
        return { ok: false, code: 'DNS_TIMEOUT' };
      }
      return { ok: false, code: (e?.code || 'ENOTFOUND').toUpperCase() };
    }
  };

  const runProbe = async (): Promise<{
    ok: boolean;
    errorCode?: string;
    confirmedDead?: boolean;
  }> => {
    const r1 = await probeResolve4(cleanHost, timeoutMs);
    if (r1.ok) {
      if (useCache) aliveDomainCache.set(cleanHost, Date.now() + DNS_ALIVE_TTL_MS);
      return { ok: true };
    }

    if (DEFINITE_DNS_DEAD_CODES.has(r1.code)) {
      const lk = await probeLookup(cleanHost, Math.min(1200, timeoutMs));
      if (lk.ok) {
        if (useCache) aliveDomainCache.set(cleanHost, Date.now() + DNS_ALIVE_TTL_MS);
        return { ok: true };
      }
      if (DEFINITE_DNS_DEAD_CODES.has(lk.code)) {
        if (useCache) {
          deadDomainCache.set(cleanHost, {
            expiresAt: Date.now() + DNS_DEAD_TTL_MS,
            errorCode: lk.code,
          });
        }
        return { ok: false, errorCode: lk.code, confirmedDead: true };
      }
      return { ok: false, errorCode: lk.code || r1.code, confirmedDead: false };
    }

    // Transient DNS error / ETIMEOUT / UDP blocked -> do NOT negative-cache; wait & retry once + OS lookup fallback
    if (retryDelayMs > 0) {
      await sleep(retryDelayMs);
    }
    const r2 = await probeResolve4(cleanHost, timeoutMs);
    if (r2.ok) {
      if (useCache) aliveDomainCache.set(cleanHost, Date.now() + DNS_ALIVE_TTL_MS);
      return { ok: true };
    }

    const lk2 = await probeLookup(cleanHost, Math.min(1200, timeoutMs));
    if (lk2.ok) {
      if (useCache) aliveDomainCache.set(cleanHost, Date.now() + DNS_ALIVE_TTL_MS);
      return { ok: true };
    }

    if (DEFINITE_DNS_DEAD_CODES.has(r2.code) && DEFINITE_DNS_DEAD_CODES.has(lk2.code)) {
      if (useCache) {
        deadDomainCache.set(cleanHost, {
          expiresAt: Date.now() + DNS_DEAD_TTL_MS,
          errorCode: lk2.code,
        });
      }
      return { ok: false, errorCode: lk2.code, confirmedDead: true };
    }

    return {
      ok: false,
      errorCode: r2.code === 'DNS_TIMEOUT' || lk2.code === 'DNS_TIMEOUT' ? 'DNS_TIMEOUT' : r2.code || lk2.code,
      confirmedDead: false,
    };
  };

  if (!useCache) {
    return runProbe();
  }

  const probePromise = runProbe().finally(() => {
    dnsPendingCache.delete(cleanHost);
  });
  dnsPendingCache.set(cleanHost, probePromise);
  return probePromise;
}

export async function resolveReachableWebsiteUrl(
  rawUrl: string,
  timeoutMs = 2000,
  deps?: DnsCheckDeps
): Promise<{
  ok: boolean;
  resolvedUrl: string;
  hostname: string;
  switchedWww: boolean;
  errorCode?: string;
  confirmedDead?: boolean;
}> {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return {
      ok: false,
      resolvedUrl: rawUrl,
      hostname: '',
      switchedWww: false,
      errorCode: 'INVALID_URL',
      confirmedDead: true,
    };
  }

  const first = await checkHostnameDnsWithTimeout(u.hostname, timeoutMs, deps);
  if (first.ok) {
    return {
      ok: true,
      resolvedUrl: rawUrl,
      hostname: u.hostname,
      switchedWww: false,
    };
  }

  const canTryWwwSwap =
    first.confirmedDead ||
    (first.errorCode !== undefined && DEFINITE_DNS_DEAD_CODES.has(first.errorCode));

  if (canTryWwwSwap) {
    const lowerHost = u.hostname.toLowerCase();
    const altHost = lowerHost.startsWith('www.') ? u.hostname.slice(4) : `www.${u.hostname}`;
    if (altHost && altHost.includes('.')) {
      const alt = await checkHostnameDnsWithTimeout(altHost, timeoutMs, deps);
      if (alt.ok) {
        u.hostname = altHost;
        return {
          ok: true,
          resolvedUrl: u.toString(),
          hostname: altHost,
          switchedWww: true,
        };
      }
    }
  }

  return {
    ok: false,
    resolvedUrl: rawUrl,
    hostname: u.hostname,
    switchedWww: false,
    errorCode: first.errorCode,
    confirmedDead: first.confirmedDead,
  };
}

async function checkHostDnsAlive(hostname: string, dnsTimeoutMs: number): Promise<boolean> {
  if (isProtectedDirectoryHost(hostname)) return true;
  const res = await checkHostnameDnsWithTimeout(hostname, dnsTimeoutMs);
  return res.ok;
}

function isAllowedHtmlContentType(contentType: string): boolean {
  const ct = contentType.toLowerCase().split(';')[0]?.trim() || '';
  if (!ct) return true;
  return (
    ct.includes('text/html') ||
    ct.includes('application/xhtml+xml') ||
    ct.includes('text/plain') ||
    ct.includes('application/json') ||
    ct.includes('text/xml') ||
    ct.includes('application/xml')
  );
}

export interface FastFetchHtmlOptions {
  dnsTimeoutMs?: number;
  connectTimeoutMs?: number;
  headerTimeoutMs?: number;
  bodyTimeoutMs?: number;
  totalTimeoutMs?: number;
  maxBytes?: number;
  allowInsecureTls?: boolean;
  maxRedirects?: number;
  skipNonHtmlContentType?: boolean;
  forceCloseConnection?: boolean;
  signal?: AbortSignal;
  headers?: Record<string, string>;
}

export interface FastFetchResult extends SmartFetchResult {
  bytesRead: number;
  elapsedMs: number;
  abortedEarly?: boolean;
  skipReason?: string;
  errorCode?: string;
}

function singleFastHttpRequest(
  rawUrl: string,
  opts: {
    connectTimeoutMs?: number;
    headerTimeoutMs: number;
    bodyTimeoutMs: number;
    totalTimeoutMs: number;
    maxBytes: number;
    allowInsecureTls: boolean;
    skipNonHtmlContentType: boolean;
    forceCloseConnection?: boolean;
    signal?: AbortSignal;
    headers?: Record<string, string>;
  }
): Promise<FastFetchResult> {
  const startedAt = Date.now();
  const reqId = diagnosticLogger.beginInFlight('LANE2_WEB', 'WEBSITE_CRAWLER', rawUrl);
  return new Promise<FastFetchResult>((resolve) => {
    if (opts.signal?.aborted) {
      resolve({
        ok: false,
        status: 0,
        finalUrl: rawUrl,
        contentType: '',
        body: '',
        bytesRead: 0,
        elapsedMs: 0,
        abortedEarly: true,
        error: 'Đã hủy theo yêu cầu',
      });
      return;
    }

    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      resolve({
        ok: false,
        status: 0,
        finalUrl: rawUrl,
        contentType: '',
        body: '',
        bytesRead: 0,
        elapsedMs: Date.now() - startedAt,
        error: 'URL không hợp lệ',
      });
      return;
    }

    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;
    const agent = opts.forceCloseConnection
      ? false
      : isHttps
        ? opts.allowInsecureTls
          ? keepAliveInsecureHttpsAgent
          : keepAliveHttpsAgent
        : keepAliveHttpAgent;

    let settled = false;
    let connectTimer: NodeJS.Timeout | undefined;
    let headerTimer: NodeJS.Timeout | undefined;
    let bodyTimer: NodeJS.Timeout | undefined;
    let totalTimer: NodeJS.Timeout | undefined;
    let reqRef: http.ClientRequest | undefined;
    let resRef: http.IncomingMessage | undefined;
    let decoderRef: zlib.Gunzip | zlib.Inflate | zlib.BrotliDecompress | null = null;

    const cleanup = () => {
      if (connectTimer) clearTimeout(connectTimer);
      if (headerTimer) clearTimeout(headerTimer);
      if (bodyTimer) clearTimeout(bodyTimer);
      if (totalTimer) clearTimeout(totalTimer);
      if (opts.signal) {
        opts.signal.removeEventListener('abort', onAbort);
      }
    };

    const destroyAllHandles = (reason?: Error) => {
      try {
        reqRef?.destroy(reason);
      } catch {
        // ignore
      }
      try {
        resRef?.destroy(reason);
      } catch {
        // ignore
      }
      try {
        decoderRef?.destroy();
      } catch {
        // ignore
      }
    };

    const finish = (result: FastFetchResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const onAbort = () => {
      destroyAllHandles(new Error('ABORTED'));
      finish({
        ok: false,
        status: 0,
        finalUrl: rawUrl,
        contentType: '',
        body: '',
        bytesRead: 0,
        elapsedMs: Date.now() - startedAt,
        abortedEarly: true,
        error: 'ABORTED',
      });
    };

    if (opts.signal) {
      opts.signal.addEventListener('abort', onAbort, { once: true });
    }

    totalTimer = setTimeout(() => {
      destroyAllHandles(new Error(`HARD_WALL_TIMEOUT_${opts.totalTimeoutMs}ms`));
      finish({
        ok: false,
        status: 0,
        finalUrl: rawUrl,
        contentType: '',
        body: '',
        bytesRead: 0,
        elapsedMs: Date.now() - startedAt,
        error: `HARD_WALL_TIMEOUT sau ${opts.totalTimeoutMs}ms`,
      });
    }, Math.max(500, opts.totalTimeoutMs));

    const req = transport.request(
      parsed,
      {
        method: 'GET',
        agent,
        headers: {
          ...DEFAULT_BROWSER_HEADERS,
          ...opts.headers,
          Connection: opts.forceCloseConnection ? 'close' : 'keep-alive',
        },
        ...(isHttps ? { rejectUnauthorized: !opts.allowInsecureTls } : {}),
      },
      (res) => {
        resRef = res;
        if (headerTimer) {
          clearTimeout(headerTimer);
          headerTimer = undefined;
        }

        const status = res.statusCode ?? 0;
        const contentType = String(res.headers['content-type'] ?? '');
        const locRaw = res.headers.location;
        const locationHeader = Array.isArray(locRaw) ? locRaw[0] : locRaw;

        if (status >= 300 && status < 400 && locationHeader) {
          res.resume();
          finish({
            ok: false,
            status,
            finalUrl: rawUrl,
            contentType,
            body: '',
            locationHeader,
            bytesRead: 0,
            elapsedMs: Date.now() - startedAt,
          });
          return;
        }

        if (opts.skipNonHtmlContentType && !isAllowedHtmlContentType(contentType)) {
          res.destroy();
          req.destroy();
          finish({
            ok: false,
            status,
            finalUrl: rawUrl,
            contentType,
            body: '',
            bytesRead: 0,
            elapsedMs: Date.now() - startedAt,
            abortedEarly: true,
            skipReason: `NON_HTML:${contentType.split(';')[0]?.trim() || 'unknown'}`,
            error: `Bỏ qua tệp không phải HTML (${contentType})`,
          });
          return;
        }

        const enc = String(res.headers['content-encoding'] ?? '').toLowerCase().trim();
        const isCompressed = enc === 'gzip' || enc === 'x-gzip' || enc === 'deflate' || enc === 'br';
        const rawChunks: Buffer[] = [];
        const decodedChunks: Buffer[] = [];
        let bytesRead = 0;
        let truncated = false;
        let assembling = false;

        let decoder: zlib.Gunzip | zlib.Inflate | zlib.BrotliDecompress | null = null;
        if (enc === 'gzip' || enc === 'x-gzip') {
          decoder = zlib.createGunzip();
        } else if (enc === 'deflate') {
          decoder = zlib.createInflate();
        } else if (enc === 'br') {
          decoder = zlib.createBrotliDecompress();
        }
        decoderRef = decoder;

        if (decoder) {
          decoder.on('data', (chunk: Buffer) => {
            decodedChunks.push(chunk);
          });
          decoder.on('close', () => {
            if (!settled && assembling) return;
            if (!settled && (rawChunks.length > 0 || decodedChunks.length > 0)) {
              assemble();
            }
          });
          decoder.on('error', () => {
            // Ignore partial stream decompression error when hitting maxBytes cutoff
          });
        }

        const finalizeWithBuffer = (finalBuf: Buffer) => {
          const charsetIso = /charset=iso-8859-1|latin1/i.test(contentType);
          const text = finalBuf.toString(charsetIso ? 'latin1' : 'utf8');
          finish({
            ok: status >= 200 && status < 400,
            status,
            finalUrl: rawUrl,
            contentType,
            body: text,
            bytesRead,
            elapsedMs: Date.now() - startedAt,
            abortedEarly: truncated,
          });
        };

        const assemble = () => {
          if (settled || assembling) return;
          assembling = true;

          if (!truncated || !isCompressed || !decoder) {
            if (decoder) {
              try {
                decoder.destroy();
              } catch {
                // ignore
              }
            }
            const rawBuf = Buffer.concat(rawChunks);
            const finalBuf = isCompressed ? decompressBuffer(rawBuf, enc) : rawBuf;
            finalizeWithBuffer(finalBuf);
            return;
          }

          let flushed = false;
          const finishTruncated = () => {
            if (flushed) return;
            flushed = true;
            const buf =
              decodedChunks.length > 0
                ? Buffer.concat(decodedChunks)
                : Buffer.concat(rawChunks);
            finalizeWithBuffer(buf);
          };

          const flushTimer = setTimeout(finishTruncated, 80);
          try {
            decoder.end(() => {
              clearTimeout(flushTimer);
              finishTruncated();
            });
          } catch {
            clearTimeout(flushTimer);
            finishTruncated();
          }
        };

        bodyTimer = setTimeout(() => {
          truncated = true;
          res.destroy();
          assemble();
        }, opts.bodyTimeoutMs);

        res.on('data', (chunk: Buffer) => {
          if (settled || truncated || assembling) return;
          const remaining = opts.maxBytes - bytesRead;
          if (remaining <= 0) {
            truncated = true;
            res.destroy();
            assemble();
            return;
          }
          const slice = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining);
          bytesRead += slice.length;
          rawChunks.push(slice);
          if (decoder) {
            decoder.write(slice);
          }
          if (bytesRead >= opts.maxBytes) {
            truncated = true;
            res.destroy();
            assemble();
          }
        });

        res.on('end', assemble);
        res.on('close', assemble);
        res.on('aborted', () => {
          if (rawChunks.length > 0 || decodedChunks.length > 0) {
            assemble();
            return;
          }
          finish({
            ok: false,
            status,
            finalUrl: rawUrl,
            contentType,
            body: '',
            bytesRead,
            elapsedMs: Date.now() - startedAt,
            error: 'RES_ABORTED',
          });
        });
        res.on('error', (err) => {
          if (rawChunks.length > 0 || decodedChunks.length > 0) {
            assemble();
            return;
          }
          finish({
            ok: false,
            status,
            finalUrl: rawUrl,
            contentType,
            body: '',
            bytesRead,
            elapsedMs: Date.now() - startedAt,
            error: err.message,
          });
        });
      }
    );

    reqRef = req;

    if (opts.connectTimeoutMs && opts.connectTimeoutMs > 0) {
      const connectLimitMs = Math.max(200, opts.connectTimeoutMs);
      req.on('socket', (socket) => {
        if (!socket.connecting || settled) return;
        const clearConn = () => {
          if (connectTimer) {
            clearTimeout(connectTimer);
            connectTimer = undefined;
          }
        };
        connectTimer = setTimeout(() => {
          if (!settled) {
            req.destroy(new Error('CONNECT_SSL_TIMEOUT'));
          }
        }, connectLimitMs);
        socket.once(isHttps ? 'secureConnect' : 'connect', clearConn);
        socket.once('close', clearConn);
        socket.once('error', clearConn);
      });
    }

    headerTimer = setTimeout(() => {
      req.destroy(new Error(`Header timeout sau ${opts.headerTimeoutMs}ms`));
    }, opts.headerTimeoutMs);

    req.on('error', (err) => {
      const isConnectSslTimeout = err.message === 'CONNECT_SSL_TIMEOUT';
      finish({
        ok: false,
        status: 0,
        finalUrl: rawUrl,
        contentType: '',
        body: '',
        bytesRead: 0,
        elapsedMs: Date.now() - startedAt,
        error: err.message,
        ...(isConnectSslTimeout ? { errorCode: 'SSL_CONNECT_TIMEOUT' } : {}),
      });
    });

    req.end();
  }).finally(() => {
    diagnosticLogger.endInFlight(reqId);
  });
}

/**
 * 2-Tier Fast-Fail HTTP HTML downloader:
 * Tier 1: Cached 1500ms DNS lookup check (saves 7-12s on expired domains).
 * Tier 2: Keep-Alive socket + split header/body timeouts + 0-byte non-HTML abort + 220KB cap.
 */
export async function fastFetchHtml(
  url: string,
  options: FastFetchHtmlOptions = {}
): Promise<FastFetchResult> {
  const startedAt = Date.now();
  const dnsTimeoutMs = options.dnsTimeoutMs ?? 1500;
  const headerTimeoutMs = options.headerTimeoutMs ?? 3000;
  const bodyTimeoutMs = options.bodyTimeoutMs ?? 3500;
  const totalTimeoutMs = options.totalTimeoutMs ?? 7500;
  const wallDeadline = startedAt + totalTimeoutMs;
  const maxBytes = options.maxBytes ?? 220 * 1024;
  const allowInsecureTls = options.allowInsecureTls !== false;
  const maxRedirects = options.maxRedirects ?? 4;
  const skipNonHtmlContentType = options.skipNonHtmlContentType !== false;

  let currentUrl = url;
  let redirects = 0;

  while (redirects <= maxRedirects) {
    const remainingBudgetMs = wallDeadline - Date.now();
    if (remainingBudgetMs <= 50) {
      return {
        ok: false,
        status: 0,
        finalUrl: currentUrl,
        contentType: '',
        body: '',
        bytesRead: 0,
        elapsedMs: Date.now() - startedAt,
        error: `HARD_WALL_TIMEOUT sau ${totalTimeoutMs}ms`,
      };
    }
    if (options.signal?.aborted) {
      return {
        ok: false,
        status: 0,
        finalUrl: currentUrl,
        contentType: '',
        body: '',
        bytesRead: 0,
        elapsedMs: Date.now() - startedAt,
        abortedEarly: true,
        error: 'ABORTED',
      };
    }

    let parsed: URL;
    try {
      parsed = new URL(currentUrl);
    } catch {
      return {
        ok: false,
        status: 0,
        finalUrl: currentUrl,
        contentType: '',
        body: '',
        bytesRead: 0,
        elapsedMs: Date.now() - startedAt,
        error: 'URL không hợp lệ',
      };
    }

    const dnsOk = await checkHostDnsAlive(parsed.hostname, Math.min(dnsTimeoutMs, remainingBudgetMs));
    if (!dnsOk) {
      return {
        ok: false,
        status: 0,
        finalUrl: currentUrl,
        contentType: '',
        body: '',
        bytesRead: 0,
        elapsedMs: Date.now() - startedAt,
        abortedEarly: true,
        skipReason: 'DNS_DEAD',
        error: `Tên miền không phân giải được DNS trong ${dnsTimeoutMs}ms`,
      };
    }

    const hopBudget = Math.max(200, wallDeadline - Date.now());
    const res = await singleFastHttpRequest(currentUrl, {
      connectTimeoutMs: options.connectTimeoutMs,
      headerTimeoutMs: Math.min(headerTimeoutMs, hopBudget),
      bodyTimeoutMs: Math.min(bodyTimeoutMs, hopBudget),
      totalTimeoutMs: hopBudget,
      maxBytes,
      allowInsecureTls,
      skipNonHtmlContentType,
      forceCloseConnection: options.forceCloseConnection,
      signal: options.signal,
      headers: options.headers,
    });

    if (res.status >= 300 && res.status < 400 && res.locationHeader) {
      try {
        currentUrl = new URL(res.locationHeader, currentUrl).toString();
        redirects += 1;
        continue;
      } catch {
        return res;
      }
    }

    return res;
  }

  return {
    ok: false,
    status: 0,
    finalUrl: currentUrl,
    contentType: '',
    body: '',
    bytesRead: 0,
    elapsedMs: Date.now() - startedAt,
    error: 'Quá số lần chuyển hướng tối đa',
  };
}

// =====================================================================
// TRANGVANG247 ASYMMETRIC ORIGIN GATE & 502 EXPONENTIAL BACKOFF RETRY
// =====================================================================

export type Tv247PaceMode = 'SINGLE_MACHINE' | 'MULTI_MACHINE_SAFE';

const TV247_PACE_CONFIG: Record<
  Tv247PaceMode,
  { concurrency: number; minDelayMs: number; maxDelayMs: number }
> = {
  SINGLE_MACHINE: { concurrency: 4, minDelayMs: 120, maxDelayMs: 280 },
  MULTI_MACHINE_SAFE: { concurrency: 1, minDelayMs: 1100, maxDelayMs: 1800 },
};

const TV247_USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36 Edg/129.0.0.0',
];

const TV247_RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504, 520, 521, 522, 524]);

/**
 * Dedicated origin gate for trangvang247.com ensuring Lane 1 stays strictly at
 * 1-2 jittered connections regardless of how fast Lane 2 (32-50 website workers) runs.
 */
export class Tv247OriginGate {
  private mode: Tv247PaceMode = 'SINGLE_MACHINE';
  private active = 0;
  private waiters: Array<() => void> = [];
  private nextAllowedLaunchAt = 0;
  private throttledUntilMs = 0;
  private uaCursor = 0;
  private readonly paceConfig: Record<
    Tv247PaceMode,
    { concurrency: number; minDelayMs: number; maxDelayMs: number }
  >;

  constructor(
    paceConfig: Record<
      Tv247PaceMode,
      { concurrency: number; minDelayMs: number; maxDelayMs: number }
    > = TV247_PACE_CONFIG
  ) {
    this.paceConfig = paceConfig;
  }

  setMode(mode: Tv247PaceMode): void {
    this.mode = mode;
  }

  getMode(): Tv247PaceMode {
    return this.mode;
  }

  notifyUpstreamOverload(durationMs = 3 * 60 * 1000): void {
    const target = Date.now() + durationMs;
    if (target > this.throttledUntilMs) {
      this.throttledUntilMs = target;
    }
  }

  resetThrottleForTest(): void {
    this.throttledUntilMs = 0;
  }

  isThrottled(): boolean {
    return Date.now() < this.throttledUntilMs;
  }

  getEffectiveConcurrency(): number {
    if (this.isThrottled()) return 1;
    return this.paceConfig[this.mode].concurrency;
  }

  getEffectiveDelayRange(): { minDelayMs: number; maxDelayMs: number } {
    const base = this.paceConfig[this.mode];
    if (this.isThrottled()) {
      return {
        minDelayMs: base.minDelayMs * 2,
        maxDelayMs: base.maxDelayMs * 2,
      };
    }
    return {
      minDelayMs: base.minDelayMs,
      maxDelayMs: base.maxDelayMs,
    };
  }

  getState(): {
    mode: Tv247PaceMode;
    active: number;
    queued: number;
    effectiveConcurrency: number;
    throttledUntilMs: number;
    isThrottled: boolean;
  } {
    return {
      mode: this.mode,
      active: this.active,
      queued: this.waiters.length,
      effectiveConcurrency: this.getEffectiveConcurrency(),
      throttledUntilMs: this.throttledUntilMs,
      isThrottled: this.isThrottled(),
    };
  }

  nextUserAgent(): string {
    const ua = TV247_USER_AGENTS[this.uaCursor % TV247_USER_AGENTS.length];
    this.uaCursor += 1;
    return ua;
  }

  async schedule<T>(
    task: () => Promise<T>,
    options: {
      signal?: AbortSignal;
      minDelayOverrideMs?: number;
      maxDelayOverrideMs?: number;
      hardTimeoutMs?: number;
      onWatchdogTimeout?: (msg: string) => void;
    } = {}
  ): Promise<T> {
    while (this.active >= this.getEffectiveConcurrency()) {
      if (options.signal?.aborted) {
        throw new Error('ABORTED');
      }
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
      });
    }

    if (options.signal?.aborted) {
      const next = this.waiters.shift();
      if (next) next();
      throw new Error('ABORTED');
    }

    const hardTimeoutMs = Math.max(100, options.hardTimeoutMs ?? 25000);
    this.active += 1;
    try {
      const range = this.getEffectiveDelayRange();
      const minGap = options.minDelayOverrideMs ?? range.minDelayMs;
      const maxGap = options.maxDelayOverrideMs ?? range.maxDelayMs;
      const jitterGap =
        maxGap <= minGap
          ? minGap
          : minGap + Math.floor(Math.random() * (maxGap - minGap + 1));

      const now = Date.now();
      const scheduledAt = Math.max(now, this.nextAllowedLaunchAt);
      this.nextAllowedLaunchAt = scheduledAt + jitterGap;

      const waitMs = scheduledAt - now;
      if (waitMs > 0) {
        await sleepInterruptible(waitMs, options.signal);
      }

      if (options.signal?.aborted) {
        throw new Error('ABORTED');
      }

      return await withHardTimeout(task(), hardTimeoutMs, () => {
        options.onWatchdogTimeout?.(
          formatTimeLog(
            `[WATCHDOG] Bỏ qua 1 request quá hạn ${Math.max(1, Math.round(hardTimeoutMs / 1000))}s để tiếp tục luồng`
          )
        );
      });
    } finally {
      this.active -= 1;
      const next = this.waiters.shift();
      if (next) next();
    }
  }
}

const globalForTv247Gate = globalThis as unknown as {
  __tv247OriginGate?: Tv247OriginGate;
  __tvvnOriginGate?: Tv247OriginGate;
  __cddnAuthOriginGate?: Tv247OriginGate;
  __onlineGovOriginGate?: Tv247OriginGate;
  __dcdnOriginGate?: Tv247OriginGate;
};

export const tv247OriginGate: Tv247OriginGate =
  globalForTv247Gate.__tv247OriginGate ??
  (globalForTv247Gate.__tv247OriginGate = new Tv247OriginGate());

export const tvvnOriginGate: Tv247OriginGate =
  globalForTv247Gate.__tvvnOriginGate ??
  (globalForTv247Gate.__tvvnOriginGate = new Tv247OriginGate({
    SINGLE_MACHINE: { concurrency: 3, minDelayMs: 350, maxDelayMs: 700 },
    MULTI_MACHINE_SAFE: { concurrency: 1, minDelayMs: 1100, maxDelayMs: 1700 },
  }));

export const cddnAuthOriginGate: Tv247OriginGate =
  globalForTv247Gate.__cddnAuthOriginGate ??
  (globalForTv247Gate.__cddnAuthOriginGate = new Tv247OriginGate({
    SINGLE_MACHINE: { concurrency: 2, minDelayMs: 900, maxDelayMs: 1500 },
    MULTI_MACHINE_SAFE: { concurrency: 1, minDelayMs: 1100, maxDelayMs: 1800 },
  }));

export const onlineGovOriginGate: Tv247OriginGate =
  globalForTv247Gate.__onlineGovOriginGate ??
  (globalForTv247Gate.__onlineGovOriginGate = new Tv247OriginGate({
    SINGLE_MACHINE: { concurrency: 1, minDelayMs: 200, maxDelayMs: 400 },
    MULTI_MACHINE_SAFE: { concurrency: 1, minDelayMs: 900, maxDelayMs: 1500 },
  }));

export const dcdnOriginGate: Tv247OriginGate =
  globalForTv247Gate.__dcdnOriginGate ??
  (globalForTv247Gate.__dcdnOriginGate = new Tv247OriginGate({
    SINGLE_MACHINE: { concurrency: 3, minDelayMs: 150, maxDelayMs: 320 },
    MULTI_MACHINE_SAFE: { concurrency: 1, minDelayMs: 700, maxDelayMs: 1200 },
  }));

async function sleepInterruptible(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (signal?.aborted || isGlobalStopRequested()) return;
    await sleep(Math.min(200, end - Date.now()));
  }
}

export function isTv247RetryableResult(res: {
  status: number;
  error?: string;
  skipReason?: string;
}): boolean {
  if (TV247_RETRYABLE_STATUSES.has(res.status)) {
    return true;
  }
  if (res.status === 0 && res.skipReason !== 'DNS_DEAD' && res.error !== 'ABORTED') {
    const err = res.error || '';
    if (/ECONNRESET|UND_ERR_SOCKET|socket hang up|ETIMEDOUT|Timeout|EPIPE|EAI_AGAIN/i.test(err)) {
      return true;
    }
  }
  return false;
}

const DEFAULT_TV247_RETRY_BASES_MS = [2500, 6000, 14000, 28000] as const;
const DEFAULT_TV247_RETRY_JITTERS_MS = [1000, 1500, 2000, 3000] as const;

export interface FetchTv247ResilientOptions {
  headerTimeoutMs?: number;
  bodyTimeoutMs?: number;
  totalTimeoutMs?: number;
  dnsTimeoutMs?: number;
  idleBodyCutMs?: number;
  earlyCompleteMarkerRe?: RegExp;
  silentDiagnostic?: boolean;
  maxBytes?: number;
  maxHops?: number;
  maxRetries?: number;
  followRedirects?: boolean;
  expectJson?: boolean;
  retryDelaysMs?: number[];
  minGateDelayOverrideMs?: number;
  maxGateDelayOverrideMs?: number;
  cookieHeader?: string;
  userAgent?: string;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  onRetryLog?: (msg: string) => void;
}

export interface Tv247ResilientResult extends FastFetchResult {
  attempts: number;
  upstreamOverloaded: boolean;
  usedConnectionClose: boolean;
  errorCode?: string;
  errorMessage?: string;
  setCookies?: string[];
}

export interface FetchDirectoryHtmlOptions extends FetchTv247ResilientOptions {
  gate?: Tv247OriginGate;
  sourceTag?: string;
}

const DEFAULT_DIR_RETRY_DELAYS_MS = [1200, 2800, 5000] as const;

function getRegistrableBaseHost(hostname: string): string {
  const clean = hostname.trim().toLowerCase().replace(/^www\./, '');
  const parts = clean.split('.');
  if (parts.length <= 2) return clean;
  if (parts[parts.length - 1] === 'vn' && parts[parts.length - 2] === 'com' && parts.length >= 3) {
    return parts.slice(-3).join('.');
  }
  return parts.slice(-2).join('.');
}

function mergeCookieHeaderMap(existingHeader: string, setCookieHeaders: string[]): string {
  const map = new Map<string, string>();
  if (existingHeader.trim()) {
    for (const part of existingHeader.split(/[;\r\n]+/)) {
      const trimmed = part.trim();
      const eq = trimmed.indexOf('=');
      if (eq > 0) {
        map.set(trimmed.slice(0, eq).trim(), trimmed.slice(eq + 1).trim());
      }
    }
  }
  for (const sc of setCookieHeaders) {
    const firstPair = (sc || '').split(';')[0]?.trim() || '';
    const eq = firstPair.indexOf('=');
    if (eq > 0) {
      map.set(firstPair.slice(0, eq).trim(), firstPair.slice(eq + 1).trim());
    }
  }
  return Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function singleDirectoryHttpAttempt(
  rawUrl: string,
  opts: {
    headerTimeoutMs: number;
    totalTimeoutMs: number;
    maxBytes: number;
    maxHops: number;
    followRedirects: boolean;
    expectJson: boolean;
    forceCloseConnection: boolean;
    cookieHeader: string;
    userAgent: string;
    idleBodyCutMs?: number;
    earlyCompleteMarkerRe?: RegExp;
    signal?: AbortSignal;
    extraHeaders?: Record<string, string>;
    sourceLabel?: string;
  }
): Promise<Tv247ResilientResult> {
  const startedAt = Date.now();
  const reqId = diagnosticLogger.beginInFlight(
    'LANE1_DIR',
    opts.sourceLabel || 'DIR',
    rawUrl
  );

  return new Promise<Tv247ResilientResult>((resolve) => {
    if (opts.signal?.aborted || isGlobalStopRequested()) {
      resolve({
        ok: false,
        status: 0,
        finalUrl: rawUrl,
        contentType: '',
        body: '',
        bytesRead: 0,
        elapsedMs: 0,
        abortedEarly: true,
        attempts: 1,
        upstreamOverloaded: false,
        usedConnectionClose: opts.forceCloseConnection,
        errorCode: 'ABORTED',
        errorMessage: 'ABORTED',
        error: 'HTTP 0 [ABORTED:ABORTED]',
      });
      return;
    }

    let currentUrl: string;
    try {
      currentUrl = new URL(rawUrl.trim()).toString();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'URL không hợp lệ';
      resolve({
        ok: false,
        status: 0,
        finalUrl: rawUrl,
        contentType: '',
        body: '',
        bytesRead: 0,
        elapsedMs: Date.now() - startedAt,
        attempts: 1,
        upstreamOverloaded: false,
        usedConnectionClose: opts.forceCloseConnection,
        errorCode: 'ERR_INVALID_URL',
        errorMessage: msg,
        error: `HTTP 0 [ERR_INVALID_URL:${msg}]`,
      });
      return;
    }

    let settled = false;
    let activeReq: http.ClientRequest | null = null;
    let activeRes: http.IncomingMessage | null = null;
    let activeDecompressStream: NodeJS.ReadableStream | null = null;
    let activeStatus = 0;
    let activeContentType = '';
    let activeDecodedChunks: Buffer[] = [];
    let activeDecodedBytes = 0;
    let headerTimer: NodeJS.Timeout | undefined;
    let totalTimer: NodeJS.Timeout | undefined;
    let idleBodyTimer: NodeJS.Timeout | undefined;
    let activeCookie = opts.cookieHeader;
    const collectedSetCookies: string[] = [];
    let hops = 0;

    const cleanup = () => {
      if (idleBodyTimer) {
        clearTimeout(idleBodyTimer);
        idleBodyTimer = undefined;
      }
      if (headerTimer) {
        clearTimeout(headerTimer);
        headerTimer = undefined;
      }
      if (totalTimer) {
        clearTimeout(totalTimer);
        totalTimer = undefined;
      }
      if (opts.signal) {
        opts.signal.removeEventListener('abort', onAbort);
      }
    };

    const destroySocketHandles = () => {
      try {
        activeReq?.destroy();
      } catch {
        // ignore
      }
      try {
        activeRes?.destroy();
      } catch {
        // ignore
      }
      try {
        const s = activeDecompressStream as { destroy?: () => void } | null;
        s?.destroy?.();
      } catch {
        // ignore
      }
    };

    const finish = (result: Tv247ResilientResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const onAbort = () => {
      destroySocketHandles();
      finish({
        ok: false,
        status: 0,
        finalUrl: currentUrl,
        contentType: activeContentType,
        body: '',
        bytesRead: 0,
        elapsedMs: Date.now() - startedAt,
        abortedEarly: true,
        attempts: 1,
        upstreamOverloaded: false,
        usedConnectionClose: opts.forceCloseConnection,
        errorCode: 'ABORTED',
        errorMessage: 'ABORTED',
        error: 'HTTP 0 [ABORTED:ABORTED]',
      });
    };

    if (opts.signal) {
      opts.signal.addEventListener('abort', onAbort, { once: true });
    }

    totalTimer = setTimeout(() => {
      const hasPartialHtml = activeDecodedBytes > 2048;
      let partialHtml = '';
      if (hasPartialHtml && activeDecodedChunks.length > 0) {
        try {
          const buf = Buffer.concat(activeDecodedChunks);
          const charsetIso = /charset=iso-8859-1|latin1/i.test(activeContentType);
          partialHtml = buf.toString(charsetIso ? 'latin1' : 'utf8');
        } catch {
          partialHtml = '';
        }
      }

      destroySocketHandles();

      if (
        partialHtml.length > 2048 &&
        /<\/(?:html|body|div|a|p|section|main|li)>/i.test(partialHtml)
      ) {
        finish({
          ok: true,
          status: activeStatus >= 200 && activeStatus < 400 ? activeStatus : 200,
          finalUrl: currentUrl,
          contentType: activeContentType,
          body: partialHtml,
          bytesRead: activeDecodedBytes,
          elapsedMs: Date.now() - startedAt,
          abortedEarly: true,
          attempts: 1,
          upstreamOverloaded: false,
          usedConnectionClose: true,
          setCookies: collectedSetCookies,
        });
        return;
      }

      finish({
        ok: false,
        status: 0,
        finalUrl: currentUrl,
        contentType: activeContentType,
        body: '',
        bytesRead: 0,
        elapsedMs: Date.now() - startedAt,
        attempts: 1,
        upstreamOverloaded: false,
        usedConnectionClose: true,
        errorCode: 'HARD_WALL_TIMEOUT',
        errorMessage: `Quá thời gian thực ${opts.totalTimeoutMs}ms`,
        error: `HTTP 0 [HARD_WALL_TIMEOUT:Quá thời gian thực ${opts.totalTimeoutMs}ms]`,
      });
    }, Math.max(250, opts.totalTimeoutMs));

    const runHop = (targetUrl: string) => {
      if (settled) return;

      let urlObj: URL;
      try {
        urlObj = new URL(targetUrl);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Redirect URL không hợp lệ';
        finish({
          ok: false,
          status: 0,
          finalUrl: targetUrl,
          contentType: '',
          body: '',
          bytesRead: 0,
          elapsedMs: Date.now() - startedAt,
          attempts: 1,
          upstreamOverloaded: false,
          usedConnectionClose: opts.forceCloseConnection,
          errorCode: 'ERR_INVALID_URL',
          errorMessage: msg,
          error: `HTTP 0 [ERR_INVALID_URL:${msg}]`,
        });
        return;
      }

      const isHttps = urlObj.protocol === 'https:';
      const transport = isHttps ? https : http;
      const headers: Record<string, string> = {
        'User-Agent': opts.userAgent,
        Accept: opts.expectJson
          ? 'application/json, text/plain, */*'
          : 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7',
        'Accept-Encoding': 'gzip, deflate, br',
        'Upgrade-Insecure-Requests': '1',
        'Sec-Fetch-Dest': 'document',
        'Sec-Fetch-Mode': 'navigate',
        'Sec-Fetch-Site': 'none',
        'Cache-Control': 'no-cache',
        Connection: 'close',
        ...opts.extraHeaders,
      };
      if (activeCookie.trim()) {
        headers.Cookie = activeCookie.trim();
      }

      const reqOptions: https.RequestOptions = {
        protocol: urlObj.protocol,
        hostname: urlObj.hostname,
        port: urlObj.port || (isHttps ? 443 : 80),
        path: `${urlObj.pathname}${urlObj.search}`,
        method: 'GET',
        family: 4,
        agent: false,
        headers,
        ...(isHttps
          ? {
              servername: urlObj.hostname,
              rejectUnauthorized: false,
              minVersion: 'TLSv1.2' as const,
            }
          : {}),
      };

      if (headerTimer) clearTimeout(headerTimer);
      headerTimer = setTimeout(() => {
        try {
          activeReq?.destroy();
        } catch {
          // ignore
        }
        finish({
          ok: false,
          status: 0,
          finalUrl: currentUrl,
          contentType: '',
          body: '',
          bytesRead: 0,
          elapsedMs: Date.now() - startedAt,
          attempts: 1,
          upstreamOverloaded: false,
          usedConnectionClose: true,
          errorCode: 'HEADER_TIMEOUT',
          errorMessage: `Quá thời gian chờ Header ${opts.headerTimeoutMs}ms`,
          error: `HTTP 0 [HEADER_TIMEOUT:Quá thời gian chờ Header ${opts.headerTimeoutMs}ms]`,
        });
      }, opts.headerTimeoutMs);

      const req = transport.request(reqOptions, (res) => {
        activeRes = res;
        if (headerTimer) {
          clearTimeout(headerTimer);
          headerTimer = undefined;
        }

        const status = res.statusCode ?? 0;
        const contentType = String(res.headers['content-type'] ?? '');
        activeStatus = status;
        activeContentType = contentType;
        const rawSetCookie = res.headers['set-cookie'];
        if (Array.isArray(rawSetCookie) && rawSetCookie.length > 0) {
          collectedSetCookies.push(...rawSetCookie);
        }

        const locRaw = res.headers.location;
        const locationHeader = Array.isArray(locRaw) ? locRaw[0] : locRaw;

        if (status >= 300 && status < 400 && locationHeader) {
          res.resume();
          if (opts.followRedirects && hops < opts.maxHops) {
            try {
              const nextUrlObj = new URL(locationHeader, urlObj.toString());
              if (
                Array.isArray(rawSetCookie) &&
                rawSetCookie.length > 0 &&
                getRegistrableBaseHost(nextUrlObj.hostname) ===
                  getRegistrableBaseHost(urlObj.hostname)
              ) {
                activeCookie = mergeCookieHeaderMap(activeCookie, rawSetCookie);
              }
              hops += 1;
              currentUrl = nextUrlObj.toString();
              runHop(currentUrl);
              return;
            } catch {
              // Fall through if invalid Location
            }
          }
          finish({
            ok: false,
            status,
            finalUrl: currentUrl,
            contentType,
            body: '',
            locationHeader,
            bytesRead: 0,
            elapsedMs: Date.now() - startedAt,
            attempts: 1,
            upstreamOverloaded: false,
            usedConnectionClose: true,
            setCookies: collectedSetCookies,
          });
          return;
        }

        const enc = String(res.headers['content-encoding'] ?? '').toLowerCase().trim();
        let outputStream: NodeJS.ReadableStream = res;
        if (enc.includes('br')) {
          outputStream = res.pipe(
            zlib.createBrotliDecompress({ finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH })
          );
        } else if (enc.includes('gzip') || enc.includes('x-gzip')) {
          outputStream = res.pipe(
            zlib.createGunzip({ finishFlush: zlib.constants.Z_SYNC_FLUSH })
          );
        } else if (enc.includes('deflate')) {
          outputStream = res.pipe(
            zlib.createInflate({ finishFlush: zlib.constants.Z_SYNC_FLUSH })
          );
        }
        activeDecompressStream = outputStream;

        const decodedChunks: Buffer[] = [];
        activeDecodedChunks = decodedChunks;
        let decodedBytes = 0;
        activeDecodedBytes = 0;
        let hitCap = false;
        let streamEnded = false;

        const finalizeBody = (streamErr?: unknown) => {
          if (streamEnded || settled) return;
          streamEnded = true;
          if (idleBodyTimer) {
            clearTimeout(idleBodyTimer);
            idleBodyTimer = undefined;
          }

          const bodyBuf = Buffer.concat(decodedChunks);
          const charsetIso = /charset=iso-8859-1|latin1/i.test(contentType);
          const html = bodyBuf.toString(charsetIso ? 'latin1' : 'utf8');

          // Recover gracefully if server closed compressed stream without footer after sending >1KB valid HTML
          if (streamErr && !(status >= 200 && status < 400 && html.length > 1024)) {
            const errObj = streamErr as NodeJS.ErrnoException;
            const code = errObj?.code || 'ZLIB_ERR';
            const msg = errObj?.message || 'Lỗi giải nén stream';
            finish({
              ok: false,
              status: 0,
              finalUrl: currentUrl,
              contentType,
              body: html,
              bytesRead: decodedBytes,
              elapsedMs: Date.now() - startedAt,
              attempts: 1,
              upstreamOverloaded: false,
              usedConnectionClose: true,
              errorCode: code,
              errorMessage: msg,
              error: `HTTP 0 [${code}:${msg}]`,
              setCookies: collectedSetCookies,
            });
            return;
          }

          finish({
            ok: status >= 200 && status < 400,
            status,
            finalUrl: currentUrl,
            contentType,
            body: html,
            bytesRead: decodedBytes,
            elapsedMs: Date.now() - startedAt,
            abortedEarly: hitCap,
            attempts: 1,
            upstreamOverloaded: false,
            usedConnectionClose: true,
            setCookies: collectedSetCookies,
          });
        };

        outputStream.on('data', (chunk: Buffer) => {
          if (settled || streamEnded) return;
          const remaining = opts.maxBytes - decodedBytes;
          if (remaining <= 0) {
            hitCap = true;
            try {
              res.destroy();
            } catch {
              // ignore
            }
            finalizeBody(undefined);
            return;
          }
          const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
          decodedChunks.push(slice);
          decodedBytes += slice.length;
          activeDecodedBytes = decodedBytes;
          if (decodedBytes >= opts.maxBytes) {
            hitCap = true;
            try {
              res.destroy();
            } catch {
              // ignore
            }
            finalizeBody(undefined);
            return;
          }
          if (
            opts.idleBodyCutMs &&
            opts.idleBodyCutMs > 0 &&
            status >= 200 &&
            status < 400 &&
            decodedBytes >= 3500
          ) {
            if (idleBodyTimer) clearTimeout(idleBodyTimer);
            const markerRe = opts.earlyCompleteMarkerRe ?? /(?:\?x=\d+|<\/table>|<\/div>)/i;
            idleBodyTimer = setTimeout(() => {
              if (settled || streamEnded) return;
              const curHtml = Buffer.concat(decodedChunks).toString('utf8');
              if (markerRe.test(curHtml)) {
                hitCap = true;
                try {
                  res.destroy();
                } catch {
                  // ignore
                }
                finalizeBody(undefined);
              }
            }, opts.idleBodyCutMs);
          }
        });

        outputStream.on('end', () => finalizeBody(undefined));
        outputStream.on('close', () => finalizeBody(undefined));
        outputStream.on('error', (err) => finalizeBody(err));
        res.on('aborted', () => finalizeBody(new Error('RES_ABORTED')));
        res.on('close', () => {
          if (!res.complete) finalizeBody(undefined);
        });
        res.on('error', (err) => finalizeBody(err));
      });

      activeReq = req;
      req.on('error', (err: NodeJS.ErrnoException) => {
        if (settled) return;
        const code = err?.code || 'NET_ERR';
        const msg = err?.message || 'Lỗi kết nối socket';
        finish({
          ok: false,
          status: 0,
          finalUrl: currentUrl,
          contentType: '',
          body: '',
          bytesRead: 0,
          elapsedMs: Date.now() - startedAt,
          attempts: 1,
          upstreamOverloaded: false,
          usedConnectionClose: true,
          errorCode: code,
          errorMessage: msg,
          error: `HTTP 0 [${code}:${msg}]`,
        });
      });

      req.end();
    };

    runHop(currentUrl);
  }).finally(() => {
    diagnosticLogger.endInFlight(reqId);
  });
}

/**
 * Dedicated streaming directory fetcher (pure http/https + IPv4 + TLS SNI + Z_SYNC_FLUSH zlib + 3.5MB cap).
 * Prevents false HTTP 0 caused by Undici cert checks, IPv6 hangs, Z_BUF_ERROR footers, or 220KB cutoffs.
 */
export function computeDirectoryGateHardTimeoutMs(totalTimeoutMs?: number): number {
  if (totalTimeoutMs !== undefined) {
    return Math.min(45000, Math.max(totalTimeoutMs + 5000, 1500));
  }
  return 25000;
}

export async function fetchDirectoryHtmlResilient(
  url: string,
  options: FetchDirectoryHtmlOptions = {}
): Promise<Tv247ResilientResult> {
  const fnStartedAt = Date.now();
  const maxRetries = Math.max(0, options.maxRetries ?? 2);
  const headerTimeoutMs = options.headerTimeoutMs ?? 12000;
  const totalTimeoutMs = options.totalTimeoutMs ?? 16000;
  const gateHardTimeoutMs = computeDirectoryGateHardTimeoutMs(options.totalTimeoutMs);
  const maxBytes = options.maxBytes ?? Math.floor(3.5 * 1024 * 1024);
  const maxHops = options.maxHops ?? 6;
  const followRedirects = options.followRedirects !== false;
  const sourceTag = options.sourceTag || 'DIR';
  const metricSource =
    sourceTag === 'TVVN'
      ? 'TRANGVANGVIETNAM'
      : sourceTag === 'VBC'
        ? 'CONGDONGDOANHNGHIEP'
        : sourceTag === 'TV247'
          ? 'TRANGVANG247'
          : sourceTag === 'DCDN'
            ? 'DIACHIDOANHNGHIEP'
            : sourceTag;
  const gate = options.gate;

  let attempts = 0;
  let upstreamOverloaded = false;
  let lastResult: Tv247ResilientResult = {
    ok: false,
    status: 0,
    finalUrl: url,
    contentType: '',
    body: '',
    bytesRead: 0,
    elapsedMs: 0,
    attempts: 0,
    upstreamOverloaded: false,
    usedConnectionClose: true,
    errorCode: 'NO_RESPONSE',
    errorMessage: `Không nhận được phản hồi từ ${sourceTag}`,
    error: `HTTP 0 [NO_RESPONSE:Không nhận được phản hồi từ ${sourceTag}]`,
  };

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (options.signal?.aborted || isGlobalStopRequested()) {
      break;
    }

    attempts += 1;
    const ua = options.userAgent?.trim() || gate?.nextUserAgent() || DEFAULT_BROWSER_HEADERS['User-Agent'];
    let attemptStartedAt = Date.now();

    const executeAttempt = () => {
      attemptStartedAt = Date.now();
      return singleDirectoryHttpAttempt(url, {
        headerTimeoutMs,
        totalTimeoutMs,
        maxBytes,
        maxHops,
        followRedirects,
        expectJson: Boolean(options.expectJson),
        forceCloseConnection: true,
        cookieHeader: options.cookieHeader || '',
        userAgent: ua,
        idleBodyCutMs: options.idleBodyCutMs,
        earlyCompleteMarkerRe: options.earlyCompleteMarkerRe,
        signal: options.signal,
        extraHeaders: options.headers,
        sourceLabel: metricSource,
      });
    };

    try {
      lastResult = gate
        ? await gate.schedule(executeAttempt, {
            signal: options.signal,
            minDelayOverrideMs: options.minGateDelayOverrideMs,
            maxDelayOverrideMs: options.maxGateDelayOverrideMs,
            hardTimeoutMs: gateHardTimeoutMs,
            onWatchdogTimeout: options.onRetryLog,
          })
        : await executeAttempt();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'ABORTED';
      const isWatchdog = msg.startsWith('HARD_TIMEOUT_');
      lastResult = {
        ok: false,
        status: 0,
        finalUrl: url,
        contentType: '',
        body: '',
        bytesRead: 0,
        elapsedMs: Date.now() - attemptStartedAt,
        attempts,
        upstreamOverloaded,
        usedConnectionClose: true,
        errorCode: isWatchdog ? 'GATE_WATCHDOG_TIMEOUT' : 'GATE_ABORTED',
        errorMessage: msg,
        error: `HTTP 0 [${isWatchdog ? 'GATE_WATCHDOG_TIMEOUT' : 'GATE_ABORTED'}:${msg}]`,
      };
      if (!isWatchdog) break;
    }

    const isRedirectSuccess =
      !followRedirects && lastResult.status >= 300 && lastResult.status < 400;

    if (lastResult.ok || isRedirectSuccess) {
      const slowWarnThresholdMs =
        sourceTag === 'DCDN' || metricSource === 'DIACHIDOANHNGHIEP' ? 18000 : 8000;
      if (!options.silentDiagnostic && lastResult.elapsedMs > slowWarnThresholdMs) {
        diagnosticLogger.log({
          level: 'WARN',
          lane: 'LANE1_DIR',
          source: metricSource,
          code: 'SLOW_REQUEST_WARN',
          message: `Trang danh bạ phản hồi chậm (${Math.round(lastResult.elapsedMs / 100) / 10}s).`,
          url,
          httpStatus: lastResult.status,
          latencyMs: lastResult.elapsedMs,
        });
      }
      diagnosticLogger.recordRequestMetric(metricSource, {
        ok: true,
        httpStatus: lastResult.status,
        latencyMs: lastResult.elapsedMs,
      });
      return {
        ...lastResult,
        attempts,
        upstreamOverloaded,
        usedConnectionClose: true,
      };
    }

    const retryableNet =
      lastResult.status === 0 &&
      lastResult.errorCode !== 'ERR_INVALID_URL' &&
      lastResult.errorCode !== 'ABORTED' &&
      lastResult.errorCode !== 'GATE_ABORTED';
    const retryableHttp = TV247_RETRYABLE_STATUSES.has(lastResult.status);

    const metricSourceErr =
      sourceTag === 'TVVN'
        ? 'TRANGVANGVIETNAM'
        : sourceTag === 'VBC'
          ? 'CONGDONGDOANHNGHIEP'
          : sourceTag === 'TV247'
            ? 'TRANGVANG247'
            : sourceTag === 'DCDN'
              ? 'DIACHIDOANHNGHIEP'
              : sourceTag;

    if (lastResult.status === 403) {
      if (!options.silentDiagnostic) {
        diagnosticLogger.log({
          level: 'WARN',
          lane: 'LANE1_DIR',
          source: metricSourceErr,
          code: 'CF_403_BLOCKED',
          message: `Máy chủ trả HTTP 403 (${url.slice(0, 90)}).`,
          url,
          httpStatus: 403,
          latencyMs: lastResult.elapsedMs,
          autoAction:
            metricSourceErr === 'TRANGVANGVIETNAM'
              ? 'Sẽ tự động chuyển sang Cầu nối Chrome 9222 để vượt Cloudflare 403.'
              : 'Kiểm tra lại IP hoặc tạm nghỉ vài phút.',
        });
      }
      diagnosticLogger.recordRequestMetric(metricSourceErr, {
        ok: false,
        httpStatus: 403,
        latencyMs: lastResult.elapsedMs,
        errorKind: '403',
      });
    } else if (lastResult.errorCode?.includes('TIMEOUT')) {
      if (!options.silentDiagnostic) {
        diagnosticLogger.log({
          level: 'ERROR',
          lane: 'LANE1_DIR',
          source: metricSourceErr,
          code: 'HARD_TIMEOUT_CUT',
          message: `Watchdog cắt request treo sau ${Math.round(lastResult.elapsedMs / 100) / 10}s.`,
          url,
          httpStatus: lastResult.status,
          latencyMs: lastResult.elapsedMs,
        });
      }
      diagnosticLogger.recordRequestMetric(metricSourceErr, {
        ok: false,
        latencyMs: lastResult.elapsedMs,
        errorKind: 'TIMEOUT',
      });
    } else if (lastResult.status === 429 || lastResult.status >= 500) {
      if (!options.silentDiagnostic) {
        diagnosticLogger.log({
          level: 'WARN',
          lane: 'LANE1_DIR',
          source: metricSourceErr,
          code: 'HTTP_UPSTREAM_ERROR',
          message: `Lỗi máy chủ HTTP ${lastResult.status} (lần thử ${attempt + 1}/${maxRetries + 1}).`,
          url,
          httpStatus: lastResult.status,
          latencyMs: lastResult.elapsedMs,
          autoAction: 'Tự động chờ Exponential Backoff và thử lại với socket mới.',
        });
      }
      diagnosticLogger.recordRequestMetric(metricSourceErr, {
        ok: false,
        httpStatus: lastResult.status,
        latencyMs: lastResult.elapsedMs,
        errorKind: lastResult.status === 429 ? '429' : '5XX',
      });
    } else {
      diagnosticLogger.recordRequestMetric(metricSourceErr, {
        ok: false,
        httpStatus: lastResult.status,
        latencyMs: lastResult.elapsedMs,
        errorKind: 'OTHER',
      });
    }

    if (!retryableNet && !retryableHttp) {
      return {
        ...lastResult,
        attempts,
        upstreamOverloaded: false,
        usedConnectionClose: true,
      };
    }

    upstreamOverloaded = true;
    gate?.notifyUpstreamOverload();

    // Keep total elapsed per URL bounded within ~35s unless test supplies explicit retryDelaysMs
    if (
      attempt < maxRetries &&
      (options.retryDelaysMs !== undefined || Date.now() - fnStartedAt < 28000)
    ) {
      const waitMs = options.retryDelaysMs
        ? options.retryDelaysMs[Math.min(attempt, options.retryDelaysMs.length - 1)] ?? 1200
        : (DEFAULT_DIR_RETRY_DELAYS_MS[attempt] ?? 2800);

      options.onRetryLog?.(
        formatTimeLog(
          `[${sourceTag} ${lastResult.status ? `HTTP ${lastResult.status}` : `HTTP 0 [${lastResult.errorCode || 'NET_ERR'}]`}] Thử lại lần ${attempt + 1}/${maxRetries} với socket mới sau ${Math.round(waitMs / 100) / 10}s.`
        )
      );

      await sleepInterruptible(waitMs, options.signal);
    } else if (attempt < maxRetries) {
      break;
    }
  }

  return {
    ...lastResult,
    attempts,
    upstreamOverloaded,
    usedConnectionClose: true,
  };
}

/**
 * Dedicated resilient HTTP fetcher for trangvang247.com:
 * Routes through tv247OriginGate + fetchDirectoryHtmlResilient.
 */
export async function fetchTv247Resilient(
  url: string,
  options: FetchTv247ResilientOptions = {}
): Promise<Tv247ResilientResult> {
  return fetchDirectoryHtmlResilient(url, {
    ...options,
    gate: tv247OriginGate,
    sourceTag: 'TV247',
  });
}

export async function fetchTvvnResilient(
  url: string,
  options: FetchTv247ResilientOptions = {}
): Promise<Tv247ResilientResult> {
  return fetchDirectoryHtmlResilient(url, {
    ...options,
    gate: tvvnOriginGate,
    sourceTag: 'TVVN',
  });
}

export async function fetchCddnResilient(
  url: string,
  options: FetchTv247ResilientOptions = {}
): Promise<Tv247ResilientResult> {
  return fetchDirectoryHtmlResilient(url, {
    ...options,
    gate: cddnAuthOriginGate,
    sourceTag: 'VBC',
  });
}

export async function fetchDcdnResilient(
  url: string,
  options: FetchTv247ResilientOptions = {}
): Promise<Tv247ResilientResult> {
  return fetchDirectoryHtmlResilient(url, {
    ...options,
    headerTimeoutMs: options.headerTimeoutMs ?? 15000,
    totalTimeoutMs: options.totalTimeoutMs ?? 20000,
    maxRetries: options.maxRetries ?? 1,
    retryDelaysMs: options.retryDelaysMs ?? [2000],
    idleBodyCutMs: options.idleBodyCutMs ?? 1800,
    gate: dcdnOriginGate,
    sourceTag: 'DCDN',
  });
}

export class OnlineGovCookieJar {
  private readonly cookies = new Map<string, string>();
  private initLogged = false;

  capture(setCookieHeader?: string | string[]): number {
    if (!setCookieHeader) return 0;
    const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
    let added = 0;
    for (const raw of list) {
      const segments = String(raw).split(';');
      const pair = segments[0]?.trim() || '';
      const eq = pair.indexOf('=');
      if (eq > 0) {
        const name = pair.slice(0, eq).trim();
        const val = pair.slice(eq + 1).trim();
        const isExpired = segments.some((seg) => /max-age\s*=\s*0\b/i.test(seg));
        if (name) {
          if (isExpired && !val) {
            this.cookies.delete(name);
          } else {
            this.cookies.set(name, val);
            added += 1;
          }
        }
      }
    }
    return added;
  }

  toHeader(): string {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  hasSession(): boolean {
    return this.cookies.has('ASP.NET_SessionId') || this.cookies.size > 0;
  }

  hasLoggedInit(): boolean {
    return this.initLogged;
  }

  markLoggedInit(): void {
    this.initLogged = true;
  }

  clear(): void {
    this.cookies.clear();
    this.initLogged = false;
  }

  size(): number {
    return this.cookies.size;
  }
}

const globalForOnlineGovJar = globalThis as unknown as {
  __tv247SharedOnlineGovCookieJar?: OnlineGovCookieJar;
};

export function getSharedOnlineGovCookieJar(): OnlineGovCookieJar {
  if (!globalForOnlineGovJar.__tv247SharedOnlineGovCookieJar) {
    globalForOnlineGovJar.__tv247SharedOnlineGovCookieJar = new OnlineGovCookieJar();
  }
  return globalForOnlineGovJar.__tv247SharedOnlineGovCookieJar;
}

export interface FetchOnlineGovOptions {
  method?: 'GET' | 'POST';
  body?: string;
  referer?: string;
  cookieJar: OnlineGovCookieJar;
  timeoutMs?: number;
  maxRetries?: number;
  signal?: AbortSignal;
  onRetryLog?: (msg: string) => void;
}

export async function fetchOnlineGovResilient(
  url: string,
  options: FetchOnlineGovOptions
): Promise<{
  ok: boolean;
  status: number;
  finalUrl: string;
  body: string;
  elapsedMs: number;
  redirectedForCookie: boolean;
  error?: string;
}> {
  const isLoadPage = /LoadPage/i.test(url);
  const timeoutMs = isLoadPage
    ? Math.max(4000, Math.min(15000, options.timeoutMs ?? 15000))
    : Math.max(4000, Math.min(20000, options.timeoutMs ?? 15000));
  const maxRetries = isLoadPage
    ? Math.max(0, Math.min(1, options.maxRetries ?? 1))
    : Math.max(0, Math.min(2, options.maxRetries ?? 1));
  const totalBudgetMs = isLoadPage ? 32000 : 38000;
  const startedAt = Date.now();
  let redirectedForCookie = false;

  const performSingleHop = (
    targetUrl: string,
    method: 'GET' | 'POST',
    bodyStr: string | undefined,
    hopsLeft: number,
    hopDeadlineMs: number
  ): Promise<{ ok: boolean; status: number; finalUrl: string; body: string; error?: string }> =>
    new Promise((resolve) => {
      if (options.signal?.aborted) {
        resolve({ ok: false, status: 0, finalUrl: targetUrl, body: '', error: 'ABORTED' });
        return;
      }

      const remainingMs = hopDeadlineMs - Date.now();
      if (remainingMs <= 100) {
        resolve({ ok: false, status: 0, finalUrl: targetUrl, body: '', error: 'HARD_TIMEOUT' });
        return;
      }

      let u: URL;
      try {
        u = new URL(targetUrl);
      } catch {
        resolve({ ok: false, status: 0, finalUrl: targetUrl, body: '', error: 'INVALID_URL' });
        return;
      }

      const lib = u.protocol === 'http:' ? http : https;
      const headers: Record<string, string | number> = {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8',
        Connection: 'close',
      };
      const ck = options.cookieJar.toHeader();
      if (ck) headers.Cookie = ck;
      if (options.referer) headers.Referer = options.referer;
      if (method === 'POST' && bodyStr !== undefined) {
        headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
        headers['Content-Length'] = Buffer.byteLength(bodyStr);
        headers['X-Requested-With'] = 'XMLHttpRequest';
      }

      let settled = false;
      let hardTimer: NodeJS.Timeout | undefined;
      let reqRef: http.ClientRequest | undefined;
      let resRef: http.IncomingMessage | undefined;

      const onAbort = () => {
        reqRef?.destroy(new Error('ABORTED'));
      };

      const finish = (val: {
        ok: boolean;
        status: number;
        finalUrl: string;
        body: string;
        error?: string;
      }) => {
        if (settled) return;
        settled = true;
        if (hardTimer) clearTimeout(hardTimer);
        options.signal?.removeEventListener('abort', onAbort);
        resolve(val);
      };

      hardTimer = setTimeout(() => {
        try {
          reqRef?.destroy(new Error('HARD_TIMEOUT'));
        } catch {
          // ignore
        }
        try {
          resRef?.destroy(new Error('HARD_TIMEOUT'));
        } catch {
          // ignore
        }
        finish({
          ok: false,
          status: 0,
          finalUrl: u.toString(),
          body: '',
          error: 'HARD_TIMEOUT',
        });
      }, Math.min(timeoutMs, remainingMs));

      const req = lib.request(
        u,
        {
          method,
          headers,
          rejectUnauthorized: false,
          servername: u.hostname,
          family: 4,
          timeout: Math.min(timeoutMs, remainingMs),
        },
        (res) => {
          resRef = res;
          options.cookieJar.capture(res.headers['set-cookie']);
          const status = res.statusCode || 0;

          if (
            [301, 302, 303, 307, 308].includes(status) &&
            res.headers.location &&
            hopsLeft > 0
          ) {
            res.resume();
            const nextUrl = new URL(res.headers.location, u).toString();
            if (nextUrl.includes('AspxAutoDetectCookieSupport')) {
              redirectedForCookie = true;
            }
            void performSingleHop(nextUrl, 'GET', undefined, hopsLeft - 1, hopDeadlineMs).then(
              finish
            );
            return;
          }

          const chunks: Buffer[] = [];
          let totalBytes = 0;
          const MAX_BYTES = 2 * 1024 * 1024;
          res.on('data', (chunk: Buffer) => {
            totalBytes += chunk.length;
            if (totalBytes <= MAX_BYTES) {
              chunks.push(chunk);
            }
          });
          res.on('end', () => {
            const body = Buffer.concat(chunks).toString('utf8');
            finish({
              ok: status >= 200 && status < 300,
              status,
              finalUrl: u.toString(),
              body,
            });
          });
          res.on('error', (err) => {
            finish({
              ok: false,
              status: 0,
              finalUrl: u.toString(),
              body: '',
              error: err.message,
            });
          });
        }
      );

      reqRef = req;
      options.signal?.addEventListener('abort', onAbort, { once: true });

      req.on('timeout', () => {
        req.destroy(new Error('HARD_TIMEOUT'));
      });
      req.on('error', (err) => {
        finish({
          ok: false,
          status: 0,
          finalUrl: u.toString(),
          body: '',
          error: err.message,
        });
      });

      if (method === 'POST' && bodyStr !== undefined) {
        req.write(bodyStr);
      }
      req.end();
    });

  let lastRes: {
    ok: boolean;
    status: number;
    finalUrl: string;
    body: string;
    error?: string;
  } = { ok: false, status: 0, finalUrl: url, body: '', error: 'NOT_STARTED' };

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (options.signal?.aborted || isGlobalStopRequested()) break;
    const elapsedTotal = Date.now() - startedAt;
    if (elapsedTotal >= totalBudgetMs - 500) break;

    const attemptBudgetMs = Math.min(timeoutMs, totalBudgetMs - elapsedTotal);
    const hopStart = Date.now();
    try {
      lastRes = await onlineGovOriginGate.schedule(
        () =>
          performSingleHop(
            url,
            options.method || 'GET',
            options.body,
            6,
            Date.now() + attemptBudgetMs
          ),
        {
          signal: options.signal,
          hardTimeoutMs: attemptBudgetMs + 1500,
          onWatchdogTimeout: options.onRetryLog,
        }
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'HARD_TIMEOUT';
      lastRes = { ok: false, status: 0, finalUrl: url, body: '', error: msg };
    }
    const hopElapsed = Date.now() - hopStart;

    if (lastRes.ok) {
      if (redirectedForCookie && !options.cookieJar.hasLoggedInit()) {
        options.cookieJar.markLoggedInit();
        diagnosticLogger.log({
          level: 'INFO',
          lane: 'LANE1_DIR',
          source: 'ONLINEGOV',
          code: 'ONLINEGOV_COOKIE_REDIRECT',
          message: `Đã khởi tạo phiên ASP.NET_SessionId (${options.cookieJar.size()} cookie).`,
          url: lastRes.finalUrl,
          httpStatus: lastRes.status,
          latencyMs: hopElapsed,
        });
      }
      if (hopElapsed > 8000) {
        diagnosticLogger.log({
          level: 'WARN',
          lane: 'LANE1_DIR',
          source: 'ONLINEGOV',
          code: 'SLOW_REQUEST_WARN',
          message: `Cổng Bộ Công Thương phản hồi chậm (${Math.round(hopElapsed / 100) / 10}s).`,
          url,
          httpStatus: lastRes.status,
          latencyMs: hopElapsed,
        });
      }
      diagnosticLogger.recordRequestMetric('ONLINEGOV', {
        ok: true,
        httpStatus: lastRes.status,
        latencyMs: hopElapsed,
      });
      return {
        ...lastRes,
        elapsedMs: Date.now() - startedAt,
        redirectedForCookie,
      };
    }

    const isTimeout = Boolean(lastRes.error && /TIMEOUT/i.test(lastRes.error));
    const retryable = isTimeout || lastRes.status === 0 || TV247_RETRYABLE_STATUSES.has(lastRes.status);

    diagnosticLogger.log({
      level: isTimeout ? 'ERROR' : 'WARN',
      lane: 'LANE1_DIR',
      source: 'ONLINEGOV',
      code: isTimeout ? 'HARD_TIMEOUT_CUT' : 'HTTP_UPSTREAM_ERROR',
      message: isTimeout
        ? `Quá hạn thời gian chờ phản hồi từ dichvucong.online.gov.vn (${Math.round(hopElapsed / 100) / 10}s).`
        : `ONLINEGOV HTTP ${lastRes.status} (${lastRes.error || 'NET_ERR'}) lần ${attempt + 1}/${maxRetries + 1}.`,
      url,
      httpStatus: lastRes.status,
      latencyMs: hopElapsed,
      autoAction: retryable && attempt < maxRetries ? 'Chờ Backoff rồi thử lại tự động.' : undefined,
    });
    diagnosticLogger.recordRequestMetric('ONLINEGOV', {
      ok: false,
      httpStatus: lastRes.status,
      latencyMs: hopElapsed,
      errorKind: isTimeout ? 'TIMEOUT' : lastRes.status >= 500 ? '5XX' : 'OTHER',
    });

    if (!retryable || attempt >= maxRetries) break;
    if (Date.now() - startedAt >= totalBudgetMs - 1500) break;
    const waitMs = Math.min(1200, DEFAULT_DIR_RETRY_DELAYS_MS[attempt] ?? 1200);
    options.onRetryLog?.(
      formatTimeLog(
        `[ONLINEGOV HTTP ${lastRes.status}] Thử lại lần ${attempt + 1}/${maxRetries} sau ${Math.round(waitMs / 100) / 10}s.`
      )
    );
    await sleepInterruptible(waitMs, options.signal);
  }

  return {
    ...lastRes,
    elapsedMs: Date.now() - startedAt,
    redirectedForCookie,
  };
}

export async function fetchTv247JsonResilient<T>(
  url: string,
  options: Omit<FetchTv247ResilientOptions, 'expectJson'> = {}
): Promise<{
  ok: boolean;
  status: number;
  data: T | null;
  error?: string;
  attempts: number;
  upstreamOverloaded: boolean;
  usedConnectionClose: boolean;
}> {
  const res = await fetchTv247Resilient(url, {
    ...options,
    expectJson: true,
  });

  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      data: null,
      error: res.error || `HTTP ${res.status}`,
      attempts: res.attempts,
      upstreamOverloaded: res.upstreamOverloaded,
      usedConnectionClose: res.usedConnectionClose,
    };
  }

  try {
    const data = JSON.parse(res.body) as T;
    return {
      ok: true,
      status: res.status,
      data,
      attempts: res.attempts,
      upstreamOverloaded: res.upstreamOverloaded,
      usedConnectionClose: res.usedConnectionClose,
    };
  } catch {
    return {
      ok: false,
      status: res.status,
      data: null,
      error: 'JSON không hợp lệ từ trangvang247.com',
      attempts: res.attempts,
      upstreamOverloaded: false,
      usedConnectionClose: res.usedConnectionClose,
    };
  }
}
