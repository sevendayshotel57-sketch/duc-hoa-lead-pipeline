import crypto from 'node:crypto';
import { prisma } from '@/lib/prisma';
import { fetchWithRetry, RateLimiter } from '@/lib/rate-limiter';
import {
  classifyLeadTitle,
  isGmailAddress,
  normalizeLinkedinUrl,
} from '@/lib/normalizer';
import { detectRoleOrDepartment } from '@/lib/gmail-policy';
import { upsertGmailContact } from '@/services/gmail-store.service';
import {
  assertLinkedinChannelEnabled,
  isLinkedinChannelEnabled,
} from '@/services/settings.service';
import { ALL_ZONES, getZoneByCode } from '@/config/duc-hoa-zones';
import { FEATURE_FLAGS, UI_CONFIG } from '@/config/ui-config';

export interface CreditsInfo {
  credits: number;
  minThreshold: number;
  sufficient: boolean;
  lowCreditWarning: boolean;
  error?: string;
}

export interface SearchCandidateResult {
  linkedinUrl: string;
  fullName: string;
  jobTitle: string;
  headline: string;
  signalhireUid?: string;
}

export interface DryRunZoneBreakdown {
  zoneCode: string;
  zoneName: string;
  p1Count: number;
  p2Count: number;
  totalPending: number;
}

export interface DryRunSummaryResponse {
  credits: CreditsInfo;
  totalPending: number;
  totalP1: number;
  totalP2: number;
  byZone: DryRunZoneBreakdown[];
  leads: Array<{
    id: string;
    fullName: string;
    jobTitle: string | null;
    companyNameRef: string;
    zoneCode: string;
    segment: string;
    source: string;
    linkedinUrl: string;
    createdAt: string;
  }>;
}

export interface SubmitStage3Input {
  confirmed: boolean;
  leadIds?: string[];
  zoneCodes?: string[];
  segments?: string[];
  maxBatchSize?: number;
}

export interface SubmitStage3Result {
  runId: string;
  jobs: Array<{
    id: string;
    requestId: string;
    batchSize: number;
    status: string;
  }>;
  totalSubmitted: number;
  creditsBefore: number;
  logs: string[];
}

export interface SignalHireWebhookItem {
  item?: string;
  status?: string;
  candidate?: {
    uid?: string;
    fullName?: string;
    contacts?: Array<{
      type?: string;
      value?: string;
      subType?: string;
    }>;
  };
}

export function getMinCreditsThreshold(): number {
  const parsed = Number(process.env.MIN_CREDITS_THRESHOLD ?? FEATURE_FLAGS.defaultMinCreditsThreshold);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : 1;
}

export async function getSignalHireCredits(): Promise<CreditsInfo> {
  const minThreshold = getMinCreditsThreshold();
  const linkedinEnabled = await isLinkedinChannelEnabled();
  if (!linkedinEnabled) {
    return {
      credits: 0,
      minThreshold,
      sufficient: false,
      lowCreditWarning: false,
      error: 'Kênh LinkedIn đang TẮT (bảo vệ tài khoản).',
    };
  }

  const apiKey = process.env.SIGNALHIRE_API_KEY?.trim();

  if (!apiKey) {
    return {
      credits: 0,
      minThreshold,
      sufficient: false,
      lowCreditWarning: true,
      error: 'SIGNALHIRE_API_KEY chưa được cấu hình.',
    };
  }

  try {
    const res = await fetchWithRetry('https://www.signalhire.com/api/v1/credits', {
      method: 'GET',
      headers: {
        apikey: apiKey,
        Accept: 'application/json',
      },
    });
    if (!res.ok) {
      return {
        credits: 0,
        minThreshold,
        sufficient: false,
        lowCreditWarning: true,
        error: `SignalHire credits API trả mã ${res.status}`,
      };
    }
    const data = (await res.json()) as { credits?: number };
    const credits = typeof data.credits === 'number' ? data.credits : 0;
    return {
      credits,
      minThreshold,
      sufficient: credits >= 1,
      lowCreditWarning: credits <= 10,
    };
  } catch (err) {
    return {
      credits: 0,
      minThreshold,
      sufficient: false,
      lowCreditWarning: true,
      error: err instanceof Error ? err.message : 'Lỗi kiểm tra credit SignalHire',
    };
  }
}

