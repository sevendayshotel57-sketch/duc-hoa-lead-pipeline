import fs from 'node:fs';
import path from 'node:path';
import { prisma } from '@/lib/prisma';
import {
  evaluateEntityEmailCoherence,
  sanitizeOfficialCompanyWebsite,
} from '@/lib/entity-email-guard';

export type AuditMismatchCategory =
  | 'CONFIRMED_JUNK'
  | 'NEEDS_GOOGLE_CHECK'
  | 'GOOGLE_VERIFIED_OK'
  | 'GOOGLE_SUGGEST_RENAME'
  | 'HARD_MISMATCH'
  | 'CROSS_COMPANY_DUPLICATE'
  | 'SUSPECT_CLUSTER';

export interface AuditMismatchItem {
  id: string;
  email: string;
  canonicalGmail: string;
  emailType: string;
  emailDomain: string;
  companyName: string;
  cleanDomain: string | null;
  foundOrigin: string;
  foundOnUrl: string;
  verifyStatus: string;
  auditStatus: string;
  auditNote: string | null;
  suggestedCompany: string | null;
  category: AuditMismatchCategory;
  reason: string;
  ruleCode: string;
}

export interface QuarantineFileInfo {
  fileName: string;
  createdAt: string;
  action: string;
  recordCount: number;
}

export interface AuditScanReport {
  totalScanned: number;
  confirmedJunkCount: number;
  needsGoogleCheckCount: number;
  googleVerifiedCount: number;
  googleRenameCount: number;
  confirmedJunkIds: string[];
  needsGoogleCheckIds: string[];
  confirmedJunkItems: AuditMismatchItem[];
  needsGoogleCheckItems: AuditMismatchItem[];
  googleVerifiedItems: AuditMismatchItem[];
  googleRenameItems: AuditMismatchItem[];
  hardMismatchCount: number;
  crossCompanyDuplicateCount: number;
  suspectClusterCount: number;
  totalFlagged: number;
  hardMismatchIds: string[];
  items: AuditMismatchItem[];
  quarantineFiles: QuarantineFileInfo[];
}

export interface AuditCleanupResult {
  action: string;
  affectedCount: number;
  quarantineFileName: string | null;
  restoredFromFile?: string;
  message: string;
}

function getBackupsDir(): string {
  return path.resolve(process.cwd(), 'backups');
}

function ensureBackupsDir(): string {
  const dir = getBackupsDir();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function formatBackupTimestamp(): string {
  const now = new Date();
  const yyyy = String(now.getFullYear());
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const mi = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  return `${yyyy}${mm}${dd}-${hh}${mi}${ss}`;
}

export function listQuarantineFiles(): QuarantineFileInfo[] {
  const dir = getBackupsDir();
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir).filter((f) => /^quarantine-mismatches-.*\.json$/i.test(f));
  const infos: QuarantineFileInfo[] = [];

  for (const fileName of entries) {
    try {
      const fullPath = path.join(dir, fileName);
      const raw = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as {
        createdAt?: string;
        action?: string;
        affectedGmails?: unknown[];
      };
      infos.push({
        fileName,
        createdAt: raw.createdAt || '',
        action: raw.action || '',
        recordCount: Array.isArray(raw.affectedGmails) ? raw.affectedGmails.length : 0,
      });
    } catch {
      // Ignore malformed backup entries
    }
  }

  return infos.sort((a, b) => b.fileName.localeCompare(a.fileName));
}

async function writeQuarantineBackup(
  action: string,
  gmailIds: string[],
  note: string
): Promise<string | null> {
  if (gmailIds.length === 0) return null;

  const gmails = await prisma.businessGmail.findMany({
    where: { id: { in: gmailIds } },
  });
  if (gmails.length === 0) return null;

  const businessIds = Array.from(new Set(gmails.map((g) => g.businessId)));
  const sites = await prisma.businessSite.findMany({
    where: { id: { in: businessIds } },
  });

  const dir = ensureBackupsDir();
  const baseName = `quarantine-mismatches-${formatBackupTimestamp()}`;
  let fileName = `${baseName}.json`;
  let counter = 1;
  while (fs.existsSync(path.join(dir, fileName))) {
    fileName = `${baseName}-${counter}.json`;
    counter += 1;
  }

  const payload = {
    createdAt: new Date().toISOString(),
    action,
    note,
    affectedGmails: gmails,
    affectedSites: sites,
  };

  fs.writeFileSync(path.join(dir, fileName), JSON.stringify(payload, null, 2), 'utf8');
  return fileName;
}

