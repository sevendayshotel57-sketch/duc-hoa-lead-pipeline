import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { ensureSqliteWalMode, prisma } from '@/lib/prisma';
import { DynamicWorkerQueue, PerHostLimiter, formatTimeLog, sleep } from '@/lib/async-queue';
import { isDomainEqualOrSubdomain } from '@/lib/entity-email-guard';
import {
  DIRECTORY_DOMAINS,
  DISPOSABLE_EMAIL_DOMAINS,
  PUBLIC_FREE_EMAIL_DOMAINS,
  REPUTABLE_MAIL_PROVIDERS,
  SCRAPE_ARTIFACT_EXTENSIONS,
  SCRAPE_ARTIFACT_REGEXES,
  SES_REASON_CODES,
  SES_REASON_LABELS,
  SES_SAFE_LIMITS,
  STRICT_TIER1_MAIL_PROVIDERS,
  SYSTEM_ROLE_PREFIXES,
  TYPO_DOMAINS,
  TYPO_TLDS,
  isLegacyVnIspDomain,
  isTechnicalBlockedDomain,
  matchesParkingPattern,
  type SesReasonCode,
  type SesTierCode,
} from '@/config/email-filter-rules';
import {
  SmtpLineReader,
  detectMailProviderFromMx,
  isLoopbackOrPrivateHostOrIp,
} from '@/services/gmail-verifier.service';
import {
  loadExclusionLookup,
  normalizeStrictEmail,
  type ExclusionLookup,
} from '@/services/ses-exclusion.service';
import {
  createSesSnapshot,
  logRollbackInstructions,
} from '@/services/ses-snapshot.service';
import type {
  Port25ProbeResult,
  SesReasonStat,
  SesSafeJobStatus,
} from '@/types/tv247';