/**
 * Optional SignalHire Search API candidate discovery by company (costs 0 contact credit to search,
 * only enabled when explicitly requested).
 */
export async function searchCandidatesByCompany(
  companyName: string,
  _zoneCode: string
): Promise<SearchCandidateResult[]> {
  await assertLinkedinChannelEnabled();
  const apiKey = process.env.SIGNALHIRE_API_KEY?.trim();
  if (!apiKey) return [];

  const limiter = new RateLimiter({ concurrency: 2, minDelayMs: 350, maxDelayMs: 700 });
  const res = await fetchWithRetry(
    'https://www.signalhire.com/api/v1/candidate/searchByQuery',
    {
      method: 'POST',
      headers: {
        apikey: apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        currentCompany: companyName,
        location: 'Vietnam',
        size: 10,
      }),
    },
    limiter
  );

  if (!res.ok) return [];
  const data = (await res.json()) as {
    profiles?: Array<{
      uid?: string;
      fullName?: string;
      headLine?: string;
      linkedinUrl?: string;
      experience?: Array<{ title?: string; company?: string }>;
    }>;
  };

  const results: SearchCandidateResult[] = [];
  for (const profile of data.profiles ?? []) {
    if (!profile.linkedinUrl) continue;
    const normalized = normalizeLinkedinUrl(profile.linkedinUrl);
    if (!normalized) continue;
    const jobTitle = profile.experience?.[0]?.title || profile.headLine || '';
    const classified = classifyLeadTitle(profile.fullName || '', jobTitle, profile.headLine || '');
    if (classified.excluded || !classified.segment) continue;
    results.push({
      linkedinUrl: normalized,
      fullName: profile.fullName || 'Unknown',
      jobTitle,
      headline: profile.headLine || jobTitle,
      signalhireUid: profile.uid,
    });
  }
  return results;
}

export async function getDryRunSummary(params: {
  zoneCodes?: string[];
  segments?: string[];
}): Promise<DryRunSummaryResponse> {
  await assertLinkedinChannelEnabled();
  const where: {
    enrichStatus: string;
    zoneCode?: { in: string[] };
    segment?: { in: string[] };
  } = {
    enrichStatus: 'PENDING',
  };

  if (params.zoneCodes && params.zoneCodes.length > 0) {
    where.zoneCode = { in: params.zoneCodes };
  }
  if (params.segments && params.segments.length > 0) {
    where.segment = { in: params.segments };
  }

  const [credits, pendingLeads] = await Promise.all([
    getSignalHireCredits(),
    prisma.lead.findMany({
      where,
      orderBy: [{ segment: 'asc' }, { createdAt: 'desc' }],
      select: {
        id: true,
        fullName: true,
        jobTitle: true,
        companyNameRef: true,
        zoneCode: true,
        segment: true,
        source: true,
        linkedinUrl: true,
        createdAt: true,
      },
    }),
  ]);

  const zoneAccumulator = new Map<string, DryRunZoneBreakdown>();
  for (const zone of ALL_ZONES) {
    zoneAccumulator.set(zone.code, {
      zoneCode: zone.code,
      zoneName: zone.name,
      p1Count: 0,
      p2Count: 0,
      totalPending: 0,
    });
  }

  let totalP1 = 0;
  let totalP2 = 0;

  for (const lead of pendingLeads) {
    const existing = zoneAccumulator.get(lead.zoneCode) ?? {
      zoneCode: lead.zoneCode,
      zoneName: getZoneByCode(lead.zoneCode)?.name || lead.zoneCode,
      p1Count: 0,
      p2Count: 0,
      totalPending: 0,
    };
    if (lead.segment === 'P1_MANAGER') {
      existing.p1Count += 1;
      totalP1 += 1;
    } else {
      existing.p2Count += 1;
      totalP2 += 1;
    }
    existing.totalPending += 1;
    zoneAccumulator.set(lead.zoneCode, existing);
  }

  const byZone = Array.from(zoneAccumulator.values()).filter((row) => row.totalPending > 0);

  return {
    credits,
    totalPending: pendingLeads.length,
    totalP1,
    totalP2,
    byZone,
    leads: pendingLeads.map((l) => ({
      ...l,
      createdAt: l.createdAt.toISOString(),
    })),
  };
}

