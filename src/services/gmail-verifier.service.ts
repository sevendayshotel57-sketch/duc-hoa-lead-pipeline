import dns from 'node:dns';
import net from 'node:net';
import { prisma } from '@/lib/prisma';
import { formatTimeLog, isGlobalStopRequested } from '@/lib/async-queue';
import { validateGoogleAccountPolicy } from '@/lib/email-extractor';
import { APP_FEATURES } from '@/config/ui-config';

export type VerifyStatusCode =
  | 'LIVE'
  | 'DEAD'
  | 'SYNTAX_MX_OK'
  | 'TEMP_DEFERRED'
  | 'UNVERIFIED';

export interface VerifyGmailOutcome {
  email: string;
  canonicalGmail: string;
  verifyStatus: VerifyStatusCode;
  verifyNote: string;
}

export interface VerifyContext {
  mxHosts: string[];
  mxHost: string | null;
  mxChecked: boolean;
  smtpPort25Open: boolean | null;
  smtpProbeReason?: string;
}

export interface VerifierDeps {
  resolveMxFn?: (domain: string) => Promise<Array<{ exchange: string; priority: number }>>;
  probePort25Fn?: (mxHost: string) => Promise<{ open: boolean; reason?: string }>;
  smtpRcptCheckFn?: (mxHost: string, email: string) => Promise<{ code: number; response: string }>;
  sleepFn?: (ms: number) => Promise<void>;
}

/**
 * RFC-5321 stateful multi-line SMTP response reader.
 * Waits until the terminal line matching `^\d{3} ` (space after 3-digit code).
 */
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

  readResponse(timeoutMs = 8000): Promise<{ code: number; response: string }> {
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
    mxHosts: [],
    mxHost: null,
    mxChecked: false,
    smtpPort25Open: null,
  };
}

export async function resolveGoogleMxHosts(
  ctx: VerifyContext,
  deps?: VerifierDeps
): Promise<string[]> {
  if (ctx.mxChecked) return ctx.mxHosts;
  ctx.mxChecked = true;
  try {
    const resolver = deps?.resolveMxFn ?? ((d: string) => dns.promises.resolveMx(d));
    const records = await resolver('gmail.com');
    const sorted = [...records].sort((a, b) => a.priority - b.priority).map((r) => r.exchange);
    ctx.mxHosts = sorted.length > 0 ? sorted : ['gmail-smtp-in.l.google.com'];
    ctx.mxHost = ctx.mxHosts[0];
    return ctx.mxHosts;
  } catch {
    ctx.mxHosts = [];
    ctx.mxHost = null;
    return [];
  }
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
    socket.setTimeout(timeoutMs, () => done(false, 'Cổng 25 không phản hồi (ISP chặn hoặc timeout)'));
    socket.on('connect', () => done(true));
    socket.on('error', (err) => done(false, err.message));
  });
}

export async function smtpRcptToCheck(
  mxHost: string,
  email: string,
  timeoutMs = 8000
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
        socket.write('EHLO check.tv247pipeline.local\r\n');
        const ehlo = await reader.readResponse(timeoutMs);
        if (ehlo.code !== 250) {
          finish(undefined, ehlo);
          return;
        }
        socket.write('MAIL FROM:<verify@tv247pipeline.local>\r\n');
        const mailFrom = await reader.readResponse(timeoutMs);
        if (mailFrom.code !== 250) {
          finish(undefined, mailFrom);
          return;
        }
        socket.write(`RCPT TO:<${email}>\r\n`);
        const rcpt = await reader.readResponse(timeoutMs);
        finish(undefined, rcpt);
      } catch (err) {
        finish(err instanceof Error ? err : new Error('Lỗi SMTP'));
      }
    });
  });
}

function classifySmtpResponse(
  email: string,
  canonicalGmail: string,
  code: number,
  response: string
): VerifyGmailOutcome | null {
  if (code === 250 || code === 251) {
    return {
      email,
      canonicalGmail,
      verifyStatus: 'LIVE',
      verifyNote: 'Hộp thư SỐNG 100% (Google MX xác nhận 250 2.1.5 OK)',
    };
  }

  if (code === 452 || code === 552) {
    if (/4\.2\.2|5\.2\.2|over quota|mailbox full/i.test(response)) {
      return {
        email,
        canonicalGmail,
        verifyStatus: 'TEMP_DEFERRED',
        verifyNote: `Hộp thư đầy dung lượng (${code} Over Quota)`,
      };
    }
  }

  if (code >= 550 && code <= 554) {
    if (/5\.7\.1|blocked|spamhaus|policy|access denied|not allowed from your ip/i.test(response)) {
      return {
        email,
        canonicalGmail,
        verifyStatus: 'SYNTAX_MX_OK',
        verifyNote: `Chuẩn Google & MX sống (IP mạng bị Google hạn chế cổng 25: ${code})`,
      };
    }
    return {
      email,
      canonicalGmail,
      verifyStatus: 'DEAD',
      verifyNote: /5\.1\.1|5\.1\.2|5\.1\.3|does not exist|no such user|user unknown/i.test(
        response
      )
        ? `Hộp thư CHẾT / Không tồn tại (Google MX trả ${code} 5.1.1)`
        : `Hộp thư bị từ chối (${code})`,
    };
  }

  return null;
}