const sesDnsResolver = new dns.promises.Resolver();
try {
  sesDnsResolver.setServers(SES_SAFE_LIMITS.dnsServers);
} catch {
  // Fallback to default OS resolver
}

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  promise.catch(() => {});
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timeout ${ms}ms`)), ms);
    promise
      .then((v) => {
        clearTimeout(timer);
        resolve(v);
      })
      .catch((e) => {
        clearTimeout(timer);
        reject(e);
      });
  });
}

async function dnsWithRetry<T>(
  fn: () => Promise<T>,
  label: string,
  timeoutMs: number = SES_SAFE_LIMITS.dnsTimeoutMs
): Promise<T> {
  let lastErr: unknown;
  const maxAttempts = 1 + SES_SAFE_LIMITS.dnsRetryCount;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      return await withTimeout(fn(), timeoutMs, label);
    } catch (err) {
      lastErr = err;
      const code = String((err as NodeJS.ErrnoException)?.code || '').toUpperCase();
      // Do not retry definite non-existence
      if (code === 'ENOTFOUND' || code === 'NXDOMAIN' || code === 'ENODATA') {
        throw err;
      }
      if (attempt < maxAttempts - 1) {
        await sleep(SES_SAFE_LIMITS.dnsRetryDelayMs);
      }
    }
  }
  throw lastErr;
}

// ============================================================================
// Pure Tier 1–3 Evaluators (Reusable for Unit Tests & Defense-in-Depth Export)
// ============================================================================

export function isGibberishGmailLocal(localPart: string): boolean {
  const dotless = localPart.replace(/\./g, '');
  if (
    dotless.length < SES_SAFE_LIMITS.gmailMinLocalLength ||
    dotless.length > SES_SAFE_LIMITS.gmailMaxLocalLength
  ) {
    return true;
  }
  if (!/^[a-z0-9.]+$/.test(localPart)) return true;
  if (localPart.startsWith('.') || localPart.endsWith('.') || localPart.includes('..')) {
    return true;
  }
  // Reject obvious repeated-char spam (e.g. aaaaaaaa@gmail.com, 00000000@gmail.com)
  if (/^(.)\1{5,}$/.test(dotless)) return true;
  // Reject pure UUID/hex-like strings (>= 20 hex chars)
  if (/^[0-9a-f]{20,}$/.test(dotless)) return true;
  return false;
}

export function validateStrictRfc5322(email: string): {
  valid: boolean;
  localPart: string;
  domain: string;
  reason?: string;
} {
  if (!email || email.length > 254) {
    return { valid: false, localPart: '', domain: '', reason: 'Độ dài email vượt giới hạn RFC' };
  }
  const atIdx = email.indexOf('@');
  if (atIdx <= 0 || atIdx !== email.lastIndexOf('@')) {
    return { valid: false, localPart: '', domain: '', reason: 'Thiếu hoặc dư ký tự @' };
  }
  const localPart = email.slice(0, atIdx);
  const domain = email.slice(atIdx + 1);

  if (localPart.length < 1 || localPart.length > 64) {
    return { valid: false, localPart, domain, reason: 'Local-part không hợp lệ (1-64 ký tự)' };
  }
  if (localPart.startsWith('.') || localPart.endsWith('.') || localPart.includes('..')) {
    return { valid: false, localPart, domain, reason: 'Dấu chấm sai vị trí ở local-part' };
  }
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(localPart)) {
    return { valid: false, localPart, domain, reason: 'Ký tự không hợp lệ trong local-part' };
  }

  if (domain.length < 4 || domain.length > 253 || domain.includes('..')) {
    return { valid: false, localPart, domain, reason: 'Độ dài hoặc cấu trúc domain không hợp lệ' };
  }
  const labels = domain.split('.');
  if (labels.length < 2) {
    return { valid: false, localPart, domain, reason: 'Domain thiếu phần mở rộng TLD' };
  }
  for (const label of labels) {
    if (
      label.length < 1 ||
      label.length > 63 ||
      label.startsWith('-') ||
      label.endsWith('-') ||
      !/^[a-z0-9-]+$/.test(label)
    ) {
      return { valid: false, localPart, domain, reason: `Nhãn domain "${label}" sai chuẩn RFC` };
    }
  }
  const tld = labels[labels.length - 1];
  if (tld.length < 2 || !/^[a-z]+$/.test(tld)) {
    return { valid: false, localPart, domain, reason: `TLD "${tld}" phải có >= 2 chữ cái` };
  }

  return { valid: true, localPart, domain };
}

export function isScrapeArtifactEmail(email: string, domain: string): boolean {
  const lower = email.toLowerCase();
  if (SCRAPE_ARTIFACT_EXTENSIONS.some((ext) => lower.endsWith(ext) || lower.includes(`${ext}?`))) {
    return true;
  }
  if (SCRAPE_ARTIFACT_REGEXES.some((rx) => rx.test(lower) || rx.test(domain))) {
    return true;
  }
  if (isTechnicalBlockedDomain(domain)) return true;
  return false;
}

export function isSystemRoleLocalPart(localPart: string): boolean {
  const lower = localPart.toLowerCase();
  if (SYSTEM_ROLE_PREFIXES.has(lower)) return true;
  // Match exact prefix followed by delimiter (e.g. noreply-abc, bounce+123)
  for (const prefix of SYSTEM_ROLE_PREFIXES) {
    if (
      lower.startsWith(`${prefix}.`) ||
      lower.startsWith(`${prefix}-`) ||
      lower.startsWith(`${prefix}_`) ||
      lower.startsWith(`${prefix}+`)
    ) {
      return true;
    }
  }
  return false;
}

export function isTypoDomainOrTld(domain: string): boolean {
  const d = domain.toLowerCase().trim();
  if (TYPO_DOMAINS.has(d)) return true;
  const tld = d.split('.').pop() || '';
  if (TYPO_TLDS.has(tld)) return true;
  return false;
}

export interface LocalTier1To3Input {
  rawEmail: string;
  auditStatus?: string | null;
  exclusionLookup?: ExclusionLookup;
  seenNormalizedEmails?: Set<string>;
}

export interface LocalTier1To3Result {
  normalizedEmail: string;
  domain: string;
  rejected: boolean;
  reasonCode: SesReasonCode | null;
  reasonNote: string | null;
  isLegacyVnIsp: boolean;
  isPublicFree: boolean;
  isGmail: boolean;
  isDomainPenalizedBounceCluster: boolean;
  domainBounceCount: number;
}

export function evaluateTiers1To3(input: LocalTier1To3Input): LocalTier1To3Result {
  const normalized = normalizeStrictEmail(input.rawEmail);
  const atIdx = normalized.lastIndexOf('@');
  const domain = atIdx > 0 ? normalized.slice(atIdx + 1) : '';
  const localPart = atIdx > 0 ? normalized.slice(0, atIdx) : '';

  const baseResult: LocalTier1To3Result = {
    normalizedEmail: normalized,
    domain,
    rejected: false,
    reasonCode: null,
    reasonNote: null,
    isLegacyVnIsp: isLegacyVnIspDomain(domain),
    isPublicFree: PUBLIC_FREE_EMAIL_DOMAINS.has(domain),
    isGmail: domain === 'gmail.com' || domain === 'googlemail.com',
    isDomainPenalizedBounceCluster: false,
    domainBounceCount: 0,
  };

  // Tier 1: Hard Bounce & Sent History exclusion
  if (input.exclusionLookup) {
    if (input.exclusionLookup.hardBounceSet.has(normalized)) {
      return {
        ...baseResult,
        rejected: true,
        reasonCode: SES_REASON_CODES.DEAD_EXCLUDED_HARD_BOUNCE,
        reasonNote: SES_REASON_LABELS.DEAD_EXCLUDED_HARD_BOUNCE.label,
      };
    }
    if (input.exclusionLookup.sentSet.has(normalized)) {
      return {
        ...baseResult,
        rejected: true,
        reasonCode: SES_REASON_CODES.DEAD_EXCLUDED_SENT,
        reasonNote: SES_REASON_LABELS.DEAD_EXCLUDED_SENT.label,
      };
    }
    if (domain && !PUBLIC_FREE_EMAIL_DOMAINS.has(domain)) {
      const bounceCount = input.exclusionLookup.penalizedDomainMap.get(domain) || 0;
      if (bounceCount >= SES_SAFE_LIMITS.hardBounceDomainThreshold) {
        baseResult.isDomainPenalizedBounceCluster = true;
        baseResult.domainBounceCount = bounceCount;
      }
    }
  }

  // Tier 1: Duplicate check after strict normalization
  if (input.seenNormalizedEmails) {
    if (input.seenNormalizedEmails.has(normalized)) {
      return {
        ...baseResult,
        rejected: true,
        reasonCode: SES_REASON_CODES.DEAD_DUPLICATE_IN_DB,
        reasonNote: SES_REASON_LABELS.DEAD_DUPLICATE_IN_DB.label,
      };
    }
    input.seenNormalizedEmails.add(normalized);
  }

  // Tier 2: Existing data audit junk flag
  if (input.auditStatus === 'CONFIRMED_JUNK') {
    return {
      ...baseResult,
      rejected: true,
      reasonCode: SES_REASON_CODES.DEAD_CONFIRMED_JUNK_AUDIT,
      reasonNote: SES_REASON_LABELS.DEAD_CONFIRMED_JUNK_AUDIT.label,
    };
  }

  // Tier 2: Scrape HTML/DOM artifacts & technical domains
  if (!normalized || isScrapeArtifactEmail(normalized, domain)) {
    return {
      ...baseResult,
      rejected: true,
      reasonCode: SES_REASON_CODES.DEAD_SCRAPE_ARTIFACT,
      reasonNote: SES_REASON_LABELS.DEAD_SCRAPE_ARTIFACT.label,
    };
  }

  // Tier 2: Strict RFC 5322 syntax
  const rfc = validateStrictRfc5322(normalized);
  if (!rfc.valid) {
    return {
      ...baseResult,
      rejected: true,
      reasonCode: SES_REASON_CODES.DEAD_INVALID_SYNTAX,
      reasonNote: rfc.reason || SES_REASON_LABELS.DEAD_INVALID_SYNTAX.label,
    };
  }

  // Tier 2: Gmail policy / gibberish check
  if (baseResult.isGmail && isGibberishGmailLocal(rfc.localPart)) {
    return {
      ...baseResult,
      rejected: true,
      reasonCode: SES_REASON_CODES.DEAD_GMAIL_POLICY_OR_GIBBERISH,
      reasonNote: SES_REASON_LABELS.DEAD_GMAIL_POLICY_OR_GIBBERISH.label,
    };
  }

  // Tier 2: System/role/trap prefixes
  if (isSystemRoleLocalPart(localPart)) {
    return {
      ...baseResult,
      rejected: true,
      reasonCode: SES_REASON_CODES.DEAD_SYSTEM_ROLE,
      reasonNote: `Hộp thư hệ thống/bẫy lỗi: ${localPart}@`,
    };
  }

  // Tier 3: Typo domains / typo TLDs
  if (isTypoDomainOrTld(domain)) {
    return {
      ...baseResult,
      rejected: true,
      reasonCode: SES_REASON_CODES.DEAD_TYPO_DOMAIN,
      reasonNote: `Tên miền gõ sai: ${domain}`,
    };
  }

  // Tier 3: Disposable / temp domains
  if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) {
    return {
      ...baseResult,
      rejected: true,
      reasonCode: SES_REASON_CODES.DEAD_DISPOSABLE_DOMAIN,
      reasonNote: `Tên miền tạm/dùng một lần: ${domain}`,
    };
  }

  return baseResult;
}

// ============================================================================
// Tier 4: Unique Domain Deep Audit (MX / A-AAAA / Parking / SPF / HTTP HEAD)
// ============================================================================

export interface DomainAuditResult {
  domain: string;
  validMx: boolean;
  mxHosts: string[];
  primaryMxResolved: boolean;
  isParked: boolean;
  mailProvider: string;
  hasValidSpf: boolean;
  websiteAlive: boolean;
  deadReasonCode: SesReasonCode | null;
  note: string;
}

export interface DomainAuditDeps {
  resolveMxFn?: (domain: string) => Promise<Array<{ exchange: string; priority: number }>>;
  resolve4Fn?: (hostname: string) => Promise<string[]>;
  resolve6Fn?: (hostname: string) => Promise<string[]>;
  resolveNsFn?: (domain: string) => Promise<string[]>;
  resolveTxtFn?: (domain: string) => Promise<string[][]>;
  headCheckFn?: (domain: string) => Promise<{ alive: boolean; redirectToParked: boolean; status: number }>;
}

function singleHttpHead(
  rawUrl: string,
  method: 'HEAD' | 'GET',
  timeoutMs: number
): Promise<{ status: number; location: string }> {
  return new Promise((resolve) => {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      resolve({ status: 0, location: '' });
      return;
    }

    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;
    let settled = false;
    const finish = (status: number, location = '') => {
      if (settled) return;
      settled = true;
      resolve({ status, location });
    };

    const req = transport.request(
      parsed,
      {
        method,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; SES-Safe-Auditor/1.0)',
          Accept: '*/*',
        },
        ...(isHttps ? { rejectUnauthorized: false } : {}),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const locRaw = res.headers.location;
        const location = Array.isArray(locRaw) ? locRaw[0] || '' : locRaw || '';
        res.destroy();
        finish(status, location);
      }
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy();
      finish(0, '');
    });
    req.on('error', () => finish(0, ''));
    req.end();
  });
}

export async function checkWebsiteHeadAlive(
  domain: string,
  timeoutMs = SES_SAFE_LIMITS.httpHeadTimeoutMs
): Promise<{ alive: boolean; redirectToParked: boolean; status: number }> {
  const urls = [`https://${domain}/`, `http://${domain}/`];
  for (const url of urls) {
    let res = await singleHttpHead(url, 'HEAD', timeoutMs);
    if (res.status === 405 || res.status === 403 || res.status === 0) {
      // Fallback lightweight GET aborting immediately after headers
      const getRes = await singleHttpHead(url, 'GET', Math.min(3500, timeoutMs));
      if (getRes.status > 0) res = getRes;
    }
    if (res.status > 0) {
      if (res.location && matchesParkingPattern(res.location)) {
        return { alive: false, redirectToParked: true, status: res.status };
      }
      if (res.status === 200 || res.status === 301 || res.status === 302) {
        return { alive: true, redirectToParked: false, status: res.status };
      }
      // Follow one redirect target check if 307/308
      if (res.status === 307 || res.status === 308) {
        return { alive: true, redirectToParked: false, status: res.status };
      }
    }
  }
  return { alive: false, redirectToParked: false, status: 0 };
}

