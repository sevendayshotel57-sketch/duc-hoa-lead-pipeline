import crypto from 'crypto';
import { prisma } from '@/lib/prisma';
import { fetchWithRetry, isMockMode, RateLimiter } from '@/lib/rate-limiter';
import {
  classifyLeadTitle,
  isGmailAddress,
  normalizeLinkedinUrl,
  removeVietnameseDiacritics,
} from '@/lib/normalizer';
import { ALL_ZONES, getZoneByCode } from '@/config/duc-hoa-zones';
import { FEATURE_FLAGS, UI_CONFIG } from '@/config/ui-config';

export interface CreditsInfo {
  credits: number;
  minThreshold: number;
  sufficient: boolean;
  mode: 'MOCK' | 'LIVE';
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

export function getMinCreditsThreshold(): number {
  const parsed = Number(process.env.MIN_CREDITS_THRESHOLD ?? FEATURE_FLAGS.defaultMinCreditsThreshold);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 10;
}

export async function getSignalHireCredits(): Promise<CreditsInfo> {
  const minThreshold = getMinCreditsThreshold();

  if (isMockMode()) {
    const initial = Number(process.env.MOCK_INITIAL_CREDITS ?? 250);
    const enrichedCount = await prisma.lead.count({
      where: { enrichStatus: 'ENRICHED' },
    });
    const credits = Math.max(0, (Number.isFinite(initial) ? initial : 250) - enrichedCount);
    return {
      credits,
      minThreshold,
      sufficient: credits >= minThreshold,
      mode: 'MOCK',
    };
  }

  const apiKey = process.env.SIGNALHIRE_API_KEY;
  if (!apiKey) {
    return {
      credits: 0,
      minThreshold,
      sufficient: false,
      mode: 'LIVE',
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
        mode: 'LIVE',
        error: `SignalHire credits API trả mã ${res.status}`,
      };
    }
    const data = (await res.json()) as { credits?: number };
    const credits = typeof data.credits === 'number' ? data.credits : 0;
    return {
      credits,
      minThreshold,
      sufficient: credits >= minThreshold,
      mode: 'LIVE',
    };
  } catch (err) {
    return {
      credits: 0,
      minThreshold,
      sufficient: false,
      mode: 'LIVE',
      error: err instanceof Error ? err.message : 'Lỗi kiểm tra credit SignalHire',
    };
  }
}

/**
 * Channel 2B (optional): SignalHire Search API candidate discovery by company.
 */
