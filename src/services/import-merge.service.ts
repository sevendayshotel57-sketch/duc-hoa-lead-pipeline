import * as XLSX from 'xlsx';
import { prisma } from '@/lib/prisma';
import {
  classifyAndNormalizeAnyEmail,
  stripDecorativeEmoji,
  type EmailType,
} from '@/lib/email-extractor';
import {
  doesEmailMatchCompanyBrand,
  evaluateEntityEmailCoherence,
  sanitizeOfficialCompanyWebsite,
  stripVietnameseAccentsLower,
} from '@/lib/entity-email-guard';
import type { VerifyStatusCode } from '@/services/gmail-verifier.service';

export interface UploadedSpreadsheetFile {
  fileName: string;
  buffer: Buffer;
}

export type MappedColumnField =
  | 'email'
  | 'companyName'
  | 'regionName'
  | 'categoryName'
  | 'phone'
  | 'address'
  | 'websiteUrl'
  | 'foundOnUrl'
  | 'verifyStatusRaw'
  | 'verifyNote';

export interface NormalizedImportRow {
  canonicalGmail: string;
  email: string;
  emailType: EmailType;
  emailDomain: string;
  companyName: string;
  regionName: string;
  categoryName: string;
  phone: string | null;
  address: string | null;
  websiteUrl: string | null;
  cleanDomain: string | null;
  foundOnUrl: string;
  verifyStatus: VerifyStatusCode;
  isCatchAll: boolean;
  verifyNote: string | null;
  sourceFileName: string;
  hasValidCompanyName?: boolean;
  coherenceWarning?: 'SUSPECT_MISMATCH' | null;
}

export interface BlockedImportMismatchRow {
  email: string;
  companyName: string;
  foundOnUrl: string;
  reason: string;
  sourceFileName: string;
}

export interface ImportFileSummary {
  fileName: string;
  sheetsTotal: number;
  sheetsParsed: number;
  rowsExtracted: number;
  skippedSummarySheets: string[];
}

export interface ImportPreviewSampleRow extends NormalizedImportRow {
  mergeAction: 'NEW' | 'UPGRADE' | 'SKIP';
}

export interface ImportPreviewReport {
  filesCount: number;
  sheetsRead: number;
  totalRowsRead: number;
  uniqueEmailsInUpload: number;
  intraFileMerged: number;
  invalidRowsSkipped: number;
  blockedMismatchCount: number;
  suspectMismatchCount: number;
  blockedMismatchSamples: BlockedImportMismatchRow[];
  newTotal: number;
  newCorporate: number;
  newGmail: number;
  newOther: number;
  newUnverifiedCount: number;
  duplicateUpgradeCount: number;
  duplicateSkipCount: number;
  newWebsitesToMarkCrawled: number;
  detectedColumns: string[];
  sampleRows: ImportPreviewSampleRow[];
  fileSummaries: ImportFileSummary[];
}

export interface ImportCommitResult {
  batchId: string;
  sourceMachineName: string;
  filesCount: number;
  totalProcessed: number;
  blockedMismatchCount: number;
  createdCount: number;
  createdCorporate: number;
  createdGmail: number;
  createdOther: number;
  newUnverifiedCount: number;
  upgradedCount: number;
  skippedCount: number;
  websitesMarkedCount: number;
}

const HEADER_ALIASES: Record<MappedColumnField, string[]> = {
  email: [
    'dia chi email',
    'email',
    'gmail',
    'dia chi gmail',
    'gmail ca nhan',
    'email doanh nghiep',
    'email cong ty',
    'work email',
    'personal gmail',
    'canonicalgmail',
  ],
  companyName: [
    'ten doanh nghiep',
    'ten cong ty',
    'doanh nghiep',
    'cong ty',
    'don vi',
    'don vi cong ty',
    'company',
    'companyname',
  ],
  regionName: [
    'khu vuc',
    'tinh thanh',
    'tinh thanh pho',
    'quan huyen',
    'kcn',
    'region',
    'regionname',
    'provincename',
  ],
  categoryName: [
    'danh muc nganh nghe',
    'danh muc',
    'nganh nghe',
    'linh vuc',
    'bo phan',
    'nhom phan loai',
    'category',
    'categoryname',
  ],
  phone: ['so dien thoai', 'dien thoai', 'sdt', 'hotline', 'phone', 'personalphone'],
  address: ['dia chi', 'dia chi doanh nghiep', 'dia chi goc', 'dia chi doi chieu', 'address'],
  websiteUrl: [
    'website doanh nghiep',
    'website',
    'website da xac minh',
    'trang web',
    'domain',
    'websiteurl',
  ],
  foundOnUrl: [
    'trang nguon tim thay',
    'link nguon',
    'nguon tim thay',
    'url nguon',
    'url nguon goc',
    'foundonurl',
    'sourceurl',
  ],
  verifyStatusRaw: [
    'trang thai xac thuc',
    'trang thai',
    'tinh trang',
    'xac thuc',
    'ket qua xac thuc',
    'status',
    'verify status',
    'verifystatus',
  ],
  verifyNote: [
    'ghi chu may chu mail',
    'ghi chu xac thuc',
    'ghi chu',
    'phuong thuc xac thuc',
    'verifynote',
  ],
};