export async function auditDomainTier4(
  domain: string,
  deps?: DomainAuditDeps
): Promise<DomainAuditResult> {
  const d = domain.toLowerCase().trim();
  const isFree = PUBLIC_FREE_EMAIL_DOMAINS.has(d);
  const isLegacy = isLegacyVnIspDomain(d);

  const resolveMxFn = deps?.resolveMxFn ?? ((h: string) => sesDnsResolver.resolveMx(h));
  const resolve4Fn = deps?.resolve4Fn ?? ((h: string) => sesDnsResolver.resolve4(h));
  const resolve6Fn = deps?.resolve6Fn ?? ((h: string) => sesDnsResolver.resolve6(h));
  const resolveNsFn = deps?.resolveNsFn ?? ((h: string) => sesDnsResolver.resolveNs(h));
  const resolveTxtFn = deps?.resolveTxtFn ?? ((h: string) => sesDnsResolver.resolveTxt(h));
  const headCheckFn = deps?.headCheckFn ?? ((h: string) => checkWebsiteHeadAlive(h));

  // 1. Resolve MX
  let rawMx: Array<{ exchange: string; priority: number }> = [];
  try {
    rawMx = await dnsWithRetry(() => resolveMxFn(d), 'DNS MX');
  } catch {
    return {
      domain: d,
      validMx: false,
      mxHosts: [],
      primaryMxResolved: false,
      isParked: false,
      mailProvider: isLegacy ? 'Legacy VN ISP' : 'None',
      hasValidSpf: false,
      websiteAlive: false,
      deadReasonCode: SES_REASON_CODES.DEAD_NO_MX_OR_NULL_MX,
      note: 'Không có bản ghi MX hợp lệ hoặc NXDOMAIN',
    };
  }

  // Filter Null MX / empty / localhost / private IP literals
  const validRecords = rawMx
    .map((r) => ({
      priority: Number(r.priority ?? 0),
      exchange: (r.exchange || '').trim().replace(/\.$/, '').toLowerCase(),
    }))
    .filter((r) => r.exchange.length > 0 && !isLoopbackOrPrivateHostOrIp(r.exchange))
    .sort((a, b) => a.priority - b.priority);

  if (validRecords.length === 0) {
    return {
      domain: d,
      validMx: false,
      mxHosts: [],
      primaryMxResolved: false,
      isParked: false,
      mailProvider: isLegacy ? 'Legacy VN ISP' : 'None',
      hasValidSpf: false,
      websiteAlive: false,
      deadReasonCode: SES_REASON_CODES.DEAD_NO_MX_OR_NULL_MX,
      note: 'Null MX (0 .) hoặc MX trỏ về localhost/IP nội bộ',
    };
  }

  const mxHosts = validRecords.map((r) => r.exchange);
  const primaryMx = mxHosts[0];

  // Check parking patterns in MX hostnames
  if (mxHosts.some((mx) => matchesParkingPattern(mx))) {
    return {
      domain: d,
      validMx: false,
      mxHosts,
      primaryMxResolved: false,
      isParked: true,
      mailProvider: 'Parked',
      hasValidSpf: false,
      websiteAlive: false,
      deadReasonCode: SES_REASON_CODES.DEAD_PARKED_DOMAIN,
      note: `MX trỏ về trang đỗ/rao bán tên miền (${primaryMx})`,
    };
  }

  // 2. Verify highest-priority MX hostname resolves to valid public A or AAAA record
  let primaryMxResolved = false;
  if (net.isIP(primaryMx) !== 0) {
    primaryMxResolved = !isLoopbackOrPrivateHostOrIp(primaryMx);
  } else {
    try {
      const aRecords = await dnsWithRetry(() => resolve4Fn(primaryMx), 'MX A', 3500);
      if (aRecords.some((ip) => !isLoopbackOrPrivateHostOrIp(ip))) {
        primaryMxResolved = true;
      }
    } catch {
      // Try AAAA
    }
    if (!primaryMxResolved) {
      try {
        const aaaaRecords = await dnsWithRetry(() => resolve6Fn(primaryMx), 'MX AAAA', 3500);
        if (aaaaRecords.some((ip) => !isLoopbackOrPrivateHostOrIp(ip))) {
          primaryMxResolved = true;
        }
      } catch {
        // Unresolved
      }
    }
  }

  if (!primaryMxResolved) {
    return {
      domain: d,
      validMx: false,
      mxHosts,
      primaryMxResolved: false,
      isParked: false,
      mailProvider: isLegacy ? 'Legacy VN ISP' : 'Dangling MX',
      hasValidSpf: false,
      websiteAlive: false,
      deadReasonCode: SES_REASON_CODES.DEAD_DANGLING_MX,
      note: `MX ưu tiên cao nhất (${primaryMx}) không phân giải được bản ghi A/AAAA hợp lệ`,
    };
  }

  // Short-circuit for well-known public free domains
  if (d === 'gmail.com' || d === 'googlemail.com') {
    return {
      domain: d,
      validMx: true,
      mxHosts,
      primaryMxResolved: true,
      isParked: false,
      mailProvider: 'Gmail',
      hasValidSpf: true,
      websiteAlive: true,
      deadReasonCode: null,
      note: 'Google Gmail MX hoạt động bình thường',
    };
  }

  if (isFree || isLegacy) {
    return {
      domain: d,
      validMx: true,
      mxHosts,
      primaryMxResolved: true,
      isParked: false,
      mailProvider: isLegacy ? 'Legacy VN ISP' : detectMailProviderFromMx(mxHosts),
      hasValidSpf: true,
      websiteAlive: true,
      deadReasonCode: null,
      note: isLegacy ? `ISP/cổng VN cũ (${primaryMx})` : `Nhà cung cấp công cộng (${primaryMx})`,
    };
  }

  // 3. Private corporate domain: Check NS parking, TXT SPF, and HTTP/HTTPS HEAD
  const mailProvider = detectMailProviderFromMx(mxHosts);
  const [nsRes, txtRes, headRes] = await Promise.all([
    dnsWithRetry(() => resolveNsFn(d), 'DNS NS', 3000).catch(() => [] as string[]),
    dnsWithRetry(() => resolveTxtFn(d), 'DNS TXT', 3500).catch(() => [] as string[][]),
    headCheckFn(d).catch(() => ({ alive: false, redirectToParked: false, status: 0 })),
  ]);

  if (nsRes.some((ns) => matchesParkingPattern(ns)) || headRes.redirectToParked) {
    return {
      domain: d,
      validMx: false,
      mxHosts,
      primaryMxResolved: true,
      isParked: true,
      mailProvider,
      hasValidSpf: false,
      websiteAlive: false,
      deadReasonCode: SES_REASON_CODES.DEAD_PARKED_DOMAIN,
      note: headRes.redirectToParked
        ? 'Website chuyển hướng về trang đỗ/rao bán tên miền'
        : 'Nameserver trỏ về trang đỗ/rao bán tên miền',
    };
  }

  const hasValidSpf = txtRes.some((parts) => /\bv=spf1\b/i.test(parts.join('')));
  const websiteAlive = headRes.alive;

  return {
    domain: d,
    validMx: true,
    mxHosts,
    primaryMxResolved: true,
    isParked: false,
    mailProvider,
    hasValidSpf,
    websiteAlive,
    deadReasonCode: null,
    note: `${mailProvider} | SPF: ${hasValidSpf ? 'Có' : 'Không'} | Web: ${
      websiteAlive ? `Sống (HTTP ${headRes.status})` : 'Chết/Không phản hồi'
    }`,
  };
}

// ============================================================================
// Tier 5: Port 25 Connectivity Probe & ESMTP Check + 3-Tier Classifier
// ============================================================================

const port25Global = globalThis as unknown as {
  __sesSafePort25Cache?: { result: Port25ProbeResult; expiresAt: number };
};

function singlePort25TcpProbe(
  host: string,
  timeoutMs: number
): Promise<{ open: boolean; banner?: string; reason?: string; latencyMs: number }> {
  const start = Date.now();
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port: 25 });
    let settled = false;
    let buf = '';
    const finish = (open: boolean, banner?: string, reason?: string) => {
      if (settled) return;
      settled = true;
      try {
        if (open) socket.write('QUIT\r\n');
      } catch {
        // ignore
      }
      socket.destroy();
      resolve({ open, banner, reason, latencyMs: Date.now() - start });
    };

    socket.setEncoding('utf8');
    socket.setTimeout(timeoutMs, () => finish(false, undefined, `Timeout sau ${timeoutMs}ms`));
    socket.on('error', (err) => finish(false, undefined, err.message));
    socket.on('data', (chunk: string) => {
      buf += chunk;
      if (buf.includes('\n')) {
        const line = buf.split('\n')[0].replace(/\r$/, '').trim();
        finish(true, line.slice(0, 120));
      }
    });
    socket.on('connect', () => {
      // Wait briefly (up to 1500ms) for 220 banner; if silent, still open
      setTimeout(() => finish(true, buf.trim().slice(0, 120) || 'TCP Connected'), 1500);
    });
  });
}

