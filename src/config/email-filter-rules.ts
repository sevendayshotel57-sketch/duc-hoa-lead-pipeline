/**
 * Centralized rule configuration for Amazon SES Safe Mode (<2% Bounce Target).
 * All blocked domains, legacy VN ISP domains, system prefixes, timeouts,
 * concurrency limits, and reason codes live here — separated from engine logic.
 */

export const SES_SAFE_LIMITS = {
  dnsServers: ['1.1.1.1', '8.8.8.8', '1.0.0.1', '8.8.4.4'] as string[],
  dnsTimeoutMs: 4000,
  dnsRetryCount: 1,
  dnsRetryDelayMs: 350,
  domainAuditConcurrency: 25,
  httpHeadTimeoutMs: 4500,
  port25ProbeHost: 'gmail-smtp-in.l.google.com',
  port25ProbeFallbackHosts: ['alt1.gmail-smtp-in.l.google.com'] as string[],
  port25ProbeTimeoutMs: 5000,
  port25CacheTtlMs: 120_000,
  smtpMaxConcurrencyPerMxHost: 2,
  smtpMinDelayPerMxHostMs: 150,
  smtpTimeoutMs: 9000,
  smtpBackoffBaseMs: 2500,
  dbFlushBatchSize: 200,
  eventLoopYieldEvery: 500,
  hardBounceDomainThreshold: 2,
  gmailMinLocalLength: 6,
  gmailMaxLocalLength: 30,
  defaultPmsExportChunkSize: 500,
} as const;

export const PUBLIC_FREE_EMAIL_DOMAINS = new Set<string>([
  'gmail.com',
  'googlemail.com',
  'outlook.com',
  'outlook.com.vn',
  'hotmail.com',
  'hotmail.com.vn',
  'live.com',
  'msn.com',
  'yahoo.com',
  'yahoo.com.vn',
  'ymail.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'aol.com',
  'zoho.com',
  'proton.me',
  'protonmail.com',
  'gmx.com',
]);

export const SCRAPE_ARTIFACT_EXTENSIONS = [
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.ico',
  '.css',
  '.js',
  '.woff',
  '.woff2',
  '.ttf',
  '.eot',
] as const;

export const SCRAPE_ARTIFACT_REGEXES = [
  /@[23]x\b/i,
  /^\d+x\./i,
  /\.(?:png|jpe?g|gif|webp|svg|ico|css|js|woff2?|ttf|eot)(?:$|\?)/i,
] as const;

export const TECHNICAL_BLOCKED_DOMAINS = new Set<string>([
  'sentry.io',
  'wixpress.com',
  'example.com',
  'example.org',
  'example.net',
  'yourdomain.com',
  'domain.com',
  'localhost',
  'localhost.localdomain',
  'test.com',
  'invalid',
  'email.com',
  'trangvang247.com',
  'trangvangvietnam.com',
  'w3.org',
  'schema.org',
  'cloudflare.com',
  'googletagmanager.com',
  'wordpress.org',
]);

export const SYSTEM_ROLE_PREFIXES = new Set<string>([
  'noreply',
  'no-reply',
  'no_reply',
  'do-not-reply',
  'donotreply',
  'do_not_reply',
  'mailer-daemon',
  'mailer_daemon',
  'postmaster',
  'abuse',
  'bounce',
  'bounces',
  'hostmaster',
  'webmaster',
  'daemon',
  'root',
  'test',
  'demo',
]);

export const TYPO_DOMAINS = new Set<string>([
  'gmai.com',
  'gmial.com',
  'gamil.com',
  'gmal.com',
  'gnail.com',
  'gmaill.com',
  'gmail.con',
  'gmail.cmo',
  'gmail.comm',
  'gmail.com.vn',
  'gmail.vn',
  'yaho.com',
  'yahoo.com.v',
  'yahoo.con',
  'yahoo.cmo',
  'hotmai.com',
  'hotmial.com',
  'hotmal.com',
  'outlok.com',
  'outlook.con',
  'iclod.com',
]);