async function recalculateBatchCounters(batchIds: string[]): Promise<void> {
  const uniqueIds = Array.from(new Set(batchIds.filter(Boolean)));
  for (const batchId of uniqueIds) {
    const [companiesFound, websitesFound, gmailsFound] = await Promise.all([
      prisma.businessSite.count({ where: { batchId } }),
      prisma.businessSite.count({ where: { batchId, websiteUrl: { not: null } } }),
      prisma.businessGmail.count({ where: { batchId } }),
    ]);
    await prisma.scrapeBatch
      .update({
        where: { id: batchId },
        data: { companiesFound, websitesFound, gmailsFound },
      })
      .catch(() => {});
  }
}

/**
 * 100% read-only Dry-Run audit across prisma/dev.db classifying into 3 clear groups:
 * 1. CONFIRMED_JUNK: strictly system/press/legal/job-test/web-agency junk (safe to purge).
 * 2. NEEDS_GOOGLE_CHECK: unconfirmed emails / job-posting names queued for Google API Grounding.
 * 3. GOOGLE_VERIFIED_OK & GOOGLE_SUGGEST_RENAME: audited by Gemini + Google Search Grounding.
 */
export async function scanDatabaseMismatches(): Promise<AuditScanReport> {
  const rows = await prisma.businessGmail.findMany({
    include: {
      business: {
        select: {
          id: true,
          cleanDomain: true,
          websiteUrl: true,
          companyName: true,
        },
      },
    },
    orderBy: { createdAt: 'desc' },
  });

  const confirmedJunkIds: string[] = [];
  const needsGoogleCheckIds: string[] = [];
  const confirmedJunkItems: AuditMismatchItem[] = [];
  const needsGoogleCheckItems: AuditMismatchItem[] = [];
  const googleVerifiedItems: AuditMismatchItem[] = [];
  const googleRenameItems: AuditMismatchItem[] = [];

  for (const row of rows) {
    const officialWeb = sanitizeOfficialCompanyWebsite(
      row.websiteUrl || row.business?.websiteUrl || row.business?.cleanDomain
    );
    const eType =
      row.emailType === 'CORPORATE' || row.emailType === 'OTHER_PROVIDER'
        ? row.emailType
        : 'GMAIL';

    const makeItem = (
      category: AuditMismatchCategory,
      reason: string,
      ruleCode: string
    ): AuditMismatchItem => ({
      id: row.id,
      email: row.email,
      canonicalGmail: row.canonicalGmail,
      emailType: row.emailType,
      emailDomain: row.emailDomain,
      companyName: row.companyName,
      cleanDomain: officialWeb.cleanDomain,
      foundOrigin: row.foundOrigin,
      foundOnUrl: row.foundOnUrl,
      verifyStatus: row.verifyStatus,
      auditStatus: row.auditStatus,
      auditNote: row.auditNote,
      suggestedCompany: row.suggestedCompany,
      category,
      reason,
      ruleCode,
    });

    if (row.auditStatus === 'CONFIRMED_JUNK') {
      confirmedJunkIds.push(row.id);
      confirmedJunkItems.push(
        makeItem(
          'CONFIRMED_JUNK',
          row.auditNote || 'Đã xác nhận là email rác hệ thống / cổng trung gian',
          'DB_CONFIRMED_JUNK'
        )
      );
      continue;
    }

    if (row.auditStatus === 'GOOGLE_SUGGEST_RENAME' && row.suggestedCompany) {
      googleRenameItems.push(
        makeItem(
          'GOOGLE_SUGGEST_RENAME',
          row.auditNote || `Google đề xuất đổi sang: ${row.suggestedCompany}`,
          'GOOGLE_SUGGEST_RENAME'
        )
      );
      continue;
    }

    if (row.auditStatus === 'GOOGLE_VERIFIED_OK' || row.auditStatus === 'LOCAL_MATCH_OK') {
      googleVerifiedItems.push(
        makeItem(
          'GOOGLE_VERIFIED_OK',
          row.auditNote || 'Đã xác minh khớp doanh nghiệp',
          row.auditStatus
        )
      );
      continue;
    }

    const check = evaluateEntityEmailCoherence({
      email: row.email,
      emailType: eType,
      emailDomain: row.emailDomain,
      companyName: row.companyName,
      cleanCompanyDomain: officialWeb.cleanDomain,
      foundOnUrl: row.foundOnUrl,
      foundOrigin: row.foundOrigin,
    });

    if (check.auditBucket === 'CONFIRMED_JUNK') {
      confirmedJunkIds.push(row.id);
      confirmedJunkItems.push(
        makeItem(
          'CONFIRMED_JUNK',
          check.reason || 'Email rác hệ thống / báo chí / test sàn việc làm',
          check.ruleCode || 'CONFIRMED_JUNK'
        )
      );
    } else if (check.auditBucket === 'NEEDS_GOOGLE_CHECK') {
      needsGoogleCheckIds.push(row.id);
      needsGoogleCheckItems.push(
        makeItem(
          'NEEDS_GOOGLE_CHECK',
          row.auditNote || check.reason || 'Cần Google API kiểm tra thực tế',
          check.ruleCode || 'NEEDS_GOOGLE_CHECK'
        )
      );
    }
  }

  const combinedFlagged = [
    ...confirmedJunkItems,
    ...googleRenameItems,
    ...needsGoogleCheckItems,
  ];

  return {
    totalScanned: rows.length,
    confirmedJunkCount: confirmedJunkIds.length,
    needsGoogleCheckCount: needsGoogleCheckIds.length,
    googleVerifiedCount: googleVerifiedItems.length,
    googleRenameCount: googleRenameItems.length,
    confirmedJunkIds,
    needsGoogleCheckIds,
    confirmedJunkItems: confirmedJunkItems.slice(0, 300),
    needsGoogleCheckItems: needsGoogleCheckItems.slice(0, 300),
    googleVerifiedItems: googleVerifiedItems.slice(0, 200),
    googleRenameItems: googleRenameItems.slice(0, 200),
    hardMismatchCount: confirmedJunkIds.length,
    crossCompanyDuplicateCount: 0,
    suspectClusterCount: needsGoogleCheckIds.length,
    totalFlagged:
      confirmedJunkIds.length + needsGoogleCheckIds.length + googleRenameItems.length,
    hardMismatchIds: confirmedJunkIds,
    items: combinedFlagged.slice(0, 500),
    quarantineFiles: listQuarantineFiles(),
  };
}