export async function submitStage3EnrichBatch(
  input: SubmitStage3Input
): Promise<SubmitStage3Result> {
  await assertLinkedinChannelEnabled();
  if (!input.confirmed) {
    throw new Error(UI_CONFIG.errors.mustConfirmDryRun);
  }

  const creditsInfo = await getSignalHireCredits();
  if (creditsInfo.credits < 1) {
    throw new Error(`${UI_CONFIG.errors.insufficientCredits} (0 credit)`);
  }

  const batchCap = Math.min(
    Math.max(1, input.maxBatchSize ?? FEATURE_FLAGS.maxBatchSizeStage3),
    FEATURE_FLAGS.maxBatchSizeStage3
  );

  const where: {
    enrichStatus: string;
    id?: { in: string[] };
    zoneCode?: { in: string[] };
    segment?: { in: string[] };
  } = {
    enrichStatus: 'PENDING',
  };

  if (input.leadIds && input.leadIds.length > 0) {
    where.id = { in: input.leadIds };
  }
  if (input.zoneCodes && input.zoneCodes.length > 0) {
    where.zoneCode = { in: input.zoneCodes };
  }
  if (input.segments && input.segments.length > 0) {
    where.segment = { in: input.segments };
  }

  const candidateLeads = await prisma.lead.findMany({
    where,
    orderBy: [{ segment: 'asc' }, { createdAt: 'asc' }],
    take: batchCap,
  });

  if (candidateLeads.length === 0) {
    throw new Error(UI_CONFIG.errors.noLeadsSelected);
  }

  if (candidateLeads.length > creditsInfo.credits) {
    throw new Error(
      `${UI_CONFIG.errors.insufficientCredits} (Chọn ${candidateLeads.length} > còn ${creditsInfo.credits} credit)`
    );
  }

  const apiKey = process.env.SIGNALHIRE_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('SIGNALHIRE_API_KEY chưa được cấu hình.');
  }

  const targetZoneCodes = Array.from(new Set(candidateLeads.map((l) => l.zoneCode)));
  const run = await prisma.pipelineRun.create({
    data: {
      stage: 'STAGE3_ENRICH',
      zoneCodesJson: JSON.stringify(targetZoneCodes),
      status: 'RUNNING',
      summaryJson: JSON.stringify({ requestedCount: candidateLeads.length }),
    },
  });

  const logs: string[] = [];
  const jobsCreated: SubmitStage3Result['jobs'] = [];

  const lockedIds = await prisma.$transaction(async (tx) => {
    const freshPending = await tx.lead.findMany({
      where: {
        id: { in: candidateLeads.map((l) => l.id) },
        enrichStatus: 'PENDING',
      },
      select: { id: true },
    });
    const ids = freshPending.map((l) => l.id);
    if (ids.length === 0) return [];
    await tx.lead.updateMany({
      where: {
        id: { in: ids },
        enrichStatus: 'PENDING',
      },
      data: {
        enrichStatus: 'IN_PROGRESS',
      },
    });
    return ids;
  });

  if (lockedIds.length === 0) {
    await prisma.pipelineRun.update({
      where: { id: run.id },
      data: { status: 'FAILED', summaryJson: JSON.stringify({ error: 'NO_PENDING_LEADS_LOCKED' }) },
    });
    throw new Error(UI_CONFIG.errors.noLeadsSelected);
  }

  const lockedLeads = candidateLeads.filter((l) => lockedIds.includes(l.id));
  const items = lockedLeads.map((l) => l.linkedinUrl);

  const baseUrl = (process.env.APP_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
  const secret = process.env.SIGNALHIRE_WEBHOOK_SECRET || 'change-me-strong-secret';
  const callbackUrl = `${baseUrl}/api/webhooks/signalhire?token=${encodeURIComponent(secret)}`;

  try {
    const res = await fetchWithRetry('https://www.signalhire.com/api/v1/candidate/search', {
      method: 'POST',
      headers: {
        apikey: apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        items,
        callbackUrl,
      }),
    });

    if (res.status !== 201 && !res.ok) {
      const errorText = await res.text();
      await prisma.lead.updateMany({
        where: { id: { in: lockedIds } },
        data: { enrichStatus: 'PENDING' },
      });
      const failedRequestId = `failed_${crypto.randomUUID()}`;
      await prisma.enrichmentJob.create({
        data: {
          requestId: failedRequestId,
          runId: run.id,
          batchSize: lockedLeads.length,
          leadIdsJson: JSON.stringify(lockedIds),
          status: 'FAILED',
          creditsBefore: creditsInfo.credits,
          errorMessage: `HTTP ${res.status}: ${errorText.slice(0, 300)}`,
        },
      });
      await prisma.pipelineRun.update({
        where: { id: run.id },
        data: {
          status: 'FAILED',
          summaryJson: JSON.stringify({
            error: `HTTP ${res.status}`,
            revertedToPending: lockedIds.length,
          }),
        },
      });
      throw new Error(`SignalHire API lỗi HTTP ${res.status}: ${errorText.slice(0, 200)}`);
    }

    const body = (await res.json()) as { requestId?: string };
    const requestId =
      body.requestId || res.headers.get('request-id') || `sh_req_${crypto.randomUUID()}`;

    const job = await prisma.enrichmentJob.create({
      data: {
        requestId,
        runId: run.id,
        batchSize: lockedLeads.length,
        leadIdsJson: JSON.stringify(lockedIds),
        status: 'SUBMITTED',
        creditsBefore: creditsInfo.credits,
      },
    });
    jobsCreated.push({
      id: job.id,
      requestId: job.requestId,
      batchSize: job.batchSize,
      status: job.status,
    });
    logs.push(
      `Đã gửi lô ${lockedLeads.length} hồ sơ VIP sang SignalHire (requestId: ${requestId}).`
    );

    await prisma.pipelineRun.update({
      where: { id: run.id },
      data: {
        summaryJson: JSON.stringify({
          submittedCount: lockedLeads.length,
          requestIds: [requestId],
        }),
      },
    });

    return {
      runId: run.id,
      jobs: jobsCreated,
      totalSubmitted: lockedLeads.length,
      creditsBefore: creditsInfo.credits,
      logs,
    };
  } catch (err) {
    await prisma.lead.updateMany({
      where: { id: { in: lockedIds }, enrichStatus: 'IN_PROGRESS' },
      data: { enrichStatus: 'PENDING' },
    });
    await prisma.pipelineRun.update({
      where: { id: run.id },
      data: {
        status: 'FAILED',
        summaryJson: JSON.stringify({
          error: err instanceof Error ? err.message : 'Unknown error',
        }),
      },
    });
    throw err;
  }
}