export const TYPO_TLDS = new Set<string>([
  'con',
  'cmo',
  'comm',
  'vnn',
  'vom',
  'xom',
  'cim',
  'ocm',
  'coom',
  'vnm',
]);

export const DISPOSABLE_EMAIL_DOMAINS = new Set<string>([
  'mailinator.com',
  'guerrillamail.com',
  'guerrillamail.net',
  'guerrillamail.org',
  'guerrillamail.biz',
  'guerrillamailblock.com',
  'tempmail.com',
  'temp-mail.org',
  'temp-mail.io',
  '10minutemail.com',
  '10minutemail.net',
  'yopmail.com',
  'yopmail.fr',
  'yopmail.net',
  'trashmail.com',
  'trashmail.me',
  'trashmail.net',
  'sharklasers.com',
  'throwawaymail.com',
  'throwaway.email',
  'getnada.com',
  'nada.email',
  'dispostable.com',
  'maildrop.cc',
  'fakeinbox.com',
  'mohmal.com',
  'emailondeck.com',
  'burnermail.io',
  'mailnesia.com',
  'tempinbox.com',
  'tmpmail.org',
  'tmpmail.net',
  'moakt.com',
  'dropmail.me',
  'mintemail.com',
  'getairmail.com',
  'spamgourmet.com',
  'mytemp.email',
  'inboxbear.com',
  'mailsac.com',
  'harakirimail.com',
  'mailcatch.com',
  'tempail.com',
  'emailfake.com',
]);

export const LEGACY_VN_ISP_DOMAINS = new Set<string>([
  'vnn.vn',
  'hcm.vnn.vn',
  'hn.vnn.vn',
  'dng.vnn.vn',
  'hcm.fpt.vn',
  'hn.fpt.vn',
  'fpt.vn',
  'yahoo.com.vn',
  'zing.vn',
  'ymail.com',
]);

export function isLegacyVnIspDomain(domain: string): boolean {
  const d = domain.toLowerCase().trim();
  if (!d) return false;
  if (LEGACY_VN_ISP_DOMAINS.has(d)) return true;
  return d.endsWith('.vnn.vn') || d.endsWith('.fpt.vn');
}

export const PARKING_DOMAIN_PATTERNS = [
  'sedoparking',
  'bodis',
  'parkingcrew',
  'dan.com',
  'afternic',
  'hugedomains',
  'parklogic',
  'cashparking',
  'buydomains',
  'domainmarket',
] as const;

export const DIRECTORY_DOMAINS = [
  'trangvang247.com',
  'trangvangvietnam.com',
  'yellowpages.vn',
  'congdongdoanhnghiep.vn',
  'online.gov.vn',
  'dichvucong.online.gov.vn',
] as const;

export const STRICT_TIER1_MAIL_PROVIDERS = [
  'Google Workspace',
  'Microsoft 365',
  'Zoho Mail',
] as const;

export const REPUTABLE_MAIL_PROVIDERS = [
  'Google Workspace',
  'Microsoft 365',
  'Zoho Mail',
  'Yandex Mail',
] as const;

export type SesTierCode = 'SAFE_TIER_1' | 'RISKY_TIER_2' | 'DEAD_REJECTED' | 'UNSCANNED';

