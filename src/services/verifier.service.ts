import dns from 'node:dns';
import net from 'node:net';
import { prisma } from '@/lib/prisma';
import { formatTimeLog, sleep } from '@/lib/rate-limiter';
import { validateGoogleAccountPolicy } from '@/lib/gmail-policy';
import { syncBackfillGmailsFromDb } from '@/services/gmail-store.service';

export type GmailVerifyStatus =
  | 'VALID'
  | 'INVALID'
  | 'RISKY_TEMP'
  | 'SYNTAX_MX_OK'
  | 'UNVERIFIED';

export type GmailVerifyMethod =
  | 'GOOGLE_SMTP_250'
  | 'GOOGLE_SMTP_550'
  | 'MILLIONVERIFIER'
  | 'GOOGLE_POLICY'
  | 'DNS_MX_FALLBACK'
  | 'NONE';

export interface VerifyGmailResult {
  email: string;
  canonicalGmail: string;
  verifyStatus: GmailVerifyStatus;
  verifyMethod: GmailVerifyMethod;
  verifyNote: string;
  isLive: boolean;
}

export interface VerifySessionContext {
  millionVerifierEmpty: boolean;
  mxHosts: string[];
  mxHost: string | null;
  mxChecked: boolean;
  smtpPort25Open: boolean | null;
  smtpProbeReason?: string;
  millionVerifierApiKey?: string;
}

export interface VerifierDeps {
  fetchFn?: typeof fetch;
  resolveMxFn?: (domain: string) => Promise<Array<{ exchange: string; priority: number }>>;
  probePort25Fn?: (mxHost: string) => Promise<{ open: boolean; reason?: string }>;
  smtpRcptCheckFn?: (mxHost: string, email: string) => Promise<{ code: number; response: string }>;
  sleepFn?: (ms: number) => Promise<void>;
}

export interface Stage4VerifyInput {
  contactIds?: string[];
  zoneCodes?: string[];
  reverifyAll?: boolean;
  limit?: number;
}

export interface Stage4VerifyResult {
  runId: string;
  checkedCount: number;
  validCount: number;
  syntaxMxCount: number;
  riskyCount: number;
  invalidCount: number;
  remainingUnverified: number;
  smtpPort25Open: boolean | null;
  millionVerifierEmpty: boolean;
  logs: string[];
}

let sessionMillionVerifierEmpty = false;

export function createVerifySessionContext(apiKey?: string): VerifySessionContext {
  const key = apiKey !== undefined ? apiKey : process.env.MILLIONVERIFIER_API_KEY?.trim() || '';
  return {
    millionVerifierEmpty: sessionMillionVerifierEmpty || !key,
    mxHosts: [],
    mxHost: null,
    mxChecked: false,
    smtpPort25Open: null,
    millionVerifierApiKey: key || undefined,
  };
}

/**
 * RFC-5321 compliant multi-line SMTP response reader:
 * Buffers TCP chunks and treats `XXX-...` as continuation lines until a final
 * terminator line matching `^(\d{3})(?: |$)` arrives.
 */
export class SmtpLineReader {
  private buffer = '';
  private lines: string[] = [];
  private waiters: Array<{
    resolve: (res: { code: number; response: string }) => void;
    reject: (err: Error) => void;
    timer: NodeJS.Timeout;
  }> = [];
  private pendingLines: string[] = [];
  private closedError: Error | null = null;

  pushChunk(chunk: string): void {
    this.buffer += chunk;
    let idx: number;
    while ((idx = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, idx).replace(/\r$/, '');
      this.buffer = this.buffer.slice(idx + 1);
      if (line.length > 0) {
        this.lines.push(line);
      }
    }
    this.tryFlush();
  }

  fail(err: Error): void {
    this.closedError = err;
    while (this.waiters.length > 0) {
      const w = this.waiters.shift()!;
      clearTimeout(w.timer);
      w.reject(err);
    }
  }