/**
 * Fast (<100ms), idempotent webhook receiver. Persists raw payload keyed on unique requestId
 * and schedules asynchronous processing.
 */
export async function receiveSignalHireWebhook(input: {
  requestId: string;
  rawPayload: string;
}): Promise<{ ok: boolean; deduplicated: boolean; requestId: string }> {
  let deduplicated = false;
  try {
    await prisma.webhookEvent.create({
      data: {
        requestId: input.requestId,
        rawPayload: input.rawPayload,
        processed: false,
      },
    });
  } catch (err: unknown) {
    const prismaCode =
      typeof err === 'object' && err !== null && 'code' in err
        ? (err as { code?: string }).code
        : undefined;
    if (prismaCode === 'P2002') {
      deduplicated = true;
    } else {
      throw err;
    }
  }

  if (!deduplicated) {
    setImmediate(() => {
      void prisma.enrichmentJob
        .updateMany({
          where: { requestId: input.requestId, status: 'SUBMITTED' },
          data: { status: 'CALLBACK_RECEIVED' },
        })
        .then(() => processWebhookEvents(input.requestId))
        .catch(() => {});
    });
  }

  return {
    ok: true,
    deduplicated,
    requestId: input.requestId,
  };
}

/**
 * Processes pending WebhookEvent rows: parses contacts, extracts @gmail.com into personalGmail
 * AND upserts into central GmailContact vault, updates Lead & EnrichmentJob & PipelineRun safely.
 */
