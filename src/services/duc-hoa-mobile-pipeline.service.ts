import crypto from 'node:crypto';
import { prisma } from '@/lib/prisma';
import { ensureMobileHarvestTable } from '@/services/mobile-harvest-schema';
import {
  classifyDucHoaAddress,
  detectCarrier,
  extractMobilesFromHtmlLinks,
  extractValidMobiles,
  invalidateMobileFilterCache,
  normalizeVN,
} from '@/services/mobile-filter.service';
import type {
  MobileConfidenceTier,
  MobileHarvesterSourceId,
  MobileHarvesterSummary,
} from '@/types/tv247';

export const DUC_HOA_GPS_BOUNDS = {
  minLat: 10.75,
  maxLat: 11.02,
  minLng: 106.30,
  maxLng: 106.58,
} as const;

export const DUC_HOA_DEFAULT_MAPS_AREAS = [
  'Đức Hòa Tây Ninh',
  'Đức Hòa Long An',
  'Mỹ Hạnh Nam',
  'Mỹ Hạnh Bắc',
  'Đức Hòa Hạ',
  'Đức Hòa Đông',
  'Hựu Thạnh',
  'Hậu Nghĩa',
  'Hòa Khánh',
  'Hiệp Hòa',
  'KCN Tân Đức',
  'KCN Hải Sơn',
  'KCN Xuyên Á',
  'KCN Tân Đô',
  'KCN Đức Hòa 3',
];

export const DUC_HOA_DEFAULT_MAPS_CATEGORIES = [
  'công ty sản xuất',
  'cơ khí',
  'bao bì',
  'nhựa',
  'gỗ',
  'dệt may',
  'logistics vận tải',
  'kho xưởng',
  'vật liệu xây dựng',
  'điện lạnh công nghiệp',
  'suất ăn công nghiệp',
  'bất động sản',
  'nhà hàng',
  'nha khoa phòng khám',
  'gara ô tô',
];

export const DUC_HOA_DIRECTORY_KEYWORDS = [
  'Đức Hòa',
  'Mỹ Hạnh',
  'Hậu Nghĩa',
  'Hựu Thạnh',
  'KCN Tân Đức',
  'KCN Hải Sơn',
  'KCN Xuyên Á',
  'KCN Tân Đô',
];

export function isInsideDucHoaBoundingBox(
  lat: number | null | undefined,
  lng: number | null | undefined
): boolean {
  if (typeof lat !== 'number' || typeof lng !== 'number') return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  return (
    lat >= DUC_HOA_GPS_BOUNDS.minLat &&
    lat <= DUC_HOA_GPS_BOUNDS.maxLat &&
    lng >= DUC_HOA_GPS_BOUNDS.minLng &&
    lng <= DUC_HOA_GPS_BOUNDS.maxLng
  );
}

export function normalizePhoneToE164(phone0: string): string {
  const digits = phone0.replace(/\D/g, '');
  if (digits.startsWith('0') && digits.length === 10) {
    return `+84${digits.slice(1)}`;
  }
  if (digits.startsWith('84') && digits.length === 11) {
    return `+${digits}`;
  }
  return phone0;
}