  readResponse(timeoutMs: number): Promise<{ code: number; response: string }> {
    const immediate = this.consumeCompleteResponse();
    if (immediate) return Promise.resolve(immediate);
    if (this.closedError) return Promise.reject(this.closedError);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.timer === timer);
        if (idx !== -1) this.waiters.splice(idx, 1);
        reject(new Error(`SMTP timeout after ${timeoutMs}ms`));
      }, timeoutMs);
      this.waiters.push({ resolve, reject, timer });
    });
  }

  private tryFlush(): void {
    while (this.waiters.length > 0) {
      const parsed = this.consumeCompleteResponse();
      if (!parsed) break;
      const waiter = this.waiters.shift()!;
      clearTimeout(waiter.timer);
      waiter.resolve(parsed);
    }
  }

  private consumeCompleteResponse(): { code: number; response: string } | null {
    while (this.lines.length > 0) {
      const line = this.lines.shift()!;
      this.pendingLines.push(line);
      const finalMatch = line.match(/^(\d{3})(?:\s+(.*))?$/);
      if (finalMatch && line.charAt(3) !== '-') {
        const code = Number(finalMatch[1]);
        const response = this.pendingLines.join(' | ');
        this.pendingLines = [];
        return { code, response };
      }
    }
    return null;
  }
}

export async function probeSmtpPort25(
  mxHost: string,
  timeoutMs = 3500
): Promise<{ open: boolean; reason?: string }> {
  return new Promise((resolve) => {
    let settled = false;
    const socket = new net.Socket();
    const reader = new SmtpLineReader();

    const finish = (open: boolean, reason?: string) => {
      if (settled) return;
      settled = true;
      try {
        socket.write('QUIT\r\n');
      } catch {
        // Ignore write error on closing socket
      }
      socket.destroy();
      resolve({ open, reason });
    };

    const timer = setTimeout(() => {
      finish(false, 'TCP port 25 timeout');
    }, timeoutMs);

    socket.on('error', (err) => {
      clearTimeout(timer);
      finish(false, err.message);
    });

    socket.on('data', (chunk) => {
      reader.pushChunk(chunk.toString('utf8'));
    });

    socket.connect(25, mxHost, async () => {
      try {
        const banner = await reader.readResponse(timeoutMs);
        clearTimeout(timer);
        if (banner.code >= 200 && banner.code < 400) {
          finish(true);
        } else {
          finish(false, `Unexpected SMTP banner ${banner.code}`);
        }
      } catch (err) {
        clearTimeout(timer);
        finish(false, err instanceof Error ? err.message : 'SMTP banner failed');
      }
    });
  });
}

export async function smtpRcptToCheck(
  mxHost: string,
  email: string,
  timeoutMs = 5000
): Promise<{ code: number; response: string }> {
  return new Promise((resolve, reject) => {
    const socket = new net.Socket();
    const reader = new SmtpLineReader();
    let done = false;

    const cleanup = () => {
      try {
        socket.write('QUIT\r\n');
      } catch {
        // Ignore write failure on close
      }
      socket.destroy();
    };

    const fail = (err: Error) => {
      if (done) return;
      done = true;
      reader.fail(err);
      cleanup();
      reject(err);
    };

    socket.on('error', (err) => fail(err));
    socket.on('close', () => {
      if (!done) {
        fail(new Error('SMTP socket closed unexpectedly'));
      }
    });
    socket.on('data', (chunk) => {
      reader.pushChunk(chunk.toString('utf8'));
    });

    socket.connect(25, mxHost, async () => {
      try {
        const banner = await reader.readResponse(timeoutMs);
        if (banner.code >= 400) {
          done = true;
          cleanup();
          resolve(banner);
          return;
        }

        socket.write('EHLO check.hotel7days.com\r\n');
        const ehlo = await reader.readResponse(timeoutMs);
        if (ehlo.code >= 400) {
          done = true;
          cleanup();
          resolve(ehlo);
          return;
        }

        socket.write('MAIL FROM:<bounce-check@hotel7days.com>\r\n');
        const mailFrom = await reader.readResponse(timeoutMs);
        if (mailFrom.code >= 400) {
          done = true;
          cleanup();
          resolve(mailFrom);
          return;
        }

        socket.write(`RCPT TO:<${email}>\r\n`);
        const rcpt = await reader.readResponse(timeoutMs);
        done = true;
        cleanup();
        resolve(rcpt);
      } catch (err) {
        fail(err instanceof Error ? err : new Error('SMTP session error'));
      }
    });
  });
}

