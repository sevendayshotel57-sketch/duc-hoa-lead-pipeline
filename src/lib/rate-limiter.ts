export interface RateLimiterOptions {
  concurrency?: number;
  minDelayMs?: number;
  maxDelayMs?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function randomJitter(minMs: number, maxMs: number): number {
  if (maxMs <= minMs) return minMs;
  return Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
}

export function formatTimeLog(message: string): string {
  const timeStr = new Date().toLocaleTimeString('vi-VN', { hour12: false });
  return `[${timeStr}] ${message}`;
}

export class HttpRetryableError extends Error {
  status: number;
  retryAfterMs?: number;

  constructor(message: string, status: number, retryAfterMs?: number) {
    super(message);
    this.name = 'HttpRetryableError';
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export class RateLimiter {
  private readonly concurrency: number;
  private readonly minDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private active = 0;
  private queue: Array<() => void> = [];
  private pacingChain: Promise<void> = Promise.resolve();
  private lastStartAt = 0;

  constructor(options: RateLimiterOptions = {}) {
    this.concurrency = options.concurrency ?? 2;
    this.minDelayMs = options.minDelayMs ?? 450;
    this.maxDelayMs = options.maxDelayMs ?? 700;
    this.maxRetries = options.maxRetries ?? 3;
    this.baseBackoffMs = options.baseBackoffMs ?? 800;
  }

  private acquire(): Promise<void> {
    if (this.active < this.concurrency) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.queue.push(() => {
        this.active += 1;
        resolve();
      });
    });
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.queue.shift();
    if (next) next();
  }

  /**
   * Enforces strict global pacing between request starts across workers.
   */
  private waitForPacingSlot(): Promise<void> {
    const slotPromise = this.pacingChain.then(async () => {
      const gap = randomJitter(this.minDelayMs, this.maxDelayMs);
      const now = Date.now();
      const elapsed = now - this.lastStartAt;
      if (this.lastStartAt > 0 && elapsed < gap) {
        await sleep(gap - elapsed);
      }
      this.lastStartAt = Date.now();
    });
    this.pacingChain = slotPromise.catch(() => {});
    return slotPromise;
  }

  async schedule<T>(task: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      await this.waitForPacingSlot();
      return await this.runWithRetry(task);
    } finally {
      this.release();
    }
  }

  private async runWithRetry<T>(task: () => Promise<T>): Promise<T> {
    let attempt = 0;
    while (true) {
      try {
        return await task();
      } catch (error) {
        attempt += 1;
        const isRetryable =
          error instanceof HttpRetryableError &&
          (error.status === 429 || error.status >= 500);

        if (!isRetryable || attempt > this.maxRetries) {
          throw error;
        }

        const backoff =
          error.retryAfterMs ??
          this.baseBackoffMs * Math.pow(2, attempt - 1) + randomJitter(100, 400);
        await sleep(backoff);
      }
    }
  }
}

export async function fetchWithRetry(
  url: string,
  init: RequestInit,
  limiter?: RateLimiter
): Promise<Response> {
  const exec = async (): Promise<Response> => {
    const response = await fetch(url, init);
    if (response.status === 429 || response.status >= 500) {
      const retryAfterHeader = response.headers.get('retry-after');
      const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
      const retryAfterMs = Number.isFinite(retryAfterSec) ? retryAfterSec * 1000 : undefined;
      throw new HttpRetryableError(
        `HTTP ${response.status} from ${url}`,
        response.status,
        retryAfterMs
      );
    }
    return response;
  };

  if (limiter) {
    return limiter.schedule(exec);
  }
  const defaultLimiter = new RateLimiter();
  return defaultLimiter.schedule(exec);
}
