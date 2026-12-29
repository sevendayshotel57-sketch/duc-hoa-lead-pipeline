import * as cheerio from 'cheerio';
import { prisma } from '@/lib/prisma';
import { fastFetchHtml, formatTimeLog, sleep } from '@/lib/async-queue';
import { scanDatabaseMismatches } from '@/services/data-audit.service';
import type {
  GeminiConfigStatus,
  GeminiKeySlotStatus,
  GeminiKeyTransport,
  GeminiPoolTestResult,
  GoogleVerifyBatchResult,
} from '@/types/tv247';

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const VERTEX_EXPRESS_API_BASE =
  'https://aiplatform.googleapis.com/v1beta1/publishers/google/models';

export const DEFAULT_PREFERRED_MODEL = 'gemini-3.5-flash-lite';

export const GEMINI_SEED_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash-lite',
  'gemini-3.8-flash',
  'gemini-3.5-flash',
  'gemini-3.1-flash-lite',
  'gemini-3.1-flash-lite-preview',
  'gemini-flash-lite-latest',
  'gemini-flash-latest',
] as const;

const VERTEX_EXPRESS_FALLBACK_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite-preview',
  'gemini-3-flash-preview',
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
] as const;

export const GEMINI_FALLBACK_MODELS = GEMINI_SEED_MODELS;

export const APP_KEY_GEMINI_API_KEY = 'gemini_api_key';
export const APP_KEY_GEMINI_API_KEY_POOL = 'gemini_api_key_pool';
const APP_KEY_PREFERRED_MODEL = 'gemini_preferred_model';
const MODEL_CACHE_TTL_MS = 30 * 60 * 1000;
const NATIVE_SEARCH_COOLDOWN_MS = 5 * 60 * 1000;
const KEY_RATE_LIMIT_COOLDOWN_MS = 20 * 1000;
const KEY_DAILY_QUOTA_COOLDOWN_MS = 10 * 60 * 1000;

export const AUTH_REJECT_GUIDANCE_VI =
  'Khóa bị từ chối 401/403 - Nếu khóa tạo trên AI Studio bị hạn chế quyền, hãy mở Google Cloud Console > Credentials > API Restrictions đổi từ Gemini API sang Generative Language API';

interface CachedModelsEntry {
  models: string[];
  fetchedAtMs: number;
}

interface GeminiRuntimeState {
  modelsCache: Map<string, CachedModelsEntry>;
  retiredModels: Set<string>;
  lastVerifiedWorkingTextModel: string | null;
  nativeSearchToolCooldownUntil: number;
  poolManager: GeminiKeyPoolManager;
}

interface KeySlotInternal {
  index: number;
  rawKey: string;
  maskedKey: string;
  status: 'READY' | 'COOLDOWN_429' | 'INVALID_AUTH';
  transport: GeminiKeyTransport;
  cooldownUntil: number;
  activeModel: string | null;
  inFlight: number;
  totalRequests: number;
  successCount: number;
  rateLimitHits: number;
  lastError?: string;
}

