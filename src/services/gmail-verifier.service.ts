import dns from 'node:dns';
import net from 'node:net';
import { prisma } from '@/lib/prisma';
import { formatTimeLog, isGlobalStopRequested } from '@/lib/async-queue';
import { classifyAndNormalizeAnyEmail, type EmailType } from '@/lib/email-extractor';
import { APP_FEATURES } from '@/config/ui-config';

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
}

export interface VerifierDeps {
  resolveMxFn?: (domain: string) => Promise<Array<{ exchange: string; priority: number }>>;
  resolve4Fn?: (domain: string) => Promise<string[]>;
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
  };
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
    const probeFn = deps?.probePort25Fn ?? probeSmtpPort25;
    portProbe = await probeFn(primaryMx);
    ctx.port25Cache.set(primaryMx, portProbe);
  }

  if (!portProbe.open) {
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
        return {
          email,
          canonicalGmail,
          emailType,
          emailDomain,
          isCatchAll: false,
          verifyStatus: 'SYNTAX_MX_OK',
          verifyNote:
            'Tên miền doanh nghiệp có máy chủ MX hoạt động (Chặn ping trực tiếp từ IP dân cư)',
        };
      }
      if (isExplicitUserUnknownResponse(response) || emailType === 'GMAIL') {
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
      await sleepFn(2000);
      usedHost =
        mxInfo.mxHosts[1] ||
        (emailType === 'GMAIL' ? 'alt1.gmail-smtp-in.l.google.com' : primaryMx);
      rcpt = await checkFn(usedHost, email);
      const retryOut = await evaluateOutcome(usedHost, rcpt.code, rcpt.response);
      if (retryOut) return retryOut;

      return {
        email,
        canonicalGmail,
        emailType,
        emailDomain,
        isCatchAll: false,
        verifyStatus: 'TEMP_DEFERRED',
        verifyNote: `Máy chủ MX tạm hoãn kiểm tra (${rcpt.code}) sau 2 lần thử`,
      };
    }

    return {
      email,
      canonicalGmail,
      emailType,
      emailDomain,
      isCatchAll: false,
      verifyStatus: 'SYNTAX_MX_OK',
      verifyNote: `Tên miền có máy chủ MX hoạt động (Mã phản hồi SMTP ${rcpt.code})`,
    };
  } catch (err) {
    return {
      email,
      canonicalGmail,
      emailType,
      emailDomain,
      isCatchAll: false,
      verifyStatus: 'SYNTAX_MX_OK',
      verifyNote: `Tên miền doanh nghiệp có máy chủ MX hoạt động (Chặn ping trực tiếp hoặc timeout: ${
        err instanceof Error ? err.message.slice(0, 60) : 'SMTP timeout'
      })`,
    };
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

  const ctx = createVerifyContext();
  const logs: string[] = [];
  let liveCount = 0;
  let catchAllCount = 0;
  let deadCount = 0;
  let syntaxMxCount = 0;
  let deferredCount = 0;

  for (const row of targets) {
    if (isGlobalStopRequested()) break;
    const outcome = await verifyGmailLiveStatus(row.email, ctx);

    await prisma.businessGmail.update({
      where: { id: row.id },
      data: {
        emailType: outcome.emailType,
        emailDomain: outcome.emailDomain || row.emailDomain,
        isCatchAll: outcome.isCatchAll,
        verifyStatus: outcome.verifyStatus,
        verifyNote: outcome.verifyNote,
        verifiedAt: new Date(),
      },
    });

    if (outcome.verifyStatus === 'LIVE') liveCount += 1;
    else if (outcome.verifyStatus === 'CATCH_ALL') catchAllCount += 1;
    else if (outcome.verifyStatus === 'DEAD') deadCount += 1;
    else if (outcome.verifyStatus === 'SYNTAX_MX_OK') syntaxMxCount += 1;
    else if (outcome.verifyStatus === 'TEMP_DEFERRED') deferredCount += 1;
  }

  const remainingUnverified = await prisma.businessGmail.count({
    where: {
      ...(params.batchId ? { batchId: params.batchId } : {}),
      ...(params.emailType && params.emailType !== 'ALL' ? { emailType: params.emailType } : {}),
      verifyStatus: { in: ['UNVERIFIED', 'TEMP_DEFERRED'] },
    },
  });

  logs.push(
    formatTimeLog(
      `Xác thực ${targets.length} Email đa tên miền: ${liveCount} SỐNG (250 OK), ${catchAllCount} Catch-All, ${syntaxMxCount} MX sống, ${deadCount} CHẾT, ${deferredCount} hoãn. Còn lại: ${remainingUnverified}.`
    )
  );

  return {
    checkedCount: targets.length,
    liveCount,
    catchAllCount,
    deadCount,
    syntaxMxCount,
    deferredCount,
    remainingUnverified,
    logs,
  };
}