function normalizeCompanyKey(name: string): string {
  return normalizeVN(name)
    .replace(
      /\b(cong ty|tnhh|co phan|cp|mtv|thuong mai|dich vu|tm|dv|sx|san xuat|xnk|xuat nhap khau)\b/g,
      ' '
    )
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extracts valid VN mobile numbers from raw HTML using:
 * 1. href="tel:..."
 * 2. zalo.me/0... or zalo.me/+84...
 * 3. Visible text around labels: Hotline / SĐT / Zalo / Mobile / ĐT / Tel / Liên hệ
 */
export function extractMobilesWithContext(html: string): string[] {
  if (!html) return [];
  const found = new Set<string>(extractMobilesFromHtmlLinks(html));

  // Strip scripts and styles to avoid false positives from timestamps/IDs
  const textOnly = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ');

  const contextRegex =
    /(?:hotline|sđt|sdt|số điện thoại|so dien thoai|zalo|mobile|di động|di dong|đt|tel|phone|liên hệ|lien he)\s*[:\-.\s]*([+]?[\d\s.\-()\/]{8,42})/gi;

  let m: RegExpExecArray | null;
  while ((m = contextRegex.exec(textOnly)) !== null) {
    const snippet = m[1] || '';
    const ext = extractValidMobiles(snippet);
    for (const num of ext.mobiles) found.add(num);
  }

  return Array.from(found);
}

export interface RawMobileLeadInput {
  source: MobileHarvesterSourceId;
  companyName: string;
  rawPhones: string | string[];
  taxCode?: string | null;
  foundingDate?: string | null;
  address?: string | null;
  websiteUrl?: string | null;
  mapsUrl?: string | null;
  lat?: number | null;
  lng?: number | null;
  category?: string | null;
  audienceTag?: string | null;
  linkedEmails?: string[];
  knownCommuneFallback?: string | null;
}

export interface HarvestedLeadRow {
  id: string;
  phone: string;
  phoneE164: string;
  carrier: string;
  companyName: string;
  taxCode: string | null;
  foundingDate: string | null;
  address: string | null;
  newCommune: string;
  kcn: string | null;
  confidenceTier: string;
  tierReason: string | null;
  websiteUrl: string | null;
  mapsUrl: string | null;
  lat: number | null;
  lng: number | null;
  category: string | null;
  audienceTag: string | null;
  linkedEmails: string | null;
  sources: string;
  companyNamesJson: string | null;
  companyCount: number;
  isAgencySuspect: number | boolean;
  createdAt?: string;
  updatedAt?: string;
}

const TIER_RANK: Record<string, number> = {
  TIER_1: 4,
  TIER_2: 3,
  TIER_3: 2,
  OUTSIDE: 1,
};

function parseSourcesList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return Array.from(
    new Set(
      raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    )
  );
}

function parseCompanyKeys(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      return parsed.filter((x): x is string => typeof x === 'string' && x.length > 0);
    }
  } catch {
    // ignore malformed json
  }
  return [];
}

/**
 * Single unified ingestion pipeline for all 4 mobile harvesting sources.
 * Normalizes, rejects MST/landlines/fax, classifies dual-boundary + GPS bounding box,
 * deduplicates by `0xxxxxxxxx`, merges sources, flags `isAgencySuspect` (>= 3 companies),
 * and upserts into `MobileHarvestLead`.
 */