export async function processWebhookEvents(specificRequestId?: string): Promise<{
  processedCount: number;
  leadsUpdated: number;
  errors: string[];
}> {
  const events = await prisma.webhookEvent.findMany({
    where: {
      processed: false,
      ...(specificRequestId ? { requestId: specificRequestId } : {}),
    },
    orderBy: { receivedAt: 'asc' },
  });

  let processedCount = 0;
  let leadsUpdated = 0;
  const errors: string[] = [];

  for (const evt of events) {
    try {
      const parsed = JSON.parse(evt.rawPayload) as unknown;
      const items: SignalHireWebhookItem[] = Array.isArray(parsed)
        ? (parsed as SignalHireWebhookItem[])
        : typeof parsed === 'object' && parsed !== null && 'items' in parsed
          ? ((parsed as { items?: SignalHireWebhookItem[] }).items ?? [])
          : typeof parsed === 'object' && parsed !== null
            ? [parsed as SignalHireWebhookItem]
            : [];

      for (const entry of items) {
        const normalizedUrl = entry.item ? normalizeLinkedinUrl(entry.item) : null;
        const uid = entry.candidate?.uid;
        if (!normalizedUrl && !uid) continue;

        const lead = normalizedUrl
          ? await prisma.lead.findUnique({ where: { linkedinUrl: normalizedUrl } })
          : await prisma.lead.findFirst({ where: { signalhireUid: uid } });

        if (!lead) continue;

        const contacts = entry.candidate?.contacts ?? [];
        const emails = contacts
          .filter((c) => c.type === 'email' && typeof c.value === 'string' && c.value.includes('@'))
          .map((c) => c.value!.trim().toLowerCase());
        const phones = contacts
          .filter((c) => c.type === 'phone' && typeof c.value === 'string' && c.value.trim().length > 0)
          .map((c) => c.value!.trim());

        const personalGmail = emails.find((e) => isGmailAddress(e)) ?? lead.personalGmail;
        const workEmail = emails.find((e) => !isGmailAddress(e)) ?? lead.workEmail;
        const personalPhone = phones[0] ?? lead.personalPhone;

        const hasAnyContact = Boolean(personalGmail || workEmail || personalPhone);
        const nextEnrichStatus =
          entry.status === 'failed' || !hasAnyContact ? 'NO_RESULT' : 'ENRICHED';

        await prisma.lead.update({
          where: { id: lead.id },
          data: {
            signalhireUid: uid ?? lead.signalhireUid,
            personalGmail,
            workEmail,
            personalPhone,
            enrichStatus: nextEnrichStatus,
          },
        });

        for (const gmail of emails.filter((e) => isGmailAddress(e))) {
          await upsertGmailContact({
            email: gmail,
            zoneCode: lead.zoneCode,
            companyId: lead.companyId,
            companyName: lead.companyNameRef,
            contactPerson: lead.fullName,
            department: detectRoleOrDepartment(`${lead.jobTitle || ''} ${lead.headline || ''}`, gmail),
            phone: personalPhone,
            workEmailBackup: workEmail,
            sourceType: 'SIGNALHIRE_API',
            sourceEngine: 'LINKEDIN_SIGNALHIRE',
            sourceUrl: lead.linkedinUrl,
            evidenceSnippet: lead.headline || lead.jobTitle || 'SignalHire API',
            runId: lead.runId,
          });
        }

        leadsUpdated += 1;
      }

      await prisma.webhookEvent.update({
        where: { id: evt.id },
        data: {
          processed: true,
          processedAt: new Date(),
          errorLog: null,
        },
      });

      const creditsNow = await getSignalHireCredits();
      const job = await prisma.enrichmentJob.findUnique({
        where: { requestId: evt.requestId },
      });
      if (job) {
        await prisma.enrichmentJob.update({
          where: { id: job.id },
          data: {
            status: 'PROCESSED',
            creditsAfter: creditsNow.credits,
          },
        });

        const remainingOpenJobs = await prisma.enrichmentJob.count({
          where: {
            runId: job.runId,
            status: { in: ['SUBMITTED', 'CALLBACK_RECEIVED'] },
          },
        });
        if (remainingOpenJobs === 0) {
          await prisma.pipelineRun.updateMany({
            where: { id: job.runId, status: 'RUNNING' },
            data: { status: 'COMPLETED' },
          });
        }
      }

      processedCount += 1;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Lỗi xử lý WebhookEvent';
      errors.push(`${evt.requestId}: ${msg}`);
      await prisma.webhookEvent.update({
        where: { id: evt.id },
        data: { errorLog: msg },
      });
    }
  }

  return { processedCount, leadsUpdated, errors };
}
