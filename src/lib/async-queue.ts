import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';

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