export function isValidGeminiApiKeyFormat(raw?: string | null): boolean {
  if (!raw) return false;
  const cleaned = raw.trim().replace(/^['"]+|['"]+$/g, '').trim();
  if (!cleaned) return false;
  if (cleaned.includes('*') || cleaned.includes('\u2022')) return false;
  if (!/^[\x21-\x7E]+$/.test(cleaned)) return false;
  return /^(AIza[A-Za-z0-9_-]{25,}|AQ\.[A-Za-z0-9._-]{30,})$/.test(cleaned);
}

export const isValidRawGeminiApiKey = isValidGeminiApiKeyFormat;

export function parseKeyPoolInput(rawText?: string | null): string[] {
  if (!rawText) return [];
  const parts = rawText.split(/[\r\n,;]+/);
  const seen = new Set<string>();
  const valid: string[] = [];
  for (const part of parts) {
    const cleaned = part.trim().replace(/^['"]+|['"]+$/g, '').trim();
    if (!isValidGeminiApiKeyFormat(cleaned)) continue;
    if (seen.has(cleaned)) continue;
    seen.add(cleaned);
    valid.push(cleaned);
  }
  return valid;
}

export function maskApiKey(key: string): string {
  const clean = (key || '').trim();
  if (clean.length <= 10) return '****';
  if (clean.startsWith('AQ.')) {
    return `${clean.slice(0, 6)}...${clean.slice(-4)}`;
  }
  return `${clean.slice(0, 4)}...${clean.slice(-4)}`;
}

export const formatKeyPreview = maskApiKey;

export class GeminiKeyPoolManager {
  private slots: KeySlotInternal[] = [];
  private cursor = 0;

  syncKeys(rawKeys: string[]): void {
    const cleanUnique = parseKeyPoolInput(rawKeys.join('\n'));
    const existingByKey = new Map(this.slots.map((s) => [s.rawKey, s]));
    this.slots = cleanUnique.map((rawKey, idx) => {
      const prev = existingByKey.get(rawKey);
      if (prev) {
        prev.index = idx + 1;
        prev.maskedKey = maskApiKey(rawKey);
        return prev;
      }
      return {
        index: idx + 1,
        rawKey,
        maskedKey: maskApiKey(rawKey),
        status: 'READY',
        transport: 'AI_STUDIO',
        cooldownUntil: 0,
        activeModel: null,
        inFlight: 0,
        totalRequests: 0,
        successCount: 0,
        rateLimitHits: 0,
      };
    });
    if (this.cursor >= this.slots.length) {
      this.cursor = 0;
    }
  }

  private refreshCooldowns(now = Date.now()): void {
    for (const s of this.slots) {
      if (s.status === 'COOLDOWN_429' && s.cooldownUntil <= now) {
        s.status = 'READY';
        s.cooldownUntil = 0;
      }
    }
  }

  getSize(): number {
    return this.slots.length;
  }

  getReadyCount(): number {
    this.refreshCooldowns();
    return this.slots.filter((s) => s.status === 'READY').length;
  }

  getAliveCount(): number {
    this.refreshCooldowns();
    return this.slots.filter((s) => s.status !== 'INVALID_AUTH').length;
  }

  getShortestCooldownSeconds(): number {
    this.refreshCooldowns();
    const cooling = this.slots
      .filter((s) => s.status === 'COOLDOWN_429' && s.cooldownUntil > Date.now())
      .map((s) => Math.max(1, Math.ceil((s.cooldownUntil - Date.now()) / 1000)));
    if (cooling.length === 0) return 15;
    return Math.min(...cooling);
  }

  markCooldown429(rawKey: string, durationMs = KEY_RATE_LIMIT_COOLDOWN_MS, note?: string): void {
    const slot = this.slots.find((s) => s.rawKey === rawKey);
    if (!slot) return;
    slot.status = 'COOLDOWN_429';
    slot.cooldownUntil = Date.now() + durationMs;
    slot.rateLimitHits += 1;
    if (note) slot.lastError = note.slice(0, 220);
  }

  markInvalidAuth(rawKey: string, note?: string): void {
    const slot = this.slots.find((s) => s.rawKey === rawKey);
    if (!slot) return;
    slot.status = 'INVALID_AUTH';
    slot.cooldownUntil = 0;
    slot.lastError = (note || AUTH_REJECT_GUIDANCE_VI).slice(0, 260);
  }

  markReady(rawKey: string, transport?: GeminiKeyTransport, activeModel?: string | null): void {
    const slot = this.slots.find((s) => s.rawKey === rawKey);
    if (!slot) return;
    slot.status = 'READY';
    slot.cooldownUntil = 0;
    slot.lastError = undefined;
    if (transport) slot.transport = transport;
    if (activeModel) slot.activeModel = activeModel;
  }

  getSlotByKey(rawKey: string): KeySlotInternal | undefined {
    return this.slots.find((s) => s.rawKey === rawKey);
  }

  acquireReadySlot(excludeRawKeys?: Set<string>): KeySlotInternal | null {
    this.refreshCooldowns();
    const n = this.slots.length;
    if (n === 0) return null;

    let bestSlot: KeySlotInternal | null = null;
    let bestInFlight = Infinity;
    let bestOffset = -1;

    for (let offset = 0; offset < n; offset += 1) {
      const idx = (this.cursor + offset) % n;
      const slot = this.slots[idx];
      if (slot.status !== 'READY') continue;
      if (excludeRawKeys && excludeRawKeys.has(slot.rawKey)) continue;
      if (slot.inFlight < bestInFlight) {
        bestInFlight = slot.inFlight;
        bestSlot = slot;
        bestOffset = idx;
      }
    }

    if (bestSlot) {
      this.cursor = (bestOffset + 1) % n;
      bestSlot.inFlight += 1;
      bestSlot.totalRequests += 1;
    }
    return bestSlot;
  }

  releaseSlot(
    rawKey: string,
    outcome: {
      ok?: boolean;
      rateLimited?: boolean;
      cooldownMs?: number;
      invalidAuth?: boolean;
      transport?: GeminiKeyTransport;
      activeModel?: string | null;
      errorNote?: string;
    }
  ): void {
    const slot = this.slots.find((s) => s.rawKey === rawKey);
    if (!slot) return;
    slot.inFlight = Math.max(0, slot.inFlight - 1);
    if (outcome.transport) slot.transport = outcome.transport;
    if (outcome.activeModel) slot.activeModel = outcome.activeModel;
    if (outcome.ok) {
      slot.successCount += 1;
      slot.status = 'READY';
      slot.cooldownUntil = 0;
      slot.lastError = undefined;
    } else if (outcome.invalidAuth) {
      slot.status = 'INVALID_AUTH';
      slot.cooldownUntil = 0;
      slot.lastError = (outcome.errorNote || AUTH_REJECT_GUIDANCE_VI).slice(0, 260);
    } else if (outcome.rateLimited) {
      slot.status = 'COOLDOWN_429';
      slot.cooldownUntil = Date.now() + (outcome.cooldownMs ?? KEY_RATE_LIMIT_COOLDOWN_MS);
      slot.rateLimitHits += 1;
      if (outcome.errorNote) slot.lastError = outcome.errorNote.slice(0, 220);
    } else if (outcome.errorNote) {
      slot.lastError = outcome.errorNote.slice(0, 220);
    }
  }

  async executeWithFailover<T>(
    fn: (slot: {
      index: number;
      rawKey: string;
      maskedKey: string;
      transport: GeminiKeyTransport;
      activeModel: string | null;
    }) => Promise<T>
  ): Promise<{
    result: T;
    usedMaskedKey: string;
    usedIndex: number;
    transport: GeminiKeyTransport;
  }> {
    const tried = new Set<string>();
    let lastErr: unknown = null;
    let sawRateLimit = false;
    let sawAuthError = false;

    while (tried.size < Math.max(1, this.slots.length)) {
      const slot = this.acquireReadySlot(tried);
      if (!slot) break;
      tried.add(slot.rawKey);

      try {
        const result = await fn({
          index: slot.index,
          rawKey: slot.rawKey,
          maskedKey: slot.maskedKey,
          transport: slot.transport,
          activeModel: slot.activeModel,
        });
        this.releaseSlot(slot.rawKey, { ok: true });
        return {
          result,
          usedMaskedKey: slot.maskedKey,
          usedIndex: slot.index,
          transport: slot.transport,
        };
      } catch (err) {
        lastErr = err;
        const status = err instanceof GeminiHttpError ? err.status : 0;
        const detail = err instanceof Error ? err.message : String(err);
        if (status === 429) {
          sawRateLimit = true;
          const isDailyQuota = /exceeded your current quota|daily|per day|rpd|limit:\s*0/i.test(
            detail
          );
          this.releaseSlot(slot.rawKey, {
            rateLimited: true,
            cooldownMs: isDailyQuota ? KEY_DAILY_QUOTA_COOLDOWN_MS : KEY_RATE_LIMIT_COOLDOWN_MS,
            errorNote: isDailyQuota
              ? 'Hết hạn mức ngày (RPD) - tạm nghỉ 10 phút, chuyển khóa kế tiếp'
              : 'HTTP 429 chạm hạn mức RPM - tự động chuyển khóa kế tiếp',
          });
          continue;
        }
        if (status === 401 || status === 403) {
          sawAuthError = true;
          this.releaseSlot(slot.rawKey, {
            invalidAuth: true,
            errorNote: AUTH_REJECT_GUIDANCE_VI,
          });
          continue;
        }
        this.releaseSlot(slot.rawKey, { ok: false, errorNote: detail });
        throw err;
      }
    }

    if (sawRateLimit || (this.getAliveCount() > 0 && this.getReadyCount() === 0)) {
      throw new GeminiHttpError(
        429,
        `Tất cả khóa sống trong bể đang hồi hạn mức (${this.getShortestCooldownSeconds()}s).`
      );
    }
    if (sawAuthError || (this.slots.length > 0 && this.getAliveCount() === 0)) {
      throw new GeminiHttpError(401, AUTH_REJECT_GUIDANCE_VI);
    }
    throw lastErr instanceof Error
      ? lastErr
      : new GeminiHttpError(500, 'Không có khóa Gemini khả dụng trong bể.');
  }

  getSnapshots(): GeminiKeySlotStatus[] {
    this.refreshCooldowns();
    const now = Date.now();
    return this.slots.map((s) => ({
      index: s.index,
      maskedKey: s.maskedKey,
      status: s.status,
      transport: s.transport,
      cooldownUntil: s.cooldownUntil,
      cooldownRemainingSec:
        s.status === 'COOLDOWN_429' && s.cooldownUntil > now
          ? Math.max(1, Math.ceil((s.cooldownUntil - now) / 1000))
          : 0,
      activeModel: s.activeModel,
      totalRequests: s.totalRequests,
      successCount: s.successCount,
      rateLimitHits: s.rateLimitHits,
      ...(s.lastError ? { lastError: s.lastError } : {}),
    }));
  }

  getRawKeysReadOnly(): string[] {
    return this.slots.map((s) => s.rawKey);
  }
}

const globalForGeminiCache = globalThis as unknown as {
  __tv247GeminiRuntimeState?: GeminiRuntimeState;
};

function getRuntimeState(): GeminiRuntimeState {
  if (!globalForGeminiCache.__tv247GeminiRuntimeState) {
    globalForGeminiCache.__tv247GeminiRuntimeState = {
      modelsCache: new Map(),
      retiredModels: new Set(),
      lastVerifiedWorkingTextModel: null,
      nativeSearchToolCooldownUntil: 0,
      poolManager: new GeminiKeyPoolManager(),
    };
  }
  return globalForGeminiCache.__tv247GeminiRuntimeState;
}

export function getGlobalGeminiKeyPoolManager(): GeminiKeyPoolManager {
  return getRuntimeState().poolManager;
}

function getModelsCache(): Map<string, CachedModelsEntry> {
  return getRuntimeState().modelsCache;
}

function getRetiredModelsSet(): Set<string> {
  return getRuntimeState().retiredModels;
}

export function normalizeGeminiModelName(modelName?: string | null): string {
  return (modelName || '').trim().replace(/^models\//i, '');
}

/**
 * Rejects retired 1.x / 2.0 / 2.5 branches, legacy bison/vision aliases, and non-text specialized models.
 */
export function isRetiredOrUnsupportedModel(modelName?: string | null): boolean {
  const clean = normalizeGeminiModelName(modelName).toLowerCase();
  if (!clean) return true;
  if (/^gemini-(1\.0|1\.5|2\.0|2\.5)(?:[-.]|$)/i.test(clean)) return true;
  if (/-(tts|image|imagen|veo|embedding|aqa|audio|robotics|computer-use|live)(?:[-.]|$)/i.test(clean)) {
    return true;
  }
  if (/^(imagen|veo|embedding|text-embedding|gemini-embedding|aqa|learnlm|chat-bison|text-bison|gemini-pro-vision)/i.test(clean)) {
    return true;
  }
  const verMatch = clean.match(/^gemini-(\d+)(?:\.(\d+))?(?:[-.]|$)/i);
  if (verMatch && Number(verMatch[1]) < 3) {
    return true;
  }
  return false;
}

/**
 * Scores Gemini 3.x text models favoring gemini-3.5-flash-lite and 3.x flash-lite/flash lines.
 */
export function rankGeminiModelScore(modelName: string): number {
  const clean = normalizeGeminiModelName(modelName).toLowerCase();
  if (isRetiredOrUnsupportedModel(clean) || !clean.startsWith('gemini-')) return -1;
  if (clean === 'gemini-3.5-flash-lite') return 5000;

  const match = clean.match(/^gemini-(\d+)(?:\.(\d+))?-(flash-lite|flash|pro)(.*)$/i);
  if (match) {
    const major = Number(match[1]);
    const minor = match[2] ? Number(match[2]) : 0;
    if (major < 3) return -1;

    const tier = match[3].toLowerCase();
    const suffix = (match[4] || '').toLowerCase();
    let score = major * 1000 + minor * 100;
    if (tier === 'flash-lite') score += 160;
    else if (tier === 'flash') score += 90;
    else score += 20;
    if (!/(exp|preview|experimental)/i.test(suffix)) score += 40;
    return score;
  }

  if (clean === 'gemini-flash-lite-latest') return 2500;
  if (clean === 'gemini-flash-latest') return 2400;
  return 1000;
}

export function extractSuggestedModelFromError(
  errorText: string,
  failedModel?: string
): string | null {
  if (!errorText) return null;
  const failedNormalized = normalizeGeminiModelName(failedModel).toLowerCase();
  const retiredSet = getRetiredModelsSet();
  const matches = Array.from(errorText.matchAll(/models\/(gemini-[a-z0-9.-]+)/gi));
  for (const m of matches) {
    const raw = (m[1] || '').replace(/\.+$/, '');
    const candidate = normalizeGeminiModelName(raw);
    if (!candidate) continue;
    if (failedNormalized && candidate.toLowerCase() === failedNormalized) continue;
    if (isRetiredOrUnsupportedModel(candidate) || retiredSet.has(candidate)) continue;
    return candidate;
  }
  return null;
}

export interface GoogleAuditItemOutcome {
  id: string;
  email: string;
  companyName: string;
  auditStatus: 'GOOGLE_VERIFIED_OK' | 'GOOGLE_SUGGEST_RENAME' | 'CONFIRMED_JUNK' | 'NEEDS_GOOGLE_CHECK';
  suggestedCompany: string | null;
  auditNote: string;
  usedWebSearch: boolean;
}

async function resolveCleanPreferredModel(rawStored?: string | null): Promise<string> {
  const cleaned = normalizeGeminiModelName(rawStored);
  if (!cleaned) return DEFAULT_PREFERRED_MODEL;
  if (isRetiredOrUnsupportedModel(cleaned) || getRetiredModelsSet().has(cleaned)) {
    await prisma.appSetting
      .upsert({
        where: { key: APP_KEY_PREFERRED_MODEL },
        update: { value: DEFAULT_PREFERRED_MODEL },
        create: { key: APP_KEY_PREFERRED_MODEL, value: DEFAULT_PREFERRED_MODEL },
      })
      .catch(() => {});
    return DEFAULT_PREFERRED_MODEL;
  }
  return cleaned;
}

/**
 * Loads and deduplicates the Gemini API key pool from:
 * 1) AppSetting (gemini_api_key_pool JSON array + legacy gemini_api_key)
 * 2) process.env.GEMINI_API_KEYS (comma/newline separated)
 * 3) process.env.GEMINI_API_KEY / process.env.GOOGLE_API_KEY
 */
export async function loadGeminiKeyPool(): Promise<{
  keys: string[];
  source: 'DB' | 'ENV' | 'BOTH' | 'NONE';
  preferredModel: string;
}> {
  const settings = await prisma.appSetting.findMany({
    where: {
      key: {
        in: [APP_KEY_GEMINI_API_KEY_POOL, APP_KEY_GEMINI_API_KEY, APP_KEY_PREFERRED_MODEL],
      },
    },
  });
  const byKey = new Map(settings.map((s) => [s.key, s.value]));

  const dbKeys: string[] = [];
  const rawPoolJson = byKey.get(APP_KEY_GEMINI_API_KEY_POOL);
  if (rawPoolJson) {
    try {
      const parsed = JSON.parse(rawPoolJson) as unknown;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === 'string' && isValidGeminiApiKeyFormat(item)) {
            dbKeys.push(item.trim().replace(/^['"]+|['"]+$/g, '').trim());
          }
        }
      }
    } catch {
      dbKeys.push(...parseKeyPoolInput(rawPoolJson));
    }
  }
  const legacyDbKey = byKey.get(APP_KEY_GEMINI_API_KEY);
  if (legacyDbKey && isValidGeminiApiKeyFormat(legacyDbKey)) {
    dbKeys.push(legacyDbKey.trim().replace(/^['"]+|['"]+$/g, '').trim());
  }

  const envKeys = [
    ...parseKeyPoolInput(process.env.GEMINI_API_KEYS),
    ...parseKeyPoolInput(process.env.GEMINI_API_KEY),
    ...parseKeyPoolInput(process.env.GOOGLE_API_KEY),
  ];

  const mergedSeen = new Set<string>();
  const merged: string[] = [];
  for (const k of [...dbKeys, ...envKeys]) {
    if (!mergedSeen.has(k)) {
      mergedSeen.add(k);
      merged.push(k);
    }
  }

  const hasDb = dbKeys.length > 0;
  const hasEnv = envKeys.length > 0;
  const source: 'DB' | 'ENV' | 'BOTH' | 'NONE' =
    hasDb && hasEnv ? 'BOTH' : hasDb ? 'DB' : hasEnv ? 'ENV' : 'NONE';

  const preferredModel = await resolveCleanPreferredModel(byKey.get(APP_KEY_PREFERRED_MODEL));
  getRuntimeState().poolManager.syncKeys(merged);

  return { keys: merged, source, preferredModel };
}

export async function saveGeminiKeyPool(
  rawInput: string,
  mode: 'ADD' | 'REPLACE' = 'ADD'
): Promise<{ savedCount: number; addedCount: number; totalCount: number; maskedKeys: string[] }> {
  const incoming = parseKeyPoolInput(rawInput);
  if (incoming.length === 0) {
    throw new Error(
      'Không tìm thấy khóa Google Gemini API hợp lệ (chấp nhận định dạng mới AQ.Ab8... hoặc AIza...).'
    );
  }

  const current = mode === 'ADD' ? (await loadGeminiKeyPool()).keys : [];
  const mergedSeen = new Set<string>(current);
  const merged = [...current];
  let addedCount = 0;

  for (const k of incoming) {
    if (!mergedSeen.has(k)) {
      mergedSeen.add(k);
      merged.push(k);
      addedCount += 1;
    }
  }

  await prisma.$transaction(async (tx) => {
    await tx.appSetting.upsert({
      where: { key: APP_KEY_GEMINI_API_KEY_POOL },
      update: { value: JSON.stringify(merged) },
      create: { key: APP_KEY_GEMINI_API_KEY_POOL, value: JSON.stringify(merged) },
    });
    await tx.appSetting.upsert({
      where: { key: APP_KEY_GEMINI_API_KEY },
      update: { value: merged[0] },
      create: { key: APP_KEY_GEMINI_API_KEY, value: merged[0] },
    });
  });

  getRuntimeState().poolManager.syncKeys(merged);

  return {
    savedCount: incoming.length,
    addedCount,
    totalCount: merged.length,
    maskedKeys: merged.map(maskApiKey),
  };
}

/**
 * Safely resolves the effective Gemini API key.
 * NEVER overwrites the stored DB key if rawInputKey is empty or masked ("••••" / "*").
 */
export async function resolveValidGeminiApiKey(rawInputKey?: string | null): Promise<{
  apiKey: string | null;
  source: 'INPUT_SAVED' | 'DB' | 'ENV' | 'NONE';
  preferredModel: string;
}> {
  const parsedInputs = parseKeyPoolInput(rawInputKey);
  if (parsedInputs.length > 0) {
    await saveGeminiKeyPool(parsedInputs.join('\n'), 'ADD');
    const prefSetting = await prisma.appSetting.findUnique({
      where: { key: APP_KEY_PREFERRED_MODEL },
    });
    return {
      apiKey: parsedInputs[0],
      source: 'INPUT_SAVED',
      preferredModel: await resolveCleanPreferredModel(prefSetting?.value),
    };
  }

  const pool = await loadGeminiKeyPool();
  if (pool.keys.length > 0) {
    return {
      apiKey: pool.keys[0],
      source: pool.source === 'ENV' ? 'ENV' : 'DB',
      preferredModel: pool.preferredModel,
    };
  }
  return { apiKey: null, source: 'NONE', preferredModel: pool.preferredModel };
}

export async function getGeminiConfigStatus(): Promise<GeminiConfigStatus> {
  const pool = await loadGeminiKeyPool();
  const manager = getRuntimeState().poolManager;
  const slots = manager.getSnapshots();
  const firstKey = pool.keys[0] || null;
  const preview = firstKey ? maskApiKey(firstKey) : null;
  const availableModels = firstKey
    ? await discoverWorkingModels(firstKey).catch(() => [...GEMINI_SEED_MODELS])
    : [...GEMINI_SEED_MODELS];

  return {
    hasSavedKey: pool.keys.length > 0,
    hasKey: pool.keys.length > 0,
    keyPreview: preview,
    maskedKey: preview,
    source: pool.source,
    preferredModel: pool.preferredModel,
    availableModels,
    totalKeys: pool.keys.length,
    readyKeys: manager.getReadyCount(),
    poolSlots: slots,
  };
}

function scanBalancedJsonCandidates(
  text: string,
  openChar: '[' | '{',
  closeChar: ']' | '}'
): string[] {
  const candidates: string[] = [];
  for (let start = 0; start < text.length; start += 1) {
    if (text[start] !== openChar) continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i += 1) {
      const ch = text[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (inString) {
        if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === openChar) {
        depth += 1;
      } else if (ch === closeChar) {
        depth -= 1;
        if (depth === 0) {
          candidates.push(text.slice(start, i + 1));
          break;
        }
      }
    }
  }
  return candidates;
}

export function extractJsonArrayRobust<T>(rawText: string): T[] {
  const stripped = rawText
    .replace(/```(?:json)?/gi, '')
    .replace(/```/g, '')
    .trim();

  if (!stripped) return [];

  try {
    const direct = JSON.parse(stripped) as unknown;
    if (Array.isArray(direct)) return direct as T[];
    if (
      direct &&
      typeof direct === 'object' &&
      Array.isArray((direct as { results?: unknown[] }).results)
    ) {
      return (direct as { results: T[] }).results;
    }
  } catch {
    // Fall through to balanced bracket scan
  }

  let primitiveArrayFallback: T[] | null = null;
  for (const candidate of scanBalancedJsonCandidates(stripped, '[', ']')) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (Array.isArray(parsed)) {
        if (
          parsed.length === 0 ||
          (typeof parsed[0] === 'object' && parsed[0] !== null)
        ) {
          return parsed as T[];
        }
        if (!primitiveArrayFallback) {
          primitiveArrayFallback = parsed as T[];
        }
      }
    } catch {
      // Skip invalid bracketed text such as [nguon 1]
    }
  }

  if (primitiveArrayFallback) {
    return primitiveArrayFallback;
  }

  for (const candidate of scanBalancedJsonCandidates(stripped, '{', '}')) {
    try {
      const obj = JSON.parse(candidate) as { results?: T[] };
      if (Array.isArray(obj?.results)) return obj.results;
    } catch {
      // Continue scanning
    }
  }

  throw new Error(`Không tìm thấy mảng JSON hợp lệ trong phản hồi Gemini: ${stripped.slice(0, 140)}`);
}

export function extractGeminiResponseText(responseJson: unknown): string {
  const payload = responseJson as {
    candidates?: Array<{
      content?: {
        parts?: Array<{ text?: string }>;
      };
    }>;
    error?: { message?: string };
  };

  if (payload?.error?.message) {
    throw new Error(`Gemini API lỗi: ${payload.error.message}`);
  }

  const parts = payload?.candidates?.[0]?.content?.parts || [];
  return parts
    .map((p) => p.text || '')
    .join('\n')
    .trim();
}

export function parseGeminiJsonSafely<T>(responseJson: unknown): T {
  const rawText = extractGeminiResponseText(responseJson);
  if (!rawText) {
    throw new Error('Gemini trả về phản hồi rỗng.');
  }

  const cleaned = rawText
    .replace(/```(?:json)?/gi, '')
    .replace(/```/g, '')
    .trim();

  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const firstObj = cleaned.indexOf('{');
    const lastObj = cleaned.lastIndexOf('}');
    if (firstObj >= 0 && lastObj > firstObj) {
      return JSON.parse(cleaned.slice(firstObj, lastObj + 1)) as T;
    }
    const arr = extractJsonArrayRobust<unknown>(cleaned);
    return { results: arr } as T;
  }
}

export function buildGeminiGeneratePayload(
  prompt: string,
  useGoogleSearch: boolean
): Record<string, unknown> {
  if (useGoogleSearch) {
    return {
      contents: [{ parts: [{ text: prompt }] }],
      tools: [{ google_search: {} }],
      generationConfig: {
        temperature: 0.1,
      },
    };
  }
  return {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json',
    },
  };
}

async function fetchGeminiWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 35000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      cache: 'no-store',
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Always sends x-goog-api-key header (plus ?key= query), NEVER Authorization: Bearer
 * so AQ. keys are never blocked with 401 API_KEY_SERVICE_BLOCKED.
 */
function buildGoogleKeyHeaders(apiKey: string, includeJsonContentType = false): Record<string, string> {
  const headers: Record<string, string> = {
    'x-goog-api-key': apiKey,
  };
  if (includeJsonContentType) {
    headers['Content-Type'] = 'application/json';
  }
  return headers;
}

export async function discoverWorkingModels(
  apiKey: string,
  forceRefresh = false
): Promise<string[]> {
  const cacheKey = apiKey.slice(-8);
  const cache = getModelsCache();
  const retiredSet = getRetiredModelsSet();
  const cached = cache.get(cacheKey);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAtMs < MODEL_CACHE_TTL_MS) {
    const stillValid = cached.models.filter(
      (m) => !isRetiredOrUnsupportedModel(m) && !retiredSet.has(m)
    );
    if (stillValid.length > 0) return stillValid;
  }

  const listUrl = `${GEMINI_API_BASE}/models?key=${encodeURIComponent(apiKey)}`;
  const listRes = await fetchGeminiWithTimeout(
    listUrl,
    {
      method: 'GET',
      headers: buildGoogleKeyHeaders(apiKey, false),
    },
    12000
  );
  if (!listRes.ok) {
    const errText = await listRes.text().catch(() => '');
    throw new Error(
      `Không đọc được danh sách model từ Google API (HTTP ${listRes.status}): ${errText.slice(0, 180)}`
    );
  }

  const listData = (await listRes.json()) as {
    models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
  };

  const candidates = Array.from(
    new Set(
      (listData.models || [])
        .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
        .map((m) => normalizeGeminiModelName(m.name))
        .filter(
          (name) =>
            Boolean(name) &&
            name.toLowerCase().startsWith('gemini-') &&
            !isRetiredOrUnsupportedModel(name) &&
            !retiredSet.has(name) &&
            rankGeminiModelScore(name) > 0
        )
    )
  );

  candidates.sort((a, b) => {
    const diff = rankGeminiModelScore(b) - rankGeminiModelScore(a);
    if (diff !== 0) return diff;
    const seedIdxA = (GEMINI_SEED_MODELS as readonly string[]).indexOf(a);
    const seedIdxB = (GEMINI_SEED_MODELS as readonly string[]).indexOf(b);
    if (seedIdxA >= 0 && seedIdxB >= 0) return seedIdxA - seedIdxB;
    if (seedIdxA >= 0) return -1;
    if (seedIdxB >= 0) return 1;
    return a.localeCompare(b);
  });

  const finalModels = candidates.length > 0 ? candidates.slice(0, 12) : [...GEMINI_SEED_MODELS];
  cache.set(cacheKey, { models: finalModels, fetchedAtMs: Date.now() });
  return finalModels;
}

class GeminiHttpError extends Error {
  public readonly status: number;
  public readonly rawDetail: string;
  constructor(status: number, rawDetail: string) {
    super(`HTTP ${status}: ${rawDetail}`);
    this.status = status;
    this.rawDetail = rawDetail;
  }
}

async function tryVertexExpressFallback(params: {
  apiKey: string;
  bodyPayload: Record<string, unknown>;
  preferredModel?: string | null;
  timeoutMs?: number;
}): Promise<{ usedModel: string; rawJson: unknown } | null> {
  const candidates = Array.from(
    new Set(
      [
        params.preferredModel ? normalizeGeminiModelName(params.preferredModel) : '',
        ...VERTEX_EXPRESS_FALLBACK_MODELS,
      ].filter(Boolean)
    )
  );

  const vertexPayload: Record<string, unknown> = {
    ...params.bodyPayload,
    contents: [
      {
        role: 'user',
        parts:
          ((params.bodyPayload.contents as Array<{ parts?: unknown }>) || [])[0]?.parts || [],
      },
    ],
  };

  for (const model of candidates.slice(0, 4)) {
    const endpoint = `${VERTEX_EXPRESS_API_BASE}/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(params.apiKey)}`;
    try {
      const res = await fetchGeminiWithTimeout(
        endpoint,
        {
          method: 'POST',
          headers: buildGoogleKeyHeaders(params.apiKey, true),
          body: JSON.stringify(vertexPayload),
        },
        params.timeoutMs ?? 20000
      );
      if (res.ok) {
        const rawJson = (await res.json()) as unknown;
        return { usedModel: model, rawJson };
      }
      if (res.status === 404) continue;
      if (res.status === 401 || res.status === 403) {
        return null;
      }
    } catch {
      // continue trying next vertex model
    }
  }
  return null;
}

async function callGeminiGenerateWithFallback(params: {
  apiKey: string;
  prompt: string;
  useGoogleSearch: boolean;
  preferredModel?: string | null;
  discoveredModels?: string[];
  transport?: GeminiKeyTransport;
  maxCandidatesToTry?: number;
  persistWorkingModel?: boolean;
}): Promise<{
  usedModel: string;
  rawJson: unknown;
  usedGoogleSearch: boolean;
  transport: GeminiKeyTransport;
}> {
  const runtime = getRuntimeState();
  const retiredSet = runtime.retiredModels;
  const bodyPayload = buildGeminiGeneratePayload(params.prompt, params.useGoogleSearch);

  // If this slot already switched to VERTEX_EXPRESS, try Vertex directly first
  if (params.transport === 'VERTEX_EXPRESS') {
    const vx = await tryVertexExpressFallback({
      apiKey: params.apiKey,
      bodyPayload,
      preferredModel: params.preferredModel,
      timeoutMs: 35000,
    });
    if (vx) {
      return {
        usedModel: vx.usedModel,
        rawJson: vx.rawJson,
        usedGoogleSearch: params.useGoogleSearch,
        transport: 'VERTEX_EXPRESS',
      };
    }
    throw new GeminiHttpError(401, AUTH_REJECT_GUIDANCE_VI);
  }

  const initialSeeds: string[] = [];
  const prefClean =
    params.preferredModel && params.preferredModel !== 'AUTO'
      ? normalizeGeminiModelName(params.preferredModel)
      : '';
  const hasExplicitModel =
    Boolean(prefClean) && !isRetiredOrUnsupportedModel(prefClean) && !retiredSet.has(prefClean);

  if (hasExplicitModel) {
    initialSeeds.push(prefClean);
  } else if (
    !params.useGoogleSearch &&
    runtime.lastVerifiedWorkingTextModel &&
    !isRetiredOrUnsupportedModel(runtime.lastVerifiedWorkingTextModel) &&
    !retiredSet.has(runtime.lastVerifiedWorkingTextModel)
  ) {
    initialSeeds.push(runtime.lastVerifiedWorkingTextModel);
  }

  for (const m of params.discoveredModels || []) {
    const clean = normalizeGeminiModelName(m);
    if (clean && !isRetiredOrUnsupportedModel(clean) && !retiredSet.has(clean)) {
      initialSeeds.push(clean);
    }
  }

  for (const fallback of GEMINI_SEED_MODELS) {
    if (!retiredSet.has(fallback)) initialSeeds.push(fallback);
  }

  const queue = Array.from(new Set(initialSeeds));
  const tried = new Set<string>();
  const attemptSummaries: string[] = [];
  const non404Statuses: number[] = [];

  let firstErrorStatus: number | null = null;
  let firstErrorDetail: string | null = null;
  let lastStatus = 500;
  let lastDetail = 'Không thể kết nối Google Gemini API';

  while (
    queue.length > 0 &&
    (!params.maxCandidatesToTry || tried.size < params.maxCandidatesToTry)
  ) {
    const model = queue.shift()!;
    if (tried.has(model) || isRetiredOrUnsupportedModel(model) || retiredSet.has(model)) {
      continue;
    }
    tried.add(model);

    const endpoint = `${GEMINI_API_BASE}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(params.apiKey)}`;

    try {
      const res = await fetchGeminiWithTimeout(
        endpoint,
        {
          method: 'POST',
          headers: buildGoogleKeyHeaders(params.apiKey, true),
          body: JSON.stringify(bodyPayload),
        },
        45000
      );

      if (res.ok) {
        const rawJson = (await res.json()) as unknown;
        if (!params.useGoogleSearch) {
          runtime.lastVerifiedWorkingTextModel = model;
        }
        if (params.persistWorkingModel !== false) {
          await prisma.appSetting
            .upsert({
              where: { key: APP_KEY_PREFERRED_MODEL },
              update: { value: model },
              create: { key: APP_KEY_PREFERRED_MODEL, value: model },
            })
            .catch(() => {});
        }
        return {
          usedModel: model,
          rawJson,
          usedGoogleSearch: params.useGoogleSearch,
          transport: 'AI_STUDIO',
        };
      }

      const errText = await res.text().catch(() => '');
      const snippet = errText.slice(0, 260) || res.statusText;
      attemptSummaries.push(`${model} -> HTTP ${res.status}`);
      if (firstErrorStatus === null) {
        firstErrorStatus = res.status;
        firstErrorDetail = snippet;
      }
      lastStatus = res.status;
      lastDetail = snippet;

      // On 401/403 with AQ. or AIza key, automatically probe Vertex Express endpoint once
      if (res.status === 401 || res.status === 403) {
        const vx = await tryVertexExpressFallback({
          apiKey: params.apiKey,
          bodyPayload,
          preferredModel: model,
          timeoutMs: 18000,
        });
        if (vx) {
          runtime.poolManager.markReady(params.apiKey, 'VERTEX_EXPRESS', vx.usedModel);
          return {
            usedModel: vx.usedModel,
            rawJson: vx.rawJson,
            usedGoogleSearch: params.useGoogleSearch,
            transport: 'VERTEX_EXPRESS',
          };
        }
        throw new GeminiHttpError(res.status, AUTH_REJECT_GUIDANCE_VI);
      }

      if (
        res.status === 404 ||
        /(no longer available|not found|is deprecated)/i.test(errText)
      ) {
        retiredSet.add(model);
        const suggested = extractSuggestedModelFromError(errText, model);
        if (suggested && !isRetiredOrUnsupportedModel(suggested) && !tried.has(suggested)) {
          const dupIdx = queue.indexOf(suggested);
          if (dupIdx >= 0) queue.splice(dupIdx, 1);
          queue.unshift(suggested);
        }
        if (queue.length > 0 && (!params.maxCandidatesToTry || tried.size < params.maxCandidatesToTry)) {
          await sleep(120);
          continue;
        }
        break;
      }

      if (res.status === 429) {
        non404Statuses.push(429);
        // Fast failover across pool keys when multiple keys exist
        if (runtime.poolManager.getAliveCount() > 1) {
          throw new GeminiHttpError(429, snippet);
        }
        if (queue.length > 0 && (!params.maxCandidatesToTry || tried.size < params.maxCandidatesToTry)) {
          await sleep(350);
          continue;
        }
        break;
      }

      if (res.status === 400) {
        non404Statuses.push(400);
        if (params.useGoogleSearch) {
          if (queue.length > 0 && (!params.maxCandidatesToTry || tried.size < params.maxCandidatesToTry)) {
            await sleep(120);
            continue;
          }
          break;
        }
        throw new GeminiHttpError(400, snippet);
      }

      if (res.status === 503 || res.status === 500) {
        non404Statuses.push(res.status);
        if (queue.length > 0 && (!params.maxCandidatesToTry || tried.size < params.maxCandidatesToTry)) {
          await sleep(250);
          continue;
        }
      }

      break;
    } catch (err) {
      if (err instanceof GeminiHttpError) {
        if (
          err.status === 401 ||
          err.status === 403 ||
          (err.status === 429 && runtime.poolManager.getAliveCount() > 1) ||
          (err.status === 400 && !params.useGoogleSearch)
        ) {
          throw err;
        }
        attemptSummaries.push(`${model} -> HTTP ${err.status}`);
        if (firstErrorStatus === null) {
          firstErrorStatus = err.status;
          firstErrorDetail = err.rawDetail;
        }
        lastStatus = err.status;
        lastDetail = err.rawDetail;
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        attemptSummaries.push(`${model} -> ${msg.slice(0, 80)}`);
        if (firstErrorStatus === null) {
          firstErrorStatus = 500;
          firstErrorDetail = msg;
        }
        lastDetail = msg;
      }

      if (queue.length > 0 && (!params.maxCandidatesToTry || tried.size < params.maxCandidatesToTry)) {
        await sleep(250);
        continue;
      }
    }
  }

  const finalStatus =
    non404Statuses.length > 0 && non404Statuses.every((s) => s === 429)
      ? 429
      : firstErrorStatus ?? lastStatus;
  const diagnosticDetail =
    attemptSummaries.length > 0
      ? `[${attemptSummaries.join(' | ')}] ${firstErrorDetail || lastDetail}`
      : lastDetail;
  throw new GeminiHttpError(finalStatus, diagnosticDetail);
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < items.length) {
        const idx = cursor;
        cursor += 1;
        results[idx] = await worker(items[idx]);
      }
    })
  );
  return results;
}

