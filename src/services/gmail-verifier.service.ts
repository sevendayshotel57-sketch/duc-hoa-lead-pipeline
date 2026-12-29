import dns from 'node:dns';
import net from 'node:net';
import { ensureSqliteWalMode, prisma } from '@/lib/prisma';
import {
  DynamicWorkerQueue,
  PerHostLimiter,
  formatTimeLog,
  isGlobalStopRequested,
  sleep,
} from '@/lib/async-queue';
import { classifyAndNormalizeAnyEmail, type EmailType } from '@/lib/email-extractor';
import { APP_FEATURES } from '@/config/ui-config';
import { diagnosticLogger } from '@/lib/diagnostic-logger';
import type { VerifierEngineState, VerifierEngineStatus } from '@/types/tv247';

export type VerifyStatusCode =
  | 'LIVE'
  | 'CATCH_ALL'
  | 'DEAD'
  | 'SYNTAX_MX_OK'
  | 'TEMP_DEFERRED'
  | 'UNVERIFIED';

export interface VerifyGmailOutcome {
  email: string;
  canonicalGmail: string;
  emailType: EmailType;
  emailDomain: string;
  isCatchAll: boolean;
  verifyStatus: VerifyStatusCode;
  verifyNote: string;
}

export interface MxDomainCacheEntry {
  mxHosts: string[];
  hasDnsHost: boolean;
  errorNote?: string;
}

export interface VerifyContext {
  mxCache: Map<string, MxDomainCacheEntry>;
  catchAllCache: Map<string, boolean>;
  port25Cache: Map<string, { open: boolean; reason?: string }>;
  spfCache: Map<string, boolean>;
  port25ConsecutiveBlocked?: number;
  port25IspBlockedAnnounced?: boolean;
}

export interface VerifierDeps {
  resolveMxFn?: (domain: string) => Promise<Array<{ exchange: string; priority: number }>>;
  resolve4Fn?: (domain: string) => Promise<string[]>;
  resolveTxtFn?: (domain: string) => Promise<string[][]>;
  probePort25Fn?: (mxHost: string) => Promise<{ open: boolean; reason?: string }>;
  smtpRcptCheckFn?: (mxHost: string, email: string) => Promise<{ code: number; response: string }>;
  sleepFn?: (ms: number) => Promise<void>;
}

export class SmtpLineReader {
  private buffer = '';
  private linesBuffer: string[] = [];
  private waiter: ((res: { code: number; response: string }) => void) | null = null;
  private rejecter: ((err: Error) => void) | null = null;
  private timer: NodeJS.Timeout | null = null;

  pushChunk(chunk: string): void {
    this.buffer += chunk;
    while (true) {
      const idx = this.buffer.indexOf('\n');
      if (idx === -1) break;
      const line = this.buffer.slice(0, idx).replace(/\r$/, '');
      this.buffer = this.buffer.slice(idx + 1);
      if (!line) continue;
      this.linesBuffer.push(line);

      if (/^\d{3}\s/.test(line) && this.waiter) {
        const full = this.linesBuffer.join('\n');
        const code = parseInt(line.slice(0, 3), 10);
        this.linesBuffer = [];
        const resolve = this.waiter;
        this.clearWaiter();
        resolve({ code, response: full });
      }
    }
  }

  fail(err: Error): void {
    if (this.rejecter) {
      const rej = this.rejecter;
      this.clearWaiter();
      rej(err);
    }
  }

