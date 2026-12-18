import { prisma } from '@/lib/prisma';
import { formatTimeLog, sleep } from '@/lib/async-queue';
import { scanDatabaseMismatches } from '@/services/data-audit.service';

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';

export const DEFAULT_PREFERRED_MODEL = 'gemini-3.8-flash';

export const GEMINI_SEED_MODELS = [
  'gemini-3.8-flash',
  'gemini-3.8-flash-lite',
  'gemini-3.5-flash',
  'gemini-3.1-flash-lite',
  'gemini-3.1-flash-lite-preview',
  'gemini-3.0-flash',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
] as const;

export const GEMINI_FALLBACK_MODELS = GEMINI_SEED_MODELS;

const APP_KEY_GEMINI_API_KEY = 'gemini_api_key';
const APP_KEY_PREFERRED_MODEL = 'gemini_preferred_model';
const MODEL_CACHE_TTL_MS = 30 * 60 * 1000;

interface CachedModelsEntry {
  models: string[];
  fetchedAtMs: number;
}

const globalForGeminiCache = globalThis as unknown as {
  __tv247GeminiModelsCache?: Map<string, CachedModelsEntry>;
  __tv247GeminiRetiredModels?: Set<string>;
};

function getModelsCache(): Map<string, CachedModelsEntry> {
  if (!globalForGeminiCache.__tv247GeminiModelsCache) {
    globalForGeminiCache.__tv247GeminiModelsCache = new Map();
  }
  return globalForGeminiCache.__tv247GeminiModelsCache;
}

function getRetiredModelsSet(): Set<string> {
  if (!globalForGeminiCache.__tv247GeminiRetiredModels) {
    globalForGeminiCache.__tv247GeminiRetiredModels = new Set();
  }
  return globalForGeminiCache.__tv247GeminiRetiredModels;
}