/**
 * Tests health of every key in the pool concurrently (without leaking raw keys).
 */
export async function testAllGeminiPoolKeys(
  options: {
    rawInputKeys?: string;
    mode?: 'ADD' | 'REPLACE';
    requestedModel?: string;
  } = {}
): Promise<GeminiPoolTestResult> {
  if (options.rawInputKeys && parseKeyPoolInput(options.rawInputKeys).length > 0) {
    await saveGeminiKeyPool(options.rawInputKeys, options.mode || 'ADD');
  }

  const pool = await loadGeminiKeyPool();
  if (pool.keys.length === 0) {
    throw new Error(
      'Chưa có khóa Google Gemini API nào hợp lệ trong bể. Hãy dán khóa (AQ.Ab8... hoặc AIza...) để kiểm tra.'
    );
  }

  const cleanRequested =
    options.requestedModel &&
    options.requestedModel !== 'AUTO' &&
    !isRetiredOrUnsupportedModel(options.requestedModel)
      ? normalizeGeminiModelName(options.requestedModel)
      : undefined;

  const manager = getRuntimeState().poolManager;
  manager.syncKeys(pool.keys);

  let firstActiveModel = cleanRequested || pool.preferredModel || DEFAULT_PREFERRED_MODEL;
  let availableModels: string[] = [...GEMINI_SEED_MODELS];
  let groundingSupported = false;

  await mapWithConcurrency(pool.keys, Math.min(5, pool.keys.length), async (rawKey) => {
    const slot = manager.getSlotByKey(rawKey);
    if (!slot) return;
    slot.inFlight += 1;
    slot.totalRequests += 1;
    try {
      const discovered = await discoverWorkingModels(rawKey, true).catch(() => [
        ...GEMINI_SEED_MODELS,
      ]);
      const ping = await callGeminiGenerateWithFallback({
        apiKey: rawKey,
        prompt: 'Trả về đúng mảng JSON: [{"status":"OK"}]',
        useGoogleSearch: false,
        preferredModel: cleanRequested || pool.preferredModel,
        discoveredModels: discovered,
        maxCandidatesToTry: 3,
        persistWorkingModel: false,
      });
      slot.successCount += 1;
      manager.releaseSlot(rawKey, {
        ok: true,
        transport: ping.transport,
        activeModel: ping.usedModel,
      });
      if (!firstActiveModel || firstActiveModel === DEFAULT_PREFERRED_MODEL) {
        firstActiveModel = ping.usedModel;
      }
      if (discovered.length > 0) {
        availableModels = Array.from(new Set([ping.usedModel, ...discovered]));
      }
    } catch (err) {
      const status = err instanceof GeminiHttpError ? err.status : 500;
      if (status === 429) {
        manager.releaseSlot(rawKey, {
          rateLimited: true,
          errorNote: 'HTTP 429 chạm hạn mức RPM khi kiểm tra',
        });
      } else if (status === 401 || status === 403) {
        manager.releaseSlot(rawKey, {
          invalidAuth: true,
          errorNote: AUTH_REJECT_GUIDANCE_VI,
        });
      } else {
        manager.releaseSlot(rawKey, {
          ok: false,
          errorNote: err instanceof Error ? err.message.slice(0, 220) : 'Lỗi kết nối API',
        });
      }
    }
  });

  const slots = manager.getSnapshots();
  const readySlot = slots.find((s) => s.status === 'READY');
  const readyCount = slots.filter((s) => s.status === 'READY').length;
  const totalCount = slots.length;

  if (readySlot && readySlot.activeModel) {
    firstActiveModel = readySlot.activeModel;
    await prisma.appSetting
      .upsert({
        where: { key: APP_KEY_PREFERRED_MODEL },
        update: { value: firstActiveModel },
        create: { key: APP_KEY_PREFERRED_MODEL, value: firstActiveModel },
      })
      .catch(() => {});
  }

  // Probe google_search grounding once on the first healthy key
  if (readyCount > 0) {
    const healthyRaw = pool.keys.find((k) => manager.getSlotByKey(k)?.status === 'READY');
    if (healthyRaw) {
      try {
        const probe = await callGeminiGenerateWithFallback({
          apiKey: healthyRaw,
          prompt: 'Trả lời đúng mảng JSON: [{"status":"OK"}]',
          useGoogleSearch: true,
          preferredModel: firstActiveModel,
          transport: manager.getSlotByKey(healthyRaw)?.transport,
          maxCandidatesToTry: 1,
          persistWorkingModel: false,
        });
        groundingSupported = probe.usedGoogleSearch;
        if (groundingSupported) {
          getRuntimeState().nativeSearchToolCooldownUntil = 0;
        }
      } catch {
        groundingSupported = false;
      }
    }
  }

  const firstPreview = maskApiKey(pool.keys[0]);
  const invalidCount = slots.filter((s) => s.status === 'INVALID_AUTH').length;
  const cooldownCount = slots.filter((s) => s.status === 'COOLDOWN_429').length;

  return {
    ok: readyCount > 0,
    readyCount,
    totalCount,
    activeModel: firstActiveModel,
    selectedModel: firstActiveModel,
    groundingSupported,
    availableModels,
    keyPreview: firstPreview,
    maskedKey: firstPreview,
    slots,
    message:
      readyCount > 0
        ? `Bể khóa sẵn sàng ${readyCount}/${totalCount} khóa | Model: ${firstActiveModel} | Web Search: ${
            groundingSupported ? 'Có' : 'Dùng Server Web Evidence + Gemini 3.x'
          }${invalidCount > 0 ? ` | Loại trừ ${invalidCount} khóa lỗi 401/403` : ''}${
            cooldownCount > 0 ? ` | Đang hồi hạn mức: ${cooldownCount}` : ''
          }`
        : `Không có khóa nào sẵn sàng (0/${totalCount} khóa). ${
            invalidCount > 0 ? AUTH_REJECT_GUIDANCE_VI : 'Vui lòng thử lại sau vài giây.'
          }`,
  };
}