export async function ingestRawMobileLead(
  input: RawMobileLeadInput
): Promise<{ saved: number; tier1Saved: number; skippedAgency: number }> {
  await ensureMobileHarvestTable();

  const rawList = Array.isArray(input.rawPhones) ? input.rawPhones : [input.rawPhones];
  const uniqueMobiles = new Set<string>();
  for (const r of rawList) {
    if (!r) continue;
    const ext = extractValidMobiles(r, input.taxCode);
    for (const num of ext.mobiles) uniqueMobiles.add(num);
  }
  if (uniqueMobiles.size === 0) {
    return { saved: 0, tier1Saved: 0, skippedAgency: 0 };
  }

  const cls = classifyDucHoaAddress(input.address);
  const insideGps = isInsideDucHoaBoundingBox(input.lat, input.lng);

  let confidenceTier: MobileConfidenceTier | 'OUTSIDE' = cls.baseTier;
  let tierReason = cls.tierReason;
  let newCommune = cls.newCommune;

  if (insideGps && confidenceTier !== 'TIER_1') {
    confidenceTier = 'TIER_1';
    tierReason = cls.matchesDucHoa
      ? 'Chuẩn Đức Hòa (Địa giới + GPS bounding box)'
      : 'Khớp GPS bounding box Đức Hòa (10.75-11.02, 106.30-106.58)';
    if (newCommune === 'Ngoài phạm vi' || newCommune === 'Ngoài Đức Hòa' || newCommune === 'Chưa xác định') {
      newCommune = input.knownCommuneFallback || 'Xã Đức Hòa';
    }
  } else if (confidenceTier === 'OUTSIDE' && input.knownCommuneFallback) {
    confidenceTier = 'TIER_3';
    newCommune = input.knownCommuneFallback;
    tierReason = `Cần duyệt (tìm theo từ khóa ${input.knownCommuneFallback})`;
  }

  if (confidenceTier === 'OUTSIDE') {
    return { saved: 0, tier1Saved: 0, skippedAgency: 0 };
  }

  const companyNameClean = (input.companyName || 'Chưa rõ tên DN').trim();
  const companyKey = normalizeCompanyKey(companyNameClean) || companyNameClean.toLowerCase();
  const emailsClean = (input.linkedEmails || []).map((e) => e.trim()).filter(Boolean);

  let saved = 0;
  let tier1Saved = 0;
  let skippedAgency = 0;

  for (const phone of uniqueMobiles) {
    const existingRows = (await prisma.$queryRawUnsafe(
      `SELECT * FROM "MobileHarvestLead" WHERE "phone" = ? LIMIT 1`,
      phone
    )) as HarvestedLeadRow[];

    const existing = existingRows[0];
    const nowIso = new Date().toISOString();
    const phoneE164 = normalizePhoneToE164(phone);
    const carrier = detectCarrier(phone);

    if (!existing) {
      const id = crypto.randomUUID();
      const sources = input.source;
      const companyNamesJson = JSON.stringify([companyKey]);
      const linkedEmails = emailsClean.slice(0, 5).join('; ') || null;

      await prisma.$executeRawUnsafe(
        `INSERT INTO "MobileHarvestLead" (
          "id", "phone", "phoneE164", "carrier", "companyName", "taxCode", "foundingDate",
          "address", "newCommune", "kcn", "confidenceTier", "tierReason",
          "websiteUrl", "mapsUrl", "lat", "lng", "category", "audienceTag",
          "linkedEmails", "sources", "companyNamesJson", "companyCount",
          "isAgencySuspect", "createdAt", "updatedAt"
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        phone,
        phoneE164,
        carrier,
        companyNameClean,
        input.taxCode || null,
        input.foundingDate || null,
        input.address || null,
        newCommune,
        cls.kcn || null,
        confidenceTier,
        tierReason,
        input.websiteUrl || null,
        input.mapsUrl || null,
        typeof input.lat === 'number' ? input.lat : null,
        typeof input.lng === 'number' ? input.lng : null,
        input.category || null,
        input.audienceTag || null,
        linkedEmails,
        sources,
        companyNamesJson,
        1,
        0,
        nowIso,
        nowIso
      );

      saved += 1;
      if (confidenceTier === 'TIER_1') tier1Saved += 1;
    } else {
      const mergedSources = Array.from(
        new Set([...parseSourcesList(existing.sources), input.source])
      ).join(',');

      const mergedKeys = Array.from(
        new Set([...parseCompanyKeys(existing.companyNamesJson), companyKey])
      );
      const companyCount = Math.max(1, mergedKeys.length);
      const isAgencySuspect = companyCount >= 3;

      const existingRank = TIER_RANK[existing.confidenceTier] || 1;
      const newRank = TIER_RANK[confidenceTier] || 1;
      const upgradeMeta = newRank > existingRank;

      const mergedEmailsSet = new Set<string>(
        (existing.linkedEmails || '')
          .split(';')
          .map((e) => e.trim())
          .filter(Boolean)
      );
      for (const e of emailsClean) {
        if (mergedEmailsSet.size < 5) mergedEmailsSet.add(e);
      }

      const nextTier = upgradeMeta ? confidenceTier : existing.confidenceTier;
      const nextReason = isAgencySuspect
        ? `Nghi số cò/dịch vụ (${companyCount} công ty dùng chung)`
        : upgradeMeta
          ? tierReason
          : existing.tierReason;

      await prisma.$executeRawUnsafe(
        `UPDATE "MobileHarvestLead" SET
          "companyName" = ?,
          "taxCode" = ?,
          "foundingDate" = ?,
          "address" = ?,
          "newCommune" = ?,
          "kcn" = ?,
          "confidenceTier" = ?,
          "tierReason" = ?,
          "websiteUrl" = ?,
          "mapsUrl" = ?,
          "lat" = ?,
          "lng" = ?,
          "category" = ?,
          "audienceTag" = ?,
          "linkedEmails" = ?,
          "sources" = ?,
          "companyNamesJson" = ?,
          "companyCount" = ?,
          "isAgencySuspect" = ?,
          "updatedAt" = ?
        WHERE "phone" = ?`,
        upgradeMeta ? companyNameClean : existing.companyName,
        existing.taxCode || input.taxCode || null,
        existing.foundingDate || input.foundingDate || null,
        upgradeMeta ? input.address || existing.address : existing.address || input.address || null,
        upgradeMeta ? newCommune : existing.newCommune,
        existing.kcn || cls.kcn || null,
        nextTier,
        nextReason,
        existing.websiteUrl || input.websiteUrl || null,
        existing.mapsUrl || input.mapsUrl || null,
        existing.lat ?? (typeof input.lat === 'number' ? input.lat : null),
        existing.lng ?? (typeof input.lng === 'number' ? input.lng : null),
        existing.category || input.category || null,
        existing.audienceTag || input.audienceTag || null,
        Array.from(mergedEmailsSet).join('; ') || null,
        mergedSources,
        JSON.stringify(mergedKeys),
        companyCount,
        isAgencySuspect ? 1 : 0,
        nowIso,
        phone
      );

      saved += 1;
      if (isAgencySuspect) skippedAgency += 1;
      else if (nextTier === 'TIER_1' && existing.confidenceTier !== 'TIER_1') {
        tier1Saved += 1;
      }
    }
  }

  if (saved > 0) {
    invalidateMobileFilterCache();
  }

  return { saved, tier1Saved, skippedAgency };
}

export async function listHarvestedMobileLeads(): Promise<HarvestedLeadRow[]> {
  await ensureMobileHarvestTable();
  const rows = (await prisma.$queryRawUnsafe(
    `SELECT * FROM "MobileHarvestLead"`
  )) as HarvestedLeadRow[];
  return rows;
}

export async function getMobileHarvesterSummary(): Promise<MobileHarvesterSummary> {
  await ensureMobileHarvestTable();
  const rows = (await prisma.$queryRawUnsafe(
    `SELECT "confidenceTier", "sources", "isAgencySuspect" FROM "MobileHarvestLead"`
  )) as Array<{
    confidenceTier: string;
    sources: string;
    isAgencySuspect: number | boolean;
  }>;

  let tier1Harvested = 0;
  let fromMaps = 0;
  let fromWarehouseWeb = 0;
  let fromMst = 0;
  let fromRecruitment = 0;
  let agencySuspectTotal = 0;

  for (const r of rows) {
    const isAgency = Boolean(r.isAgencySuspect);
    if (isAgency) {
      agencySuspectTotal += 1;
      continue;
    }
    if (r.confidenceTier === 'TIER_1') tier1Harvested += 1;
    const srcList = parseSourcesList(r.sources);
    if (srcList.includes('GOOGLE_MAPS')) fromMaps += 1;
    if (srcList.includes('WAREHOUSE_WEB')) fromWarehouseWeb += 1;
    if (srcList.includes('PUBLIC_MST')) fromMst += 1;
    if (srcList.includes('RECRUITMENT_KCN')) fromRecruitment += 1;
  }

  return {
    tier1Total: tier1Harvested,
    targetTier1: 1000,
    fromMaps,
    fromWarehouseWeb,
    fromMstAndRecruitment: fromMst + fromRecruitment,
    fromMst,
    fromRecruitment,
    harvestedTableTotal: rows.length,
    agencySuspectTotal,
  };
}
