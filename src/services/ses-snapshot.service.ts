import fs from 'node:fs';
import path from 'node:path';
import { ensureSqliteWalMode, prisma } from '@/lib/prisma';
import { SES_SAFE_LIMITS } from '@/config/email-filter-rules';
import { diagnosticLogger } from '@/lib/diagnostic-logger';
import type { SesSnapshotInfo } from '@/types/tv247';

interface SnapshotGmailRow {
  id: string;
  verifyStatus: string;
  verifyNote: string | null;
  isCatchAll: boolean;
  verifiedAt: string | null;
  sesTier: string;
  sesReasonCode: string | null;
  sesReasonNote: string | null;
  sesCheckedAt: string | null;
  mailProvider: string | null;
  hasValidSpf: boolean | null;
  websiteAlive: boolean | null;
  auditStatus: string;
}

interface SnapshotExclusionRow {
  email: string;
  emailDomain: string;
  sourceType: string;
  sourceLabel: string | null;
}

interface SesSnapshotPayload {
  version: number;
  createdAt: string;
  reason: string;
  emailCount: number;
  exclusionCount: number;
  gmails: SnapshotGmailRow[];
  exclusions: SnapshotExclusionRow[];
}

export function getSesSnapshotsDir(): string {
  return path.resolve(process.cwd(), 'backups', 'ses-snapshots');
}

function ensureSesSnapshotsDir(): string {
  const dir = getSesSnapshotsDir();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function formatSnapshotTimestamp(date: Date = new Date()): string {
  const yyyy = String(date.getFullYear());
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mi = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${yyyy}${mm}${dd}-${hh}${mi}${ss}`;
}

export async function createSesSnapshot(reason: string): Promise<SesSnapshotInfo> {
  await ensureSqliteWalMode();

  const [gmails, exclusions] = await Promise.all([
    prisma.businessGmail.findMany({
      select: {
        id: true,
        verifyStatus: true,
        verifyNote: true,
        isCatchAll: true,
        verifiedAt: true,
        sesTier: true,
        sesReasonCode: true,
        sesReasonNote: true,
        sesCheckedAt: true,
        mailProvider: true,
        hasValidSpf: true,
        websiteAlive: true,
        auditStatus: true,
      },
    }),
    prisma.emailExclusion.findMany({
      select: {
        email: true,
        emailDomain: true,
        sourceType: true,
        sourceLabel: true,
      },
    }),
  ]);

  const createdAt = new Date().toISOString();
  const payload: SesSnapshotPayload = {
    version: 1,
    createdAt,
    reason: reason.trim() || 'manual-backup',
    emailCount: gmails.length,
    exclusionCount: exclusions.length,
    gmails: gmails.map((g) => ({
      id: g.id,
      verifyStatus: g.verifyStatus,
      verifyNote: g.verifyNote,
      isCatchAll: g.isCatchAll,
      verifiedAt: g.verifiedAt ? g.verifiedAt.toISOString() : null,
      sesTier: g.sesTier || 'UNSCANNED',
      sesReasonCode: g.sesReasonCode,
      sesReasonNote: g.sesReasonNote,
      sesCheckedAt: g.sesCheckedAt ? g.sesCheckedAt.toISOString() : null,
      mailProvider: g.mailProvider,
      hasValidSpf: g.hasValidSpf,
      websiteAlive: g.websiteAlive,
      auditStatus: g.auditStatus,
    })),
    exclusions: exclusions.map((e) => ({
      email: e.email,
      emailDomain: e.emailDomain,
      sourceType: e.sourceType,
      sourceLabel: e.sourceLabel,
    })),
  };

  const dir = ensureSesSnapshotsDir();
  const baseName = `ses-snapshot-${formatSnapshotTimestamp()}`;
  let fileName = `${baseName}.json`;
  let counter = 1;
  while (fs.existsSync(path.join(dir, fileName))) {
    fileName = `${baseName}-${counter}.json`;
    counter += 1;
  }

  const targetPath = path.join(dir, fileName);
  const tmpPath = `${targetPath}.tmp`;
  const serialized = JSON.stringify(payload);
  fs.writeFileSync(tmpPath, serialized, 'utf8');
  fs.renameSync(tmpPath, targetPath);

  const stat = fs.statSync(targetPath);

  return {
    fileName,
    createdAt,
    reason: payload.reason,
    emailCount: payload.emailCount,
    exclusionCount: payload.exclusionCount,
    sizeBytes: stat.size,
  };
}

export function listSesSnapshots(): SesSnapshotInfo[] {
  const dir = getSesSnapshotsDir();
  if (!fs.existsSync(dir)) return [];

  const files = fs
    .readdirSync(dir)
    .filter((f) => /^ses-snapshot-.*\.json$/i.test(f))
    .sort((a, b) => b.localeCompare(a));

  const infos: SesSnapshotInfo[] = [];
  for (const fileName of files) {
    try {
      const fullPath = path.join(dir, fileName);
      const stat = fs.statSync(fullPath);
      // Read only header metadata for quick listing (parse full if small enough)
      const raw = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as Partial<SesSnapshotPayload>;
      infos.push({
        fileName,
        createdAt: raw.createdAt || stat.mtime.toISOString(),
        reason: raw.reason || 'backup',
        emailCount:
          typeof raw.emailCount === 'number'
            ? raw.emailCount
            : Array.isArray(raw.gmails)
              ? raw.gmails.length
              : 0,
        exclusionCount:
          typeof raw.exclusionCount === 'number'
            ? raw.exclusionCount
            : Array.isArray(raw.exclusions)
              ? raw.exclusions.length
              : 0,
        sizeBytes: stat.size,
      });
    } catch {
      // Skip corrupted snapshot files
    }
  }

  return infos;
}

export async function restoreSesSnapshot(
  requestedFileName?: string,
  options: { restoreExclusions?: boolean } = {}
): Promise<{
  restoredFile: string;
  restoredEmailsCount: number;
  restoredExclusionsCount: number;
  restoredAt: string;
}> {
  const dir = getSesSnapshotsDir();
  if (!fs.existsSync(dir)) {
    throw new Error('Chưa có bản sao lưu snapshot nào trong thư mục backups/ses-snapshots/.');
  }

  let fileName: string;
  if (requestedFileName && requestedFileName.trim()) {
    const safeName = path.basename(requestedFileName.trim());
    if (!/^ses-snapshot-.*\.json$/i.test(safeName)) {
      throw new Error('Tên file snapshot không hợp lệ.');
    }
    fileName = safeName;
  } else {
    const available = fs
      .readdirSync(dir)
      .filter((f) => /^ses-snapshot-.*\.json$/i.test(f))
      .sort((a, b) => b.localeCompare(a));
    if (available.length === 0) {
      throw new Error('Không tìm thấy bản snapshot nào để khôi phục.');
    }
    fileName = available[0];
  }

  const fullPath = path.join(dir, fileName);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Không tìm thấy file snapshot: ${fileName}`);
  }

  const payload = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as SesSnapshotPayload;
  if (!Array.isArray(payload.gmails)) {
    throw new Error(`File snapshot không đúng định dạng: ${fileName}`);
  }

  await ensureSqliteWalMode();

  const chunkSize = SES_SAFE_LIMITS.dbFlushBatchSize;
  let restoredEmailsCount = 0;

  // Query existing IDs so deleted rows don't abort transaction
  const existingRows = await prisma.businessGmail.findMany({ select: { id: true } });
  const existingIds = new Set(existingRows.map((r) => r.id));
  const validGmails = payload.gmails.filter((g) => existingIds.has(g.id));

  for (let i = 0; i < validGmails.length; i += chunkSize) {
    const chunk = validGmails.slice(i, i + chunkSize);
    await prisma.$transaction(
      chunk.map((g) =>
        prisma.businessGmail.update({
          where: { id: g.id },
          data: {
            verifyStatus: g.verifyStatus,
            verifyNote: g.verifyNote,
            isCatchAll: Boolean(g.isCatchAll),
            verifiedAt: g.verifiedAt ? new Date(g.verifiedAt) : null,
            sesTier: g.sesTier || 'UNSCANNED',
            sesReasonCode: g.sesReasonCode,
            sesReasonNote: g.sesReasonNote,
            sesCheckedAt: g.sesCheckedAt ? new Date(g.sesCheckedAt) : null,
            mailProvider: g.mailProvider,
            hasValidSpf: g.hasValidSpf,
            websiteAlive: g.websiteAlive,
            auditStatus: g.auditStatus || 'UNCHECKED',
          },
        })
      )
    );
    restoredEmailsCount += chunk.length;
  }

  let restoredExclusionsCount = 0;
  if (options.restoreExclusions && Array.isArray(payload.exclusions)) {
    await prisma.emailExclusion.deleteMany({});
    for (let i = 0; i < payload.exclusions.length; i += chunkSize) {
      const chunk = payload.exclusions.slice(i, i + chunkSize);
      await prisma.$transaction(
        chunk.map((e) =>
          prisma.emailExclusion.upsert({
            where: { email: e.email },
            update: {
              emailDomain: e.emailDomain,
              sourceType: e.sourceType,
              sourceLabel: e.sourceLabel,
            },
            create: {
              email: e.email,
              emailDomain: e.emailDomain,
              sourceType: e.sourceType,
              sourceLabel: e.sourceLabel,
            },
          })
        )
      );
      restoredExclusionsCount += chunk.length;
    }
  }

  return {
    restoredFile: fileName,
    restoredEmailsCount,
    restoredExclusionsCount,
    restoredAt: new Date().toISOString(),
  };
}