export function normalizeGeminiModelName(modelName?: string | null): string {
  return (modelName || '').trim().replace(/^models\//i, '');
}

/**
 * Rejects retired 1.x / 2.0 branches, legacy bison/vision aliases, and non-text specialized models.
 */
export function isRetiredOrUnsupportedModel(modelName?: string | null): boolean {
  const clean = normalizeGeminiModelName(modelName);
  if (!clean) return true;
  if (/^gemini-(1\.0|1\.5|2\.0)(?:[-.]|$)/i.test(clean)) return true;
  if (/(gemini-pro-vision|chat-bison|text-bison)/i.test(clean)) return true;
  if (/(tts|image|imagen|veo|embedding|aqa|audio|robotics|computer-use|live|learnlm|thinking)/i.test(clean)) {
    return true;
  }
  const verMatch = clean.match(/^gemini-(\d+)(?:\.(\d+))?(?:[-.]|$)/i);
  if (verMatch) {
    const major = Number(verMatch[1]);
    const minor = verMatch[2] ? Number(verMatch[2]) : 0;
    if (major < 2 || (major === 2 && minor < 5)) return true;
  }
  return false;
}

/**
 * Scores Gemini text models by major/minor version descending, favoring flash/flash-lite and stable releases.
 */
export function rankGeminiModelScore(modelName: string): number {
  const clean = normalizeGeminiModelName(modelName);
  if (isRetiredOrUnsupportedModel(clean)) return -1;

  const match = clean.match(/^gemini-(\d+)(?:\.(\d+))?-(flash-lite|flash|pro)(.*)$/i);
  if (match) {
    const major = Number(match[1]);
    const minor = match[2] ? Number(match[2]) : 0;
    if (major < 2 || (major === 2 && minor < 5)) return -1;

    const tier = match[3].toLowerCase();
    const suffix = (match[4] || '').toLowerCase();
    let score = major * 1000 + minor * 100;
    if (tier === 'flash' || tier === 'flash-lite') score += 50;
    if (tier === 'flash') score += 5;
    if (!/(exp|preview|experimental)/i.test(suffix)) score += 20;
    return score;
  }

  return 10;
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
 * Dynamically discovers available Flash / Flash-Lite models supporting generateContent
 * on the user's Gemini account, filtering retired 1.x/2.0 branches and ranking by version descending.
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
  persistWorkingModel?: boolean;
}): Promise<{ usedModel: string; rawJson: unknown; usedGoogleSearch: boolean }> {
  const retiredSet = getRetiredModelsSet();
  const initialSeeds: string[] = [];

  const prefClean =
    params.preferredModel && params.preferredModel !== 'AUTO'
      ? normalizeGeminiModelName(params.preferredModel)
      : '';
  if (prefClean && !isRetiredOrUnsupportedModel(prefClean) && !retiredSet.has(prefClean)) {
    initialSeeds.push(prefClean);
  }
  for (const m of params.discoveredModels || []) {
    const clean = normalizeGeminiModelName(m);
    if (clean && !isRetiredOrUnsupportedModel(clean) && !retiredSet.has(clean)) {
      initialSeeds.push(clean);
    }
  }
  for (const fallback of [DEFAULT_PREFERRED_MODEL, 'gemini-2.5-flash', 'gemini-2.5-flash-lite']) {
    if (!retiredSet.has(fallback)) initialSeeds.push(fallback);
  }

  const queue = Array.from(new Set(initialSeeds));
  const tried = new Set<string>();
  const toolUnsupportedCandidates: string[] = [];
  const bodyPayload = buildGeminiGeneratePayload(params.prompt, params.useGoogleSearch);

  let lastStatus = 500;
  let lastDetail = 'Không thể kết nối Google Gemini API';

  while (queue.length > 0) {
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
      lastStatus = res.status;
      lastDetail = errText.slice(0, 320) || res.statusText;

      if (res.status === 401 || res.status === 403) {
        throw new GeminiHttpError(res.status, lastDetail);
      }

      if (
        res.status === 404 ||
        /(no longer available|not found|is deprecated)/i.test(errText)
      ) {
        retiredSet.add(model);
        const suggested = extractSuggestedModelFromError(errText, model);
        if (suggested && !tried.has(suggested)) {
          queue.unshift(suggested);
        }
        if (queue.length > 0) {
          await sleep(150);
          continue;
        }
      }

      if (res.status === 400) {
        if (params.useGoogleSearch) {
          toolUnsupportedCandidates.push(model);
          if (queue.length > 0) {
            await sleep(120);
            continue;
          }
          break;
        }
        throw new GeminiHttpError(res.status, lastDetail);
      }

      if (res.status === 429 || res.status === 503 || res.status === 500) {
        if (queue.length > 0) {
          await sleep(res.status === 429 ? 800 : 250);
          continue;
        }
      }

      throw new GeminiHttpError(res.status, lastDetail);
    } catch (err) {
      if (err instanceof GeminiHttpError) {
        if (err.status === 401 || err.status === 403 || (err.status === 400 && !params.useGoogleSearch)) {
          throw err;
        }
        lastStatus = err.status;
        lastDetail = err.rawDetail;
      } else {
        lastDetail = err instanceof Error ? err.message : String(err);
      }

      if (queue.length > 0) {
        await sleep(300);
        continue;
      }
    }
  }

  // If google_search tool was rejected (HTTP 400) on all live models, downgrade gracefully to pure semantic mode
  if (params.useGoogleSearch && toolUnsupportedCandidates.length > 0) {
    const semanticFallback = await callGeminiGenerateWithFallback({
      apiKey: params.apiKey,
      prompt: params.prompt,
      useGoogleSearch: false,
      preferredModel: toolUnsupportedCandidates[0],
      discoveredModels: [...toolUnsupportedCandidates, ...(params.discoveredModels || [])],
      persistWorkingModel: params.persistWorkingModel,
    });
    return {
      usedModel: semanticFallback.usedModel,
      rawJson: semanticFallback.rawJson,
      usedGoogleSearch: false,
    };
  }

  throw new GeminiHttpError(lastStatus, lastDetail);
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
      persistWorkingModel: false,
    });
    groundingSupported = probe.usedGoogleSearch;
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
      groundingSupported ? 'Có' : 'Hạn chế (sẽ dùng Phân tích Ngữ nghĩa)'
    }`,
  };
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

  const effectivePreferredModel =
    options.preferredModel &&
    options.preferredModel !== 'AUTO' &&
    !isRetiredOrUnsupportedModel(options.preferredModel) &&
    !getRetiredModelsSet().has(normalizeGeminiModelName(options.preferredModel))
      ? normalizeGeminiModelName(options.preferredModel)
      : resolved.preferredModel;

  const enableWebSearch = options.enableWebSearch !== false && !options.fallbackNoSearch;
  const batchLimit = Math.min(15, Math.max(1, options.limit ?? 10));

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
    if (!v) continue; // Do not corrupt omitted rows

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

  // Step B: Grounded Google Search pass (chunks of 4, STRICTLY NO responseMimeType)
  for (let i = 0; i < rowsNeedWeb.length; i += 4) {
    const chunk = rowsNeedWeb.slice(i, i + 4);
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
    let chunkUsedSearch = true;

    try {
      const groundingCall = await callGeminiGenerateWithFallback({
        apiKey: resolved.apiKey,
        prompt: groundingPrompt,
        useGoogleSearch: true,
        preferredModel: usedModel,
        discoveredModels,
        persistWorkingModel: true,
      });
      usedModel = groundingCall.usedModel;
      chunkUsedSearch = groundingCall.usedGoogleSearch;
      if (!chunkUsedSearch) {
        usedGroundingFallback = true;
        logs.push(
          formatTimeLog(
            `[HẠ BẬC NGỮ NGHĨA - ${usedModel}] Model không hỗ trợ tool google_search -> đã tự động chuyển sang Phân tích Ngữ nghĩa.`
          )
        );
      }
      parsedChunkArr = extractJsonArrayRobust<Phase2ItemVerdict>(
        extractGeminiResponseText(groundingCall.rawJson)
      );
    } catch (err) {
      const status = err instanceof GeminiHttpError ? err.status : 500;
      const errMsg = err instanceof Error ? err.message : String(err);

      // 429 on google_search: ask client to count down 15s (unless caller already retried with fallbackNoSearch)
      if (status === 429) {
        const afterPartialScan = await scanDatabaseMismatches();
        logs.push(
          formatTimeLog(
            `[GOOGLE SEARCH 429] Chạm giới hạn tốc độ Grounding (HTTP 429). Sẽ thử lại sau 15 giây...`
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

      // HTTP 400 (unsupported grounding tool on key/model) -> downgrade gracefully to semantic check
      if (status === 400) {
        chunkUsedSearch = false;
        usedGroundingFallback = true;
        logs.push(
          formatTimeLog(
            `[HẠ BẬC NGỮ NGHĨA] Tài khoản/Model chưa hỗ trợ tool google_search (${errMsg.slice(
              0,
              90
            )}) -> tự động chuyển sang Phân tích Ngữ nghĩa.`
          )
        );
        const fallbackPrompt = [
          'Phân tích ngữ nghĩa từng cặp Email - Tên doanh nghiệp (do công cụ Web Search không khả dụng).',
          'Chỉ chọn CONFIRMED_JUNK nếu chắc chắn là email tòa soạn, cổng pháp luật, web agency hoặc tài khoản test.',
          'Trả về mảng JSON: [{"id":"...","verdict":"VERIFIED_MATCH|CONFIRMED_JUNK|PLAUSIBLE_KEEP","realCompanyName":null,"reason":"ngắn gọn tiếng Việt"}]',
          JSON.stringify(chunkPayloadItems),
        ].join('\n');
        const fallbackCall = await callGeminiGenerateWithFallback({
          apiKey: resolved.apiKey,
          prompt: fallbackPrompt,
          useGoogleSearch: false,
          preferredModel: usedModel,
          discoveredModels,
          persistWorkingModel: true,
        });
        usedModel = fallbackCall.usedModel;
        parsedChunkArr = extractJsonArrayRobust<Phase2ItemVerdict>(
          extractGeminiResponseText(fallbackCall.rawJson)
        );
      } else {
        throw err;
      }
    }

    const chunkMap = new Map(parsedChunkArr.map((x) => [x.id, x]));
    const chunkUpdates: GoogleAuditItemOutcome[] = [];

    for (const row of chunk) {
      const item = chunkMap.get(row.id);
      if (!item) continue; // Keep omitted row untouched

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
          auditNote: item.reason || `Google tìm thấy công ty thật: ${item.realCompanyName.trim()}`,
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
              ? 'Google Search xác nhận khớp doanh nghiệp / không mâu thuẫn'
              : 'Phân tích ngữ nghĩa xác nhận giữ lại'),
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
          `[${chunkUsedSearch ? 'GOOGLE SEARCH' : 'NGỮ NGHĨA'} - ${usedModel}] Đã xác minh ${chunkUpdates.length} email.`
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