export async function saveAndTestGeminiKey(
  rawApiKey?: string,
  requestedModel?: string
): Promise<GeminiPoolTestResult> {
  return testAllGeminiPoolKeys({
    rawInputKeys: rawApiKey,
    mode: 'ADD',
    requestedModel,
  });
}

export const testGeminiConnection = saveAndTestGeminiKey;

function extractHtmlEvidenceSnippet(html: string): string {
  if (!html) return '';
  try {
    const $ = cheerio.load(html);
    const title = $('title').first().text().replace(/\s+/g, ' ').trim();
    const metaDesc = ($('meta[name="description"]').attr('content') || '')
      .replace(/\s+/g, ' ')
      .trim();
    $('script, style, noscript, svg').remove();
    const bodyText = $('body').text().replace(/\s+/g, ' ').trim().slice(0, 350);
    return [title ? `Title: ${title}` : '', metaDesc ? `Desc: ${metaDesc}` : '', bodyText]
      .filter(Boolean)
      .join(' | ')
      .slice(0, 520);
  } catch {
    return '';
  }
}

function parseDuckDuckGoSnippets(html: string): string[] {
  if (!html) return [];
  try {
    const $ = cheerio.load(html);
    const out: string[] = [];
    $('.result').each((_, el) => {
      if (out.length >= 3) return false;
      const title = $(el).find('.result__a').first().text().replace(/\s+/g, ' ').trim();
      const snippet = $(el).find('.result__snippet').first().text().replace(/\s+/g, ' ').trim();
      const line = [title, snippet].filter(Boolean).join(' - ');
      if (line) out.push(line.slice(0, 260));
      return undefined;
    });
    return out;
  } catch {
    return [];
  }
}