async function resolveGoogleMxHosts(
  ctx: VerifySessionContext,
  deps?: VerifierDeps
): Promise<string[]> {
  if (ctx.mxChecked) return ctx.mxHosts;
  ctx.mxChecked = true;
  try {
    const resolveFn = deps?.resolveMxFn ?? dns.promises.resolveMx;
    const records = await resolveFn('gmail.com');
    if (!records || records.length === 0) {
      ctx.mxHosts = [];
      ctx.mxHost = null;
      return [];
    }
    const sorted = [...records]
      .sort((a, b) => a.priority - b.priority)
      .map((r) => r.exchange.replace(/\.$/, ''));
    if (!sorted.includes('alt1.gmail-smtp-in.l.google.com')) {
      sorted.push('alt1.gmail-smtp-in.l.google.com');
    }
    ctx.mxHosts = sorted;
    ctx.mxHost = sorted[0] ?? null;
    return ctx.mxHosts;
  } catch {
    ctx.mxHosts = [];
    ctx.mxHost = null;
    return [];
  }
}

export async function verifyGmailLiveStatus(
  rawEmail: string,
  ctx: VerifySessionContext = createVerifySessionContext(),
  deps?: VerifierDeps
): Promise<VerifyGmailResult> {
  // Layer 1: Strict Google Account Policy
  const policy = validateGoogleAccountPolicy(rawEmail);
  if (!policy.valid) {
    return {
      email: policy.displayEmail,
      canonicalGmail: policy.canonicalGmail,
      verifyStatus: 'INVALID',
      verifyMethod: 'GOOGLE_POLICY',
      verifyNote: policy.verifyNote || 'Không đạt chuẩn tài khoản Google',
      isLive: false,
    };
  }

  const email = policy.displayEmail;
  const canonicalGmail = policy.canonicalGmail;

  // Layer 2: DNS MX Resolution
  const mxHosts = await resolveGoogleMxHosts(ctx, deps);
  if (mxHosts.length === 0 || !ctx.mxHost) {
    return {
      email,
      canonicalGmail,
      verifyStatus: 'UNVERIFIED',
      verifyMethod: 'NONE',
      verifyNote: 'Không thể phân giải DNS MX cho gmail.com (kiểm tra kết nối mạng)',
      isLive: false,
    };
  }

  // Layer 3: MillionVerifier API (if configured and has credits)
  const apiKey = ctx.millionVerifierApiKey;
  if (apiKey && !ctx.millionVerifierEmpty) {
    const fetchFn = deps?.fetchFn ?? fetch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const url = `https://api.millionverifier.com/api/v3/?api=${encodeURIComponent(
        apiKey
      )}&email=${encodeURIComponent(email)}`;
      const res = await fetchFn(url, { method: 'GET', signal: controller.signal });
      if (res.ok) {
        const data = (await res.json()) as {
          result?: string;
          resultcode?: number | string;
          credits?: number;
          error?: string;
        };
        const codeNum = Number(data.resultcode);
        const errText = String(data.error || '');

        if (codeNum === 4 || data.credits === 0 || /insufficient\s+credits/i.test(errText)) {
          ctx.millionVerifierEmpty = true;
          sessionMillionVerifierEmpty = true;
        } else if (data.result === 'ok' || codeNum === 1) {
          return {
            email,
            canonicalGmail,
            verifyStatus: 'VALID',
            verifyMethod: 'MILLIONVERIFIER',
            verifyNote: 'Xác nhận hộp thư SỐNG qua MillionVerifier API',
            isLive: true,
          };
        } else if (data.result === 'invalid' || data.result === 'disposable' || codeNum === 6) {
          return {
            email,
            canonicalGmail,
            verifyStatus: 'INVALID',
            verifyMethod: 'MILLIONVERIFIER',
            verifyNote: `Hộp thư không hợp lệ theo MillionVerifier (${data.result || codeNum})`,
            isLive: false,
          };
        }
      }
    } catch {
      // Seamless fallback to Layer 4
    } finally {
      clearTimeout(timer);
    }
  }

  // Layer 4: Direct Google MX ESMTP Port 25 Handshake (primary + alt1 fallback)
  if (ctx.smtpPort25Open === null) {
    const probeFn = deps?.probePort25Fn ?? probeSmtpPort25;
    let opened = false;
    let lastReason: string | undefined;
    for (const candidateHost of mxHosts.slice(0, 2)) {
      const probe = await probeFn(candidateHost);
      if (probe.open) {
        ctx.mxHost = candidateHost;
        opened = true;
        break;
      }
      lastReason = probe.reason;
    }
    ctx.smtpPort25Open = opened;
    ctx.smtpProbeReason = lastReason;
  }

  if (!ctx.smtpPort25Open || !ctx.mxHost) {
    return {
      email,
      canonicalGmail,
      verifyStatus: 'SYNTAX_MX_OK',
      verifyMethod: 'DNS_MX_FALLBACK',
      verifyNote:
        'Mạng Wi-Fi hiện tại đang chặn cổng SMTP 25 - kết nối Hotspot 4G trên máy tính rồi bấm Kiểm tra lại để xác thực Google SMTP 250 OK miễn phí',
      isLive: false,
    };
  }

  try {
    const checkFn = deps?.smtpRcptCheckFn ?? smtpRcptToCheck;
    const rcpt = await checkFn(ctx.mxHost, email);

    if (rcpt.code === 250 || rcpt.code === 251) {
      return {
        email,
        canonicalGmail,
        verifyStatus: 'VALID',
        verifyMethod: 'GOOGLE_SMTP_250',
        verifyNote: 'Hộp thư SỐNG 100% (Google MX xác nhận 250 OK)',
        isLive: true,
      };
    }

    if (rcpt.code >= 550 && rcpt.code <= 554) {
      return {
        email,
        canonicalGmail,
        verifyStatus: 'INVALID',
        verifyMethod: 'GOOGLE_SMTP_550',
        verifyNote: `Hộp thư CHẾT / Không tồn tại (Google MX trả mã ${rcpt.code})`,
        isLive: false,
      };
    }

    if (rcpt.code === 421 || (rcpt.code >= 450 && rcpt.code <= 452)) {
      return {
        email,
        canonicalGmail,
        verifyStatus: 'RISKY_TEMP',
        verifyMethod: 'DNS_MX_FALLBACK',
        verifyNote: `Google MX tạm giới hạn tốc độ (${rcpt.code}), thử lại sau`,
        isLive: false,
      };
    }

    return {
      email,
      canonicalGmail,
      verifyStatus: 'SYNTAX_MX_OK',
      verifyMethod: 'DNS_MX_FALLBACK',
      verifyNote: `Chuẩn Google & MX sống (Google MX trả mã ${rcpt.code})`,
      isLive: false,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'SMTP error';
    return {
      email,
      canonicalGmail,
      verifyStatus: 'SYNTAX_MX_OK',
      verifyMethod: 'DNS_MX_FALLBACK',
      verifyNote: `Chuẩn Google & MX sống (Phiên SMTP gián đoạn: ${errMsg.slice(0, 80)})`,
      isLive: false,
    };
  }
}