export async function probeOutboundPort25(forceFresh = false): Promise<Port25ProbeResult> {
  if (
    !forceFresh &&
    port25Global.__sesSafePort25Cache &&
    port25Global.__sesSafePort25Cache.expiresAt > Date.now()
  ) {
    return port25Global.__sesSafePort25Cache.result;
  }

  const hosts = [SES_SAFE_LIMITS.port25ProbeHost, ...SES_SAFE_LIMITS.port25ProbeFallbackHosts];
  let lastRes: { open: boolean; banner?: string; reason?: string; latencyMs: number } = {
    open: false,
    reason: 'Không kết nối được',
    latencyMs: 0,
  };
  let probedHost = hosts[0];

  for (const host of hosts) {
    probedHost = host;
    const res = await singlePort25TcpProbe(host, SES_SAFE_LIMITS.port25ProbeTimeoutMs);
    lastRes = res;
    if (res.open) break;
    // If timed out (classic ISP firewall drop), don't waste another 5s waiting on fallback
    if (res.reason && res.reason.toLowerCase().includes('timeout')) break;
  }

  const result: Port25ProbeResult = {
    open: lastRes.open,
    host: probedHost,
    latencyMs: lastRes.latencyMs,
    banner: lastRes.banner,
    reason: lastRes.reason,
    checkedAt: new Date().toISOString(),
    statusLabel: lastRes.open
      ? 'Cổng 25 Mở (Đủ điều kiện test hộp thư ESMTP)'
      : 'Cổng 25 Bị ISP Chặn (Không thể xác thực sâu từng hộp thư - Đang kích hoạt chế độ lọc bảo thủ)',
    mode: lastRes.open ? 'ESMTP_ACTIVE' : 'CONSERVATIVE_FALLBACK',
  };

  port25Global.__sesSafePort25Cache = {
    result,
    expiresAt: Date.now() + SES_SAFE_LIMITS.port25CacheTtlMs,
  };

  return result;
}

export async function sesSmtpRcptToCheck(
  mxHost: string,
  email: string,
  timeoutMs = SES_SAFE_LIMITS.smtpTimeoutMs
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
        // ignore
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
        if (banner.code !== 220) return finish(undefined, banner);

        socket.write('EHLO verify.hotel7days.com\r\n');
        const ehlo = await reader.readResponse(timeoutMs);
        if (ehlo.code !== 250) return finish(undefined, ehlo);

        socket.write('MAIL FROM:<verify@hotel7days.com>\r\n');
        const mailFrom = await reader.readResponse(timeoutMs);
        if (mailFrom.code !== 250) return finish(undefined, mailFrom);

        socket.write(`RCPT TO:<${email}>\r\n`);
        const rcpt = await reader.readResponse(timeoutMs);
        finish(undefined, rcpt);
      } catch (err) {
        finish(err instanceof Error ? err : new Error('Lỗi phiên ESMTP'));
      }
    });
  });
}