async function fetchHttpEvidenceSafe(url: string, maxBytes: number): Promise<string> {
  if (!url || !/^https?:\/\//i.test(url.trim())) return '';
  try {
    const res = await fastFetchHtml(url.trim(), {
      dnsTimeoutMs: 1500,
      headerTimeoutMs: 2500,
      bodyTimeoutMs: 2500,
      maxBytes,
      allowInsecureTls: true,
    });
    if (!res.ok || !res.body) return '';
    return extractHtmlEvidenceSnippet(res.body);
  } catch {
    return '';
  }
}

async function fetchDuckDuckGoEvidenceSafe(email: string, companyName: string): Promise<string[]> {
  try {
    const primaryUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(`"${email}"`)}`;
    const res = await fastFetchHtml(primaryUrl, {
      dnsTimeoutMs: 1500,
      headerTimeoutMs: 2500,
      bodyTimeoutMs: 2500,
      maxBytes: 140 * 1024,
      allowInsecureTls: true,
    });
    if (res.ok && res.body) {
      const snippets = parseDuckDuckGoSnippets(res.body);
      if (snippets.length > 0) return snippets;
    }

    const localPart = email.split('@')[0] || '';
    const shortComp = companyName.split(/\s+/).slice(-3).join(' ');
    if (localPart && shortComp) {
      const fallbackUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(
        `${localPart} ${shortComp}`
      )}`;
      const res2 = await fastFetchHtml(fallbackUrl, {
        dnsTimeoutMs: 1500,
        headerTimeoutMs: 2500,
        bodyTimeoutMs: 2500,
        maxBytes: 140 * 1024,
        allowInsecureTls: true,
      });
      if (res2.ok && res2.body) {
        return parseDuckDuckGoSnippets(res2.body);
      }
    }
  } catch {
    // Graceful empty fallback
  }
  return [];
}