  private clearWaiter(): void {
    this.waiter = null;
    this.rejecter = null;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  readResponse(timeoutMs = 7500): Promise<{ code: number; response: string }> {
    for (let i = 0; i < this.linesBuffer.length; i += 1) {
      if (/^\d{3}\s/.test(this.linesBuffer[i])) {
        const block = this.linesBuffer.slice(0, i + 1).join('\n');
        const code = parseInt(this.linesBuffer[i].slice(0, 3), 10);
        this.linesBuffer = this.linesBuffer.slice(i + 1);
        return Promise.resolve({ code, response: block });
      }
    }

    return new Promise((resolve, reject) => {
      this.waiter = resolve;
      this.rejecter = reject;
      this.timer = setTimeout(() => {
        const rej = this.rejecter;
        this.clearWaiter();
        if (rej) rej(new Error(`SMTP timeout sau ${timeoutMs}ms`));
      }, timeoutMs);
    });
  }
}

export function createVerifyContext(): VerifyContext {
  return {
    mxCache: new Map<string, MxDomainCacheEntry>(),
    catchAllCache: new Map<string, boolean>(),
    port25Cache: new Map<string, { open: boolean; reason?: string }>(),
    spfCache: new Map<string, boolean>(),
    port25ConsecutiveBlocked: 0,
    port25IspBlockedAnnounced: false,
  };
}

const VERIFY_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const globalForVerifyCtx = globalThis as unknown as {
  __ducHoaSharedVerifyCtx?: { ctx: VerifyContext; createdAtMs: number };
};

export function getSharedVerifyContext(): VerifyContext {
  const now = Date.now();
  const cached = globalForVerifyCtx.__ducHoaSharedVerifyCtx;
  if (!cached || now - cached.createdAtMs > VERIFY_CACHE_TTL_MS) {
    const fresh = {
      ctx: createVerifyContext(),
      createdAtMs: now,
    };
    globalForVerifyCtx.__ducHoaSharedVerifyCtx = fresh;
    return fresh.ctx;
  }
  return cached.ctx;
}

export function detectMailProviderFromMx(mxHosts: string[]): string {
  const joined = mxHosts.join(' ').toLowerCase();
  if (!joined) return 'Hosting doanh nghiệp';
  if (/\.google\.com\b|\.googlemail\.com\b/.test(joined)) return 'Google Workspace';
  if (/\.mail\.protection\.outlook\.com\b|\.outlook\.com\b/.test(joined)) return 'Microsoft 365';
  if (/\.zoho\.com\b|\.zoho\.vn\b|\.zoho\.eu\b/.test(joined)) return 'Zoho Mail';
  if (/\.yandex\.net\b|\.yandex\.ru\b/.test(joined)) return 'Yandex Mail';
  return 'Hosting doanh nghiệp';
}

export async function checkDomainHasValidSpf(
  domain: string,
  ctx: VerifyContext,
  deps?: VerifierDeps
): Promise<boolean> {
  const key = domain.toLowerCase().trim();
  const cached = ctx.spfCache.get(key);
  if (cached !== undefined) return cached;

  try {
    const txtResolver = deps?.resolveTxtFn ?? ((d: string) => dns.promises.resolveTxt(d));
    const records = await withTimeout(txtResolver(key), 4000, 'DNS TXT');
    const hasSpf = records.some((parts) => /\bv=spf1\b/i.test(parts.join('')));
    ctx.spfCache.set(key, hasSpf);
    return hasSpf;
  } catch {
    ctx.spfCache.set(key, false);
    return false;
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timeout ${ms}ms`)), ms);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

export async function resolveDomainMxHosts(
  domain: string,
  ctx: VerifyContext,
  deps?: VerifierDeps
): Promise<MxDomainCacheEntry> {
  const key = domain.toLowerCase().trim();
  const cached = ctx.mxCache.get(key);
  if (cached) return cached;

  try {
    const resolver = deps?.resolveMxFn ?? ((d: string) => dns.promises.resolveMx(d));
    const records = await withTimeout(resolver(key), 5000, 'DNS MX');
    const sorted = [...records]
      .filter((r) => Boolean(r.exchange))
      .sort((a, b) => a.priority - b.priority)
      .map((r) => r.exchange.replace(/\.$/, '').toLowerCase());

    if (sorted.length > 0) {
      const entry: MxDomainCacheEntry = { mxHosts: sorted, hasDnsHost: true };
      ctx.mxCache.set(key, entry);
      return entry;
    }
  } catch {
    // Fall through to DNS A fallback check
  }

  try {
    const resolve4 = deps?.resolve4Fn ?? ((d: string) => dns.promises.resolve4(d));
    const ips = await withTimeout(resolve4(key), 4000, 'DNS A');
    if (ips.length > 0) {
      const entry: MxDomainCacheEntry = { mxHosts: [key], hasDnsHost: true };
      ctx.mxCache.set(key, entry);
      return entry;
    }
  } catch {
    // Neither MX nor A exists
  }

  const deadEntry: MxDomainCacheEntry = {
    mxHosts: [],
    hasDnsHost: false,
    errorNote: 'Tên miền công ty không tồn tại hoặc chưa cấu hình máy chủ mail MX',
  };
  ctx.mxCache.set(key, deadEntry);
  return deadEntry;
}

export async function probeSmtpPort25(
  mxHost: string,
  timeoutMs = 4500
): Promise<{ open: boolean; reason?: string }> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: mxHost, port: 25 });
    let settled = false;
    const done = (open: boolean, reason?: string) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ open, reason });
    };
    socket.setTimeout(timeoutMs, () => done(false, 'Cổng 25 bị chặn hoặc không phản hồi'));
    socket.on('connect', () => done(true));
    socket.on('error', (err) => done(false, err.message));
  });
}

export async function smtpRcptToCheck(
  mxHost: string,
  email: string,
  timeoutMs = 7500
): Promise<{ code: number; response: string }> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: mxHost, port: 25 });
    const reader = new SmtpLineReader();
    let settled = false;

    const finish = (err?: Error, res?: { code: number; response: string }) => {
      if (settled) return;
      settled = true;
      try {
        socket.write('QUIT\r\n');
      } catch {
        // Ignore write-after-close
      }
      socket.destroy();
      if (err) reject(err);
      else if (res) resolve(res);
    };

    socket.setEncoding('utf8');
    socket.setTimeout(timeoutMs, () => finish(new Error(`SMTP timeout ${timeoutMs}ms`)));
    socket.on('data', (chunk: string) => reader.pushChunk(chunk));
    socket.on('error', (err) => {
      reader.fail(err);
      finish(err);
    });

    socket.on('connect', async () => {
      try {
        const banner = await reader.readResponse(timeoutMs);
        if (banner.code !== 220) {
          finish(undefined, banner);
          return;
        }
        socket.write('EHLO verify.hotel7days.com\r\n');
        const ehlo = await reader.readResponse(timeoutMs);
        if (ehlo.code !== 250) {
          finish(undefined, ehlo);
          return;
        }
        socket.write('MAIL FROM:<verify@hotel7days.com>\r\n');
        const mailFrom = await reader.readResponse(timeoutMs);
        if (mailFrom.code !== 250) {
          finish(undefined, mailFrom);
          return;
        }
        socket.write(`RCPT TO:<${email}>\r\n`);
        const rcpt = await reader.readResponse(timeoutMs);
        finish(undefined, rcpt);
      } catch (err) {
        finish(err instanceof Error ? err : new Error('Lỗi phiên SMTP'));
      }
    });
  });
}

function isGatewayOrIpBlockedResponse(mxHost: string, response: string): boolean {
  const combined = `${mxHost} ${response}`;
  return /5\.7\.1|spamhaus|blocked|client host|access denied|policy|blacklist|rbl|not allowed|relay|protection\.outlook\.com|mimecast|proofpoint|barracuda/i.test(
    combined
  );
}

function isExplicitUserUnknownResponse(response: string): boolean {
  return /5\.1\.1|5\.1\.2|5\.1\.3|does not exist|no such user|user unknown|recipient rejected|invalid mailbox|unknown user|no mailbox/i.test(
    response
  );
}

export async function verifyGmailLiveStatus(
  rawEmail: string,
  ctx: VerifyContext = createVerifyContext(),
  deps?: VerifierDeps
): Promise<VerifyGmailOutcome> {
  const norm = classifyAndNormalizeAnyEmail(rawEmail);
  if (!norm.valid) {
    return {
      email: norm.email,
      canonicalGmail: norm.canonicalKey,
      emailType: norm.emailType,
      emailDomain: norm.emailDomain,
      isCatchAll: false,
      verifyStatus: 'DEAD',
      verifyNote: norm.reason || 'Địa chỉ email không hợp lệ theo chuẩn RFC',
    };
  }

  const email = norm.email;
  const canonicalGmail = norm.canonicalKey;
  const emailType = norm.emailType;
  const emailDomain = norm.emailDomain;

  const mxInfo = await resolveDomainMxHosts(emailDomain, ctx, deps);
  if (!mxInfo.hasDnsHost || mxInfo.mxHosts.length === 0) {
    diagnosticLogger.recordRequestMetric('SMTP_VERIFIER', {
      ok: false,
      errorKind: 'DNS',
      statusLabel: 'NO_MX',
    });
    return {
      email,
      canonicalGmail,
      emailType,
      emailDomain,
      isCatchAll: false,
      verifyStatus: 'DEAD',
      verifyNote:
        mxInfo.errorNote ||
        'Tên miền công ty không tồn tại hoặc chưa cấu hình máy chủ mail MX',
    };
  }

  const primaryMx = mxInfo.mxHosts[0];
  let portProbe = ctx.port25Cache.get(primaryMx);
  if (!portProbe) {
    if (ctx.port25IspBlockedAnnounced) {
      portProbe = { open: false, reason: 'ISP_PORT25_SHORTCIRCUIT' };
    } else {
      const probeFn = deps?.probePort25Fn ?? probeSmtpPort25;
      portProbe = await probeFn(primaryMx);
      ctx.port25Cache.set(primaryMx, portProbe);
      if (!portProbe.open) {
        ctx.port25ConsecutiveBlocked = (ctx.port25ConsecutiveBlocked || 0) + 1;
        if (ctx.port25ConsecutiveBlocked >= 5 && !ctx.port25IspBlockedAnnounced) {
          ctx.port25IspBlockedAnnounced = true;
          diagnosticLogger.log({
            level: 'WARN',
            lane: 'LANE3_SMTP',
            source: 'SMTP_VERIFIER',
            code: 'SMTP_PORT25_ISP_BLOCKED',
            message:
              'Mạng Internet / Nhà mạng hiện tại đang chặn kết nối ra cổng SMTP 25.',
            autoAction:
              'Hệ thống tự động chuyển sang xác thực qua bản ghi DNS MX + SPF (không làm treo luồng).',
          });
        }
      } else {
        ctx.port25ConsecutiveBlocked = 0;
      }
    }
  }

  if (!portProbe.open) {
    if (emailType === 'CORPORATE') {
      const provider = detectMailProviderFromMx(mxInfo.mxHosts);
      const hasSpf = await checkDomainHasValidSpf(emailDomain, ctx, deps);
      return {
        email,
        canonicalGmail,
        emailType,
        emailDomain,
        isCatchAll: false,
        verifyStatus: 'SYNTAX_MX_OK',
        verifyNote: `Tên miền dùng ${provider} có MX${hasSpf ? ' + SPF' : ''} hoạt động (Cổng 25 bị ISP/tường lửa chặn)`,
      };
    }
    return {
      email,
      canonicalGmail,
      emailType,
      emailDomain,
      isCatchAll: false,
      verifyStatus: 'SYNTAX_MX_OK',
      verifyNote: `Tên miền có máy chủ MX (${primaryMx}) hoạt động (Cổng 25 bị ISP/tường lửa chặn)`,
    };
  }

  const sleepFn = deps?.sleepFn ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const checkFn = deps?.smtpRcptCheckFn ?? smtpRcptToCheck;

  const evaluateOutcome = async (
    usedMxHost: string,
    code: number,
    response: string
  ): Promise<VerifyGmailOutcome | null> => {
    if (code === 250 || code === 251) {
      let isCatchAll = false;
      if (emailType === 'CORPORATE') {
        if (ctx.catchAllCache.has(emailDomain)) {
          isCatchAll = ctx.catchAllCache.get(emailDomain)!;
        } else {
          try {
            const probeRes = await checkFn(usedMxHost, `check-probe-9x8k2v@${emailDomain}`);
            isCatchAll = probeRes.code === 250 || probeRes.code === 251;
          } catch {
            isCatchAll = false;
          }
          ctx.catchAllCache.set(emailDomain, isCatchAll);
        }
      }

      if (isCatchAll) {
        return {
          email,
          canonicalGmail,
          emailType,
          emailDomain,
          isCatchAll: true,
          verifyStatus: 'CATCH_ALL',
          verifyNote:
            'Máy chủ mail doanh nghiệp hoạt động (Chế độ Catch-All nhận mọi thư gửi tới tên miền)',
        };
      }

      return {
        email,
        canonicalGmail,
        emailType,
        emailDomain,
        isCatchAll: false,
        verifyStatus: 'LIVE',
        verifyNote:
          emailType === 'CORPORATE'
            ? 'Hộp thư doanh nghiệp SỐNG 100% (Máy chủ MX xác nhận 250 OK)'
            : 'Hộp thư SỐNG 100% (Máy chủ MX xác nhận 250 OK)',
      };
    }

    if (code === 452 || code === 552) {
      if (/4\.2\.2|5\.2\.2|over quota|mailbox full/i.test(response)) {
        return {
          email,
          canonicalGmail,
          emailType,
          emailDomain,
          isCatchAll: false,
          verifyStatus: 'TEMP_DEFERRED',
          verifyNote: `Hộp thư đầy dung lượng (${code} Over Quota)`,
        };
      }
    }

    if (code >= 550 && code <= 554) {
      if (isGatewayOrIpBlockedResponse(usedMxHost, response)) {
        const corpSuffix =
          emailType === 'CORPORATE'
            ? `Tên miền dùng ${detectMailProviderFromMx(mxInfo.mxHosts)} có MX${
                (await checkDomainHasValidSpf(emailDomain, ctx, deps)) ? ' + SPF' : ''
              } hoạt động (Chặn ping trực tiếp từ IP dân cư)`
            : 'Tên miền doanh nghiệp có máy chủ MX hoạt động (Chặn ping trực tiếp từ IP dân cư)';
        return {
          email,
          canonicalGmail,
          emailType,
          emailDomain,
          isCatchAll: false,
          verifyStatus: 'SYNTAX_MX_OK',
          verifyNote: corpSuffix,
        };
      }
      if (isExplicitUserUnknownResponse(response) || emailType === 'GMAIL') {
        diagnosticLogger.recordRequestMetric('SMTP_VERIFIER', {
          ok: true,
          statusLabel: `SMTP ${code}`,
        });
        return {
          email,
          canonicalGmail,
          emailType,
          emailDomain,
          isCatchAll: false,
          verifyStatus: 'DEAD',
          verifyNote: `Hộp thư không tồn tại trên máy chủ ${
            emailType === 'CORPORATE' ? 'doanh nghiệp' : 'mail'
          } (${code})`,
        };
      }
      return {
        email,
        canonicalGmail,
        emailType,
        emailDomain,
        isCatchAll: false,
        verifyStatus: 'SYNTAX_MX_OK',
        verifyNote: `Tên miền có máy chủ MX hoạt động (Máy chủ từ chối kiểm tra trực tiếp: ${code})`,
      };
    }

    return null;
  };

  try {
    let usedHost = primaryMx;
    let rcpt = await checkFn(usedHost, email);
    const direct = await evaluateOutcome(usedHost, rcpt.code, rcpt.response);
    if (direct) return direct;

    if (rcpt.code === 421 || (rcpt.code >= 450 && rcpt.code <= 452)) {
      await sleepFn(2500);
      usedHost =
        mxInfo.mxHosts[1] ||
        (emailType === 'GMAIL' ? 'alt1.gmail-smtp-in.l.google.com' : primaryMx);
      rcpt = await checkFn(usedHost, email);
      const retryOut = await evaluateOutcome(usedHost, rcpt.code, rcpt.response);
      if (retryOut) return retryOut;

      diagnosticLogger.log({
        level: 'INFO',
        lane: 'LANE3_SMTP',
        source: 'SMTP_VERIFIER',
        code: 'SMTP_TEMP_DEFERRED',
        message: `Máy chủ mail tạm hoãn Greylisting (${rcpt.code}) cho ${emailDomain}.`,
      });
      return {
        email,
        canonicalGmail,
        emailType,
        emailDomain,
        isCatchAll: false,
        verifyStatus: 'TEMP_DEFERRED',
        verifyNote:
          emailType === 'CORPORATE'
            ? `Tên miền dùng ${detectMailProviderFromMx(mxInfo.mxHosts)} có MX${
                (await checkDomainHasValidSpf(emailDomain, ctx, deps)) ? ' + SPF' : ''
              } hoạt động (Máy chủ tạm hoãn ${rcpt.code} sau 2 lần thử)`
            : `Máy chủ MX tạm hoãn kiểm tra (${rcpt.code}) sau 2 lần thử`,
      };
    }

    const fallbackNote =
      emailType === 'CORPORATE'
        ? `Tên miền dùng ${detectMailProviderFromMx(mxInfo.mxHosts)} có MX${
            (await checkDomainHasValidSpf(emailDomain, ctx, deps)) ? ' + SPF' : ''
          } hoạt động (Mã phản hồi SMTP ${rcpt.code})`
        : `Tên miền có máy chủ MX hoạt động (Mã phản hồi SMTP ${rcpt.code})`;

    return {
      email,
      canonicalGmail,
      emailType,
      emailDomain,
      isCatchAll: false,
      verifyStatus: 'SYNTAX_MX_OK',
      verifyNote: fallbackNote,
    };
  } catch (err) {
    const errReason = err instanceof Error ? err.message.slice(0, 60) : 'SMTP timeout';
    const note =
      emailType === 'CORPORATE'
        ? `Tên miền dùng ${detectMailProviderFromMx(mxInfo.mxHosts)} có MX${
            (await checkDomainHasValidSpf(emailDomain, ctx, deps)) ? ' + SPF' : ''
          } hoạt động (Chặn ping trực tiếp hoặc timeout: ${errReason})`
        : `Tên miền doanh nghiệp có máy chủ MX hoạt động (Chặn ping trực tiếp hoặc timeout: ${errReason})`;
    return {
      email,
      canonicalGmail,
      emailType,
      emailDomain,
      isCatchAll: false,
      verifyStatus: 'SYNTAX_MX_OK',
      verifyNote: note,
    };
  }
}

export interface VerifyQueueTarget {
  id: string;
  email: string;
  emailType?: EmailType;
  emailDomain?: string;
}

interface BufferedVerifyUpdate {
  id: string;
  outcome: VerifyGmailOutcome;
}

export interface DualLaneVerifierStats {
  laneAPending: number;
  laneAActive: number;
  laneACompleted: number;
  laneBPending: number;
  laneBActive: number;
  laneBCompleted: number;
  checkedCount: number;
  liveCount: number;
  catchAllCount: number;
  deadCount: number;
  syntaxMxCount: number;
  deferredCount: number;
}

/**
 * Dual-lane Email verifier pool:
 * - Lane A (CORPORATE / OTHER_PROVIDER): high concurrency (15) with shared mxCache + catchAllCache.
 * - Lane B (GMAIL): throttled concurrency (2) with 450ms stagger on gmail-smtp-in.l.google.com:25.
 * Buffers updates to SQLite inside single transactions every 20 rows or 1200ms.
 */
export class DualLaneVerifierPool {
  private readonly ctx: VerifyContext;
  private readonly laneACorpQueue: DynamicWorkerQueue<VerifyQueueTarget>;
  private readonly laneBGmailQueue: DynamicWorkerQueue<VerifyQueueTarget>;
  private readonly corpDomainLimiter = new PerHostLimiter(3, 60);
  private readonly gmailMxLimiter = new PerHostLimiter(2, 450);
  private readonly enqueuedIds = new Set<string>();
  private readonly pendingDbUpdates: BufferedVerifyUpdate[] = [];
  private readonly signal?: AbortSignal;
  private readonly respectGlobalStop: boolean;
  private readonly onOutcome?: (outcome: VerifyGmailOutcome) => void;

  private flushTimer: NodeJS.Timeout | null = null;
  private activeFlush: Promise<void> | null = null;

  public checkedCount = 0;
  public liveCount = 0;
  public catchAllCount = 0;
  public deadCount = 0;
  public syntaxMxCount = 0;
  public deferredCount = 0;

  constructor(
    options: {
      corpConcurrency?: number;
      gmailConcurrency?: number;
      signal?: AbortSignal;
      isPaused?: () => boolean;
      respectGlobalStop?: boolean;
      useGlobalCache?: boolean;
      onOutcome?: (outcome: VerifyGmailOutcome) => void;
    } = {}
  ) {
    this.ctx = options.useGlobalCache === false ? createVerifyContext() : getSharedVerifyContext();
    this.signal = options.signal;
    this.respectGlobalStop = options.respectGlobalStop !== false;
    this.onOutcome = options.onOutcome;

    const processTarget = async (target: VerifyQueueTarget) => {
      if (this.signal?.aborted || (this.respectGlobalStop && isGlobalStopRequested())) return;

      const resolvedType =
        target.emailType ?? classifyAndNormalizeAnyEmail(target.email).emailType ?? 'GMAIL';
      const domainKey =
        target.emailDomain ||
        target.email.split('@')[1]?.trim().toLowerCase() ||
        'gmail.com';

      const outcome =
        resolvedType === 'GMAIL'
          ? await this.gmailMxLimiter.schedule('gmail.com', () =>
              verifyGmailLiveStatus(target.email, this.ctx)
            )
          : await this.corpDomainLimiter.schedule(domainKey, () =>
              verifyGmailLiveStatus(target.email, this.ctx)
            );

      this.checkedCount += 1;
      if (outcome.verifyStatus === 'LIVE') this.liveCount += 1;
      else if (outcome.verifyStatus === 'CATCH_ALL') this.catchAllCount += 1;
      else if (outcome.verifyStatus === 'DEAD') this.deadCount += 1;
      else if (outcome.verifyStatus === 'SYNTAX_MX_OK') this.syntaxMxCount += 1;
      else if (outcome.verifyStatus === 'TEMP_DEFERRED') this.deferredCount += 1;

      this.onOutcome?.(outcome);
      this.pendingDbUpdates.push({ id: target.id, outcome });
      if (this.pendingDbUpdates.length >= 20) {
        void this.flushDbUpdates();
      }
    };

    this.laneACorpQueue = new DynamicWorkerQueue<VerifyQueueTarget>(processTarget, {
      concurrency: Math.max(1, options.corpConcurrency ?? 15),
      signal: options.signal,
      isPaused: options.isPaused,
    });

    this.laneBGmailQueue = new DynamicWorkerQueue<VerifyQueueTarget>(processTarget, {
      concurrency: Math.max(1, options.gmailConcurrency ?? 2),
      signal: options.signal,
      isPaused: options.isPaused,
    });

    this.flushTimer = setInterval(() => {
      if (this.pendingDbUpdates.length > 0) {
        void this.flushDbUpdates();
      }
    }, 1200);
  }

  isEnqueued(id: string): boolean {
    return this.enqueuedIds.has(id);
  }

  isIspPort25Blocked(): boolean {
    return Boolean(this.ctx.port25IspBlockedAnnounced);
  }

  pushEmail(target: VerifyQueueTarget): void {
    if (this.signal?.aborted || this.enqueuedIds.has(target.id)) return;
    this.enqueuedIds.add(target.id);
    const eType = target.emailType ?? classifyAndNormalizeAnyEmail(target.email).emailType;
    if (eType === 'GMAIL') {
      this.laneBGmailQueue.push({ ...target, emailType: 'GMAIL' });
    } else {
      this.laneACorpQueue.push({ ...target, emailType: eType });
    }
  }

  pushMany(targets: VerifyQueueTarget[]): void {
    for (const t of targets) {
      this.pushEmail(t);
    }
  }

  markProducerDone(): void {
    this.laneACorpQueue.markProducerDone();
    this.laneBGmailQueue.markProducerDone();
  }

  getStats(): DualLaneVerifierStats {
    const a = this.laneACorpQueue.getStats();
    const b = this.laneBGmailQueue.getStats();
    return {
      laneAPending: a.pending,
      laneAActive: a.active,
      laneACompleted: a.completed,
      laneBPending: b.pending,
      laneBActive: b.active,
      laneBCompleted: b.completed,
      checkedCount: this.checkedCount,
      liveCount: this.liveCount,
      catchAllCount: this.catchAllCount,
      deadCount: this.deadCount,
      syntaxMxCount: this.syntaxMxCount,
      deferredCount: this.deferredCount,
    };
  }

  async flushDbUpdates(): Promise<void> {
    if (this.activeFlush) {
      await this.activeFlush;
    }
    if (this.pendingDbUpdates.length === 0) return;

    const batch = this.pendingDbUpdates.splice(0, this.pendingDbUpdates.length);
    this.activeFlush = (async () => {
      await ensureSqliteWalMode();
      await prisma.$transaction(async (tx) => {
        for (const row of batch) {
          await tx.businessGmail.update({
            where: { id: row.id },
            data: {
              emailType: row.outcome.emailType,
              emailDomain: row.outcome.emailDomain || 'gmail.com',
              isCatchAll: row.outcome.isCatchAll,
              verifyStatus: row.outcome.verifyStatus,
              verifyNote: row.outcome.verifyNote,
              verifiedAt: new Date(),
            },
          });
        }
      });
    })();

    try {
      await this.activeFlush;
    } finally {
      this.activeFlush = null;
    }
  }

  async waitIdle(): Promise<void> {
    await Promise.all([this.laneACorpQueue.waitIdle(), this.laneBGmailQueue.waitIdle()]);
    await this.flushDbUpdates();
  }

  dispose(): void {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
  }
}

export async function verifyPendingGmailsBatch(params: {
  batchId?: string;
  emailType?: 'ALL' | 'CORPORATE' | 'GMAIL' | 'OTHER_PROVIDER';
  reverifyAll?: boolean;
  limit?: number;
}): Promise<{
  checkedCount: number;
  liveCount: number;
  catchAllCount: number;
  deadCount: number;
  syntaxMxCount: number;
  deferredCount: number;
  remainingUnverified: number;
  logs: string[];
}> {
  await ensureSqliteWalMode();
  const limit = params.limit ?? APP_FEATURES.verifyBatchSize;
  const targets = await prisma.businessGmail.findMany({
    where: {
      ...(params.batchId ? { batchId: params.batchId } : {}),
      ...(params.emailType && params.emailType !== 'ALL' ? { emailType: params.emailType } : {}),
      ...(params.reverifyAll
        ? {}
        : { verifyStatus: { in: ['UNVERIFIED', 'TEMP_DEFERRED'] } }),
    },
    orderBy: { createdAt: 'asc' },
    take: limit,
  });

  if (targets.length === 0) {
    return {
      checkedCount: 0,
      liveCount: 0,
      catchAllCount: 0,
      deadCount: 0,
      syntaxMxCount: 0,
      deferredCount: 0,
      remainingUnverified: 0,
      logs: [formatTimeLog('Tất cả Email trong bộ lọc đã được kiểm tra.')],
    };
  }

  const controller = new AbortController();
  const stopMonitor = setInterval(() => {
    if (isGlobalStopRequested()) {
      controller.abort();
    }
  }, 150);

  const pool = new DualLaneVerifierPool({
    corpConcurrency: 15,
    gmailConcurrency: 2,
    signal: controller.signal,
  });

  try {
    pool.pushMany(
      targets.map((row) => ({
        id: row.id,
        email: row.email,
        emailType:
          row.emailType === 'CORPORATE' || row.emailType === 'OTHER_PROVIDER'
            ? row.emailType
            : 'GMAIL',
        emailDomain: row.emailDomain,
      }))
    );
    pool.markProducerDone();
    await pool.waitIdle();
  } finally {
    clearInterval(stopMonitor);
    pool.dispose();
  }

  const remainingUnverified = await prisma.businessGmail.count({
    where: {
      ...(params.batchId ? { batchId: params.batchId } : {}),
      ...(params.emailType && params.emailType !== 'ALL' ? { emailType: params.emailType } : {}),
      verifyStatus: { in: ['UNVERIFIED', 'TEMP_DEFERRED'] },
    },
  });

  const logs: string[] = [
    formatTimeLog(
      `Xác thực ${pool.checkedCount} Email đa tên miền: ${pool.liveCount} SỐNG (250 OK), ${pool.catchAllCount} Catch-All, ${pool.syntaxMxCount} MX sống, ${pool.deadCount} CHẾT, ${pool.deferredCount} hoãn. Còn lại: ${remainingUnverified}.`
    ),
  ];

  return {
    checkedCount: pool.checkedCount,
    liveCount: pool.liveCount,
    catchAllCount: pool.catchAllCount,
    deadCount: pool.deadCount,
    syntaxMxCount: pool.syntaxMxCount,
    deferredCount: pool.deferredCount,
    remainingUnverified,
    logs,
  };
}

interface VerifierEngineRuntime {
  state: VerifierEngineState;
  emailTypeFilter: 'ALL' | 'CORPORATE' | 'GMAIL' | 'OTHER_PROVIDER';
  regionFilter: string;
  batchIdFilter: string;
  reverifyAll: boolean;
  totalTargets: number;
  checkedCount: number;
  liveCount: number;
  catchAllCount: number;
  syntaxMxCount: number;
  deadCount: number;
  deferredCount: number;
  ispPort25Blocked: boolean;
  startedAtMs: number;
  finishedAtMs: number | null;
  pausedAccumulatedMs: number;
  lastPauseStartedMs: number | null;
  logs: string[];
  errorMessage: string | null;
  controller: AbortController | null;
  pool: DualLaneVerifierPool | null;
  runPromise: Promise<void> | null;
}

const globalForVerifier = globalThis as unknown as {
  __ducHoaVerifierEngine?: VerifierEngineRuntime;
};

function createEmptyVerifierRuntime(): VerifierEngineRuntime {
  return {
    state: 'IDLE',
    emailTypeFilter: 'ALL',
    regionFilter: 'ALL',
    batchIdFilter: 'ALL',
    reverifyAll: false,
    totalTargets: 0,
    checkedCount: 0,
    liveCount: 0,
    catchAllCount: 0,
    syntaxMxCount: 0,
    deadCount: 0,
    deferredCount: 0,
    ispPort25Blocked: false,
    startedAtMs: 0,
    finishedAtMs: null,
    pausedAccumulatedMs: 0,
    lastPauseStartedMs: null,
    logs: [],
    errorMessage: null,
    controller: null,
    pool: null,
    runPromise: null,
  };
}

function getVerifierRuntime(): VerifierEngineRuntime {
  if (!globalForVerifier.__ducHoaVerifierEngine) {
    globalForVerifier.__ducHoaVerifierEngine = createEmptyVerifierRuntime();
  }
  return globalForVerifier.__ducHoaVerifierEngine;
}

function appendVerifierLog(rt: VerifierEngineRuntime, line: string): void {
  rt.logs.push(line);
  if (rt.logs.length > 120) {
    rt.logs.splice(0, rt.logs.length - 120);
  }
}

export function getVerifierEngineStatus(): VerifierEngineStatus {
  const rt = getVerifierRuntime();
  const now = Date.now();
  const endTs = rt.finishedAtMs ?? now;
  const activePauseExtra =
    rt.state === 'PAUSED' && rt.lastPauseStartedMs ? now - rt.lastPauseStartedMs : 0;
  const elapsedActiveMs =
    rt.startedAtMs > 0
      ? Math.max(0, endTs - rt.startedAtMs - rt.pausedAccumulatedMs - activePauseExtra)
      : 0;
  const elapsedSec = Math.round(elapsedActiveMs / 1000);

  const checkedCount = rt.pool ? rt.pool.checkedCount : rt.checkedCount;
  const liveCount = rt.pool ? rt.pool.liveCount : rt.liveCount;
  const catchAllCount = rt.pool ? rt.pool.catchAllCount : rt.catchAllCount;
  const syntaxMxCount = rt.pool ? rt.pool.syntaxMxCount : rt.syntaxMxCount;
  const deadCount = rt.pool ? rt.pool.deadCount : rt.deadCount;
  const deferredCount = rt.pool ? rt.pool.deferredCount : rt.deferredCount;
  const remainingCount = Math.max(0, rt.totalTargets - checkedCount);
  const ispPort25Blocked = rt.ispPort25Blocked || Boolean(rt.pool?.isIspPort25Blocked());

  const emailsPerMin =
    elapsedActiveMs >= 1000 && checkedCount > 0
      ? Math.round((checkedCount / (elapsedActiveMs / 60000)) * 10) / 10
      : 0;

  let etaSeconds: number | null = null;
  if (
    (rt.state === 'RUNNING' || rt.state === 'PAUSED') &&
    remainingCount > 0 &&
    emailsPerMin > 0
  ) {
    etaSeconds = Math.max(1, Math.round((remainingCount / emailsPerMin) * 60));
  } else if (rt.state === 'COMPLETED') {
    etaSeconds = 0;
  }

  return {
    state: rt.state,
    emailTypeFilter: rt.emailTypeFilter,
    regionFilter: rt.regionFilter,
    batchIdFilter: rt.batchIdFilter,
    reverifyAll: rt.reverifyAll,
    totalTargets: rt.totalTargets,
    checkedCount,
    liveCount,
    catchAllCount,
    syntaxMxCount,
    deadCount,
    deferredCount,
    remainingCount,
    emailsPerMin,
    elapsedSec,
    etaSeconds,
    ispPort25Blocked,
    logs: rt.logs.slice(-120),
    errorMessage: rt.errorMessage,
  };
}

export function pauseVerifierEngine(): VerifierEngineStatus {
  const rt = getVerifierRuntime();
  if (rt.state === 'RUNNING') {
    rt.state = 'PAUSED';
    rt.lastPauseStartedMs = Date.now();
    appendVerifierLog(rt, formatTimeLog('[KIỂM TRA] Đã tạm dừng kiểm tra Email.'));
  }
  return getVerifierEngineStatus();
}

export function resumeVerifierEngine(): VerifierEngineStatus {
  const rt = getVerifierRuntime();
  if (rt.state === 'PAUSED') {
    if (rt.lastPauseStartedMs) {
      rt.pausedAccumulatedMs += Date.now() - rt.lastPauseStartedMs;
      rt.lastPauseStartedMs = null;
    }
    rt.state = 'RUNNING';
    appendVerifierLog(rt, formatTimeLog('[KIỂM TRA] Tiếp tục kiểm tra Email.'));
  }
  return getVerifierEngineStatus();
}

export async function stopVerifierEngine(): Promise<VerifierEngineStatus> {
  const rt = getVerifierRuntime();
  if (rt.state === 'RUNNING' || rt.state === 'PAUSED') {
    rt.state = 'STOPPING';
    if (rt.lastPauseStartedMs) {
      rt.pausedAccumulatedMs += Date.now() - rt.lastPauseStartedMs;
      rt.lastPauseStartedMs = null;
    }
    appendVerifierLog(
      rt,
      formatTimeLog('[KIỂM TRA] Đang dừng và lưu kết quả đang xử lý vào SQLite...')
    );
    rt.controller?.abort();
  }
  if (rt.runPromise) {
    await Promise.race([rt.runPromise, sleep(5000)]);
  }
  return getVerifierEngineStatus();
}

export async function startVerifierEngine(params: {
  emailType?: 'ALL' | 'CORPORATE' | 'GMAIL' | 'OTHER_PROVIDER';
  regionName?: string;
  batchId?: string;
  reverifyAll?: boolean;
  corpConcurrency?: number;
  gmailConcurrency?: number;
}): Promise<{
  started: boolean;
  alreadyRunning: boolean;
  status: VerifierEngineStatus;
}> {
  const rt = getVerifierRuntime();
  if (rt.state === 'RUNNING' || rt.state === 'PAUSED' || rt.state === 'STOPPING') {
    return {
      started: false,
      alreadyRunning: true,
      status: getVerifierEngineStatus(),
    };
  }

  await ensureSqliteWalMode();

  const emailTypeFilter =
    params.emailType && ['CORPORATE', 'GMAIL', 'OTHER_PROVIDER'].includes(params.emailType)
      ? params.emailType
      : 'ALL';
  const regionFilter = params.regionName && params.regionName !== 'ALL' ? params.regionName : 'ALL';
  const batchIdFilter = params.batchId && params.batchId !== 'ALL' ? params.batchId : 'ALL';
  const reverifyAll = Boolean(params.reverifyAll);

  const baseWhere = {
    ...(emailTypeFilter !== 'ALL' ? { emailType: emailTypeFilter } : {}),
    ...(regionFilter !== 'ALL' ? { regionName: regionFilter } : {}),
    ...(batchIdFilter !== 'ALL' ? { batchId: batchIdFilter } : {}),
    ...(reverifyAll ? {} : { verifyStatus: { in: ['UNVERIFIED', 'TEMP_DEFERRED'] } }),
  };

  const totalTargets = await prisma.businessGmail.count({ where: baseWhere });

  Object.assign(rt, {
    state: totalTargets === 0 ? 'COMPLETED' : 'RUNNING',
    emailTypeFilter,
    regionFilter,
    batchIdFilter,
    reverifyAll,
    totalTargets,
    checkedCount: 0,
    liveCount: 0,
    catchAllCount: 0,
    syntaxMxCount: 0,
    deadCount: 0,
    deferredCount: 0,
    ispPort25Blocked: false,
    startedAtMs: Date.now(),
    finishedAtMs: totalTargets === 0 ? Date.now() : null,
    pausedAccumulatedMs: 0,
    lastPauseStartedMs: null,
    logs: [],
    errorMessage: null,
    controller: null,
    pool: null,
    runPromise: null,
  });

  if (totalTargets === 0) {
    appendVerifierLog(rt, formatTimeLog('Không có Email nào cần kiểm tra trong bộ lọc hiện tại.'));
    return {
      started: false,
      alreadyRunning: false,
      status: getVerifierEngineStatus(),
    };
  }

  const controller = new AbortController();
  const isPausedFn = () => rt.state === 'PAUSED';

  const pool = new DualLaneVerifierPool({
    corpConcurrency: Math.max(1, params.corpConcurrency ?? 15),
    gmailConcurrency: Math.max(1, params.gmailConcurrency ?? 2),
    signal: controller.signal,
    isPaused: isPausedFn,
    respectGlobalStop: false,
    useGlobalCache: true,
    onOutcome: (outcome) => {
      if (pool.isIspPort25Blocked() && !rt.ispPort25Blocked) {
        rt.ispPort25Blocked = true;
        appendVerifierLog(
          rt,
          formatTimeLog(
            '[CỔNG 25] Phát hiện mạng/ISP chặn cổng 25. Tự động chuyển sang chế độ DNS MX + SPF.'
          )
        );
      }
      if (pool.checkedCount > 0 && pool.checkedCount % 25 === 0) {
        appendVerifierLog(
          rt,
          formatTimeLog(
            `[TIẾN ĐỘ] Đã kiểm tra ${pool.checkedCount}/${rt.totalTargets} | 250 OK: ${pool.liveCount} | Catch-All: ${pool.catchAllCount} | MX sống: ${pool.syntaxMxCount} | Chết: ${pool.deadCount}`
          )
        );
      } else if (outcome.verifyStatus === 'LIVE' && pool.liveCount <= 10) {
        appendVerifierLog(
          rt,
          formatTimeLog(`[250 OK] ${outcome.email} (${outcome.emailDomain})`)
        );
      }
    },
  });

  rt.controller = controller;
  rt.pool = pool;

  appendVerifierLog(
    rt,
    formatTimeLog(
      `[BẮT ĐẦU] Kiểm tra ${totalTargets.toLocaleString('vi-VN')} Email | Loại: ${emailTypeFilter} | Khu vực: ${regionFilter} | Chế độ: ${reverifyAll ? 'Kiểm tra lại toàn bộ' : 'Chỉ Email mới chưa kiểm tra'}`
    )
  );

  rt.runPromise = (async () => {
    const CHUNK_SIZE = 250;
    let lastId: string | null = null;
    try {
      while (!controller.signal.aborted) {
        while (rt.state === 'PAUSED' && !controller.signal.aborted) {
          await sleep(250);
        }
        if (controller.signal.aborted) break;

        const stats = pool.getStats();
        if (stats.laneAPending + stats.laneBPending > 500) {
          await sleep(250);
          continue;
        }

        const chunk: Array<{
          id: string;
          email: string;
          emailType: string;
          emailDomain: string;
        }> = await prisma.businessGmail.findMany({
          where: {
            ...baseWhere,
            ...(lastId ? { id: { gt: lastId } } : {}),
          },
          orderBy: { id: 'asc' },
          take: CHUNK_SIZE,
          select: {
            id: true,
            email: true,
            emailType: true,
            emailDomain: true,
          },
        });

        if (chunk.length === 0) break;
        lastId = chunk[chunk.length - 1].id;

        pool.pushMany(
          chunk.map((row) => ({
            id: row.id,
            email: row.email,
            emailType:
              row.emailType === 'CORPORATE' || row.emailType === 'OTHER_PROVIDER'
                ? row.emailType
                : 'GMAIL',
            emailDomain: row.emailDomain,
          }))
        );

        if (chunk.length < CHUNK_SIZE) break;
      }

      pool.markProducerDone();
      await pool.waitIdle();

      rt.checkedCount = pool.checkedCount;
      rt.liveCount = pool.liveCount;
      rt.catchAllCount = pool.catchAllCount;
      rt.syntaxMxCount = pool.syntaxMxCount;
      rt.deadCount = pool.deadCount;
      rt.deferredCount = pool.deferredCount;
      rt.ispPort25Blocked = rt.ispPort25Blocked || pool.isIspPort25Blocked();
      rt.finishedAtMs = Date.now();
      const stoppedByUser = controller.signal.aborted;
      rt.state = stoppedByUser ? 'STOPPED' : 'COMPLETED';

      appendVerifierLog(
        rt,
        formatTimeLog(
          `[${stoppedByUser ? 'ĐÃ DỪNG' : 'HOÀN TẤT'}] Đã kiểm tra ${rt.checkedCount.toLocaleString('vi-VN')} Email | 250 OK: ${rt.liveCount} | Catch-All: ${rt.catchAllCount} | MX sống: ${rt.syntaxMxCount} | Chết: ${rt.deadCount} | Hoãn: ${rt.deferredCount}.`
        )
      );
    } catch (err) {
      rt.checkedCount = pool.checkedCount;
      rt.liveCount = pool.liveCount;
      rt.catchAllCount = pool.catchAllCount;
      rt.syntaxMxCount = pool.syntaxMxCount;
      rt.deadCount = pool.deadCount;
      rt.deferredCount = pool.deferredCount;
      rt.ispPort25Blocked = rt.ispPort25Blocked || pool.isIspPort25Blocked();
      rt.finishedAtMs = Date.now();
      rt.state = 'ERROR';
      rt.errorMessage = err instanceof Error ? err.message : 'Lỗi không xác định khi kiểm tra Email';
      appendVerifierLog(rt, formatTimeLog(`[LỖI] ${rt.errorMessage}`));
    } finally {
      pool.dispose();
      rt.pool = null;
      rt.controller = null;
    }
  })();

  return {
    started: true,
    alreadyRunning: false,
    status: getVerifierEngineStatus(),
  };
}