export function isWebsiteCorroborated(input: {
  foundOrigin: string;
  foundOnUrl: string;
  emailDomain: string;
  businessCleanDomain?: string | null;
}): boolean {
  if (input.foundOrigin === 'COMPANY_WEBSITE') return true;
  if (!input.foundOnUrl) return false;
  try {
    const parsed = new URL(
      /^https?:\/\//i.test(input.foundOnUrl) ? input.foundOnUrl : `https://${input.foundOnUrl}`
    );
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (!host) return false;
    if (DIRECTORY_DOMAINS.some((dir) => host === dir || host.endsWith(`.${dir}`))) {
      return false;
    }
    if (isDomainEqualOrSubdomain(host, input.emailDomain)) return true;
    if (input.businessCleanDomain && isDomainEqualOrSubdomain(host, input.businessCleanDomain)) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

export interface ClassificationOutcome {
  sesTier: SesTierCode;
  sesReasonCode: SesReasonCode;
  sesReasonNote: string;
  mailProvider: string | null;
  hasValidSpf: boolean | null;
  websiteAlive: boolean | null;
  newVerifyStatus?: string;
  newIsCatchAll?: boolean;
  newVerifyNote?: string;
}

export function classifyAfterDomainAuditConservative(params: {
  local: LocalTier1To3Result;
  domainAudit: DomainAuditResult;
  websiteCorroborated: boolean;
}): ClassificationOutcome {
  const { local, domainAudit, websiteCorroborated } = params;

  if (!domainAudit.validMx || domainAudit.deadReasonCode) {
    const code = domainAudit.deadReasonCode || SES_REASON_CODES.DEAD_NO_MX_OR_NULL_MX;
    return {
      sesTier: 'DEAD_REJECTED',
      sesReasonCode: code,
      sesReasonNote: domainAudit.note || SES_REASON_LABELS[code].label,
      mailProvider: domainAudit.mailProvider,
      hasValidSpf: domainAudit.hasValidSpf,
      websiteAlive: domainAudit.websiteAlive,
      newVerifyStatus: 'DEAD',
      newVerifyNote: domainAudit.note,
    };
  }

  // Legacy VN ISP when Port 25 is blocked cannot be verified 250 OK -> REJECT
  if (local.isLegacyVnIsp) {
    return {
      sesTier: 'DEAD_REJECTED',
      sesReasonCode: SES_REASON_CODES.DEAD_LEGACY_VN_ISP_UNVERIFIED,
      sesReasonNote: SES_REASON_LABELS.DEAD_LEGACY_VN_ISP_UNVERIFIED.label,
      mailProvider: domainAudit.mailProvider,
      hasValidSpf: domainAudit.hasValidSpf,
      websiteAlive: domainAudit.websiteAlive,
    };
  }

  // Private corporate domain with >=2 hard bounces in AWS SES -> downgrade to RISKY_TIER_2
  if (local.isDomainPenalizedBounceCluster) {
    return {
      sesTier: 'RISKY_TIER_2',
      sesReasonCode: SES_REASON_CODES.RISKY_DOMAIN_HARD_BOUNCE_CLUSTER,
      sesReasonNote: `Domain ${local.domain} có ${local.domainBounceCount} Hard Bounce trong danh sách lỗi SES`,
      mailProvider: domainAudit.mailProvider,
      hasValidSpf: domainAudit.hasValidSpf,
      websiteAlive: domainAudit.websiteAlive,
    };
  }

  // Gmail passing Tiers 1-4 + strict Google policy
  if (local.isGmail) {
    return {
      sesTier: 'SAFE_TIER_1',
      sesReasonCode: SES_REASON_CODES.SAFE_GMAIL_CONSERVATIVE,
      sesReasonNote: SES_REASON_LABELS.SAFE_GMAIL_CONSERVATIVE.label,
      mailProvider: 'Gmail',
      hasValidSpf: true,
      websiteAlive: true,
    };
  }

  // Other public providers (outlook, yahoo, hotmail, icloud) unproven without RCPT TO
  if (local.isPublicFree) {
    return {
      sesTier: 'RISKY_TIER_2',
      sesReasonCode: SES_REASON_CODES.RISKY_MX_ONLY_UNPROVEN,
      sesReasonNote: `Nhà cung cấp ${local.domain} chưa test RCPT TO (Cổng 25 chặn)`,
      mailProvider: domainAudit.mailProvider,
      hasValidSpf: domainAudit.hasValidSpf,
      websiteAlive: domainAudit.websiteAlive,
    };
  }

  // Private corporate domain under Conservative Mode (Port 25 blocked):
  // Require strictly: Google Workspace / Microsoft 365 / Zoho Mail + valid SPF + live website (200/301/302) + corroborated on website
  const isStrictProvider = (STRICT_TIER1_MAIL_PROVIDERS as readonly string[]).includes(
    domainAudit.mailProvider
  );
  if (isStrictProvider && domainAudit.hasValidSpf && domainAudit.websiteAlive && websiteCorroborated) {
    return {
      sesTier: 'SAFE_TIER_1',
      sesReasonCode: SES_REASON_CODES.SAFE_CORP_REPUTABLE_VERIFIED_WEB,
      sesReasonNote: `${domainAudit.mailProvider} + SPF hợp lệ + Web sống + Đối chứng Website DN`,
      mailProvider: domainAudit.mailProvider,
      hasValidSpf: true,
      websiteAlive: true,
    };
  }

  const isReputable = (REPUTABLE_MAIL_PROVIDERS as readonly string[]).includes(
    domainAudit.mailProvider
  );
  if (!domainAudit.websiteAlive && !isReputable) {
    return {
      sesTier: 'RISKY_TIER_2',
      sesReasonCode: SES_REASON_CODES.RISKY_NO_REPUTABLE_MX_OR_DEAD_WEB,
      sesReasonNote: `Website không phản hồi & hạ tầng mail phổ thông (${domainAudit.mailProvider})`,
      mailProvider: domainAudit.mailProvider,
      hasValidSpf: domainAudit.hasValidSpf,
      websiteAlive: false,
    };
  }

  const missingParts: string[] = [];
  if (!isStrictProvider) missingParts.push(`MX=${domainAudit.mailProvider}`);
  if (!domainAudit.hasValidSpf) missingParts.push('thiếu SPF');
  if (!domainAudit.websiteAlive) missingParts.push('Web không sống');
  if (!websiteCorroborated) missingParts.push('chưa đối chứng trên Web DN');

  return {
    sesTier: 'RISKY_TIER_2',
    sesReasonCode: SES_REASON_CODES.RISKY_MX_ONLY_UNPROVEN,
    sesReasonNote: `Cổng 25 chặn, thiếu điều kiện bảo thủ: ${missingParts.join(', ')}`,
    mailProvider: domainAudit.mailProvider,
    hasValidSpf: domainAudit.hasValidSpf,
    websiteAlive: domainAudit.websiteAlive,
  };
}

export function classifyAfterEsmtpProbe(params: {
  local: LocalTier1To3Result;
  domainAudit: DomainAuditResult;
  smtpOutcome: 'LIVE' | 'CATCH_ALL' | 'DEAD_5XX' | 'TEMP_4XX' | 'PING_BLOCKED';
  detailNote: string;
}): ClassificationOutcome {
  const { local, domainAudit, smtpOutcome, detailNote } = params;

  if (smtpOutcome === 'DEAD_5XX') {
    return {
      sesTier: 'DEAD_REJECTED',
      sesReasonCode: SES_REASON_CODES.DEAD_SMTP_5XX_BOUNCE,
      sesReasonNote: detailNote,
      mailProvider: domainAudit.mailProvider,
      hasValidSpf: domainAudit.hasValidSpf,
      websiteAlive: domainAudit.websiteAlive,
      newVerifyStatus: 'DEAD',
      newIsCatchAll: false,
      newVerifyNote: detailNote,
    };
  }

  if (smtpOutcome === 'LIVE') {
    if (local.isDomainPenalizedBounceCluster) {
      return {
        sesTier: 'RISKY_TIER_2',
        sesReasonCode: SES_REASON_CODES.RISKY_DOMAIN_HARD_BOUNCE_CLUSTER,
        sesReasonNote: `Hộp thư 250 OK nhưng domain ${local.domain} có ${local.domainBounceCount} Hard Bounce`,
        mailProvider: domainAudit.mailProvider,
        hasValidSpf: domainAudit.hasValidSpf,
        websiteAlive: domainAudit.websiteAlive,
        newVerifyStatus: 'LIVE',
        newIsCatchAll: false,
        newVerifyNote: detailNote,
      };
    }
    return {
      sesTier: 'SAFE_TIER_1',
      sesReasonCode: SES_REASON_CODES.SAFE_ESMTP_250_LIVE,
      sesReasonNote: detailNote,
      mailProvider: domainAudit.mailProvider,
      hasValidSpf: domainAudit.hasValidSpf,
      websiteAlive: domainAudit.websiteAlive,
      newVerifyStatus: 'LIVE',
      newIsCatchAll: false,
      newVerifyNote: detailNote,
    };
  }

  // Legacy VN ISP MUST be strictly LIVE 250 OK (not catch-all)
  if (local.isLegacyVnIsp) {
    return {
      sesTier: 'DEAD_REJECTED',
      sesReasonCode: SES_REASON_CODES.DEAD_LEGACY_VN_ISP_UNVERIFIED,
      sesReasonNote: `ISP VN đời cũ không xác nhận được 250 OK thực tế (${detailNote})`,
      mailProvider: domainAudit.mailProvider,
      hasValidSpf: domainAudit.hasValidSpf,
      websiteAlive: domainAudit.websiteAlive,
    };
  }

  if (smtpOutcome === 'CATCH_ALL') {
    return {
      sesTier: 'RISKY_TIER_2',
      sesReasonCode: SES_REASON_CODES.RISKY_CATCH_ALL,
      sesReasonNote: detailNote,
      mailProvider: domainAudit.mailProvider,
      hasValidSpf: domainAudit.hasValidSpf,
      websiteAlive: domainAudit.websiteAlive,
      newVerifyStatus: 'CATCH_ALL',
      newIsCatchAll: true,
      newVerifyNote: detailNote,
    };
  }

  if (smtpOutcome === 'TEMP_4XX') {
    return {
      sesTier: 'RISKY_TIER_2',
      sesReasonCode: SES_REASON_CODES.RISKY_GREYLIST_OR_4XX,
      sesReasonNote: detailNote,
      mailProvider: domainAudit.mailProvider,
      hasValidSpf: domainAudit.hasValidSpf,
      websiteAlive: domainAudit.websiteAlive,
      newVerifyStatus: 'TEMP_DEFERRED',
      newIsCatchAll: false,
      newVerifyNote: detailNote,
    };
  }

  return {
    sesTier: 'RISKY_TIER_2',
    sesReasonCode: SES_REASON_CODES.RISKY_PORT25_PING_BLOCKED,
    sesReasonNote: detailNote,
    mailProvider: domainAudit.mailProvider,
    hasValidSpf: domainAudit.hasValidSpf,
    websiteAlive: domainAudit.websiteAlive,
    newVerifyStatus: 'SYNTAX_MX_OK',
    newIsCatchAll: false,
    newVerifyNote: detailNote,
  };
}

// ============================================================================
// Helper: Build Reason Statistics Table
// ============================================================================

function buildReasonBreakdown(
  counts: Map<string, number>,
  total: number
): SesReasonStat[] {
  const stats: SesReasonStat[] = [];
  for (const [code, count] of counts.entries()) {
    const meta = SES_REASON_LABELS[code] || { tier: 'UNSCANNED' as SesTierCode, label: code };
    stats.push({
      code,
      tier: meta.tier,
      label: meta.label,
      count,
      percentage: total > 0 ? Math.round((count / total) * 1000) / 10 : 0,
    });
  }
  const tierOrder: Record<SesTierCode, number> = {
    SAFE_TIER_1: 0,
    RISKY_TIER_2: 1,
    DEAD_REJECTED: 2,
    UNSCANNED: 3,
  };
  return stats.sort(
    (a, b) => tierOrder[a.tier] - tierOrder[b.tier] || b.count - a.count
  );
}

// ============================================================================
// Singleton Async Job Engine (Non-blocking for 28,000+ rows)
// ============================================================================

interface DbRowForSesAudit {
  id: string;
  email: string;
  emailDomain: string;
  emailType: string;
  verifyStatus: string;
  isCatchAll: boolean;
  auditStatus: string;
  foundOrigin: string;
  foundOnUrl: string;
  business: { cleanDomain: string | null } | null;
}

interface SesEngineGlobal {
  status: SesSafeJobStatus;
  startedAtMs: number;
  stopRequested: boolean;
  pendingDryRunResults: Map<string, ClassificationOutcome> | null;
}

function createIdleStatus(): SesSafeJobStatus {
  return {
    state: 'IDLE',
    mode: 'NONE',
    phase: 'IDLE',
    port25: null,
    totalEmails: 0,
    processedEmails: 0,
    totalUniqueDomains: 0,
    processedDomains: 0,
    esmtpTotal: 0,
    esmtpProcessed: 0,
    safeTier1Count: 0,
    riskyTier2Count: 0,
    deadRejectedCount: 0,
    reasonsBreakdown: [],
    hasPendingDryRunToCommit: false,
    lastSnapshotFile: null,
    elapsedSec: 0,
    errorMessage: null,
    logs: [],
    updatedAt: new Date().toISOString(),
  };
}

const sesEngineHolder = globalThis as unknown as {
  __sesSafeEngine?: SesEngineGlobal;
};

function getEngine(): SesEngineGlobal {
  if (!sesEngineHolder.__sesSafeEngine) {
    sesEngineHolder.__sesSafeEngine = {
      status: createIdleStatus(),
      startedAtMs: 0,
      stopRequested: false,
      pendingDryRunResults: null,
    };
  }
  return sesEngineHolder.__sesSafeEngine;
}

function pushLog(engine: SesEngineGlobal, message: string): void {
  const line = formatTimeLog(message);
  engine.status.logs.unshift(line);
  if (engine.status.logs.length > 150) {
    engine.status.logs.length = 150;
  }
  engine.status.updatedAt = new Date().toISOString();
  if (engine.startedAtMs > 0) {
    engine.status.elapsedSec = Math.round((Date.now() - engine.startedAtMs) / 1000);
  }
}

async function persistClassificationMap(
  engine: SesEngineGlobal,
  outcomes: Map<string, ClassificationOutcome>,
  snapshotReason: string
): Promise<{ savedCount: number; snapshotFile: string }> {
  engine.status.phase = 'SNAPSHOT';
  pushLog(engine, `Đang tạo bản sao lưu snapshot trước khi ghi DB (${snapshotReason})...`);
  const snap = await createSesSnapshot(snapshotReason);
  engine.status.lastSnapshotFile = snap.fileName;
  pushLog(
    engine,
    `Đã sao lưu snapshot: ${snap.fileName} (${snap.emailCount.toLocaleString('vi-VN')} email).`
  );

  engine.status.phase = 'SAVING_DB';
  await ensureSqliteWalMode();
  const entries = Array.from(outcomes.entries());
  const chunkSize = SES_SAFE_LIMITS.dbFlushBatchSize;
  const checkedAt = new Date();
  let savedCount = 0;

  for (let i = 0; i < entries.length; i += chunkSize) {
    if (engine.stopRequested) break;
    const chunk = entries.slice(i, i + chunkSize);
    await prisma.$transaction(
      chunk.map(([id, out]) =>
        prisma.businessGmail.update({
          where: { id },
          data: {
            sesTier: out.sesTier,
            sesReasonCode: out.sesReasonCode,
            sesReasonNote: out.sesReasonNote,
            sesCheckedAt: checkedAt,
            ...(out.mailProvider !== null ? { mailProvider: out.mailProvider } : {}),
            ...(out.hasValidSpf !== null ? { hasValidSpf: out.hasValidSpf } : {}),
            ...(out.websiteAlive !== null ? { websiteAlive: out.websiteAlive } : {}),
            ...(out.newVerifyStatus ? { verifyStatus: out.newVerifyStatus } : {}),
            ...(typeof out.newIsCatchAll === 'boolean' ? { isCatchAll: out.newIsCatchAll } : {}),
            ...(out.newVerifyNote ? { verifyNote: out.newVerifyNote, verifiedAt: checkedAt } : {}),
          },
        })
      )
    );
    savedCount += chunk.length;
    engine.status.processedEmails = savedCount;
    engine.status.updatedAt = new Date().toISOString();
    await yieldEventLoop();
  }

  return { savedCount, snapshotFile: snap.fileName };
}

export function getSesSafeJobStatus(): SesSafeJobStatus {
  const engine = getEngine();
  if (engine.status.state === 'RUNNING' && engine.startedAtMs > 0) {
    engine.status.elapsedSec = Math.round((Date.now() - engine.startedAtMs) / 1000);
  }
  return {
    ...engine.status,
    hasPendingDryRunToCommit: Boolean(
      engine.pendingDryRunResults && engine.pendingDryRunResults.size > 0
    ),
  };
}

export function stopSesSafeJob(): SesSafeJobStatus {
  const engine = getEngine();
  if (engine.status.state === 'RUNNING') {
    engine.stopRequested = true;
    pushLog(engine, 'Đã nhận lệnh dừng — đang kết thúc an toàn...');
  }
  return getSesSafeJobStatus();
}

/**
 * Fast read-only Dry-Run preview (Tiers 1–3 + existing DB verify flags).
 * Never mutates the database and yields periodically to keep the event loop responsive.
 */
export async function runLocalDryRunPreview(): Promise<SesSafeJobStatus> {
  const engine = getEngine();
  const started = Date.now();
  const [rows, exclusionLookup, port25] = await Promise.all([
    prisma.businessGmail.findMany({
      select: {
        id: true,
        email: true,
        emailDomain: true,
        emailType: true,
        verifyStatus: true,
        isCatchAll: true,
        auditStatus: true,
        foundOrigin: true,
        foundOnUrl: true,
        business: { select: { cleanDomain: true } },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    loadExclusionLookup(),
    probeOutboundPort25(false),
  ]);

  const seenNormalized = new Set<string>();
  const reasonCounts = new Map<string, number>();
  let safeTier1 = 0;
  let riskyTier2 = 0;
  let deadRejected = 0;

  for (let i = 0; i < rows.length; i += 1) {
    if (i > 0 && i % SES_SAFE_LIMITS.eventLoopYieldEvery === 0) {
      await yieldEventLoop();
    }
    const row = rows[i];
    const local = evaluateTiers1To3({
      rawEmail: row.email,
      auditStatus: row.auditStatus,
      exclusionLookup,
      seenNormalizedEmails: seenNormalized,
    });

    let tier: SesTierCode;
    let code: SesReasonCode;

    if (local.rejected && local.reasonCode) {
      tier = 'DEAD_REJECTED';
      code = local.reasonCode;
    } else if (row.verifyStatus === 'DEAD') {
      tier = 'DEAD_REJECTED';
      code = SES_REASON_CODES.DEAD_SMTP_5XX_BOUNCE;
    } else if (local.isDomainPenalizedBounceCluster) {
      tier = 'RISKY_TIER_2';
      code = SES_REASON_CODES.RISKY_DOMAIN_HARD_BOUNCE_CLUSTER;
    } else if (row.isCatchAll || row.verifyStatus === 'CATCH_ALL') {
      tier = 'RISKY_TIER_2';
      code = SES_REASON_CODES.RISKY_CATCH_ALL;
    } else if (local.isLegacyVnIsp && row.verifyStatus !== 'LIVE') {
      tier = 'DEAD_REJECTED';
      code = SES_REASON_CODES.DEAD_LEGACY_VN_ISP_UNVERIFIED;
    } else if (row.verifyStatus === 'LIVE') {
      tier = 'SAFE_TIER_1';
      code = SES_REASON_CODES.SAFE_ESMTP_250_LIVE;
    } else if (row.verifyStatus === 'TEMP_DEFERRED') {
      tier = 'RISKY_TIER_2';
      code = SES_REASON_CODES.RISKY_GREYLIST_OR_4XX;
    } else if (local.isGmail && !port25.open) {
      tier = 'SAFE_TIER_1';
      code = SES_REASON_CODES.SAFE_GMAIL_CONSERVATIVE;
    } else {
      tier = 'RISKY_TIER_2';
      code = SES_REASON_CODES.RISKY_MX_ONLY_UNPROVEN;
    }

    reasonCounts.set(code, (reasonCounts.get(code) || 0) + 1);
    if (tier === 'SAFE_TIER_1') safeTier1 += 1;
    else if (tier === 'RISKY_TIER_2') riskyTier2 += 1;
    else deadRejected += 1;
  }

  const elapsedSec = Math.round((Date.now() - started) / 1000);
  const previewStatus: SesSafeJobStatus = {
    state: 'COMPLETED',
    mode: 'DRY_RUN_LOCAL',
    phase: 'DONE',
    port25,
    totalEmails: rows.length,
    processedEmails: rows.length,
    totalUniqueDomains: 0,
    processedDomains: 0,
    esmtpTotal: 0,
    esmtpProcessed: 0,
    safeTier1Count: safeTier1,
    riskyTier2Count: riskyTier2,
    deadRejectedCount: deadRejected,
    reasonsBreakdown: buildReasonBreakdown(reasonCounts, rows.length),
    hasPendingDryRunToCommit: Boolean(
      engine.pendingDryRunResults && engine.pendingDryRunResults.size > 0
    ),
    lastSnapshotFile: engine.status.lastSnapshotFile,
    elapsedSec,
    errorMessage: null,
    logs: [
      formatTimeLog(
        `Dry-Run Nhanh (Tầng 1-3, không ghi DB) hoàn tất cho ${rows.length.toLocaleString('vi-VN')} email: SAFE=${safeTier1}, RISKY=${riskyTier2}, DEAD=${deadRejected}. Chạy "Dry-Run Đầy Đủ 6 Tầng" để kiểm tra sâu DNS/MX/SPF/Web.`
      ),
    ],
    updatedAt: new Date().toISOString(),
  };

  engine.status = previewStatus;
  return getSesSafeJobStatus();
}

export function startFullSesSafeJob(mode: 'DRY_RUN_FULL' | 'APPLY_FULL'): SesSafeJobStatus {
  const engine = getEngine();
  if (engine.status.state === 'RUNNING') {
    throw new Error('Đang có một tiến trình SES Safe Mode khác chạy. Vui lòng chờ hoặc bấm Dừng.');
  }

  engine.stopRequested = false;
  engine.startedAtMs = Date.now();
  engine.pendingDryRunResults = null;
  engine.status = {
    ...createIdleStatus(),
    state: 'RUNNING',
    mode,
    phase: 'PORT25_PROBE',
    lastSnapshotFile: engine.status.lastSnapshotFile,
  };

  pushLog(
    engine,
    mode === 'APPLY_FULL'
      ? 'Bắt đầu chạy Lọc 6 Tầng & Lưu Kho (có tự động tạo Snapshot rollback)...'
      : 'Bắt đầu chạy Dry-Run Đầy Đủ 6 Tầng (KHÔNG ghi đè Database)...'
  );

  void executeFullSesSafeJob(engine, mode);
  return getSesSafeJobStatus();
}

async function executeFullSesSafeJob(
  engine: SesEngineGlobal,
  mode: 'DRY_RUN_FULL' | 'APPLY_FULL'
): Promise<void> {
  try {
    // Step 1: Port 25 Probe
    engine.status.phase = 'PORT25_PROBE';
    const port25 = await probeOutboundPort25(true);
    engine.status.port25 = port25;
    pushLog(engine, `[Port 25] ${port25.statusLabel} (${port25.host}, ${port25.latencyMs}ms)`);

    // Step 2: Load rows & Exclusion lookup
    engine.status.phase = 'TIER_1_3_LOCAL';
    const [rows, exclusionLookup] = await Promise.all([
      prisma.businessGmail.findMany({
        select: {
          id: true,
          email: true,
          emailDomain: true,
          emailType: true,
          verifyStatus: true,
          isCatchAll: true,
          auditStatus: true,
          foundOrigin: true,
          foundOnUrl: true,
          business: { select: { cleanDomain: true } },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }) as Promise<DbRowForSesAudit[]>,
      loadExclusionLookup(),
    ]);

    engine.status.totalEmails = rows.length;
    pushLog(
      engine,
      `Tầng 1-3: Đang chuẩn hóa ${rows.length.toLocaleString('vi-VN')} email (Loại trừ: ${exclusionLookup.sentSet.size} đã gửi, ${exclusionLookup.hardBounceSet.size} hard bounce, ${exclusionLookup.penalizedDomainMap.size} domain >=2 bounce)...`
    );

    const seenNormalized = new Set<string>();
    const outcomes = new Map<string, ClassificationOutcome>();
    const reasonCounts = new Map<string, number>();
    const recordOutcome = (id: string, out: ClassificationOutcome) => {
      outcomes.set(id, out);
      reasonCounts.set(out.sesReasonCode, (reasonCounts.get(out.sesReasonCode) || 0) + 1);
      if (out.sesTier === 'SAFE_TIER_1') engine.status.safeTier1Count += 1;
      else if (out.sesTier === 'RISKY_TIER_2') engine.status.riskyTier2Count += 1;
      else engine.status.deadRejectedCount += 1;
    };

    const survivors: Array<{ row: DbRowForSesAudit; local: LocalTier1To3Result }> = [];
    const uniqueDomainSet = new Set<string>();

    for (let i = 0; i < rows.length; i += 1) {
      if (engine.stopRequested) {
        engine.status.state = 'STOPPED';
        engine.status.phase = 'DONE';
        pushLog(engine, 'Đã dừng ở Tầng 1-3.');
        return;
      }
      if (i > 0 && i % SES_SAFE_LIMITS.eventLoopYieldEvery === 0) {
        engine.status.processedEmails = i;
        await yieldEventLoop();
      }
      const row = rows[i];
      const local = evaluateTiers1To3({
        rawEmail: row.email,
        auditStatus: row.auditStatus,
        exclusionLookup,
        seenNormalizedEmails: seenNormalized,
      });

      if (local.rejected && local.reasonCode) {
        recordOutcome(row.id, {
          sesTier: 'DEAD_REJECTED',
          sesReasonCode: local.reasonCode,
          sesReasonNote: local.reasonNote || SES_REASON_LABELS[local.reasonCode].label,
          mailProvider: null,
          hasValidSpf: null,
          websiteAlive: null,
        });
      } else {
        survivors.push({ row, local });
        uniqueDomainSet.add(local.domain);
      }
    }

    const uniqueDomains = Array.from(uniqueDomainSet);
    engine.status.totalUniqueDomains = uniqueDomains.length;
    engine.status.processedDomains = 0;
    engine.status.phase = 'TIER_4_DOMAINS';
    pushLog(
      engine,
      `Tầng 4: Gom còn ${uniqueDomains.length.toLocaleString('vi-VN')} unique domain cho ${survivors.length.toLocaleString('vi-VN')} email vượt qua Tầng 1-3.`
    );

    // Step 3: Domain-grouped deep audit (DNS MX / A-AAAA / Parking / SPF / HTTP HEAD)
    const domainCache = new Map<string, DomainAuditResult>();
    const abortCtrl = new AbortController();
    const stopChecker = setInterval(() => {
      if (engine.stopRequested) abortCtrl.abort();
    }, 200);

    const domainQueue = new DynamicWorkerQueue<string>(
      async (domain) => {
        const res = await auditDomainTier4(domain);
        domainCache.set(domain, res);
        engine.status.processedDomains += 1;
        if (engine.status.processedDomains % 100 === 0) {
          engine.status.updatedAt = new Date().toISOString();
          engine.status.elapsedSec = Math.round((Date.now() - engine.startedAtMs) / 1000);
        }
      },
      {
        concurrency: SES_SAFE_LIMITS.domainAuditConcurrency,
        signal: abortCtrl.signal,
      }
    );

    domainQueue.pushMany(uniqueDomains);
    domainQueue.markProducerDone();
    await domainQueue.waitIdle();
    clearInterval(stopChecker);

    if (engine.stopRequested) {
      engine.status.state = 'STOPPED';
      engine.status.phase = 'DONE';
      pushLog(engine, 'Đã dừng ở Tầng 4.');
      return;
    }

    pushLog(
      engine,
      `Tầng 4 hoàn tất ${domainCache.size.toLocaleString('vi-VN')} domain. Đang phân loại Tầng 5...`
    );

    // Step 4: Tier 5 — ESMTP (if Port 25 open) OR Conservative Mode (if blocked)
    if (!port25.open) {
      for (let i = 0; i < survivors.length; i += 1) {
        if (i > 0 && i % SES_SAFE_LIMITS.eventLoopYieldEvery === 0) {
          await yieldEventLoop();
        }
        const { row, local } = survivors[i];
        const domainAudit = domainCache.get(local.domain)!;
        const corroborated = isWebsiteCorroborated({
          foundOrigin: row.foundOrigin,
          foundOnUrl: row.foundOnUrl,
          emailDomain: local.domain,
          businessCleanDomain: row.business?.cleanDomain,
        });
        recordOutcome(
          row.id,
          classifyAfterDomainAuditConservative({
            local,
            domainAudit,
            websiteCorroborated: corroborated,
          })
        );
      }
    } else {
      engine.status.phase = 'TIER_5_ESMTP';
      const esmtpTargets: Array<{ row: DbRowForSesAudit; local: LocalTier1To3Result; audit: DomainAuditResult }> = [];
      for (const item of survivors) {
        const audit = domainCache.get(item.local.domain)!;
        if (!audit.validMx || audit.deadReasonCode) {
          recordOutcome(
            item.row.id,
            classifyAfterDomainAuditConservative({
              local: item.local,
              domainAudit: audit,
              websiteCorroborated: false,
            })
          );
        } else {
          esmtpTargets.push({ row: item.row, local: item.local, audit });
        }
      }

      engine.status.esmtpTotal = esmtpTargets.length;
      engine.status.esmtpProcessed = 0;
      const mxLimiter = new PerHostLimiter(
        SES_SAFE_LIMITS.smtpMaxConcurrencyPerMxHost,
        SES_SAFE_LIMITS.smtpMinDelayPerMxHostMs
      );
      const catchAllDomainCache = new Map<string, boolean>();
      const smtpAbort = new AbortController();
      const smtpStopCheck = setInterval(() => {
        if (engine.stopRequested) smtpAbort.abort();
      }, 200);

      const esmtpQueue = new DynamicWorkerQueue<{
        row: DbRowForSesAudit;
        local: LocalTier1To3Result;
        audit: DomainAuditResult;
      }>(
        async ({ row, local, audit }) => {
          const primaryMx = audit.mxHosts[0];
          await mxLimiter.schedule(primaryMx, async () => {
            try {
              let rcpt = await sesSmtpRcptToCheck(primaryMx, local.normalizedEmail);
              if (rcpt.code === 421 || rcpt.code === 450 || rcpt.code === 451) {
                await sleep(SES_SAFE_LIMITS.smtpBackoffBaseMs);
                const retryMx = audit.mxHosts[1] || primaryMx;
                rcpt = await sesSmtpRcptToCheck(retryMx, local.normalizedEmail);
              }

              if (rcpt.code === 250 || rcpt.code === 251) {
                let isCatchAll = catchAllDomainCache.get(local.domain);
                if (isCatchAll === undefined) {
                  if (local.isGmail) {
                    isCatchAll = false;
                  } else {
                    try {
                      const probe = await sesSmtpRcptToCheck(
                        primaryMx,
                        `ses-catchall-probe-${Date.now().toString(36)}@${local.domain}`
                      );
                      isCatchAll = probe.code === 250 || probe.code === 251;
                    } catch {
                      isCatchAll = false;
                    }
                  }
                  catchAllDomainCache.set(local.domain, isCatchAll);
                }

                recordOutcome(
                  row.id,
                  classifyAfterEsmtpProbe({
                    local,
                    domainAudit: audit,
                    smtpOutcome: isCatchAll ? 'CATCH_ALL' : 'LIVE',
                    detailNote: isCatchAll
                      ? `Catch-All phát hiện trên ${primaryMx}`
                      : `ESMTP 250 OK thực tế qua ${primaryMx}`,
                  })
                );
              } else if (rcpt.code >= 550 && rcpt.code <= 554) {
                const blocked =
                  /5\.7\.1|spamhaus|blocked|blacklist|rbl|policy|client host|access denied/i.test(
                    rcpt.response
                  );
                recordOutcome(
                  row.id,
                  classifyAfterEsmtpProbe({
                    local,
                    domainAudit: audit,
                    smtpOutcome: blocked ? 'PING_BLOCKED' : 'DEAD_5XX',
                    detailNote: blocked
                      ? `MX chặn ping IP (${rcpt.code})`
                      : `Hard Bounce ${rcpt.code}: ${rcpt.response.slice(0, 90)}`,
                  })
                );
              } else if (rcpt.code === 421 || (rcpt.code >= 450 && rcpt.code <= 452)) {
                recordOutcome(
                  row.id,
                  classifyAfterEsmtpProbe({
                    local,
                    domainAudit: audit,
                    smtpOutcome: 'TEMP_4XX',
                    detailNote: `Tạm hoãn/Greylisting ${rcpt.code} sau retry`,
                  })
                );
              } else {
                recordOutcome(
                  row.id,
                  classifyAfterEsmtpProbe({
                    local,
                    domainAudit: audit,
                    smtpOutcome: 'PING_BLOCKED',
                    detailNote: `Mã phản hồi ESMTP ${rcpt.code}`,
                  })
                );
              }
            } catch (err) {
              recordOutcome(
                row.id,
                classifyAfterEsmtpProbe({
                  local,
                  domainAudit: audit,
                  smtpOutcome: 'TEMP_4XX',
                  detailNote: `Timeout/Lỗi ESMTP: ${
                    err instanceof Error ? err.message.slice(0, 60) : 'timeout'
                  }`,
                })
              );
            }
          });
          engine.status.esmtpProcessed += 1;
        },
        {
          concurrency: 20,
          signal: smtpAbort.signal,
        }
      );

      esmtpQueue.pushMany(esmtpTargets);
      esmtpQueue.markProducerDone();
      await esmtpQueue.waitIdle();
      clearInterval(smtpStopCheck);

      if (engine.stopRequested) {
        engine.status.state = 'STOPPED';
        engine.status.phase = 'DONE';
        pushLog(engine, 'Đã dừng ở Tầng 5 ESMTP.');
        return;
      }
    }

    engine.status.reasonsBreakdown = buildReasonBreakdown(reasonCounts, rows.length);
    engine.status.processedEmails = rows.length;

    if (mode === 'DRY_RUN_FULL') {
      engine.pendingDryRunResults = outcomes;
      engine.status.hasPendingDryRunToCommit = true;
      engine.status.state = 'COMPLETED';
      engine.status.phase = 'DONE';
      pushLog(
        engine,
        `Dry-Run 6 Tầng hoàn tất (CHƯA ghi DB): SAFE=${engine.status.safeTier1Count}, RISKY=${engine.status.riskyTier2Count}, DEAD=${engine.status.deadRejectedCount}. Bấm "Áp Dụng Kết Quả Dry-Run" để lưu kho.`
      );
      return;
    }

    // APPLY_FULL: Snapshot + chunked DB commit
    const saved = await persistClassificationMap(engine, outcomes, 'apply-full-6tier');
    engine.status.state = 'COMPLETED';
    engine.status.phase = 'DONE';
    pushLog(
      engine,
      `Đã lưu ${saved.savedCount.toLocaleString('vi-VN')} email vào DB (Snapshot: ${saved.snapshotFile}). SAFE_TIER_1=${engine.status.safeTier1Count}, RISKY_TIER_2=${engine.status.riskyTier2Count}, DEAD_REJECTED=${engine.status.deadRejectedCount}.`
    );
  } catch (err) {
    engine.status.state = 'ERROR';
    engine.status.phase = 'DONE';
    engine.status.errorMessage = err instanceof Error ? err.message : String(err);
    logRollbackInstructions(err, engine.status.lastSnapshotFile);
    pushLog(engine, `LỖI: ${engine.status.errorMessage}. Xem hướng dẫn Rollback trong console/log.`);
  }
}

export async function commitPendingDryRunResults(): Promise<{
  savedCount: number;
  snapshotFile: string;
  status: SesSafeJobStatus;
}> {
  const engine = getEngine();
  if (engine.status.state === 'RUNNING') {
    throw new Error('Tiến trình SES Safe Mode đang chạy, vui lòng chờ hoàn tất.');
  }
  if (!engine.pendingDryRunResults || engine.pendingDryRunResults.size === 0) {
    throw new Error('Không có kết quả Dry-Run 6 Tầng nào đang chờ áp dụng.');
  }

  engine.stopRequested = false;
  engine.startedAtMs = Date.now();
  engine.status.state = 'RUNNING';
  try {
    const saved = await persistClassificationMap(
      engine,
      engine.pendingDryRunResults,
      'commit-dry-run-6tier'
    );
    engine.pendingDryRunResults = null;
    engine.status.hasPendingDryRunToCommit = false;
    engine.status.state = 'COMPLETED';
    engine.status.phase = 'DONE';
    pushLog(
      engine,
      `Đã áp dụng Dry-Run vào kho (${saved.savedCount.toLocaleString('vi-VN')} dòng | Snapshot: ${saved.snapshotFile}).`
    );
    return { ...saved, status: getSesSafeJobStatus() };
  } catch (err) {
    engine.status.state = 'ERROR';
    engine.status.phase = 'DONE';
    engine.status.errorMessage = err instanceof Error ? err.message : String(err);
    logRollbackInstructions(err, engine.status.lastSnapshotFile);
    throw err;
  }
}