export async function verifyGmailLiveStatus(
  rawEmail: string,
  ctx: VerifyContext = createVerifyContext(),
  deps?: VerifierDeps
): Promise<VerifyGmailOutcome> {
  const policy = validateGoogleAccountPolicy(rawEmail);
  if (!policy.valid) {
    return {
      email: policy.displayEmail,
      canonicalGmail: policy.canonicalGmail,
      verifyStatus: 'DEAD',
      verifyNote: policy.reason || 'Không đạt chuẩn tài khoản Google',
    };
  }

  const email = policy.displayEmail;
  const canonicalGmail = policy.canonicalGmail;

  const mxHosts = await resolveGoogleMxHosts(ctx, deps);
  if (mxHosts.length === 0 || !ctx.mxHost) {
    return {
      email,
      canonicalGmail,
      verifyStatus: 'SYNTAX_MX_OK',
      verifyNote: 'Đạt chuẩn Google (DNS MX tạm không truy vấn được)',
    };
  }

  if (ctx.smtpPort25Open === null) {
    const probeFn = deps?.probePort25Fn ?? probeSmtpPort25;
    const probe = await probeFn(ctx.mxHost);
    ctx.smtpPort25Open = probe.open;
    ctx.smtpProbeReason = probe.reason;
  }

  if (!ctx.smtpPort25Open) {
    return {
      email,
      canonicalGmail,
      verifyStatus: 'SYNTAX_MX_OK',
      verifyNote: `Chuẩn Google & MX sống (Cổng 25 bị chặn: ${ctx.smtpProbeReason || 'ISP block'})`,
    };
  }

  const sleepFn = deps?.sleepFn ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const checkFn = deps?.smtpRcptCheckFn ?? smtpRcptToCheck;

  try {
    let rcpt = await checkFn(ctx.mxHost, email);
    const direct = classifySmtpResponse(email, canonicalGmail, rcpt.code, rcpt.response);
    if (direct) return direct;

    if (rcpt.code === 421 || (rcpt.code >= 450 && rcpt.code <= 452)) {
      await sleepFn(2000);
      const retryHost =
        ctx.mxHost === 'alt1.gmail-smtp-in.l.google.com'
          ? 'alt2.gmail-smtp-in.l.google.com'
          : 'alt1.gmail-smtp-in.l.google.com';
      rcpt = await checkFn(retryHost, email);
      const retryRes = classifySmtpResponse(email, canonicalGmail, rcpt.code, rcpt.response);
      if (retryRes) return retryRes;

      return {
        email,
        canonicalGmail,
        verifyStatus: 'TEMP_DEFERRED',
        verifyNote: `Google MX tạm hoãn (${rcpt.code}) sau khi thử lại alt1`,
      };
    }

    return {
      email,
      canonicalGmail,
      verifyStatus: 'SYNTAX_MX_OK',
      verifyNote: `Chuẩn Google & MX sống (Google MX trả mã ${rcpt.code})`,
    };
  } catch (err) {
    return {
      email,
      canonicalGmail,
      verifyStatus: 'SYNTAX_MX_OK',
      verifyNote: `Chuẩn Google & MX sống (Lỗi phiên SMTP: ${err instanceof Error ? err.message.slice(0, 80) : 'timeout'})`,
    };
  }
}

export async function verifyPendingGmailsBatch(params: {
  batchId?: string;
  reverifyAll?: boolean;
  limit?: number;
}): Promise<{
  checkedCount: number;
  liveCount: number;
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
      deadCount: 0,
      syntaxMxCount: 0,
      deferredCount: 0,
      remainingUnverified: 0,
      logs: [formatTimeLog('Tất cả Gmail trong kho đã được kiểm tra.')],
    };
  }

  const ctx = createVerifyContext();
  const logs: string[] = [];
  let liveCount = 0;
  let deadCount = 0;
  let syntaxMxCount = 0;
  let deferredCount = 0;

  for (const row of targets) {
    if (isGlobalStopRequested()) break;
    const outcome = await verifyGmailLiveStatus(row.email, ctx);

    await prisma.businessGmail.update({
      where: { id: row.id },
      data: {
        verifyStatus: outcome.verifyStatus,
        verifyNote: outcome.verifyNote,
        verifiedAt: new Date(),
      },
    });

    if (outcome.verifyStatus === 'LIVE') liveCount += 1;
    else if (outcome.verifyStatus === 'DEAD') deadCount += 1;
    else if (outcome.verifyStatus === 'SYNTAX_MX_OK') syntaxMxCount += 1;
    else if (outcome.verifyStatus === 'TEMP_DEFERRED') deferredCount += 1;
  }

  const remainingUnverified = await prisma.businessGmail.count({
    where: {
      ...(params.batchId ? { batchId: params.batchId } : {}),
      verifyStatus: { in: ['UNVERIFIED', 'TEMP_DEFERRED'] },
    },
  });

  logs.push(
    formatTimeLog(
      `Xác thực ${targets.length} Gmail: ${liveCount} SỐNG (250 OK), ${deadCount} CHẾT (550), ${syntaxMxCount} Chuẩn MX, ${deferredCount} hoãn 4xx. Còn lại: ${remainingUnverified}.`
    )
  );

  return {
    checkedCount: targets.length,
    liveCount,
    deadCount,
    syntaxMxCount,
    deferredCount,
    remainingUnverified,
    logs,
  };
}
