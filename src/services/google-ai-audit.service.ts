import * as cheerio from 'cheerio';
import { prisma } from '@/lib/prisma';
import { fastFetchHtml, formatTimeLog, sleep } from '@/lib/async-queue';
import { scanDatabaseMismatches } from '@/services/data-audit.service';

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';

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

export const GEMINI_FALLBACK_MODELS = GEMINI_SEED_MODELS;

const APP_KEY_GEMINI_API_KEY = 'gemini_api_key';
const APP_KEY_PREFERRED_MODEL = 'gemini_preferred_model';
const MODEL_CACHE_TTL_MS = 30 * 60 * 1000;
const NATIVE_SEARCH_COOLDOWN_MS = 30 * 60 * 1000;

interface CachedModelsEntry {
  models: string[];
  fetchedAtMs: number;
}

interface GeminiRuntimeState {
  modelsCache: Map<string, CachedModelsEntry>;
  retiredModels: Set<string>;
  lastVerifiedWorkingTextModel: string | null;
  nativeSearchToolCooldownUntil: number;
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
    };
  }
  return globalForGeminiCache.__tv247GeminiRuntimeState;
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

/**
 * Scans all "models/gemini-..." mentions in Google's 404/deprecation message and returns the first valid replacement.
 */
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

export interface GeminiConfigStatus {
  hasSavedKey: boolean;
  hasKey: boolean;
  keyPreview: string | null;
  maskedKey: string | null;
  source: 'DB' | 'ENV' | 'NONE';
  preferredModel: string;
  availableModels: string[];
}