interface Phase1ItemVerdict {
  id: string;
  verdict: 'VERIFIED_MATCH' | 'CONFIRMED_JUNK' | 'PLAUSIBLE_KEEP' | 'NEED_WEB_SEARCH' | 'SEARCH_WEB';
  reason: string;
}

interface Phase2ItemVerdict {
  id: string;
  verdict: 'VERIFIED_MATCH' | 'WRONG_COMPANY_RENAME' | 'CONFIRMED_JUNK' | 'PLAUSIBLE_KEEP';
  realCompanyName?: string | null;
  reason: string;
}

async function collectServerWebEvidenceAndVerify(
  chunk: Array<{
    id: string;
    email: string;
    companyName: string;
    regionName: string;
    websiteUrl: string | null;
    foundOnUrl: string;
  }>,
  preferredModel: string
): Promise<{ usedModel: string; usedMaskedKey: string; verdicts: Phase2ItemVerdict[] }> {
  const enrichedChunk = await mapWithConcurrency(chunk, 3, async (row) => {
    const targetUrl =
      row.websiteUrl && /^https?:\/\//i.test(row.websiteUrl)
        ? row.websiteUrl
        : row.foundOnUrl && /^https?:\/\//i.test(row.foundOnUrl)
          ? row.foundOnUrl
          : '';
    const [siteEvidence, webSearchSnippets] = await Promise.all([
      targetUrl ? fetchHttpEvidenceSafe(targetUrl, 120 * 1024) : Promise.resolve(''),
      fetchDuckDuckGoEvidenceSafe(row.email, row.companyName),
    ]);
    return {
      id: row.id,
      email: row.email,
      companyName: row.companyName,
      regionName: row.regionName,
      websiteUrl: row.websiteUrl || '',
      foundOnUrl: row.foundOnUrl,
      siteEvidence: siteEvidence || '(Không truy cập được trang gốc)',
      webSearchSnippets:
        webSearchSnippets.length > 0 ? webSearchSnippets : ['(Không có trích dẫn tìm kiếm công khai)'],
    };
  });

  const evidencePrompt = [
    'Bạn là chuyên gia kiểm toán dữ liệu Email doanh nghiệp Việt Nam và FDI.',
    'Dựa vào bằng chứng Web thực tế (siteEvidence và webSearchSnippets) vừa thu thập cho từng cặp Email - Doanh nghiệp dưới đây, hãy phân loại:',
    '- VERIFIED_MATCH: Bằng chứng hoặc ngữ nghĩa cho thấy email thuộc chính doanh nghiệp đang ghi (kể cả viết tắt, phòng ban, thương hiệu phụ hoặc cá nhân/FDI đại diện công ty).',
    '- WRONG_COMPANY_RENAME: Bằng chứng xác định rõ email thuộc công ty KHÁC hợp lệ (hoặc companyName đang là tiêu đề tuyển dụng). Ghi tên công ty đúng vào "realCompanyName".',
    '- CONFIRMED_JUNK: Email gõ sai đuôi rõ ràng (@gmai.com, @gnail.com, @gmial.com, @yaho.com...), chuỗi ký tự localPart rác ngẫu nhiên, tài khoản test@/demo@, dịch vụ mail ảo dùng 1 lần, email đại lý thiết kế web/kế toán dịch vụ đứng tên hộ, tòa soạn báo hoặc cổng pháp luật trung gian. Nếu là lỗi gõ sai tên miền thì ghi rõ tên miền gợi ý sửa trong "reason".',
    '- PLAUSIBLE_KEEP: Email doanh nghiệp/cá nhân bình thường, không có dấu hiệu rác hay mâu thuẫn.',
    'CHỈ TRẢ VỀ MẢNG JSON HỢP LỆ THEO ĐÚNG CẤU TRÚC (không thêm chữ giải thích):',
    '[{"id":"...","verdict":"VERIFIED_MATCH|WRONG_COMPANY_RENAME|CONFIRMED_JUNK|PLAUSIBLE_KEEP","realCompanyName":null,"reason":"lý do ngắn gọn tiếng Việt"}]',
    JSON.stringify(enrichedChunk),
  ].join('\n');

  const manager = getRuntimeState().poolManager;
  let capturedRawKey = '';
  const wrapped = await manager.executeWithFailover(async (slot) => {
    capturedRawKey = slot.rawKey;
    const discoveredModels = await discoverWorkingModels(slot.rawKey).catch(() => [
      preferredModel,
      ...GEMINI_SEED_MODELS,
    ]);
    return callGeminiGenerateWithFallback({
      apiKey: slot.rawKey,
      prompt: evidencePrompt,
      useGoogleSearch: false,
      preferredModel,
      discoveredModels,
      transport: slot.transport,
      persistWorkingModel: true,
    });
  });

  if (capturedRawKey) {
    manager.markReady(capturedRawKey, wrapped.result.transport, wrapped.result.usedModel);
  }

  const verdicts = extractJsonArrayRobust<Phase2ItemVerdict>(
    extractGeminiResponseText(wrapped.result.rawJson)
  );
  return {
    usedModel: wrapped.result.usedModel,
    usedMaskedKey: wrapped.usedMaskedKey,
    verdicts,
  };
}

