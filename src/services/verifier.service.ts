import { prisma } from '@/lib/prisma';
import { fetchWithRetry, isMockMode, RateLimiter } from '@/lib/rate-limiter';

export type EmailVerifyResultStatus = 'VALID' | 'CATCH_ALL' | 'INVALID';

export interface Stage4VerifyInput {
  leadIds?: string[];
  zoneCodes?: string[];
  limit?: number;
}

export interface Stage4VerifyResult {
  runId: string;
  checkedCount: number;
  validCount: number;
  catchAllCount: number;
  invalidCount: number;
  logs: string[];
}

function mapMillionVerifierResult(resultCode?: string, resultStr?: string): EmailVerifyResultStatus {
  const normalized = (resultStr || resultCode || '').toLowerCase();
  if (normalized === 'ok' || normalized === 'valid' || resultCode === '1') {
    return 'VALID';
  }
  if (
    normalized === 'catch_all' ||
    normalized === 'catchall' ||
    normalized === 'unknown' ||
    resultCode === '2' ||
    resultCode === '6'
  ) {
    return 'CATCH_ALL';
  }
  return 'INVALID';
}

function mockVerifyGmail(email: string, index: number): EmailVerifyResultStatus {
  const lower = email.toLowerCase();
  if (lower.includes('invalid') || (index >= 4 && index % 9 === 8)) {
    return 'INVALID';
  }
  if (index >= 4 && index % 9 === 7) {
    return 'CATCH_ALL';
  }
  return 'VALID';
}

export async function runStage4Verify(input: Stage4VerifyInput): Promise<Stage4VerifyResult> {
  const where: {
    personalGmail: { not: null };
    emailVerifyStatus: string;
    id?: { in: string[] };
    zoneCode?: { in: string[] };
  } = {
    personalGmail: { not: null },
    emailVerifyStatus: 'UNVERIFIED',
  };

  if (input.leadIds && input.leadIds.length > 0) {
    where.id = { in: input.leadIds };
  }
  if (input.zoneCodes && input.zoneCodes.length > 0) {
    where.zoneCode = { in: input.zoneCodes };
  }

  const leadsToVerify = await prisma.lead.findMany({
    where,
    take: Math.min(Math.max(1, input.limit ?? 200), 500),
    orderBy: { createdAt: 'asc' },
  });

  const zoneCodes = Array.from(new Set(leadsToVerify.map((l) => l.zoneCode)));
  const run = await prisma.pipelineRun.create({
    data: {
      stage: 'STAGE4_VERIFY',
      zoneCodesJson: JSON.stringify(zoneCodes),
      status: 'RUNNING',
    },
  });

  let validCount = 0;
  let catchAllCount = 0;
  let invalidCount = 0;
  const logs: string[] = [];

  try {
    const apiKey = process.env.MILLIONVERIFIER_API_KEY;
    if (!isMockMode() && !apiKey) {
      throw new Error('MILLIONVERIFIER_API_KEY chưa được cấu hình khi chạy Live.');
    }

    const limiter = new RateLimiter({ concurrency: 3, minDelayMs: 250, maxDelayMs: 500 });

    for (let i = 0; i < leadsToVerify.length; i += 1) {
      const lead = leadsToVerify[i];
      if (!lead.personalGmail) continue;

      let status: EmailVerifyResultStatus = 'INVALID';
      if (isMockMode()) {
        status = mockVerifyGmail(lead.personalGmail, i);
      } else {
        const url = `https://api.millionverifier.com/api/v3/?api=${encodeURIComponent(
          apiKey!
        )}&email=${encodeURIComponent(lead.personalGmail)}`;
        const res = await fetchWithRetry(url, { method: 'GET' }, limiter);
        if (!res.ok) {
          logs.push(`[WARN] MillionVerifier HTTP ${res.status} cho ${lead.personalGmail}`);
          continue;
        }
        const data = (await res.json()) as {
          result?: string;
          resultcode?: number | string;
        };
        status = mapMillionVerifierResult(
          data.resultcode !== undefined ? String(data.resultcode) : undefined,
          data.result
        );
      }

      const readyForOutreach = status === 'VALID';
      await prisma.lead.update({
        where: { id: lead.id },
        data: {
          emailVerifyStatus: status,
          readyForOutreach,
        },
      });

      if (status === 'VALID') validCount += 1;
      else if (status === 'CATCH_ALL') catchAllCount += 1;
      else invalidCount += 1;
    }

    const summary = {
      checkedCount: leadsToVerify.length,
      validCount,
      catchAllCount,
      invalidCount,
      mode: isMockMode() ? 'MOCK' : 'LIVE',
    };

    await prisma.pipelineRun.update({
      where: { id: run.id },
      data: {
        status: 'COMPLETED',
        summaryJson: JSON.stringify(summary),
      },
    });

    logs.push(
      `Đã xác thực ${leadsToVerify.length} Gmail: ${validCount} Valid, ${catchAllCount} Catch-All, ${invalidCount} Invalid.`
    );

    return {
      runId: run.id,
      checkedCount: leadsToVerify.length,
      validCount,
      catchAllCount,
      invalidCount,
      logs,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Lỗi xác thực Tầng 4';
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