export const SES_REASON_CODES = {
  // SAFE_TIER_1
  SAFE_ESMTP_250_LIVE: 'SAFE_ESMTP_250_LIVE',
  SAFE_GMAIL_CONSERVATIVE: 'SAFE_GMAIL_CONSERVATIVE',
  SAFE_CORP_REPUTABLE_VERIFIED_WEB: 'SAFE_CORP_REPUTABLE_VERIFIED_WEB',

  // RISKY_TIER_2
  RISKY_CATCH_ALL: 'RISKY_CATCH_ALL',
  RISKY_GREYLIST_OR_4XX: 'RISKY_GREYLIST_OR_4XX',
  RISKY_DOMAIN_HARD_BOUNCE_CLUSTER: 'RISKY_DOMAIN_HARD_BOUNCE_CLUSTER',
  RISKY_MX_ONLY_UNPROVEN: 'RISKY_MX_ONLY_UNPROVEN',
  RISKY_NO_REPUTABLE_MX_OR_DEAD_WEB: 'RISKY_NO_REPUTABLE_MX_OR_DEAD_WEB',
  RISKY_PORT25_PING_BLOCKED: 'RISKY_PORT25_PING_BLOCKED',

  // DEAD_REJECTED
  DEAD_EXCLUDED_HARD_BOUNCE: 'DEAD_EXCLUDED_HARD_BOUNCE',
  DEAD_EXCLUDED_SENT: 'DEAD_EXCLUDED_SENT',
  DEAD_DUPLICATE_IN_DB: 'DEAD_DUPLICATE_IN_DB',
  DEAD_CONFIRMED_JUNK_AUDIT: 'DEAD_CONFIRMED_JUNK_AUDIT',
  DEAD_SCRAPE_ARTIFACT: 'DEAD_SCRAPE_ARTIFACT',
  DEAD_INVALID_SYNTAX: 'DEAD_INVALID_SYNTAX',
  DEAD_SYSTEM_ROLE: 'DEAD_SYSTEM_ROLE',
  DEAD_TYPO_DOMAIN: 'DEAD_TYPO_DOMAIN',
  DEAD_DISPOSABLE_DOMAIN: 'DEAD_DISPOSABLE_DOMAIN',
  DEAD_LEGACY_VN_ISP_UNVERIFIED: 'DEAD_LEGACY_VN_ISP_UNVERIFIED',
  DEAD_NO_MX_OR_NULL_MX: 'DEAD_NO_MX_OR_NULL_MX',
  DEAD_DANGLING_MX: 'DEAD_DANGLING_MX',
  DEAD_PARKED_DOMAIN: 'DEAD_PARKED_DOMAIN',
  DEAD_SMTP_5XX_BOUNCE: 'DEAD_SMTP_5XX_BOUNCE',
  DEAD_GMAIL_POLICY_OR_GIBBERISH: 'DEAD_GMAIL_POLICY_OR_GIBBERISH',
} as const;

export type SesReasonCode = (typeof SES_REASON_CODES)[keyof typeof SES_REASON_CODES];