function normalizeHeaderToken(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function stripVietnameseSlug(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
}

function matchHeaderField(cellValue: string): MappedColumnField | null {
  const norm = normalizeHeaderToken(cellValue);
  if (!norm) return null;

  for (const [field, aliases] of Object.entries(HEADER_ALIASES) as Array<
    [MappedColumnField, string[]]
  >) {
    if (aliases.includes(norm)) {
      return field;
    }
  }
  return null;
}

export function getVerifyRank(verifyStatus: string, isCatchAll = false): number {
  if (verifyStatus === 'LIVE' && !isCatchAll) return 4;
  if (verifyStatus === 'CATCH_ALL' || (verifyStatus === 'LIVE' && isCatchAll) || verifyStatus === 'SYNTAX_MX_OK') {
    return 3;
  }
  if (verifyStatus === 'DEAD') return 2;
  if (verifyStatus === 'TEMP_DEFERRED') return 1;
  return 0;
}

export function normalizeImportedVerifyStatus(rawStatus: string): {
  verifyStatus: VerifyStatusCode;
  isCatchAll: boolean;
} {
  const norm = normalizeHeaderToken(rawStatus);
  if (!norm) return { verifyStatus: 'UNVERIFIED', isCatchAll: false };

  if (norm.includes('catch all') || norm.includes('catchall') || rawStatus.toLowerCase().includes('catch-all')) {
    return { verifyStatus: 'CATCH_ALL', isCatchAll: true };
  }

  if (
    norm.includes('dead') ||
    norm.includes('invalid') ||
    norm.includes('chet') ||
    norm.includes('khong ton tai') ||
    norm.includes('550') ||
    norm.includes('loi ten mien')
  ) {
    return { verifyStatus: 'DEAD', isCatchAll: false };
  }

  if (
    norm.includes('tam hoan') ||
    norm.includes('deferred') ||
    norm.includes('risky') ||
    norm.includes('421')
  ) {
    return { verifyStatus: 'TEMP_DEFERRED', isCatchAll: false };
  }

  if (
    norm.includes('syntax mx ok') ||
    norm.includes('mx song') ||
    norm.includes('co ban ghi mx') ||
    norm.includes('co may chu mx') ||
    norm === 'mx' ||
    norm.includes('chuan google mx')
  ) {
    return { verifyStatus: 'SYNTAX_MX_OK', isCatchAll: false };
  }

  if (
    norm.includes('250 ok') ||
    norm === 'live' ||
    norm === 'valid' ||
    norm.includes('song 100') ||
    norm.includes('hop thu song') ||
    norm.includes('hop le')
  ) {
    return { verifyStatus: 'LIVE', isCatchAll: false };
  }

  return { verifyStatus: 'UNVERIFIED', isCatchAll: false };
}

function isPlaceholderMeta(val: string | null | undefined): boolean {
  if (!val) return true;
  const trimmed = val.trim();
  if (!trimmed || trimmed === '-' || trimmed === 'N/A') return true;
  const norm = normalizeHeaderToken(trimmed);
  return (
    norm === 'chua phan loai' ||
    norm === 'khong ro' ||
    norm === 'tong hop' ||
    norm === 'toan quoc' ||
    norm === 'chua xac dinh' ||
    norm === 'chua ro ten don vi nhap thieu cot ten cong ty' ||
    norm === 'chua xac dinh doanh nghiep da tach gan nham'
  );
}

function isValidImportedCompanyName(raw: string | null | undefined): boolean {
  if (!raw || isPlaceholderMeta(raw)) return false;
  const trimmed = raw.trim();
  if (trimmed.length < 3) return false;
  if (trimmed.includes('@') || /^https?:\/\//i.test(trimmed) || /^www\./i.test(trimmed)) {
    return false;
  }
  const norm = normalizeHeaderToken(trimmed);
  if (
    norm === 'live' ||
    norm === 'dead' ||
    norm === 'unverified' ||
    norm === 'catch all' ||
    norm === 'syntax mx ok' ||
    norm === 'temp deferred' ||
    norm === '250 ok' ||
    norm === 'song 100' ||
    norm === 'chet'
  ) {
    return false;
  }
  return true;
}

function parseDelimitedCsvText(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, '');
  const firstLineEnd = text.search(/\r?\n/);
  const sampleLine = firstLineEnd === -1 ? text : text.slice(0, firstLineEnd);

  // Auto-detect delimiter (, or ; or \t)
  let commaCount = 0;
  let semiCount = 0;
  let tabCount = 0;
  let inQ = false;
  for (let i = 0; i < sampleLine.length; i += 1) {
    const ch = sampleLine[i];
    if (ch === '"') inQ = !inQ;
    else if (!inQ) {
      if (ch === ',') commaCount += 1;
      else if (ch === ';') semiCount += 1;
      else if (ch === '\t') tabCount += 1;
    }
  }
  const delimiter = tabCount > commaCount && tabCount > semiCount ? '\t' : semiCount > commaCount ? ';' : ',';

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  row.push(cell.trim());
  if (row.some((c) => c.length > 0)) rows.push(row);
  return rows;
}