async function syncVerifyResultToLeads(
  canonicalGmail: string,
  result: VerifyGmailResult
): Promise<void> {
  const leads = await prisma.lead.findMany({
    where: { personalGmail: { not: null } },
    select: { id: true, personalGmail: true },
  });

  const matchingLeadIds: string[] = [];
  for (const lead of leads) {
    if (!lead.personalGmail) continue;
    const pol = validateGoogleAccountPolicy(lead.personalGmail);
    const leadCanon = pol.valid ? pol.canonicalGmail : pol.displayEmail;
    if (leadCanon === canonicalGmail) {
      matchingLeadIds.push(lead.id);
    }
  }

  if (matchingLeadIds.length > 0) {
    await prisma.lead.updateMany({
      where: { id: { in: matchingLeadIds } },
      data: {
        emailVerifyStatus: result.verifyStatus,
        readyForOutreach: result.isLive,
      },
    });
  }
}

export async function verifyAndSaveGmailContact(
  contactId: string,
  ctx: VerifySessionContext = createVerifySessionContext()
): Promise<VerifyGmailResult | null> {
  const contact = await prisma.gmailContact.findUnique({ where: { id: contactId } });
  if (!contact) return null;

  const result = await verifyGmailLiveStatus(contact.email, ctx);
  await prisma.gmailContact.update({
    where: { id: contact.id },
    data: {
      verifyStatus: result.verifyStatus,
      verifyMethod: result.verifyMethod,
      verifyNote: result.verifyNote,
      isLive: result.isLive,
      verifiedAt: new Date(),
    },
  });

  await syncVerifyResultToLeads(contact.canonicalGmail, result);
  return result;
}