export interface GeminiTestConnectionResult {
  ok: boolean;
  activeModel: string;
  selectedModel: string;
  groundingSupported: boolean;
  availableModels: string[];
  keyPreview: string;
  maskedKey: string;
  message: string;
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

export interface GoogleVerifyBatchResult {
  ok: boolean;
  rateLimited: boolean;
  retryAfterSeconds: number;
  partialProcessed: number;
  processedCount: number;
  verifiedOkCount: number;
  suggestRenameCount: number;
  confirmedJunkCount: number;
  remainingNeedsCheck: number;
  usedModel: string;
  usedGroundingFallback: boolean;
  results: GoogleAuditItemOutcome[];
  logs: string[];
}

export function formatKeyPreview(key: string): string {
  const clean = key.trim();
  if (clean.length <= 8) return '****';
  return `${clean.slice(0, 4)}...${clean.slice(-4)}`;
}

/**
 * Validates that a user-supplied string is a genuine Google AI Studio API Key:
 * printable ASCII only, starts with "AIza", >= 30 chars, and contains NO masked dots or asterisks.
 */
export function isValidRawGeminiApiKey(candidate?: string | null): boolean {
  if (!candidate) return false;
  const trimmed = candidate.trim();
  if (trimmed.length < 30) return false;
  if (!trimmed.startsWith('AIza')) return false;
  if (trimmed.includes('*') || trimmed.includes('\u2022')) return false;
  if (!/^[\x21-\x7E]+$/.test(trimmed)) return false;
  return true;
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
 * Safely resolves the effective Gemini API key.
 * NEVER overwrites the stored DB key if rawInputKey is empty or masked ("••••" / "*").
 * Automatically saves rawInputKey into AppSetting if valid.
 */
export async function resolveValidGeminiApiKey(rawInputKey?: string | null): Promise<{
  apiKey: string | null;
  source: 'INPUT_SAVED' | 'DB' | 'ENV' | 'NONE';
  preferredModel: string;
}> {
  const trimmedInput = rawInputKey?.trim() || '';
  if (isValidRawGeminiApiKey(trimmedInput)) {
    await prisma.appSetting.upsert({
      where: { key: APP_KEY_GEMINI_API_KEY },
      update: { value: trimmedInput },
      create: { key: APP_KEY_GEMINI_API_KEY, value: trimmedInput },
    });
    const prefSetting = await prisma.appSetting.findUnique({
      where: { key: APP_KEY_PREFERRED_MODEL },
    });
    return {
      apiKey: trimmedInput,
      source: 'INPUT_SAVED',
      preferredModel: await resolveCleanPreferredModel(prefSetting?.value),
    };
  }

  const settings = await prisma.appSetting.findMany({
    where: { key: { in: [APP_KEY_GEMINI_API_KEY, APP_KEY_PREFERRED_MODEL] } },
  });
  const byKey = new Map(settings.map((s) => [s.key, s.value]));

  const dbKey = byKey.get(APP_KEY_GEMINI_API_KEY)?.trim() || '';
  const envKey = (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
  const preferredModel = await resolveCleanPreferredModel(byKey.get(APP_KEY_PREFERRED_MODEL));

  if (dbKey && isValidRawGeminiApiKey(dbKey)) {
    return { apiKey: dbKey, source: 'DB', preferredModel };
  }
  if (envKey && isValidRawGeminiApiKey(envKey)) {
    return { apiKey: envKey, source: 'ENV', preferredModel };
  }
  if (dbKey) {
    return { apiKey: dbKey, source: 'DB', preferredModel };
  }
  if (envKey) {
    return { apiKey: envKey, source: 'ENV', preferredModel };
  }
  return { apiKey: null, source: 'NONE', preferredModel };
}

export async function getGeminiConfigStatus(): Promise<GeminiConfigStatus> {
  const resolved = await resolveValidGeminiApiKey(undefined);
  const preview = resolved.apiKey ? formatKeyPreview(resolved.apiKey) : null;
  const sourceOut: 'DB' | 'ENV' | 'NONE' =
    resolved.source === 'INPUT_SAVED' ? 'DB' : resolved.source;
  const availableModels = resolved.apiKey
    ? await discoverWorkingModels(resolved.apiKey).catch(() => [...GEMINI_SEED_MODELS])
    : [...GEMINI_SEED_MODELS];
  return {
    hasSavedKey: Boolean(resolved.apiKey),
    hasKey: Boolean(resolved.apiKey),
    keyPreview: preview,
    maskedKey: preview,
    source: sourceOut,
    preferredModel: resolved.preferredModel,
    availableModels,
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

/**
 * Extracts a JSON array robustly from Gemini responses (including grounding prose or markdown fences)
 * by scanning balanced [ ... ] pairs (skipping grounding citations like [1] or [nguon 1]) or {"results": [...]}.
 */
export function extractJsonArrayRobust<T>(rawText: string): T[] {
  const stripped = rawText
    .replace(/```(?:json)?/gi, '')
    .replace(/```/g, '')
    .trim();

  if (!stripped) return [];

  // Try direct parse first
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

/**
 * Builds Gemini v1beta generateContent payload.
 * CRITICAL: Google API forbids setting responseMimeType/responseSchema when tools=[{google_search:{}}] is active (HTTP 400).
 */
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
 * Dynamically discovers available Gemini 3.x / latest text models supporting generateContent
 * on the user's Gemini account, filtering retired 1.x/2.0/2.5 branches and ranking by score descending.
 */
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
  const listRes = await fetchGeminiWithTimeout(listUrl, { method: 'GET' }, 12000);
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

async function callGeminiGenerateWithFallback(params: {
  apiKey: string;
  prompt: string;
  useGoogleSearch: boolean;
  preferredModel?: string | null;
  discoveredModels?: string[];
  maxCandidatesToTry?: number;
  persistWorkingModel?: boolean;
}): Promise<{ usedModel: string; rawJson: unknown; usedGoogleSearch: boolean }> {
  const runtime = getRuntimeState();
  const retiredSet = runtime.retiredModels;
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
  const bodyPayload = buildGeminiGeneratePayload(params.prompt, params.useGoogleSearch);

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
          headers: { 'Content-Type': 'application/json' },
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
        return { usedModel: model, rawJson, usedGoogleSearch: params.useGoogleSearch };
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

      if (res.status === 401 || res.status === 403) {
        throw new GeminiHttpError(res.status, snippet);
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
        if (queue.length > 0 && (!params.maxCandidatesToTry || tried.size < params.maxCandidatesToTry)) {
          await sleep(400);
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
        if (err.status === 401 || err.status === 403 || (err.status === 400 && !params.useGoogleSearch)) {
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

export async function saveAndTestGeminiKey(
  rawApiKey?: string,
  requestedModel?: string
): Promise<GeminiTestConnectionResult> {
  const resolved = await resolveValidGeminiApiKey(rawApiKey);
  if (!resolved.apiKey) {
    throw new Error('Vui lòng dán Google Gemini API Key hợp lệ (bắt đầu bằng AIza...) để kiểm tra.');
  }

  const cleanRequested =
    requestedModel && requestedModel !== 'AUTO' && !isRetiredOrUnsupportedModel(requestedModel)
      ? normalizeGeminiModelName(requestedModel)
      : undefined;

  const discoveredModels = await discoverWorkingModels(resolved.apiKey, true);
  const ping = await callGeminiGenerateWithFallback({
    apiKey: resolved.apiKey,
    prompt: 'Trả về đúng mảng JSON: [{"status":"OK"}]',
    useGoogleSearch: false,
    preferredModel: cleanRequested,
    discoveredModels,
    persistWorkingModel: true,
  });

  let groundingSupported = false;
  try {
    const probe = await callGeminiGenerateWithFallback({
      apiKey: resolved.apiKey,
      prompt: 'Trả lời đúng mảng JSON: [{"status":"OK"}]',
      useGoogleSearch: true,
      preferredModel: ping.usedModel,
      discoveredModels: [ping.usedModel, ...discoveredModels],
      maxCandidatesToTry: 2,
      persistWorkingModel: false,
    });
    groundingSupported = probe.usedGoogleSearch;
    if (groundingSupported) {
      getRuntimeState().nativeSearchToolCooldownUntil = 0;
    }
  } catch {
    groundingSupported = false;
  }

  const retiredSet = getRetiredModelsSet();
  const availableModels = Array.from(
    new Set([
      ping.usedModel,
      ...discoveredModels.filter((m) => !retiredSet.has(m) && !isRetiredOrUnsupportedModel(m)),
    ])
  );

  const preview = formatKeyPreview(resolved.apiKey);
  return {
    ok: true,
    activeModel: ping.usedModel,
    selectedModel: ping.usedModel,
    groundingSupported,
    availableModels,
    keyPreview: preview,
    maskedKey: preview,
    message: `Kết nối thành công - Model hoạt động: ${ping.usedModel} | Hỗ trợ Google Search: ${
      groundingSupported
        ? 'Có'
        : 'Chuyển sang thu thập Web phía Server + Gemini 3.x (Không bị lỗi 400/404)'
    }`,
  };
}

export const testGeminiConnection = saveAndTestGeminiKey;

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
      const line = [title, snippet].filter(Boolean).join(' — ');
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

async function collectServerWebEvidenceAndVerify(
  chunk: Array<{
    id: string;
    email: string;
    companyName: string;
    regionName: string;
    websiteUrl: string | null;
    foundOnUrl: string;
  }>,
  apiKey: string,
  preferredModel: string,
  discoveredModels: string[]
): Promise<{ usedModel: string; verdicts: Phase2ItemVerdict[] }> {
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
    'Bạn là chuyên gia kiểm toán dữ liệu doanh nghiệp Việt Nam và FDI.',
    'Dựa vào bằng chứng Web thực tế (siteEvidence và webSearchSnippets) vừa thu thập cho từng cặp Email - Doanh nghiệp dưới đây, hãy phân loại:',
    '- VERIFIED_MATCH: Bằng chứng hoặc ngữ nghĩa cho thấy email thuộc chính doanh nghiệp đang ghi (kể cả viết tắt, phòng ban, thương hiệu phụ hoặc cá nhân/FDI đại diện công ty).',
    '- WRONG_COMPANY_RENAME: Bằng chứng xác định rõ email thuộc công ty KHÁC hợp lệ (hoặc companyName đang là tiêu đề tuyển dụng). Ghi tên công ty đúng vào "realCompanyName".',
    '- CONFIRMED_JUNK: Email tòa soạn báo, ban biên tập, cổng pháp luật trung gian, công ty thiết kế web hoặc tài khoản QA/test.',
    '- PLAUSIBLE_KEEP: Email doanh nghiệp/cá nhân bình thường, không có dấu hiệu rác hay mâu thuẫn.',
    'CHỈ TRẢ VỀ MẢNG JSON HỢP LỆ THEO ĐÚNG CẤU TRÚC (không thêm chữ giải thích):',
    '[{"id":"...","verdict":"VERIFIED_MATCH|WRONG_COMPANY_RENAME|CONFIRMED_JUNK|PLAUSIBLE_KEEP","realCompanyName":null,"reason":"lý do ngắn gọn tiếng Việt"}]',
    JSON.stringify(enrichedChunk),
  ].join('\n');

  const callRes = await callGeminiGenerateWithFallback({
    apiKey,
    prompt: evidencePrompt,
    useGoogleSearch: false,
    preferredModel,
    discoveredModels,
    persistWorkingModel: true,
  });

  const verdicts = extractJsonArrayRobust<Phase2ItemVerdict>(
    extractGeminiResponseText(callRes.rawJson)
  );
  return { usedModel: callRes.usedModel, verdicts };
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
  const resolved = await resolveValidGeminiApiKey(options.apiKey);
  if (!resolved.apiKey) {
    throw new Error(
      'Chưa tìm thấy Google Gemini API Key hợp lệ. Hãy dán khóa bắt đầu bằng AIza... vào ô cấu hình.'
    );
  }

  const runtime = getRuntimeState();
  const effectivePreferredModel =
    options.preferredModel &&
    options.preferredModel !== 'AUTO' &&
    !isRetiredOrUnsupportedModel(options.preferredModel) &&
    !runtime.retiredModels.has(normalizeGeminiModelName(options.preferredModel))
      ? normalizeGeminiModelName(options.preferredModel)
      : runtime.lastVerifiedWorkingTextModel &&
          !isRetiredOrUnsupportedModel(runtime.lastVerifiedWorkingTextModel)
        ? runtime.lastVerifiedWorkingTextModel
        : resolved.preferredModel;

  const enableWebSearch = options.enableWebSearch !== false && !options.fallbackNoSearch;
  const batchLimit = Math.min(25, Math.max(1, options.limit ?? 20));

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
      results: [],
      logs: [],
    };
  }

  const discoveredModels = await discoverWorkingModels(resolved.apiKey).catch(() => [
    effectivePreferredModel,
    ...GEMINI_SEED_MODELS,
  ]);

  const logs: string[] = [];
  const outcomes: GoogleAuditItemOutcome[] = [];
  let usedModel = effectivePreferredModel || discoveredModels[0] || DEFAULT_PREFERRED_MODEL;
  let usedGroundingFallback = Boolean(options.fallbackNoSearch);

  // Step A: Fast Semantic Check (1 call for batch of up to 10, no google_search tool)
  const semanticItems = rows.map((r) => ({
    id: r.id,
    email: r.email,
    companyName: r.companyName,
    regionName: r.regionName,
    categoryName: r.categoryName,
    websiteUrl: r.websiteUrl || '',
    foundOnUrl: r.foundOnUrl,
  }));

  const semanticPrompt = [
    'Bạn là chuyên gia kiểm toán dữ liệu doanh nghiệp Việt Nam và FDI.',
    'Đánh giá từng cặp Email - Tên doanh nghiệp sau đây:',
    '- VERIFIED_MATCH: Khớp rõ theo viết tắt/phòng ban tiếng Việt (vkd, hcns, kt, xnk, bhld, mtv...) hoặc đúng tên chủ hộ/cửa hàng cá nhân.',
    '- CONFIRMED_JUNK: Chắc chắn 100% email rác hệ thống, QA/test sàn việc làm, tòa soạn báo, cổng pháp luật hoặc công ty thiết kế web.',
    options.fallbackNoSearch
      ? '- PLAUSIBLE_KEEP: Không có dấu hiệu rác hay mâu thuẫn, email doanh nghiệp/cá nhân bình thường.'
      : '- NEED_WEB_SEARCH: Cần tra cứu trên Google Search thực tế (tên người Pinyin/nước ngoài FDI, tên thương hiệu sản phẩm khác tên pháp nhân, tên miền lạ, hoặc companyName là tiêu đề tin tuyển dụng).',
    'CHỈ TRẢ VỀ MẢNG JSON HỢP LỆ THEO ĐÚNG CẤU TRÚC (không thêm giải thích):',
    '[{"id":"...","verdict":"VERIFIED_MATCH|CONFIRMED_JUNK|' +
      (options.fallbackNoSearch ? 'PLAUSIBLE_KEEP' : 'NEED_WEB_SEARCH') +
      '","reason":"lý do ngắn tiếng Việt"}]',
    JSON.stringify(semanticItems),
  ].join('\n');

  let phase1Call: { usedModel: string; rawJson: unknown };
  try {
    phase1Call = await callGeminiGenerateWithFallback({
      apiKey: resolved.apiKey,
      prompt: semanticPrompt,
      useGoogleSearch: false,
      preferredModel: effectivePreferredModel,
      discoveredModels,
      persistWorkingModel: true,
    });
  } catch (err) {
    if (err instanceof GeminiHttpError && err.status === 429) {
      const afterPartialScan = await scanDatabaseMismatches();
      logs.push(
        formatTimeLog(
          '[GEMINI 429] Chạm giới hạn tốc độ RPM miễn phí (HTTP 429). Tự động chờ 15 giây rồi chạy tiếp...'
        )
      );
      return {
        ok: true,
        rateLimited: true,
        retryAfterSeconds: 15,
        partialProcessed: 0,
        processedCount: 0,
        verifiedOkCount: 0,
        suggestRenameCount: 0,
        confirmedJunkCount: 0,
        remainingNeedsCheck: afterPartialScan.needsGoogleCheckCount,
        usedModel,
        usedGroundingFallback,
        results: [],
        logs,
      };
    }
    throw err;
  }
  usedModel = phase1Call.usedModel;
  const phase1Arr = extractJsonArrayRobust<Phase1ItemVerdict>(
    extractGeminiResponseText(phase1Call.rawJson)
  );
  const phase1Map = new Map(phase1Arr.map((x) => [x.id, x]));

  const phase1Updates: GoogleAuditItemOutcome[] = [];
  const rowsNeedWeb: typeof rows = [];

  for (const row of rows) {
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
          auditNote: `[Ngữ nghĩa - ${usedModel}] Không phát hiện dấu hiệu sai lệch`,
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
            ? `[Ngữ nghĩa - ${usedModel}] ${v.reason || 'Email doanh nghiệp hợp lệ'}`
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
        auditNote: v.reason || 'Gemini Pha 1 xác nhận là email rác hệ thống',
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
        `[PHA 1 NGỮ NGHĨA - ${usedModel}] Đã xử lý ${phase1Updates.length} dòng (cần tra Web Search: ${rowsNeedWeb.length} dòng).`
      )
    );
  }

  // Step B: Grounded Google Search or Immortal Server-Side Web Evidence Fallback (chunks of 5)
  let loggedDowngradeNotice = false;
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
      'Dùng công cụ google_search để tra cứu thực tế từng địa chỉ email dưới đây trên Internet (hồ sơ mã số thuế, trang vàng, website công ty, bài đăng tuyển dụng).',
      'Với mỗi phần tử, trả về verdict:',
      '- VERIFIED_MATCH: Google cho thấy email này thuộc về chính doanh nghiệp đang ghi (kể cả email cá nhân/Pinyin của người đại diện pháp luật FDI hoặc thương hiệu sản phẩm thuộc công ty đó).',
      '- WRONG_COMPANY_RENAME: Google tìm thấy email này thuộc doanh nghiệp/công ty KHÁC hợp lệ (hoặc companyName đang là tiêu đề tuyển dụng). Ghi tên công ty đúng vào "realCompanyName".',
      '- CONFIRMED_JUNK: Google xác nhận email là tòa soạn báo, ban biên tập, cổng pháp luật, đơn vị thiết kế web hoặc tài khoản QA/test.',
      '- PLAUSIBLE_KEEP: Không có dấu hiệu mâu thuẫn hay rác trung gian trên Google.',
      'QUAN TRỌNG: Chỉ xuất ra DUY NHẤT 1 mảng JSON hợp lệ theo định dạng sau, không viết chữ thừa bên ngoài:',
      '[{"id":"...","verdict":"VERIFIED_MATCH|WRONG_COMPANY_RENAME|CONFIRMED_JUNK|PLAUSIBLE_KEEP","realCompanyName":null,"reason":"bằng chứng ngắn gọn tiếng Việt"}]',
      JSON.stringify(chunkPayloadItems),
    ].join('\n');

    let parsedChunkArr: Phase2ItemVerdict[] = [];
    let chunkUsedSearch = false;

    const canTryNativeSearch = Date.now() >= getRuntimeState().nativeSearchToolCooldownUntil;
    if (canTryNativeSearch) {
      try {
        const groundingCall = await callGeminiGenerateWithFallback({
          apiKey: resolved.apiKey,
          prompt: groundingPrompt,
          useGoogleSearch: true,
          preferredModel: usedModel,
          discoveredModels,
          maxCandidatesToTry: 2,
          persistWorkingModel: false,
        });
        usedModel = groundingCall.usedModel;
        parsedChunkArr = extractJsonArrayRobust<Phase2ItemVerdict>(
          extractGeminiResponseText(groundingCall.rawJson)
        );
        if (parsedChunkArr.length > 0) {
          chunkUsedSearch = true;
        }
      } catch {
        // Any native search failure (400/403/404/429/timeout) activates 30m cooldown and triggers Step 2B
        getRuntimeState().nativeSearchToolCooldownUntil = Date.now() + NATIVE_SEARCH_COOLDOWN_MS;
      }
    }

    if (!chunkUsedSearch) {
      if (Date.now() >= getRuntimeState().nativeSearchToolCooldownUntil) {
        getRuntimeState().nativeSearchToolCooldownUntil = Date.now() + NATIVE_SEARCH_COOLDOWN_MS;
      }
      usedGroundingFallback = true;
      if (!loggedDowngradeNotice) {
        logs.push(
          formatTimeLog(
            `[Đối chiếu Web] Tool google_search trực tiếp bị giới hạn trên tài khoản -> Đã tự chuyển sang thu thập bằng chứng Web phía Server + ${usedModel}`
          )
        );
        loggedDowngradeNotice = true;
      }

      try {
        const evidenceRes = await collectServerWebEvidenceAndVerify(
          chunk,
          resolved.apiKey,
          usedModel,
          discoveredModels
        );
        usedModel = evidenceRes.usedModel;
        parsedChunkArr = evidenceRes.verdicts;
      } catch (err) {
        const status = err instanceof GeminiHttpError ? err.status : 500;
        if (status === 429) {
          const afterPartialScan = await scanDatabaseMismatches();
          logs.push(
            formatTimeLog(
              '[GEMINI 429] Chạm giới hạn tốc độ RPM ở bước Web Evidence (HTTP 429). Tự động chờ 15 giây rồi chạy tiếp...'
            )
          );
          return {
            ok: true,
            rateLimited: true,
            retryAfterSeconds: 15,
            partialProcessed: outcomes.length,
            processedCount: outcomes.length,
            verifiedOkCount: outcomes.filter((o) => o.auditStatus === 'GOOGLE_VERIFIED_OK').length,
            suggestRenameCount: outcomes.filter((o) => o.auditStatus === 'GOOGLE_SUGGEST_RENAME')
              .length,
            confirmedJunkCount: outcomes.filter((o) => o.auditStatus === 'CONFIRMED_JUNK').length,
            remainingNeedsCheck: afterPartialScan.needsGoogleCheckCount,
            usedModel,
            usedGroundingFallback,
            results: outcomes,
            logs,
          };
        }
        throw err;
      }
    }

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
            ? `[Google Search - ${usedModel}] Không ghi nhận mâu thuẫn`
            : `[Web Evidence - ${usedModel}] Không ghi nhận dấu hiệu sai lệch`,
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
          auditNote: item.reason || 'Xác nhận là email rác / cổng trung gian',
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
              ? `[Google Search - ${usedModel}] Xác nhận khớp doanh nghiệp`
              : `[Web Evidence - ${usedModel}] Xác nhận giữ lại`),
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
          `[${chunkUsedSearch ? 'GOOGLE SEARCH' : 'WEB EVIDENCE'} - ${usedModel}] Đã xác minh ${chunkUpdates.length} email.`
        )
      );
    }
  }

  const afterScan = await scanDatabaseMismatches();
  return {
    ok: true,
    rateLimited: false,
    retryAfterSeconds: 0,
    partialProcessed: outcomes.length,
    processedCount: outcomes.length,
    verifiedOkCount: outcomes.filter((o) => o.auditStatus === 'GOOGLE_VERIFIED_OK').length,
    suggestRenameCount: outcomes.filter((o) => o.auditStatus === 'GOOGLE_SUGGEST_RENAME').length,
    confirmedJunkCount: outcomes.filter((o) => o.auditStatus === 'CONFIRMED_JUNK').length,
    remainingNeedsCheck: afterScan.needsGoogleCheckCount,
    usedModel,
    usedGroundingFallback,
    results: outcomes,
    logs,
  };
}