function extractMatrixFromSheet(
  matrix: string[][],
  sourceFileName: string
): {
  parsedRows: NormalizedImportRow[];
  detectedColumns: string[];
  invalidSkipped: number;
  hasDataOrEmailHeader: boolean;
} {
  if (matrix.length === 0) {
    return { parsedRows: [], detectedColumns: [], invalidSkipped: 0, hasDataOrEmailHeader: false };
  }

  let headerRowIdx = -1;
  let colMap = new Map<MappedColumnField, number>();

  const maxProbe = Math.min(5, matrix.length);
  for (let r = 0; r < maxProbe; r += 1) {
    const candidateMap = new Map<MappedColumnField, number>();
    const rowCells = matrix[r];
    for (let c = 0; c < rowCells.length; c += 1) {
      const field = matchHeaderField(String(rowCells[c] ?? ''));
      if (field && !candidateMap.has(field)) {
        candidateMap.set(field, c);
      }
    }
    if (candidateMap.has('email') || candidateMap.size >= 2) {
      headerRowIdx = r;
      colMap = candidateMap;
      break;
    }
  }

  const startDataIdx = headerRowIdx >= 0 ? headerRowIdx + 1 : 0;
  const detectedColumns =
    headerRowIdx >= 0
      ? Array.from(colMap.entries()).map(([f, idx]) => `${f} (${String(matrix[headerRowIdx][idx] || f).trim()})`)
      : [];

  // Summary sheets without email header and without any email-like cell in first 10 rows are skipped
  if (!colMap.has('email')) {
    const sampleSlice = matrix.slice(startDataIdx, startDataIdx + 12);
    const anyEmailInSample = sampleSlice.some((row) =>
      row.some((cell) => classifyAndNormalizeAnyEmail(String(cell ?? '')).valid)
    );
    if (!anyEmailInSample) {
      return {
        parsedRows: [],
        detectedColumns: [],
        invalidSkipped: 0,
        hasDataOrEmailHeader: false,
      };
    }
  }

  const getCell = (row: string[], field: MappedColumnField): string => {
    const idx = colMap.get(field);
    if (idx === undefined) return '';
    return stripDecorativeEmoji(String(row[idx] ?? ''));
  };

  const parsedRows: NormalizedImportRow[] = [];
  let invalidSkipped = 0;

  for (let r = startDataIdx; r < matrix.length; r += 1) {
    const row = matrix[r];
    if (!row || row.every((c) => !String(c ?? '').trim())) continue;

    let rawEmailCandidate = getCell(row, 'email');
    if (!rawEmailCandidate) {
      // Fallback: scan cells in row for a valid email
      for (const cell of row) {
        const str = String(cell ?? '').trim();
        if (str.includes('@') && classifyAndNormalizeAnyEmail(str).valid) {
          rawEmailCandidate = str;
          break;
        }
      }
    }

    if (!rawEmailCandidate) {
      invalidSkipped += 1;
      continue;
    }

    const normEmail = classifyAndNormalizeAnyEmail(rawEmailCandidate);
    if (!normEmail.valid) {
      invalidSkipped += 1;
      continue;
    }

    const rawWeb = getCell(row, 'websiteUrl');
    const cleanWeb = sanitizeOfficialCompanyWebsite(rawWeb);
    let websiteUrl = cleanWeb.websiteUrl;
    let cleanDomain = cleanWeb.cleanDomain;

    // If websiteUrl is missing on a CORPORATE email, infer official website from its domain
    if (!cleanDomain && normEmail.emailType === 'CORPORATE' && normEmail.emailDomain) {
      const inferredWeb = sanitizeOfficialCompanyWebsite(`https://${normEmail.emailDomain}`);
      if (inferredWeb.cleanDomain && inferredWeb.websiteUrl) {
        websiteUrl = inferredWeb.websiteUrl;
        cleanDomain = inferredWeb.cleanDomain;
      }
    }

    const rawCompany = getCell(row, 'companyName');
    const hasValidCompanyName = isValidImportedCompanyName(rawCompany);
    const fallbackLabel = cleanDomain
      ? `Doanh nghiệp (${cleanDomain})`
      : `Doanh nghiệp (${normEmail.email.split('@')[0]})`;
    const companyName = hasValidCompanyName ? rawCompany.trim() : fallbackLabel;

    const rawRegion = getCell(row, 'regionName');
    const regionName = !isPlaceholderMeta(rawRegion) ? rawRegion : 'Toàn quốc';

    const rawCat = getCell(row, 'categoryName');
    const categoryName = !isPlaceholderMeta(rawCat) ? rawCat : 'Tổng hợp';

    const rawPhone = getCell(row, 'phone');
    const phone = rawPhone && rawPhone !== '-' ? rawPhone : null;

    const rawAddr = getCell(row, 'address');
    const address = rawAddr && rawAddr !== '-' ? rawAddr : null;

    const rawFoundOn = getCell(row, 'foundOnUrl');
    const foundOnUrl =
      rawFoundOn && /^https?:\/\//i.test(rawFoundOn)
        ? rawFoundOn
        : websiteUrl || `https://trangvang247.com/tim-kiem?q=${encodeURIComponent(companyName)}`;

    const rawVerify = getCell(row, 'verifyStatusRaw');
    const { verifyStatus, isCatchAll } = normalizeImportedVerifyStatus(rawVerify);

    const rawNote = getCell(row, 'verifyNote');
    const verifyNote = rawNote && rawNote !== '-' ? rawNote : null;

    parsedRows.push({
      canonicalGmail: normEmail.canonicalKey,
      email: normEmail.email,
      emailType: normEmail.emailType,
      emailDomain: normEmail.emailDomain,
      companyName,
      regionName,
      categoryName,
      phone,
      address,
      websiteUrl,
      cleanDomain,
      foundOnUrl,
      verifyStatus,
      isCatchAll,
      verifyNote,
      sourceFileName,
      hasValidCompanyName,
      coherenceWarning: null,
    });
  }

  return {
    parsedRows,
    detectedColumns,
    invalidSkipped,
    hasDataOrEmailHeader: true,
  };
}