export const SES_REASON_LABELS: Record<string, { tier: SesTierCode; label: string }> = {
  SAFE_ESMTP_250_LIVE: {
    tier: 'SAFE_TIER_1',
    label: 'ESMTP 250 OK thực tế (Không Catch-All)',
  },
  SAFE_GMAIL_CONSERVATIVE: {
    tier: 'SAFE_TIER_1',
    label: 'Gmail hợp lệ chuẩn Google (Chế độ bảo thủ)',
  },
  SAFE_CORP_REPUTABLE_VERIFIED_WEB: {
    tier: 'SAFE_TIER_1',
    label: 'Email DN uy tín (GW/M365/Zoho + SPF + Web sống + Đối chứng Web)',
  },
  RISKY_CATCH_ALL: {
    tier: 'RISKY_TIER_2',
    label: 'Máy chủ Catch-All (Không xác nhận được từng hộp thư)',
  },
  RISKY_GREYLIST_OR_4XX: {
    tier: 'RISKY_TIER_2',
    label: 'Tạm hoãn 4xx / Greylisting / Timeout',
  },
  RISKY_DOMAIN_HARD_BOUNCE_CLUSTER: {
    tier: 'RISKY_TIER_2',
    label: 'Tên miền DN có >= 2 Hard Bounce trong lịch sử SES',
  },
  RISKY_MX_ONLY_UNPROVEN: {
    tier: 'RISKY_TIER_2',
    label: 'Chỉ MX OK (Chưa test RCPT TO / chưa đối chứng Web sống)',
  },
  RISKY_NO_REPUTABLE_MX_OR_DEAD_WEB: {
    tier: 'RISKY_TIER_2',
    label: 'Website chết & không có hạ tầng mail uy tín',
  },
  RISKY_PORT25_PING_BLOCKED: {
    tier: 'RISKY_TIER_2',
    label: 'MX chặn ping trực tiếp từ IP hiện tại',
  },
  DEAD_EXCLUDED_HARD_BOUNCE: {
    tier: 'DEAD_REJECTED',
    label: 'Nằm trong Hard Bounce / AWS SES Suppression List',
  },
  DEAD_EXCLUDED_SENT: {
    tier: 'DEAD_REJECTED',
    label: 'Đã gửi trước đó (Tệp lịch sử PMS 2.313 email)',
  },
  DEAD_DUPLICATE_IN_DB: {
    tier: 'DEAD_REJECTED',
    label: 'Trùng lặp email sau chuẩn hóa',
  },
  DEAD_CONFIRMED_JUNK_AUDIT: {
    tier: 'DEAD_REJECTED',
    label: 'Đã gắn cờ rác hệ thống từ Kiểm toán dữ liệu',
  },
  DEAD_SCRAPE_ARTIFACT: {
    tier: 'DEAD_REJECTED',
    label: 'Rác cào HTML/DOM (.png/@2x/sentry.io/wixpress...)',
  },
  DEAD_INVALID_SYNTAX: {
    tier: 'DEAD_REJECTED',
    label: 'Sai cú pháp chuẩn RFC 5322',
  },
  DEAD_SYSTEM_ROLE: {
    tier: 'DEAD_REJECTED',
    label: 'Hộp thư hệ thống / bẫy lỗi (noreply, postmaster, abuse...)',
  },
  DEAD_TYPO_DOMAIN: {
    tier: 'DEAD_REJECTED',
    label: 'Tên miền / TLD gõ sai phổ biến (gmai.com, .cmo, gmail.vn...)',
  },
  DEAD_DISPOSABLE_DOMAIN: {
    tier: 'DEAD_REJECTED',
    label: 'Tên miền email tạm / dùng một lần (Disposable)',
  },
  DEAD_LEGACY_VN_ISP_UNVERIFIED: {
    tier: 'DEAD_REJECTED',
    label: 'ISP/cổng VN đời cũ (vnn.vn, fpt.vn, yahoo.com.vn...) chưa xác thực 250 OK',
  },
  DEAD_NO_MX_OR_NULL_MX: {
    tier: 'DEAD_REJECTED',
    label: 'Không có MX, Null MX (0 .) hoặc MX trỏ về localhost/IP nội bộ',
  },
  DEAD_DANGLING_MX: {
    tier: 'DEAD_REJECTED',
    label: 'MX ưu tiên cao nhất không phân giải được bản ghi A/AAAA (Dangling MX)',
  },
  DEAD_PARKED_DOMAIN: {
    tier: 'DEAD_REJECTED',
    label: 'Tên miền đang đỗ / rao bán (Parked domain)',
  },
  DEAD_SMTP_5XX_BOUNCE: {
    tier: 'DEAD_REJECTED',
    label: 'Máy chủ mail phản hồi 5xx Hard Bounce (Không tồn tại)',
  },
  DEAD_GMAIL_POLICY_OR_GIBBERISH: {
    tier: 'DEAD_REJECTED',
    label: 'Gmail sai chuẩn độ dài hoặc chuỗi ký tự rác',
  },
};

export function isTechnicalBlockedDomain(domain: string): boolean {
  const d = domain.toLowerCase().trim();
  if (!d) return true;
  for (const blocked of TECHNICAL_BLOCKED_DOMAINS) {
    if (d === blocked || d.endsWith(`.${blocked}`)) return true;
  }
  return false;
}

export function matchesParkingPattern(hostOrUrl: string): boolean {
  const lower = hostOrUrl.toLowerCase().trim();
  if (!lower) return false;
  return PARKING_DOMAIN_PATTERNS.some((pat) => lower.includes(pat));
}