export async function searchCandidatesByCompany(
  companyName: string,
  zoneCode: string
): Promise<SearchCandidateResult[]> {
  if (isMockMode()) {
    const slugBase = removeVietnameseDiacritics(companyName)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 24);
    const zoneShort = zoneCode.toLowerCase().replace(/[^a-z0-9]/g, '');
    return [
      {
        linkedinUrl: `https://www.linkedin.com/in/tran-quoc-bao-${slugBase}-${zoneShort}`,
        fullName: 'Trần Quốc Bảo',
        jobTitle: `Operations Manager at ${companyName}`,
        headline: `Operations Manager | ${companyName} - ${getZoneByCode(zoneCode)?.name || zoneCode}`,
        signalhireUid: `sh_uid_${crypto.createHash('md5').update(`${companyName}-bao`).digest('hex').slice(0, 12)}`,
      },
      {
        linkedinUrl: `https://www.linkedin.com/in/le-thi-thu-ha-${slugBase}-${zoneShort}`,
        fullName: 'Lê Thị Thu Hà',
        jobTitle: `Purchasing Specialist at ${companyName}`,
        headline: `Purchasing Specialist - ${companyName}`,
        signalhireUid: `sh_uid_${crypto.createHash('md5').update(`${companyName}-ha`).digest('hex').slice(0, 12)}`,
      },
    ];
  }

  const apiKey = process.env.SIGNALHIRE_API_KEY;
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
  if (!input.confirmed) {
    throw new Error(UI_CONFIG.errors.mustConfirmDryRun);
  }

  const creditsInfo = await getSignalHireCredits();
  if (!creditsInfo.sufficient) {
    throw new Error(
      `${UI_CONFIG.errors.insufficientCredits} (${creditsInfo.credits} < ${creditsInfo.minThreshold})`
    );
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

  // Lock rows inside transaction BEFORE calling SignalHire to prevent double-spend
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

  if (isMockMode()) {
    const requestId = `mock_req_${crypto.randomUUID()}`;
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
      `[MOCK] Đã khóa ${lockedLeads.length} hồ sơ (IN_PROGRESS) và tạo EnrichmentJob ${requestId}.`
    );

    // Schedule internal mock callback after 1 second (unref so CLI tests exit cleanly)
    const mockTimer = setTimeout(() => {
      void triggerMockCallbackViaEndpointOrDirect(requestId, baseUrl).catch(() => {});
    }, 1000);
    if (typeof mockTimer.unref === 'function') {
      mockTimer.unref();
    }

    await prisma.pipelineRun.update({
      where: { id: run.id },
      data: {
        summaryJson: JSON.stringify({
          submittedCount: lockedLeads.length,
          requestIds: [requestId],
          mode: 'MOCK',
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
  }

  // Live SignalHire Person Batch API
  const apiKey = process.env.SIGNALHIRE_API_KEY;
  if (!apiKey) {
    await prisma.lead.updateMany({
      where: { id: { in: lockedIds } },
      data: { enrichStatus: 'PENDING' },
    });
    await prisma.pipelineRun.update({
      where: { id: run.id },
      data: { status: 'FAILED', summaryJson: JSON.stringify({ error: 'MISSING_SIGNALHIRE_API_KEY' }) },
    });
    throw new Error('SIGNALHIRE_API_KEY chưa được cấu hình.');
  }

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
          summaryJson: JSON.stringify({ error: `HTTP ${res.status}`, revertedToPending: lockedIds.length }),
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
      `[LIVE] Đã gửi lô ${lockedLeads.length} hồ sơ sang SignalHire (requestId: ${requestId}).`
    );

    await prisma.pipelineRun.update({
      where: { id: run.id },
      data: {
        summaryJson: JSON.stringify({
          submittedCount: lockedLeads.length,
          requestIds: [requestId],
          mode: 'LIVE',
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
    // Ensure leads are never stuck in IN_PROGRESS on network exception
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

export async function buildMockCallbackPayloadForJob(
  requestId: string
): Promise<SignalHireWebhookItem[]> {
  const job = await prisma.enrichmentJob.findUnique({ where: { requestId } });
  if (!job) return [];

  let leadIds: string[] = [];
  try {
    leadIds = JSON.parse(job.leadIdsJson) as string[];
  } catch {
    leadIds = [];
  }

  const leads = await prisma.lead.findMany({
    where: { id: { in: leadIds } },
    orderBy: { createdAt: 'asc' },
  });

  return leads.map((lead, idx) => {
    // Make every 7th record return NO_RESULT so both ENRICHED and NO_RESULT paths are realistic
    if (leads.length >= 5 && idx % 7 === 6) {
      return {
        item: lead.linkedinUrl,
        status: 'failed',
        candidate: {
          uid: lead.signalhireUid || `mock_uid_${lead.id.slice(0, 8)}`,
          fullName: lead.fullName,
          contacts: [],
        },
      };
    }

    const asciiSlug = removeVietnameseDiacritics(lead.fullName)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '.')
      .replace(/^\.|\.$/g, '');
    const companyDomainSlug = removeVietnameseDiacritics(lead.companyNameRef)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '')
      .slice(0, 14) || 'duchoa';
    const shortHash = crypto.createHash('md5').update(lead.linkedinUrl).digest('hex').slice(0, 4);
    const gmail = `${asciiSlug}.${shortHash}@gmail.com`;
    const workEmail = `${asciiSlug}@${companyDomainSlug}.com.vn`;
    const phoneSuffix = String((idx * 137 + 4219) % 10000).padStart(4, '0');
    const phone = `+84908${String(10 + (idx % 89))}${phoneSuffix}`;

    return {
      item: lead.linkedinUrl,
      status: 'success',
      candidate: {
        uid: lead.signalhireUid || `mock_uid_${lead.id.slice(0, 8)}`,
        fullName: lead.fullName,
        contacts: [
          { type: 'email', value: gmail, subType: 'personal' },
          { type: 'email', value: workEmail, subType: 'work' },
          { type: 'phone', value: phone, subType: 'mobile' },
        ],
      },
    };
  });
}

async function triggerMockCallbackViaEndpointOrDirect(
  requestId: string,
  baseUrl: string
): Promise<void> {
  try {
    const res = await fetch(`${baseUrl}/api/webhooks/mock-callback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId }),
    });
    if (res.ok) return;
  } catch {
    // Fallback to direct in-process execution if server isn't listening on baseUrl
  }
  await triggerMockCallbackForRequest(requestId);
}

export async function triggerMockCallbackForRequest(requestId: string): Promise<{
  ok: boolean;
  deduplicated: boolean;
  processedCount: number;
}> {
  const payload = await buildMockCallbackPayloadForJob(requestId);
  const rawPayload = JSON.stringify(payload);
  const recv = await receiveSignalHireWebhook({ requestId, rawPayload });
  const proc = await processWebhookEvents(requestId);
  return {
    ok: recv.ok,
    deduplicated: recv.deduplicated,
    processedCount: proc.processedCount,
  };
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
    // Lightweight async processing trigger without blocking the <100ms HTTP 200 response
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
 * Processes pending WebhookEvent rows: parses contacts, extracts @gmail.com into personalGmail,
 * updates Lead & EnrichmentJob & PipelineRun status safely.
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