export function parseUploadedSpreadsheetFiles(files: UploadedSpreadsheetFile[]): {
  uniqueRows: NormalizedImportRow[];
  totalRowsRead: number;
  intraFileMerged: number;
  invalidRowsSkipped: number;
  blockedMismatchCount: number;
  suspectMismatchCount: number;
  blockedMismatchSamples: BlockedImportMismatchRow[];
  sheetsRead: number;
  detectedColumns: string[];
  fileSummaries: ImportFileSummary[];
} {
  const mergedMap = new Map<string, NormalizedImportRow>();
  const blockedMismatchRows: BlockedImportMismatchRow[] = [];
  const detectedColSet = new Set<string>();
  const fileSummaries: ImportFileSummary[] = [];

  let totalRowsRead = 0;
  let intraFileMerged = 0;
  let invalidRowsSkipped = 0;
  let sheetsRead = 0;

  for (const file of files) {
    const ext = file.fileName.split('.').pop()?.toLowerCase() || '';
    const matrices: Array<{ sheetName: string; matrix: string[][] }> = [];

    if (ext === 'csv' || ext === 'tsv' || ext === 'txt') {
      const text = file.buffer.toString('utf8');
      matrices.push({ sheetName: 'CSV', matrix: parseDelimitedCsvText(text) });
    } else {
      const wb = XLSX.read(file.buffer, { type: 'buffer', raw: false });
      for (const sheetName of wb.SheetNames) {
        const sheet = wb.Sheets[sheetName];
        if (!sheet) continue;
        const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
          header: 1,
          defval: '',
          blankrows: false,
        });
        const strMatrix = matrix.map((r) =>
          Array.isArray(r) ? r.map((c) => String(c ?? '').trim()) : []
        );
        matrices.push({ sheetName, matrix: strMatrix });
      }
    }

    let sheetsParsed = 0;
    let fileRowsExtracted = 0;
    const skippedSummarySheets: string[] = [];

    for (const { sheetName, matrix } of matrices) {
      const res = extractMatrixFromSheet(matrix, file.fileName);
      if (!res.hasDataOrEmailHeader) {
        skippedSummarySheets.push(sheetName);
        continue;
      }

      sheetsParsed += 1;
      sheetsRead += 1;
      invalidRowsSkipped += res.invalidSkipped;
      for (const dc of res.detectedColumns) detectedColSet.add(dc);

      for (const row of res.parsedRows) {
        totalRowsRead += 1;

        const coherence = evaluateEntityEmailCoherence({
          email: row.email,
          emailType: row.emailType,
          emailDomain: row.emailDomain,
          companyName: row.companyName,
          cleanCompanyDomain: row.cleanDomain,
          foundOnUrl: row.foundOnUrl,
          foundOrigin: 'MULTI_MACHINE_IMPORT',
        });

        if (coherence.severity === 'HARD_MISMATCH') {
          blockedMismatchRows.push({
            email: row.email,
            companyName: row.companyName,
            foundOnUrl: row.foundOnUrl,
            reason: coherence.reason || 'Sai lệch Email - Tên doanh nghiệp',
            sourceFileName: row.sourceFileName,
          });
          continue;
        }

        fileRowsExtracted += 1;
        const existing = mergedMap.get(row.canonicalGmail);
        if (!existing) {
          mergedMap.set(row.canonicalGmail, row);
        } else {
          intraFileMerged += 1;
          const curRank = getVerifyRank(existing.verifyStatus, existing.isCatchAll);
          const nextRank = getVerifyRank(row.verifyStatus, row.isCatchAll);
          if (nextRank > curRank) {
            existing.verifyStatus = row.verifyStatus;
            existing.isCatchAll = row.isCatchAll;
            if (row.verifyNote) existing.verifyNote = row.verifyNote;
          } else if (!existing.verifyNote && row.verifyNote) {
            existing.verifyNote = row.verifyNote;
          }
          if (!existing.hasValidCompanyName && row.hasValidCompanyName) {
            existing.companyName = row.companyName;
            existing.hasValidCompanyName = true;
          }
          if (isPlaceholderMeta(existing.regionName) && !isPlaceholderMeta(row.regionName)) {
            existing.regionName = row.regionName;
          }
          if (isPlaceholderMeta(existing.categoryName) && !isPlaceholderMeta(row.categoryName)) {
            existing.categoryName = row.categoryName;
          }
          if (!existing.phone && row.phone) existing.phone = row.phone;
          if (!existing.address && row.address) existing.address = row.address;
          if (!existing.websiteUrl && row.websiteUrl) {
            existing.websiteUrl = row.websiteUrl;
            existing.cleanDomain = row.cleanDomain;
          }
        }
      }
    }

    fileSummaries.push({
      fileName: file.fileName,
      sheetsTotal: matrices.length,
      sheetsParsed,
      rowsExtracted: fileRowsExtracted,
      skippedSummarySheets,
    });
  }

  const uniqueRows = Array.from(mergedMap.values());

  // IMPORT_OVERCLUSTER_DETECTOR: detect >= 4 unrelated @gmail.com entries clustered under one company without an official domain
  const gmailClusterMap = new Map<string, NormalizedImportRow[]>();
  for (const row of uniqueRows) {
    if (!row.cleanDomain && row.emailType === 'GMAIL' && row.hasValidCompanyName) {
      const normComp = stripVietnameseAccentsLower(row.companyName);
      if (!normComp) continue;
      const list = gmailClusterMap.get(normComp);
      if (list) list.push(row);
      else gmailClusterMap.set(normComp, [row]);
    }
  }

  let suspectMismatchCount = 0;
  for (const clusterRows of gmailClusterMap.values()) {
    if (clusterRows.length >= 4) {
      const unrelated = clusterRows.filter(
        (r) => !doesEmailMatchCompanyBrand(r.email, r.companyName)
      );
      if (unrelated.length >= 4) {
        for (const r of unrelated) {
          r.coherenceWarning = 'SUSPECT_MISMATCH';
          suspectMismatchCount += 1;
        }
      }
    }
  }

  return {
    uniqueRows,
    totalRowsRead,
    intraFileMerged,
    invalidRowsSkipped,
    blockedMismatchCount: blockedMismatchRows.length,
    suspectMismatchCount,
    blockedMismatchSamples: blockedMismatchRows.slice(0, 15),
    sheetsRead,
    detectedColumns: Array.from(detectedColSet),
    fileSummaries,
  };
}