export async function executeMismatchCleanup(params: {
  action:
    | 'PURGE_HARD_MISMATCHES'
    | 'PURGE_CONFIRMED_JUNK'
    | 'PURGE_SELECTED_IDS'
    | 'UNLINK_WRONG_COMPANY_NAME'
    | 'APPLY_GOOGLE_RENAMES'
    | 'UPDATE_SINGLE_ROW'
    | 'RESTORE_LAST_QUARANTINE';
  ids?: string[];
  id?: string;
  companyName?: string;
  fileName?: string;
}): Promise<AuditCleanupResult> {
  if (params.action === 'PURGE_HARD_MISMATCHES' || params.action === 'PURGE_CONFIRMED_JUNK') {
    const scan = await scanDatabaseMismatches();
    const targetIds = scan.confirmedJunkIds;
    if (targetIds.length === 0) {
      return {
        action: params.action,
        affectedCount: 0,
        quarantineFileName: null,
        message: 'Không phát hiện bản ghi rác hệ thống (CONFIRMED_JUNK) nào cần xóa.',
      };
    }

    const targets = await prisma.businessGmail.findMany({
      where: { id: { in: targetIds } },
      select: { id: true, batchId: true },
    });
    const batchIds = targets.map((t) => t.batchId);
    const quarantineFileName = await writeQuarantineBackup(
      params.action,
      targetIds,
      'Tự động sao lưu trước khi xóa nhóm Rác Hệ Thống / Báo Chí / Test Sàn (CONFIRMED_JUNK)'
    );

    await prisma.$transaction(async (tx) => {
      for (let i = 0; i < targetIds.length; i += 200) {
        await tx.businessGmail.deleteMany({
          where: { id: { in: targetIds.slice(i, i + 200) } },
        });
      }
    });

    await recalculateBatchCounters(batchIds);

    return {
      action: params.action,
      affectedCount: targets.length,
      quarantineFileName,
      message: `Đã xóa an toàn ${targets.length} Email rác hệ thống/báo chí/test sàn (sao lưu: backups/${quarantineFileName}).`,
    };
  }

  if (params.action === 'APPLY_GOOGLE_RENAMES') {
    const filterIds = Array.from(new Set((params.ids || []).filter(Boolean)));
    const targets = await prisma.businessGmail.findMany({
      where: {
        auditStatus: 'GOOGLE_SUGGEST_RENAME',
        suggestedCompany: { not: null },
        ...(filterIds.length > 0 ? { id: { in: filterIds } } : {}),
      },
    });

    const validTargets = targets.filter(
      (t) => t.suggestedCompany && t.suggestedCompany.trim().length >= 2
    );
    if (validTargets.length === 0) {
      return {
        action: params.action,
        affectedCount: 0,
        quarantineFileName: null,
        message: 'Không có dòng nào đang chờ đổi sang tên công ty do Google API tìm thấy.',
      };
    }

    const quarantineFileName = await writeQuarantineBackup(
      params.action,
      validTargets.map((t) => t.id),
      'Sao lưu trước khi cập nhật tên công ty thật theo gợi ý từ Google Search Grounding'
    );

    await prisma.$transaction(async (tx) => {
      for (const row of validTargets) {
        const nextName = row.suggestedCompany!.trim();
        await tx.businessGmail.update({
          where: { id: row.id },
          data: {
            companyName: nextName,
            auditStatus: 'GOOGLE_VERIFIED_OK',
            auditNote: row.auditNote
              ? `${row.auditNote} (Đã cập nhật từ: ${row.companyName})`
              : `Đã cập nhật sang tên đúng theo Google (cũ: ${row.companyName})`,
            suggestedCompany: null,
            auditedAt: new Date(),
          },
        });
      }
    });

    return {
      action: params.action,
      affectedCount: validTargets.length,
      quarantineFileName,
      message: `Đã cập nhật ${validTargets.length} Email về đúng tên doanh nghiệp thật từ Google (sao lưu: backups/${quarantineFileName}).`,
    };
  }

  if (params.action === 'PURGE_SELECTED_IDS') {
    const uniqueIds = Array.from(new Set((params.ids || []).filter(Boolean)));
    if (uniqueIds.length === 0) {
      throw new Error('Vui lòng chọn ít nhất 1 dòng cần xóa.');
    }

    const targets = await prisma.businessGmail.findMany({
      where: { id: { in: uniqueIds } },
      select: { id: true, batchId: true },
    });
    if (targets.length === 0) {
      return {
        action: params.action,
        affectedCount: 0,
        quarantineFileName: null,
        message: 'Không tìm thấy bản ghi tương ứng để xóa.',
      };
    }

    const foundIds = targets.map((t) => t.id);
    const batchIds = targets.map((t) => t.batchId);
    const quarantineFileName = await writeQuarantineBackup(
      params.action,
      foundIds,
      'Sao lưu trước khi xóa các dòng được người dùng tích chọn'
    );

    await prisma.$transaction(async (tx) => {
      for (let i = 0; i < foundIds.length; i += 200) {
        await tx.businessGmail.deleteMany({
          where: { id: { in: foundIds.slice(i, i + 200) } },
        });
      }
    });

    await recalculateBatchCounters(batchIds);

    return {
      action: params.action,
      affectedCount: foundIds.length,
      quarantineFileName,
      message: `Đã xóa ${foundIds.length} bản ghi đã chọn (sao lưu: backups/${quarantineFileName}).`,
    };
  }

  if (params.action === 'UNLINK_WRONG_COMPANY_NAME') {
    const uniqueIds = Array.from(new Set((params.ids || []).filter(Boolean)));
    if (uniqueIds.length === 0) {
      throw new Error('Vui lòng chọn ít nhất 1 dòng cần tách tên công ty gán sai.');
    }

    const targets = await prisma.businessGmail.findMany({
      where: { id: { in: uniqueIds } },
    });
    if (targets.length === 0) {
      return {
        action: params.action,
        affectedCount: 0,
        quarantineFileName: null,
        message: 'Không tìm thấy bản ghi để tách tên công ty.',
      };
    }

    const foundIds = targets.map((t) => t.id);
    const quarantineFileName = await writeQuarantineBackup(
      params.action,
      foundIds,
      'Sao lưu trước khi gỡ tên công ty gán sai nhưng giữ nguyên địa chỉ Email'
    );

    const UNLINKED_LABEL = 'Chưa xác định doanh nghiệp (Đã tách gán nhầm)';

    await prisma.$transaction(async (tx) => {
      for (const row of targets) {
        const isolatedDedupeKey = `unlinked_${row.canonicalGmail}`;
        let isolatedSite = await tx.businessSite.findUnique({
          where: { dedupeKey: isolatedDedupeKey },
          select: { id: true },
        });

        if (!isolatedSite) {
          isolatedSite = await tx.businessSite.create({
            data: {
              dedupeKey: isolatedDedupeKey,
              batchId: row.batchId,
              companyName: UNLINKED_LABEL,
              regionName: row.regionName,
              categoryName: row.categoryName,
              tv247ListingUrl: row.foundOnUrl,
              webCrawlStatus: 'NO_WEBSITE',
            },
            select: { id: true },
          });
        }

        await tx.businessGmail.update({
          where: { id: row.id },
          data: {
            businessId: isolatedSite.id,
            companyName: UNLINKED_LABEL,
            websiteUrl: null,
          },
        });
      }
    });

    await recalculateBatchCounters(targets.map((t) => t.batchId));

    return {
      action: params.action,
      affectedCount: targets.length,
      quarantineFileName,
      message: `Đã giữ nguyên ${targets.length} Email nhưng tách khỏi tên công ty gán nhầm (sao lưu: backups/${quarantineFileName}).`,
    };
  }

  if (params.action === 'UPDATE_SINGLE_ROW') {
    const targetId = (params.id || '').trim();
    const nextCompanyName = (params.companyName || '').trim();
    if (!targetId || nextCompanyName.length < 2) {
      throw new Error('Tên doanh nghiệp mới phải có ít nhất 2 ký tự.');
    }

    const existing = await prisma.businessGmail.findUnique({
      where: { id: targetId },
    });
    if (!existing) {
      throw new Error('Không tìm thấy dòng Email cần cập nhật.');
    }

    const quarantineFileName = await writeQuarantineBackup(
      params.action,
      [targetId],
      `Sao lưu trước khi sửa tên công ty cho ${existing.email}`
    );

    await prisma.businessGmail.update({
      where: { id: targetId },
      data: { companyName: nextCompanyName },
    });

    return {
      action: params.action,
      affectedCount: 1,
      quarantineFileName,
      message: `Đã cập nhật tên doanh nghiệp cho ${existing.email}.`,
    };
  }

  // RESTORE_LAST_QUARANTINE
  const files = listQuarantineFiles();
  if (files.length === 0) {
    throw new Error('Chưa có bản sao lưu Quarantine nào trong thư mục backups/.');
  }

  const chosenName = params.fileName?.trim()
    ? path.basename(params.fileName.trim())
    : files[0].fileName;
  const dir = getBackupsDir();
  const resolvedPath = path.resolve(dir, chosenName);
  if (!resolvedPath.startsWith(dir + path.sep) || !fs.existsSync(resolvedPath)) {
    throw new Error('Không tìm thấy file sao lưu Quarantine hợp lệ.');
  }

  const rawBackup = JSON.parse(fs.readFileSync(resolvedPath, 'utf8')) as {
    affectedGmails?: Array<{
      id: string;
      canonicalGmail: string;
      email: string;
      emailType: string;
      emailDomain: string;
      isCatchAll: boolean;
      businessId: string;
      batchId: string;
      companyName: string;
      regionName: string;
      categoryName: string;
      phone: string | null;
      address: string | null;
      websiteUrl: string | null;
      foundOnUrl: string;
      foundOrigin: string;
      verifyStatus: string;
      verifyNote: string | null;
      verifiedAt: string | null;
      auditStatus?: string;
      auditNote?: string | null;
      suggestedCompany?: string | null;
      auditedAt?: string | null;
      createdAt: string;
    }>;
    affectedSites?: Array<{
      id: string;
      dedupeKey: string;
      batchId: string;
      companyName: string;
      regionName: string;
      categoryName: string;
      address: string | null;
      phone: string | null;
      tv247ListingUrl: string;
      rawWebsiteUrl: string | null;
      websiteUrl: string | null;
      cleanDomain: string | null;
      directoryEmail: string | null;
      webCrawlStatus: string;
      httpStatus: number | null;
      subpagesScanned: number;
      workEmailsNote: string | null;
      errorNote: string | null;
      crawledAt: string | null;
      createdAt: string;
    }>;
  };

  const gmailsToRestore = rawBackup.affectedGmails || [];
  const sitesToRestore = rawBackup.affectedSites || [];
  if (gmailsToRestore.length === 0) {
    return {
      action: params.action,
      affectedCount: 0,
      quarantineFileName: null,
      restoredFromFile: chosenName,
      message: `File sao lưu ${chosenName} không chứa bản ghi Email nào.`,
    };
  }

  const restoredBatchIds: string[] = [];
  await prisma.$transaction(async (tx) => {
    for (const s of sitesToRestore) {
      const batchExists = await tx.scrapeBatch.findUnique({
        where: { id: s.batchId },
        select: { id: true },
      });
      if (!batchExists) {
        await tx.scrapeBatch.create({
          data: {
            id: s.batchId,
            regionLabel: s.regionName || 'Khôi phục Quarantine',
            categoryLabel: s.categoryName || 'Tổng hợp',
            status: 'COMPLETED',
          },
        });
      }

      const siteById = await tx.businessSite.findUnique({
        where: { id: s.id },
        select: { id: true },
      });
      const siteByKey = await tx.businessSite.findUnique({
        where: { dedupeKey: s.dedupeKey },
        select: { id: true },
      });
      if (!siteById && !siteByKey) {
        await tx.businessSite.create({
          data: {
            id: s.id,
            dedupeKey: s.dedupeKey,
            batchId: s.batchId,
            companyName: s.companyName,
            regionName: s.regionName,
            categoryName: s.categoryName,
            address: s.address,
            phone: s.phone,
            tv247ListingUrl: s.tv247ListingUrl,
            rawWebsiteUrl: s.rawWebsiteUrl,
            websiteUrl: s.websiteUrl,
            cleanDomain: s.cleanDomain,
            directoryEmail: s.directoryEmail,
            webCrawlStatus: s.webCrawlStatus,
            httpStatus: s.httpStatus,
            subpagesScanned: s.subpagesScanned,
            workEmailsNote: s.workEmailsNote,
            errorNote: s.errorNote,
            crawledAt: s.crawledAt ? new Date(s.crawledAt) : null,
            createdAt: s.createdAt ? new Date(s.createdAt) : new Date(),
          },
        });
      }
    }

    for (const g of gmailsToRestore) {
      restoredBatchIds.push(g.batchId);
      const batchExists = await tx.scrapeBatch.findUnique({
        where: { id: g.batchId },
        select: { id: true },
      });
      if (!batchExists) {
        await tx.scrapeBatch.create({
          data: {
            id: g.batchId,
            regionLabel: g.regionName || 'Khôi phục Quarantine',
            categoryLabel: g.categoryName || 'Tổng hợp',
            status: 'COMPLETED',
          },
        });
      }

      let validBusinessId = g.businessId;
      const bizExists = await tx.businessSite.findUnique({
        where: { id: g.businessId },
        select: { id: true },
      });
      if (!bizExists) {
        const fallbackSite = sitesToRestore.find((s) => s.id === g.businessId);
        const byDedupe = fallbackSite
          ? await tx.businessSite.findUnique({
              where: { dedupeKey: fallbackSite.dedupeKey },
              select: { id: true },
            })
          : null;
        if (byDedupe) {
          validBusinessId = byDedupe.id;
        } else {
          const recreated = await tx.businessSite.create({
            data: {
              dedupeKey: `restored_${g.canonicalGmail}_${Date.now()}`,
              batchId: g.batchId,
              companyName: g.companyName,
              regionName: g.regionName,
              categoryName: g.categoryName,
              tv247ListingUrl: g.foundOnUrl,
              websiteUrl: g.websiteUrl,
              webCrawlStatus: 'NO_WEBSITE',
            },
            select: { id: true },
          });
          validBusinessId = recreated.id;
        }
      }

      const existingByCanonical = await tx.businessGmail.findUnique({
        where: { canonicalGmail: g.canonicalGmail },
        select: { id: true },
      });

      if (existingByCanonical) {
        await tx.businessGmail.update({
          where: { id: existingByCanonical.id },
          data: {
            email: g.email,
            emailType: g.emailType,
            emailDomain: g.emailDomain,
            isCatchAll: g.isCatchAll,
            businessId: validBusinessId,
            batchId: g.batchId,
            companyName: g.companyName,
            regionName: g.regionName,
            categoryName: g.categoryName,
            phone: g.phone,
            address: g.address,
            websiteUrl: g.websiteUrl,
            foundOnUrl: g.foundOnUrl,
            foundOrigin: g.foundOrigin,
            verifyStatus: g.verifyStatus,
            verifyNote: g.verifyNote,
            verifiedAt: g.verifiedAt ? new Date(g.verifiedAt) : null,
            auditStatus: g.auditStatus || 'UNCHECKED',
            auditNote: g.auditNote ?? null,
            suggestedCompany: g.suggestedCompany ?? null,
            auditedAt: g.auditedAt ? new Date(g.auditedAt) : null,
          },
        });
      } else {
        await tx.businessGmail.create({
          data: {
            id: g.id,
            canonicalGmail: g.canonicalGmail,
            email: g.email,
            emailType: g.emailType,
            emailDomain: g.emailDomain,
            isCatchAll: g.isCatchAll,
            businessId: validBusinessId,
            batchId: g.batchId,
            companyName: g.companyName,
            regionName: g.regionName,
            categoryName: g.categoryName,
            phone: g.phone,
            address: g.address,
            websiteUrl: g.websiteUrl,
            foundOnUrl: g.foundOnUrl,
            foundOrigin: g.foundOrigin,
            verifyStatus: g.verifyStatus,
            verifyNote: g.verifyNote,
            verifiedAt: g.verifiedAt ? new Date(g.verifiedAt) : null,
            auditStatus: g.auditStatus || 'UNCHECKED',
            auditNote: g.auditNote ?? null,
            suggestedCompany: g.suggestedCompany ?? null,
            auditedAt: g.auditedAt ? new Date(g.auditedAt) : null,
            createdAt: g.createdAt ? new Date(g.createdAt) : new Date(),
          },
        });
      }
    }
  });

  await recalculateBatchCounters(restoredBatchIds);

  return {
    action: params.action,
    affectedCount: gmailsToRestore.length,
    quarantineFileName: null,
    restoredFromFile: chosenName,
    message: `Đã khôi phục nguyên vẹn ${gmailsToRestore.length} bản ghi từ ${chosenName}.`,
  };
}
