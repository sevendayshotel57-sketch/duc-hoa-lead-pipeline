import crypto from 'node:crypto';
import { prisma } from '@/lib/prisma';
import { formatTimeLog, sleep } from '@/lib/async-queue';
import {
  buildGeminiGeneratePayload,
  discoverWorkingModels,
  extractGeminiResponseText,
  extractJsonArrayRobust,
  getGlobalGeminiKeyPoolManager,
  loadGeminiKeyPool,
} from '@/services/google-ai-audit.service';
import { ensureMobileHarvestTable } from '@/services/mobile-harvest-schema';
import {
  getAllFilteredMobileLeads,
  invalidateMobileFilterCache,
} from '@/services/mobile-filter.service';
import { normalizePhoneToE164 } from '@/services/duc-hoa-mobile-pipeline.service';
import type { MobileAiAuditStatus, MobileLeadItem } from '@/types/tv247';

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const VERTEX_EXPRESS_API_BASE =
  'https://aiplatform.googleapis.com/v1beta1/publishers/google/models';
const BATCH_SIZE = 40;
const MAX_LOGS = 120;

interface AiAuditItemResult {
  id: string;
  in_duc_hoa: boolean;
  new_commune?: string | null;
  reason?: string | null;
}

interface AiAuditRunnerState {
  state: MobileAiAuditStatus['state'];
  totalTargets: number;
  processedCount: number;
  confirmedCount: number;
  excludedCount: number;
  demotedTier2Count: number;
  errorMessage: string | null;
  logs: string[];
  pauseRequested: boolean;
  runPromise: Promise<void> | null;
}

const globalAiAudit = globalThis as unknown as {
  __ducHoaMobileAiAudit?: AiAuditRunnerState;
};

function getState(): AiAuditRunnerState {
  if (!globalAiAudit.__ducHoaMobileAiAudit) {
    globalAiAudit.__ducHoaMobileAiAudit = {
      state: 'IDLE',
      totalTargets: 0,
      processedCount: 0,
      confirmedCount: 0,
      excludedCount: 0,
      demotedTier2Count: 0,
      errorMessage: null,
      logs: [],
      pauseRequested: false,
      runPromise: null,
    };
  }
  return globalAiAudit.__ducHoaMobileAiAudit;
}

function pushLog(msg: string): void {
  const st = getState();
  st.logs.push(formatTimeLog(msg));
  if (st.logs.length > MAX_LOGS) {
    st.logs.splice(0, st.logs.length - MAX_LOGS);
  }
}

export function getMobileAiAuditStatus(): MobileAiAuditStatus {
  const st = getState();
  return {
    state: st.state,
    totalTargets: st.totalTargets,
    processedCount: st.processedCount,
    confirmedCount: st.confirmedCount,
    excludedCount: st.excludedCount,
    demotedTier2Count: st.demotedTier2Count,
    errorMessage: st.errorMessage,
    logs: [...st.logs],
  };
}

export function pauseMobileAiAudit(): void {
  const st = getState();
  if (st.state === 'RUNNING') {
    st.pauseRequested = true;
    pushLog('Đã yêu cầu tạm dừng kiểm toán AI (sẽ dừng sau batch hiện tại)...');
  }
}

export async function restoreAiExcludedLead(phone: string): Promise<void> {
  await ensureMobileHarvestTable();
  const nowIso = new Date().toISOString();
  await prisma.$executeRawUnsafe(
    `UPDATE "MobileHarvestLead"
     SET "aiVerified" = 1,
         "aiInDucHoa" = 1,
         "aiReason" = 'Khôi phục thủ công về Đức Hòa',
         "confidenceTier" = 'TIER_1',
         "aiVerifiedAt" = ?,
         "updatedAt" = ?
     WHERE "phone" = ?`,
    nowIso,
    nowIso,
    phone
  );
  invalidateMobileFilterCache();
}