function buildBusinessSiteDedupeKey(row: NormalizedImportRow): string {
  if (row.cleanDomain) return row.cleanDomain;
  if (row.hasValidCompanyName) {
    const slug = stripVietnameseSlug(`${row.companyName}_${row.regionName}`);
    if (slug) return `import_co_${slug}`;
  }
  return `import_single_${row.canonicalGmail}`;
}

export async function previewMultiMachineImport(
  files: UploadedSpreadsheetFile[],
  options: { markWebsitesCrawled?: boolean } = {}
): Promise<ImportPreviewReport> {
  const markWebsitesCrawled = options.markWebsitesCrawled !== false;
  const parsed = parseUploadedSpreadsheetFiles(files);

  const canonicalKeys = parsed.uniqueRows.map((r) => r.canonicalGmail);
  const existingEmailMap = new Map<
    string,
    {
      verifyStatus: string;
      isCatchAll: boolean;
      phone: string | null;
      address: string | null;
      websiteUrl: string | null;
      companyName: string;
      regionName: string;
      categoryName: string;
    }
  >();

  for (let i = 0; i < canonicalKeys.length; i += 400) {
    const slice = canonicalKeys.slice(i, i + 400);
    const found = await prisma.businessGmail.findMany({
      where: { canonicalGmail: { in: slice } },
      select: {
        canonicalGmail: true,
        verifyStatus: true,
        isCatchAll: true,
        phone: true,
        address: true,
        websiteUrl: true,
        companyName: true,
        regionName: true,
        categoryName: true,
      },
    });
    for (const row of found) {
      existingEmailMap.set(row.canonicalGmail, row);
    }
  }

  const candidateDomains = Array.from(
    new Set(parsed.uniqueRows.map((r) => r.cleanDomain).filter((d): d is string => Boolean(d)))
  );
  const existingDomainsSet = new Set<string>();
  for (let i = 0; i < candidateDomains.length; i += 400) {
    const slice = candidateDomains.slice(i, i + 400);
    const foundSites = await prisma.businessSite.findMany({
      where: { dedupeKey: { in: slice } },
      select: { dedupeKey: true },
    });
    for (const s of foundSites) existingDomainsSet.add(s.dedupeKey);
  }

  let newTotal = 0;
  let newCorporate = 0;
  let newGmail = 0;
  let newOther = 0;
  let newUnverifiedCount = 0;
  let duplicateUpgradeCount = 0;
  let duplicateSkipCount = 0;
  const newDomainsSet = new Set<string>();
  const sampleRows: ImportPreviewSampleRow[] = [];

  for (const row of parsed.uniqueRows) {
    const existing = existingEmailMap.get(row.canonicalGmail);
    let mergeAction: 'NEW' | 'UPGRADE' | 'SKIP';

    if (!existing) {
      mergeAction = 'NEW';
      newTotal += 1;
      if (row.emailType === 'CORPORATE') newCorporate += 1;
      else if (row.emailType === 'GMAIL') newGmail += 1;
      else newOther += 1;
      if (row.verifyStatus === 'UNVERIFIED' || row.verifyStatus === 'TEMP_DEFERRED') {
        newUnverifiedCount += 1;
      }
      if (markWebsitesCrawled && row.cleanDomain && !existingDomainsSet.has(row.cleanDomain)) {
        newDomainsSet.add(row.cleanDomain);
      }
    } else {
      const existingRank = getVerifyRank(existing.verifyStatus, existing.isCatchAll);
      const importedRank = getVerifyRank(row.verifyStatus, row.isCatchAll);
      const statusUpgrade = importedRank > existingRank;
      const metaFill =
        (!existing.phone && Boolean(row.phone)) ||
        (!existing.address && Boolean(row.address)) ||
        (!existing.websiteUrl && Boolean(row.websiteUrl)) ||
        (isPlaceholderMeta(existing.companyName) && !isPlaceholderMeta(row.companyName)) ||
        (isPlaceholderMeta(existing.regionName) && !isPlaceholderMeta(row.regionName)) ||
        (isPlaceholderMeta(existing.categoryName) && !isPlaceholderMeta(row.categoryName));

      if (statusUpgrade || metaFill) {
        mergeAction = 'UPGRADE';
        duplicateUpgradeCount += 1;
      } else {
        mergeAction = 'SKIP';
        duplicateSkipCount += 1;
      }
    }

    if (sampleRows.length < 8) {
      sampleRows.push({ ...row, mergeAction });
    }
  }

  return {
    filesCount: files.length,
    sheetsRead: parsed.sheetsRead,
    totalRowsRead: parsed.totalRowsRead,
    uniqueEmailsInUpload: parsed.uniqueRows.length,
    intraFileMerged: parsed.intraFileMerged,
    invalidRowsSkipped: parsed.invalidRowsSkipped,
    blockedMismatchCount: parsed.blockedMismatchCount,
    suspectMismatchCount: parsed.suspectMismatchCount,
    blockedMismatchSamples: parsed.blockedMismatchSamples,
    newTotal,
    newCorporate,
    newGmail,
    newOther,
    newUnverifiedCount,
    duplicateUpgradeCount,
    duplicateSkipCount,
    newWebsitesToMarkCrawled: newDomainsSet.size,
    detectedColumns: parsed.detectedColumns,
    sampleRows,
    fileSummaries: parsed.fileSummaries,
  };
}