export function deleteSesSnapshotFile(fileName: string): boolean {
  const safeName = path.basename(fileName.trim());
  if (!/^ses-snapshot-.*\.json$/i.test(safeName)) return false;
  const fullPath = path.join(getSesSnapshotsDir(), safeName);
  if (fs.existsSync(fullPath)) {
    fs.unlinkSync(fullPath);
    return true;
  }
  return false;
}

export function logRollbackInstructions(error: unknown, snapshotFile: string | null): void {
  const msg = error instanceof Error ? error.message : String(error);
  const instructions = snapshotFile
    ? `HUONG DAN ROLLBACK: Goi POST /api/ses-safe/rollback voi body {"fileName":"${snapshotFile}"} hoac bam nut "Khoi Phuc (Rollback)" tai Tab 3.`
    : 'HUONG DAN ROLLBACK: Kiem tra thu muc backups/ses-snapshots/ hoac ban backup dev.db.pre-ses-safe-*.bak trong backups/.';

  console.error('[SES-SAFE-ERROR]', msg);
  console.error('[SES-SAFE-ROLLBACK]', instructions);

  diagnosticLogger.log({
    level: 'ERROR',
    lane: 'LANE3_SMTP',
    source: 'SMTP_VERIFIER',
    code: 'SES_SAFE_EXCEPTION',
    message: `Loi xu ly SES Safe Mode: ${msg}`,
    autoAction: instructions,
  });
}