async function persistAiDecision(
  item: MobileLeadItem,
  inDucHoa: boolean,
  newCommune: string | null,
  reason: string | null
): Promise<void> {
  const nowIso = new Date().toISOString();
  const existing = (await prisma.$queryRawUnsafe(
    `SELECT "id" FROM "MobileHarvestLead" WHERE "phone" = ? LIMIT 1`,
    item.phone
  )) as Array<{ id: string }>;

  if (existing.length > 0) {
    await prisma.$executeRawUnsafe(
      `UPDATE "MobileHarvestLead"
       SET "aiVerified" = 1,
           "aiInDucHoa" = ?,
           "aiNewCommune" = ?,
           "aiReason" = ?,
           "aiVerifiedAt" = ?,
           "updatedAt" = ?
       WHERE "phone" = ?`,
      inDucHoa ? 1 : 0,
      newCommune,
      reason,
      nowIso,
      nowIso,
      item.phone
    );
  } else {
    await prisma.$executeRawUnsafe(
      `INSERT INTO "MobileHarvestLead" (
        "id", "phone", "phoneE164", "carrier", "companyName", "address",
        "newCommune", "kcn", "confidenceTier", "tierReason", "linkedEmails",
        "sources", "companyNamesJson", "companyCount", "isAgencySuspect",
        "aiVerified", "aiInDucHoa", "aiNewCommune", "aiReason", "aiVerifiedAt",
        "createdAt", "updatedAt"
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      crypto.randomUUID(),
      item.phone,
      item.phoneE164 || normalizePhoneToE164(item.phone),
      item.carrier,
      item.companyName,
      item.address || null,
      newCommune || item.newCommune,
      item.kcn,
      item.confidenceTier,
      item.tierReason,
      item.linkedEmails.join('; ') || null,
      item.sources.join(',') || 'WAREHOUSE_WEB',
      JSON.stringify([item.companyName]),
      item.companyCount,
      item.isAgencySuspect ? 1 : 0,
      1,
      inDucHoa ? 1 : 0,
      newCommune,
      reason,
      nowIso,
      nowIso,
      nowIso
    );
  }
}

function buildAuditPrompt(batch: MobileLeadItem[]): string {
  const payload = batch.map((b) => ({
    id: b.phone,
    company: b.companyName,
    address: b.address || '',
    kcn: b.kcn || '',
    current_commune: b.newCommune,
  }));

  return [
    'Bạn là chuyên gia địa giới hành chính Việt Nam (sau sáp nhập tỉnh 01/07/2025: Long An cũ sáp nhập vào tỉnh Tây Ninh mới).',
    'Hãy kiểm tra từng doanh nghiệp dưới đây xem địa chỉ thực tế có nằm trong huyện Đức Hòa cũ / 7 xã mới thuộc Đức Hòa (Tây Ninh mới) hay KHÔNG.',
    '7 xã mới chuẩn (bắt buộc trả đúng tên nếu in_duc_hoa=true):',
    '- "Xã Đức Hòa" (gồm TT. Đức Hòa cũ, Hựu Thạnh, Đức Hòa Hạ, KCN Tân Đức, KCN Hải Sơn, KCN Tân Đô, KCN Hựu Thạnh)',
    '- "Xã Mỹ Hạnh" (gồm Đức Hòa Đông, Mỹ Hạnh Nam, một phần Đức Hòa Thượng, KCN Xuyên Á, KCN Nam Thuận, CCN Hoàng Gia)',
    '- "Xã Đức Lập" (gồm Đức Lập Hạ, Mỹ Hạnh Bắc, một phần Đức Hòa Thượng, KCN Đức Hòa 3, KCN Anh Hồng, KCN Thái Hòa, CCN Liên Hưng)',
    '- "Xã Hậu Nghĩa" (gồm TT. Hậu Nghĩa cũ, Đức Lập Thượng, Tân Mỹ)',
    '- "Xã Hòa Khánh" (gồm Hòa Khánh Tây, Hòa Khánh Nam, Hòa Khánh Đông)',
    '- "Xã Hiệp Hòa" (gồm Tân Phú, Hiệp Hòa, TT. Hiệp Hòa, KCN Trần Anh Tân Phú)',
    '- "Xã An Ninh" (gồm Lộc Giang, An Ninh Đông, An Ninh Tây)',
    'Loại bỏ (in_duc_hoa=false) nếu thuộc TP.HCM (Tân Bình, Tân Sơn Nhất, Bình Chánh, Củ Chi, Hóc Môn, Tân Phú HCM...), Bến Lức, Cần Giuộc, Trảng Bàng, Gò Dầu, Tân An, Đồng Nai, Bình Dương, Vũng Tàu...',
    'CHỈ trả về đúng một JSON array (không markdown), mỗi phần tử có format:',
    '{"id":"<phone>","in_duc_hoa":true|false,"new_commune":"<1 trong 7 xã mới hoặc null>","reason":"<lý do ngắn gọn nếu false, ví dụ: Thuộc Q. Tân Bình, TP.HCM>"}',
    'Dữ liệu cần kiểm toán:',
    JSON.stringify(payload),
  ].join('\n');
}

export async function startMobileAiAudit(maxItems = 400): Promise<void> {
  const st = getState();
  if (st.state === 'RUNNING') {
    throw new Error('Tiến trình kiểm toán Gemini AI đang chạy.');
  }

  await ensureMobileHarvestTable();
  const poolInfo = await loadGeminiKeyPool();
  if (poolInfo.keys.length === 0) {
    throw new Error(
      'Chưa cấu hình Google Gemini API Key ở Tab 2. Vui lòng thêm key ở Tab 2 trước.'
    );
  }

  const poolManager = getGlobalGeminiKeyPoolManager();
  poolManager.syncKeys(poolInfo.keys);

  // Only audit unverified Tier 1 & Tier 3 items (so subsequent runs only scan new ones)
  const { items } = await getAllFilteredMobileLeads({
    tier: 'ALL',
    aiFilter: 'UNVERIFIED',
    hideAgency: true,
    refresh: true,
  });

  const targets = items
    .filter((i) => i.confidenceTier === 'TIER_1' || i.confidenceTier === 'TIER_3')
    .slice(0, Math.max(40, Math.min(2000, maxItems)));

  if (targets.length === 0) {
    st.state = 'COMPLETED';
    st.totalTargets = 0;
    st.processedCount = 0;
    st.logs = [formatTimeLog('Không còn SĐT nào chưa kiểm toán AI ở Tier 1 / Tier 3.')];
    return;
  }

  st.state = 'RUNNING';
  st.pauseRequested = false;
  st.totalTargets = targets.length;
  st.processedCount = 0;
  st.confirmedCount = 0;
  st.excludedCount = 0;
  st.demotedTier2Count = 0;
  st.errorMessage = null;
  st.logs = [
    formatTimeLog(
      `Bắt đầu kiểm toán Gemini AI cho ${targets.length} SĐT (batch ${BATCH_SIZE} dòng/request, bể ${poolInfo.keys.length} key từ Tab 2).`
    ),
  ];

  st.runPromise = (async () => {
    try {
      for (let i = 0; i < targets.length; i += BATCH_SIZE) {
        if (st.pauseRequested) {
          st.state = 'PAUSED';
          pushLog(
            `Đã tạm dừng tại ${st.processedCount}/${st.totalTargets}. Bấm lại để quét tiếp các số chưa kiểm toán.`
          );
          return;
        }

        const batch = targets.slice(i, i + BATCH_SIZE);
        const prompt = buildAuditPrompt(batch);

        try {
          const { result: parsedItems, usedMaskedKey } =
            await poolManager.executeWithFailover(async (slot) => {
              const workingModels = await discoverWorkingModels(slot.rawKey);
              const model =
                slot.activeModel || workingModels[0] || poolInfo.preferredModel;
              const isVertex = slot.transport === 'VERTEX_EXPRESS';
              const endpoint = isVertex
                ? `${VERTEX_EXPRESS_API_BASE}/${model}:generateContent?key=${encodeURIComponent(slot.rawKey)}`
                : `${GEMINI_API_BASE}/models/${model}:generateContent?key=${encodeURIComponent(slot.rawKey)}`;

              const payload = buildGeminiGeneratePayload(prompt, false);

              const resp = await fetch(endpoint, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
              });

              if (resp.status === 429) {
                throw new Error('429 RATE_LIMIT');
              }
              if (resp.status === 401 || resp.status === 403) {
                throw new Error(`AUTH_${resp.status}`);
              }
              if (!resp.ok) {
                const txt = await resp.text().catch(() => '');
                throw new Error(`HTTP_${resp.status}: ${txt.slice(0, 120)}`);
              }

              const json = (await resp.json()) as unknown;
              const rawText = extractGeminiResponseText(json);
              return extractJsonArrayRobust<AiAuditItemResult>(rawText);
            });

          const byId = new Map<string, AiAuditItemResult>();
          for (const r of parsedItems) {
            if (r && r.id) byId.set(String(r.id).trim(), r);
          }

          let batchConfirmed = 0;
          let batchExcluded = 0;
          for (const item of batch) {
            const dec = byId.get(item.phone);
            if (!dec) continue;
            const inDh = Boolean(dec.in_duc_hoa);
            const commune = inDh && dec.new_commune ? String(dec.new_commune).trim() : null;
            const reason = dec.reason ? String(dec.reason).trim() : null;

            await persistAiDecision(item, inDh, commune, reason);

            if (inDh) {
              st.confirmedCount += 1;
              batchConfirmed += 1;
            } else {
              st.excludedCount += 1;
              batchExcluded += 1;
              if (
                item.confidenceTier === 'TIER_1' &&
                /tay ninh|long an/i.test(item.address || '')
              ) {
                st.demotedTier2Count += 1;
              }
            }
          }

          st.processedCount += batch.length;
          invalidateMobileFilterCache();
          pushLog(
            `Batch ${Math.floor(i / BATCH_SIZE) + 1} (key ${usedMaskedKey}): xác nhận ${batchConfirmed} Đức Hòa, loại ${batchExcluded} ngoài vùng.`
          );
        } catch (err) {
          st.processedCount += batch.length;
          pushLog(
            `[Cảnh báo batch ${Math.floor(i / BATCH_SIZE) + 1}] ${err instanceof Error ? err.message : String(err)}`
          );
        }

        await sleep(800);
      }

      st.state = 'COMPLETED';
      pushLog(
        `Hoàn tất kiểm toán AI: xác nhận ${st.confirmedCount} chuẩn Đức Hòa | loại ${st.excludedCount} ngoài vùng.`
      );
    } catch (err) {
      st.state = 'ERROR';
      st.errorMessage = err instanceof Error ? err.message : String(err);
      pushLog(`[LỖI AI AUDIT] ${st.errorMessage}`);
    } finally {
      st.pauseRequested = false;
      st.runPromise = null;
    }
  })();
}