export async function commitMultiMachineImport(
  files: UploadedSpreadsheetFile[],
  options: { sourceMachineName?: string; markWebsitesCrawled?: boolean } = {}
): Promise<ImportCommitResult> {
  const markWebsitesCrawled = options.markWebsitesCrawled !== false;
  const parsed = parseUploadedSpreadsheetFiles(files);

  const defaultMachine =
    files[0]?.fileName.replace(/\.(?:xlsx|xls|csv|tsv|txt)$/i, '').slice(0, 40) || 'May-ve-tinh';
  const sourceMachineName = options.sourceMachineName?.trim() || defaultMachine;
  const fileNamesSummary = `${files.length} file: ${files
    .map((f) => f.fileName)
    .join(', ')
    .slice(0, 140)}`;

  const batch = await prisma.scrapeBatch.create({
    data: {
      regionLabel: `[GỘP ĐA MÁY] ${sourceMachineName}`,
      categoryLabel: fileNamesSummary,
      sourceEntryUrl: 'MULTI_MACHINE_IMPORT',
      status: 'RUNNING',
    },
  });

  let createdCount = 0;
  let createdCorporate = 0;
  let createdGmail = 0;
  let createdOther = 0;
  let newUnverifiedCount = 0;
  let upgradedCount = 0;
  let skippedCount = 0;
  let sitesCreatedCount = 0;
  let websitesMarkedCount = 0;

  const CHUNK_SIZE = 200;

  for (let offset = 0; offset < parsed.uniqueRows.length; offset += CHUNK_SIZE) {
    const chunk = parsed.uniqueRows.slice(offset, offset + CHUNK_SIZE);
    const chunkEmailKeys = chunk.map((r) => r.canonicalGmail);
    const chunkDedupeKeys = Array.from(new Set(chunk.map(buildBusinessSiteDedupeKey)));

    await prisma.$transaction(
      async (tx) => {
        const [existingEmails, existingSites] = await Promise.all([
          tx.businessGmail.findMany({
            where: { canonicalGmail: { in: chunkEmailKeys } },
          }),
          tx.businessSite.findMany({
            where: { dedupeKey: { in: chunkDedupeKeys } },
            select: { id: true, dedupeKey: true },
          }),
        ]);

        const emailByKey = new Map(existingEmails.map((e) => [e.canonicalGmail, e]));
        const siteIdByDedupe = new Map(existingSites.map((s) => [s.dedupeKey, s.id]));

        for (const row of chunk) {
          const existing = emailByKey.get(row.canonicalGmail);

          if (existing) {
            const existingRank = getVerifyRank(existing.verifyStatus, existing.isCatchAll);
            const importedRank = getVerifyRank(row.verifyStatus, row.isCatchAll);
            const updateData: Record<string, unknown> = {};

            if (importedRank > existingRank) {
              updateData.verifyStatus = row.verifyStatus;
              updateData.isCatchAll = row.isCatchAll;
              updateData.verifyNote =
                row.verifyNote || `Nâng cấp từ máy nguồn (${row.sourceFileName})`;
              updateData.verifiedAt = new Date();
            }

            if (!existing.phone && row.phone) updateData.phone = row.phone;
            if (!existing.address && row.address) updateData.address = row.address;
            if (!existing.websiteUrl && row.websiteUrl) updateData.websiteUrl = row.websiteUrl;
            if (isPlaceholderMeta(existing.companyName) && !isPlaceholderMeta(row.companyName)) {
              updateData.companyName = row.companyName;
            }
            if (isPlaceholderMeta(existing.regionName) && !isPlaceholderMeta(row.regionName)) {
              updateData.regionName = row.regionName;
            }
            if (isPlaceholderMeta(existing.categoryName) && !isPlaceholderMeta(row.categoryName)) {
              updateData.categoryName = row.categoryName;
            }

            if (Object.keys(updateData).length > 0) {
              // IMPORTANT: Never overwrite existing.batchId!
              await tx.businessGmail.update({
                where: { id: existing.id },
                data: updateData,
              });
              upgradedCount += 1;
            } else {
              skippedCount += 1;
            }
            continue;
          }

          // New canonical email -> find or create BusinessSite first
          const dedupeKey = buildBusinessSiteDedupeKey(row);
          let businessId = siteIdByDedupe.get(dedupeKey);

          if (!businessId) {
            const initialStatus =
              row.cleanDomain && markWebsitesCrawled
                ? row.emailType === 'GMAIL'
                  ? 'DONE_HAS_GMAIL'
                  : 'DONE_WORK_EMAIL_ONLY'
                : row.cleanDomain
                  ? 'PENDING'
                  : 'NO_WEBSITE';

            const createdSite = await tx.businessSite.create({
              data: {
                dedupeKey,
                batchId: batch.id,
                companyName: row.companyName,
                regionName: row.regionName,
                categoryName: row.categoryName,
                address: row.address,
                phone: row.phone,
                tv247ListingUrl: row.foundOnUrl,
                rawWebsiteUrl: row.websiteUrl,
                websiteUrl: row.websiteUrl,
                cleanDomain: row.cleanDomain,
                webCrawlStatus: initialStatus,
                workEmailsNote: row.emailType !== 'GMAIL' ? row.email : null,
                crawledAt: row.cleanDomain && markWebsitesCrawled ? new Date() : null,
              },
            });
            businessId = createdSite.id;
            siteIdByDedupe.set(dedupeKey, businessId);
            sitesCreatedCount += 1;
            if (row.cleanDomain && markWebsitesCrawled) {
              websitesMarkedCount += 1;
            }
          }

          await tx.businessGmail.create({
            data: {
              canonicalGmail: row.canonicalGmail,
              email: row.email,
              emailType: row.emailType,
              emailDomain: row.emailDomain,
              isCatchAll: row.isCatchAll,
              businessId,
              batchId: batch.id,
              companyName: row.companyName,
              regionName: row.regionName,
              categoryName: row.categoryName,
              phone: row.phone,
              address: row.address,
              websiteUrl: row.websiteUrl,
              foundOnUrl: row.foundOnUrl,
              foundOrigin: 'MULTI_MACHINE_IMPORT',
              verifyStatus: row.verifyStatus,
              verifyNote:
                row.verifyNote ||
                `Nhập từ máy khác (${sourceMachineName} - ${row.sourceFileName})`,
              verifiedAt: row.verifyStatus !== 'UNVERIFIED' ? new Date() : null,
            },
          });

          createdCount += 1;
          if (row.emailType === 'CORPORATE') createdCorporate += 1;
          else if (row.emailType === 'GMAIL') createdGmail += 1;
          else createdOther += 1;

          if (row.verifyStatus === 'UNVERIFIED' || row.verifyStatus === 'TEMP_DEFERRED') {
            newUnverifiedCount += 1;
          }
        }
      },
      { timeout: 25000 }
    );
  }

  await prisma.scrapeBatch.update({
    where: { id: batch.id },
    data: {
      status: 'COMPLETED',
      companiesFound: sitesCreatedCount,
      websitesFound: websitesMarkedCount,
      gmailsFound: createdCount,
    },
  });

  return {
    batchId: batch.id,
    sourceMachineName,
    filesCount: files.length,
    totalProcessed: parsed.uniqueRows.length,
    blockedMismatchCount: parsed.blockedMismatchCount,
    createdCount,
    createdCorporate,
    createdGmail,
    createdOther,
    newUnverifiedCount,
    upgradedCount,
    skippedCount,
    websitesMarkedCount,
  };
}