/**
 * Verifies a batch of suspect emails using the multi-key Gemini pool.
 * Splits work across up to Math.min(readyKeys, 3) parallel sub-batches with instant 429/auth failover.
 */
export async function verifyAuditBatchWithGoogle(
  options: {
    apiKey?: string;
    preferredModel?: string;
    ids?: string[];
    limit?: number;
    enableWebSearch?: boolean;
    fallbackNoSearch?: boolean;
  } = {}
): Promise<GoogleVerifyBatchResult> {
  if (options.apiKey && parseKeyPoolInput(options.apiKey).length > 0) {
    await saveGeminiKeyPool(options.apiKey, 'ADD');
  }

  const pool = await loadGeminiKeyPool();
  if (pool.keys.length === 0) {
    throw new Error(
      'Chưa tìm thấy Google Gemini API Key hợp lệ. Hãy dán khóa (AQ.Ab8... hoặc AIza...) vào khung cấu hình bể khóa.'
    );
  }

  const runtime = getRuntimeState();
  const manager = runtime.poolManager;
  const effectivePreferredModel =
    options.preferredModel &&
    options.preferredModel !== 'AUTO' &&
    !isRetiredOrUnsupportedModel(options.preferredModel) &&
    !runtime.retiredModels.has(normalizeGeminiModelName(options.preferredModel))
      ? normalizeGeminiModelName(options.preferredModel)
      : runtime.lastVerifiedWorkingTextModel &&
          !isRetiredOrUnsupportedModel(runtime.lastVerifiedWorkingTextModel)
        ? runtime.lastVerifiedWorkingTextModel
        : pool.preferredModel;

  const readyCountBefore = manager.getReadyCount();
  const maxBatchAllowed = readyCountBefore >= 2 ? 40 : 25;
  const defaultLimit = readyCountBefore >= 2 ? 36 : 20;
  const batchLimit = Math.min(maxBatchAllowed, Math.max(1, options.limit ?? defaultLimit));
  const enableWebSearch = options.enableWebSearch !== false && !options.fallbackNoSearch;

  let targetIds = (options.ids || []).filter(Boolean).slice(0, batchLimit);
  if (targetIds.length === 0) {
    const scan = await scanDatabaseMismatches();
    targetIds = scan.needsGoogleCheckIds.slice(0, batchLimit);
  }

  if (targetIds.length === 0) {
    return {
      ok: true,
      rateLimited: false,
      retryAfterSeconds: 0,
      partialProcessed: 0,
      processedCount: 0,
      verifiedOkCount: 0,
      suggestRenameCount: 0,
      confirmedJunkCount: 0,
      remainingNeedsCheck: 0,
      usedModel: effectivePreferredModel,
      usedGroundingFallback: false,
      poolSlots: manager.getSnapshots(),
      readyKeysCount: manager.getReadyCount(),
      totalKeysCount: manager.getSize(),
      parallelWorkers: 1,
      results: [],
      logs: [formatTimeLog('[GOOGLE API] Không còn bản ghi nào đang chờ kiểm tra.')],
    };
  }

  const rows = await prisma.businessGmail.findMany({
    where: { id: { in: targetIds } },
  });
  if (rows.length === 0) {
    return {
      ok: true,
      rateLimited: false,
      retryAfterSeconds: 0,
      partialProcessed: 0,
      processedCount: 0,
      verifiedOkCount: 0,
      suggestRenameCount: 0,
      confirmedJunkCount: 0,
      remainingNeedsCheck: 0,
      usedModel: effectivePreferredModel,
      usedGroundingFallback: false,
      poolSlots: manager.getSnapshots(),
      readyKeysCount: manager.getReadyCount(),
      totalKeysCount: manager.getSize(),
      parallelWorkers: 1,
      results: [],
      logs: [],
    };
  }

  const parallelWorkers = Math.min(Math.max(1, readyCountBefore), 3, Math.ceil(rows.length / 5));
  const subBatches: Array<typeof rows> = [];
  const chunkSize = Math.max(1, Math.ceil(rows.length / parallelWorkers));
  for (let i = 0; i < rows.length; i += chunkSize) {
    subBatches.push(rows.slice(i, i + chunkSize));
  }

  const logs: string[] = [];
  const outcomes: GoogleAuditItemOutcome[] = [];
  let usedModel = effectivePreferredModel;
  let usedGroundingFallback = Boolean(options.fallbackNoSearch);
  let sawAllRateLimited = false;

  await Promise.all(
    subBatches.map(async (subRows, workerIdx) => {
      const semanticItems = subRows.map((r) => ({
        id: r.id,
        email: r.email,
        companyName: r.companyName,
        regionName: r.regionName,
        categoryName: r.categoryName,
        websiteUrl: r.websiteUrl || '',
        foundOnUrl: r.foundOnUrl,
      }));

      const semanticPrompt = [
        'Bạn là chuyên gia kiểm toán dữ liệu Email doanh nghiệp Việt Nam và FDI.',
        'Đánh giá chất lượng địa chỉ Email và độ khớp với Tên doanh nghiệp cho từng dòng:',
        '- VERIFIED_MATCH: Email hợp lệ, khớp rõ theo viết tắt/phòng ban tiếng Việt (vkd, hcns, kt, xnk, bhld, mtv...) hoặc đúng tên chủ hộ/cửa hàng cá nhân.',
        '- CONFIRMED_JUNK: Email gõ sai tên miền rõ ràng (@gmai.com, @gnail.com, @gmial.com, @yaho.com...), chuỗi ký tự rác ngẫu nhiên ở localPart, tài khoản test@/demo@, dịch vụ mail ảo dùng 1 lần, email đại lý thiết kế web/kế toán dịch vụ đứng tên hộ, tòa soạn báo, cổng pháp luật hoặc QA/test sàn việc làm. Nếu là lỗi chính tả tên miền thì ghi rõ tên miền gợi ý sửa trong "reason".',
        options.fallbackNoSearch
          ? '- PLAUSIBLE_KEEP: Không có dấu hiệu rác hay mâu thuẫn, email doanh nghiệp/cá nhân bình thường.'
          : '- NEED_WEB_SEARCH: Cần tra cứu trên Web thực tế (tên người Pinyin/nước ngoài FDI, tên thương hiệu sản phẩm khác tên pháp nhân, tên miền lạ, hoặc companyName là tiêu đề tin tuyển dụng).',
        'CHỈ TRẢ VỀ MẢNG JSON HỢP LỆ THEO ĐÚNG CẤU TRÚC (không thêm giải thích):',
        '[{"id":"...","verdict":"VERIFIED_MATCH|CONFIRMED_JUNK|' +
          (options.fallbackNoSearch ? 'PLAUSIBLE_KEEP' : 'NEED_WEB_SEARCH') +
          '","reason":"lý do ngắn tiếng Việt"}]',
        JSON.stringify(semanticItems),
      ].join('\n');

      let phase1Wrapped: Awaited<
        ReturnType<typeof manager.executeWithFailover<{ usedModel: string; rawJson: unknown }>>
      >;
      try {
        phase1Wrapped = await manager.executeWithFailover(async (slot) => {
          const discoveredModels = await discoverWorkingModels(slot.rawKey).catch(() => [
            effectivePreferredModel,
            ...GEMINI_SEED_MODELS,
          ]);
          return callGeminiGenerateWithFallback({
            apiKey: slot.rawKey,
            prompt: semanticPrompt,
            useGoogleSearch: false,
            preferredModel: effectivePreferredModel,
            discoveredModels,
            transport: slot.transport,
            persistWorkingModel: true,
          });
        });
      } catch (err) {
        if (err instanceof GeminiHttpError && err.status === 429) {
          sawAllRateLimited = true;
          return;
        }
        throw err;
      }

      const subModel = phase1Wrapped.result.usedModel;
      usedModel = subModel;
      const phase1Arr = extractJsonArrayRobust<Phase1ItemVerdict>(
        extractGeminiResponseText(phase1Wrapped.result.rawJson)
      );
      const phase1Map = new Map(phase1Arr.map((x) => [x.id, x]));

      const phase1Updates: GoogleAuditItemOutcome[] = [];
      const rowsNeedWeb: typeof subRows = [];

      for (const row of subRows) {
        const v = phase1Map.get(row.id);
        if (!v) {
          if (enableWebSearch) {
            rowsNeedWeb.push(row);
          } else {
            phase1Updates.push({
              id: row.id,
              email: row.email,
              companyName: row.companyName,
              auditStatus: 'GOOGLE_VERIFIED_OK',
              suggestedCompany: null,
              auditNote: `[Ngữ nghĩa - ${subModel} | Key #${phase1Wrapped.usedIndex}] Không phát hiện dấu hiệu sai lệch`,
              usedWebSearch: false,
            });
          }
          continue;
        }

        if (v.verdict === 'NEED_WEB_SEARCH' || v.verdict === 'SEARCH_WEB') {
          if (enableWebSearch) {
            rowsNeedWeb.push(row);
          } else {
            phase1Updates.push({
              id: row.id,
              email: row.email,
              companyName: row.companyName,
              auditStatus: options.fallbackNoSearch ? 'GOOGLE_VERIFIED_OK' : 'NEEDS_GOOGLE_CHECK',
              suggestedCompany: null,
              auditNote: options.fallbackNoSearch
                ? `[Ngữ nghĩa - ${subModel} | Key #${phase1Wrapped.usedIndex}] ${v.reason || 'Email doanh nghiệp hợp lệ'}`
                : v.reason || 'Chờ bật Google Search Grounding để đối chiếu web',
              usedWebSearch: false,
            });
          }
          continue;
        }

        if (v.verdict === 'CONFIRMED_JUNK') {
          phase1Updates.push({
            id: row.id,
            email: row.email,
            companyName: row.companyName,
            auditStatus: 'CONFIRMED_JUNK',
            suggestedCompany: null,
            auditNote: v.reason || 'Gemini Pha 1 xác nhận là email rác / lỗi cú pháp',
            usedWebSearch: false,
          });
        } else {
          phase1Updates.push({
            id: row.id,
            email: row.email,
            companyName: row.companyName,
            auditStatus: 'GOOGLE_VERIFIED_OK',
            suggestedCompany: null,
            auditNote: v.reason || 'Khớp ngữ nghĩa doanh nghiệp Việt Nam',
            usedWebSearch: false,
          });
        }
      }

      if (phase1Updates.length > 0) {
        await prisma.$transaction(async (tx) => {
          for (const up of phase1Updates) {
            await tx.businessGmail.update({
              where: { id: up.id },
              data: {
                auditStatus: up.auditStatus,
                auditNote: up.auditNote,
                suggestedCompany: up.suggestedCompany,
                auditedAt: new Date(),
              },
            });
          }
        });
        outcomes.push(...phase1Updates);
        logs.push(
          formatTimeLog(
            `[LUỒNG ${workerIdx + 1} | Key #${phase1Wrapped.usedIndex} ${phase1Wrapped.usedMaskedKey} - ${subModel}] Đã xử lý ${phase1Updates.length} dòng (cần Web Evidence: ${rowsNeedWeb.length}).`
          )
        );
      }

      // Step B: Grounded Google Search or Server-Side Web Evidence Fallback (chunks of 5)
      for (let i = 0; i < rowsNeedWeb.length; i += 5) {
        const chunk = rowsNeedWeb.slice(i, i + 5);
        const chunkPayloadItems = chunk.map((r) => ({
          id: r.id,
          email: r.email,
          companyName: r.companyName,
          regionName: r.regionName,
          websiteUrl: r.websiteUrl || '',
        }));

        const groundingPrompt = [
          'Dùng công cụ google_search để tra cứu thực tế từng địa chỉ email dưới đây trên Internet.',
          'Với mỗi phần tử, trả về verdict:',
          '- VERIFIED_MATCH: Email hợp lệ thuộc chính doanh nghiệp đang ghi (kể cả cá nhân/Pinyin đại diện FDI hoặc thương hiệu phụ).',
          '- WRONG_COMPANY_RENAME: Email thuộc doanh nghiệp KHÁC hợp lệ (hoặc companyName là tiêu đề tuyển dụng). Ghi tên đúng vào "realCompanyName".',
          '- CONFIRMED_JUNK: Email gõ sai đuôi, rác ngẫu nhiên, test@/demo@, mail ảo dùng 1 lần, đại lý thiết kế web/kế toán, tòa soạn báo hoặc cổng pháp luật.',
          '- PLAUSIBLE_KEEP: Không có dấu hiệu mâu thuẫn hay rác.',
          'CHỈ XUẤT DUY NHẤT 1 MẢNG JSON HỢP LỆ:',
          '[{"id":"...","verdict":"VERIFIED_MATCH|WRONG_COMPANY_RENAME|CONFIRMED_JUNK|PLAUSIBLE_KEEP","realCompanyName":null,"reason":"bằng chứng ngắn gọn tiếng Việt"}]',
          JSON.stringify(chunkPayloadItems),
        ].join('\n');

        let parsedChunkArr: Phase2ItemVerdict[] = [];
        let chunkUsedSearch = false;
        let chunkModel = subModel;

        const canTryNativeSearch = Date.now() >= getRuntimeState().nativeSearchToolCooldownUntil;
        if (canTryNativeSearch) {
          try {
            const gWrapped = await manager.executeWithFailover((slot) =>
              callGeminiGenerateWithFallback({
                apiKey: slot.rawKey,
                prompt: groundingPrompt,
                useGoogleSearch: true,
                preferredModel: subModel,
                transport: slot.transport,
                maxCandidatesToTry: 1,
                persistWorkingModel: false,
              })
            );
            chunkModel = gWrapped.result.usedModel;
            parsedChunkArr = extractJsonArrayRobust<Phase2ItemVerdict>(
              extractGeminiResponseText(gWrapped.result.rawJson)
            );
            if (parsedChunkArr.length > 0) {
              chunkUsedSearch = true;
            }
          } catch {
            getRuntimeState().nativeSearchToolCooldownUntil = Date.now() + NATIVE_SEARCH_COOLDOWN_MS;
          }
        }

        if (!chunkUsedSearch) {
          if (Date.now() >= getRuntimeState().nativeSearchToolCooldownUntil) {
            getRuntimeState().nativeSearchToolCooldownUntil = Date.now() + NATIVE_SEARCH_COOLDOWN_MS;
          }
          usedGroundingFallback = true;
          try {
            const evidenceRes = await collectServerWebEvidenceAndVerify(chunk, chunkModel);
            chunkModel = evidenceRes.usedModel;
            parsedChunkArr = evidenceRes.verdicts;
          } catch (err) {
            if (err instanceof GeminiHttpError && err.status === 429) {
              sawAllRateLimited = true;
              break;
            }
            throw err;
          }
        }

        usedModel = chunkModel;
        const chunkMap = new Map(parsedChunkArr.map((x) => [x.id, x]));
        const chunkUpdates: GoogleAuditItemOutcome[] = [];

        for (const row of chunk) {
          const item = chunkMap.get(row.id);
          if (!item) {
            chunkUpdates.push({
              id: row.id,
              email: row.email,
              companyName: row.companyName,
              auditStatus: 'GOOGLE_VERIFIED_OK',
              suggestedCompany: null,
              auditNote: chunkUsedSearch
                ? `[Google Search - ${chunkModel}] Không ghi nhận mâu thuẫn`
                : `[Web Evidence - ${chunkModel}] Không ghi nhận dấu hiệu sai lệch`,
              usedWebSearch: chunkUsedSearch,
            });
            continue;
          }

          if (item.verdict === 'CONFIRMED_JUNK') {
            chunkUpdates.push({
              id: row.id,
              email: row.email,
              companyName: row.companyName,
              auditStatus: 'CONFIRMED_JUNK',
              suggestedCompany: null,
              auditNote: item.reason || 'Xác nhận là email rác / lỗi tên miền',
              usedWebSearch: chunkUsedSearch,
            });
          } else if (
            item.verdict === 'WRONG_COMPANY_RENAME' &&
            item.realCompanyName &&
            item.realCompanyName.trim().length >= 3 &&
            item.realCompanyName.trim().toLowerCase() !== row.companyName.trim().toLowerCase()
          ) {
            chunkUpdates.push({
              id: row.id,
              email: row.email,
              companyName: row.companyName,
              auditStatus: 'GOOGLE_SUGGEST_RENAME',
              suggestedCompany: item.realCompanyName.trim(),
              auditNote: item.reason || `Tìm thấy công ty thật: ${item.realCompanyName.trim()}`,
              usedWebSearch: chunkUsedSearch,
            });
          } else {
            chunkUpdates.push({
              id: row.id,
              email: row.email,
              companyName: row.companyName,
              auditStatus: 'GOOGLE_VERIFIED_OK',
              suggestedCompany: null,
              auditNote:
                item.reason ||
                (chunkUsedSearch
                  ? `[Google Search - ${chunkModel}] Xác nhận khớp doanh nghiệp`
                  : `[Web Evidence - ${chunkModel}] Xác nhận giữ lại`),
              usedWebSearch: chunkUsedSearch,
            });
          }
        }

        if (chunkUpdates.length > 0) {
          await prisma.$transaction(async (tx) => {
            for (const up of chunkUpdates) {
              await tx.businessGmail.update({
                where: { id: up.id },
                data: {
                  auditStatus: up.auditStatus,
                  auditNote: up.auditNote,
                  suggestedCompany: up.suggestedCompany,
                  auditedAt: new Date(),
                },
              });
            }
          });
          outcomes.push(...chunkUpdates);
          logs.push(
            formatTimeLog(
              `[${chunkUsedSearch ? 'GOOGLE SEARCH' : 'WEB EVIDENCE'} - ${chunkModel}] Đã xác minh ${chunkUpdates.length} email.`
            )
          );
        }
      }
    })
  );

  const afterScan = await scanDatabaseMismatches();
  const retryAfterSeconds = sawAllRateLimited ? manager.getShortestCooldownSeconds() : 0;
  if (sawAllRateLimited) {
    logs.push(
      formatTimeLog(
        `[BỂ KHÓA 429] Tất cả khóa sống đang hồi hạn mức. Chờ ${retryAfterSeconds}s rồi tiếp tục...`
      )
    );
  }

  return {
    ok: true,
    rateLimited: sawAllRateLimited && outcomes.length === 0,
    retryAfterSeconds,
    partialProcessed: outcomes.length,
    processedCount: outcomes.length,
    verifiedOkCount: outcomes.filter((o) => o.auditStatus === 'GOOGLE_VERIFIED_OK').length,
    suggestRenameCount: outcomes.filter((o) => o.auditStatus === 'GOOGLE_SUGGEST_RENAME').length,
    confirmedJunkCount: outcomes.filter((o) => o.auditStatus === 'CONFIRMED_JUNK').length,
    remainingNeedsCheck: afterScan.needsGoogleCheckCount,
    usedModel,
    usedGroundingFallback,
    poolSlots: manager.getSnapshots(),
    readyKeysCount: manager.getReadyCount(),
    totalKeysCount: manager.getSize(),
    parallelWorkers,
    results: outcomes,
    logs,
  };
}