export async function runStage4Verify(
  input: Stage4VerifyInput = {}
): Promise<Stage4VerifyResult> {
  await syncBackfillGmailsFromDb();

  const where: {
    id?: { in: string[] };
    zoneCode?: { in: string[] };
    verifyStatus?: string;
  } = {};

  if (input.contactIds && input.contactIds.length > 0) {
    where.id = { in: input.contactIds };
  }
  if (input.zoneCodes && input.zoneCodes.length > 0) {
    where.zoneCode = { in: input.zoneCodes };
  }
  if (!input.reverifyAll && !(input.contactIds && input.contactIds.length > 0)) {
    where.verifyStatus = 'UNVERIFIED';
  }

  const batchSize = Math.min(Math.max(1, input.limit ?? 25), 250);
  const contacts = await prisma.gmailContact.findMany({
    where,
    take: batchSize,
    orderBy: { createdAt: 'asc' },
  });

  const zoneCodes = Array.from(new Set(contacts.map((c) => c.zoneCode)));
  const run = await prisma.pipelineRun.create({
    data: {
      stage: 'STAGE4_VERIFY',
      zoneCodesJson: JSON.stringify(zoneCodes),
      status: 'RUNNING',
    },
  });

  const logs: string[] = [];
  let validCount = 0;
  let syntaxMxCount = 0;
  let riskyCount = 0;
  let invalidCount = 0;

  const ctx = createVerifySessionContext();

  try {
    let previousWasSmtpCheck = false;
    for (let i = 0; i < contacts.length; i += 1) {
      const contact = contacts[i];

      if (previousWasSmtpCheck && ctx.smtpPort25Open === true) {
        await sleep(950);
      }

      const prevProbe = ctx.smtpPort25Open;
      const result = await verifyGmailLiveStatus(contact.email, ctx);

      if (prevProbe === null && ctx.smtpPort25Open !== null) {
        logs.push(
          formatTimeLog(
            ctx.smtpPort25Open
              ? `Cổng TCP 25 tới ${ctx.mxHost} THÔNG SUỐT -> xác thực Google MX ESMTP 250 OK.`
              : `Cổng TCP 25 tới Google MX bị chặn (${ctx.smtpProbeReason || 'timeout'}) -> chuyển sang Google Policy + DNS MX.`
          )
        );
      }

      previousWasSmtpCheck =
        result.verifyMethod === 'GOOGLE_SMTP_250' ||
        result.verifyMethod === 'GOOGLE_SMTP_550';

      await prisma.gmailContact.update({
        where: { id: contact.id },
        data: {
          verifyStatus: result.verifyStatus,
          verifyMethod: result.verifyMethod,
          verifyNote: result.verifyNote,
          isLive: result.isLive,
          verifiedAt: new Date(),
        },
      });

      await syncVerifyResultToLeads(contact.canonicalGmail, result);

      if (result.verifyStatus === 'VALID') validCount += 1;
      else if (result.verifyStatus === 'SYNTAX_MX_OK') syntaxMxCount += 1;
      else if (result.verifyStatus === 'RISKY_TEMP') riskyCount += 1;
      else if (result.verifyStatus === 'INVALID') invalidCount += 1;
    }

    const remainingUnverified = await prisma.gmailContact.count({
      where: {
        verifyStatus: 'UNVERIFIED',
        ...(input.zoneCodes && input.zoneCodes.length > 0
          ? { zoneCode: { in: input.zoneCodes } }
          : {}),
      },
    });

    const summary = {
      checkedCount: contacts.length,
      validCount,
      syntaxMxCount,
      riskyCount,
      invalidCount,
      remainingUnverified,
      smtpPort25Open: ctx.smtpPort25Open,
      millionVerifierEmpty: ctx.millionVerifierEmpty,
    };

    await prisma.pipelineRun.update({
      where: { id: run.id },
      data: {
        status: 'COMPLETED',
        summaryJson: JSON.stringify(summary),
      },
    });

    logs.push(
      formatTimeLog(
        `Đã xác thực lô ${contacts.length} Gmail: ${validCount} SỐNG 100%, ${syntaxMxCount} Chuẩn Google + MX, ${riskyCount} Tạm hoãn, ${invalidCount} Chết/Loại (còn ${remainingUnverified} chưa kiểm tra).`
      )
    );

    return {
      runId: run.id,
      ...summary,
      logs,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Lỗi xác thực Gmail';
    await prisma.pipelineRun.update({
      where: { id: run.id },
      data: {
        status: 'FAILED',
        summaryJson: JSON.stringify({ error: msg }),
      },
    });
    throw err;
  }
}
