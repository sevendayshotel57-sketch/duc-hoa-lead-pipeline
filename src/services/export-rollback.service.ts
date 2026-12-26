import zlib from 'node:zlib';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { UI_CONFIG } from '@/config/ui-config';

import type {
  GmailFoundOriginFilter,
  PmsExportMode,
  PmsExportOptions,
  PmsExportPreviewSummary,
  PmsRecipientNameMode,
  PmsSafetyTier,
  SesTierFilterMode,
} from '@/types/tv247';
import {
  PUBLIC_FREE_EMAIL_DOMAINS,
  SES_SAFE_LIMITS,
} from '@/config/email-filter-rules';
import {
  loadExclusionLookup,
  normalizeStrictEmail,
  type ExclusionLookup,
} from '@/services/ses-exclusion.service';
import { evaluateTiers1To3 } from '@/services/ses-safe-pipeline.service';

export interface GmailExportFilter {
  emailType?: 'ALL' | 'CORPORATE' | 'GMAIL' | 'OTHER_PROVIDER';
  regionName?: string;
  categoryName?: string;
  statusMode?:
    | 'ALL_USABLE'
    | 'ALL_VALID'
    | 'LIVE'
    | 'CATCH_ALL_OR_MX'
    | 'UNVERIFIED'
    | 'DEAD';
  origin?: GmailFoundOriginFilter;
  sesTier?: SesTierFilterMode;
  q?: string;
}

export function buildGmailWhereClause(filter: GmailExportFilter): Prisma.BusinessGmailWhereInput {
  const andConditions: Prisma.BusinessGmailWhereInput[] = [];

  if (filter.emailType && filter.emailType !== 'ALL') {
    andConditions.push({ emailType: filter.emailType });
  }
  if (filter.regionName && filter.regionName !== 'ALL') {
    andConditions.push({ regionName: filter.regionName });
  }
  if (filter.categoryName && filter.categoryName !== 'ALL') {
    andConditions.push({ categoryName: filter.categoryName });
  }
  if (filter.origin && filter.origin !== 'ALL') {
    andConditions.push({ foundOrigin: filter.origin });
  }
  if (filter.sesTier && filter.sesTier !== 'ALL') {
    andConditions.push({ sesTier: filter.sesTier });
  }

  const mode = filter.statusMode || 'ALL_USABLE';
  if (mode === 'LIVE') {
    andConditions.push({ verifyStatus: 'LIVE' });
  } else if (mode === 'CATCH_ALL_OR_MX') {
    andConditions.push({ verifyStatus: { in: ['CATCH_ALL', 'SYNTAX_MX_OK'] } });
  } else if (mode === 'DEAD') {
    andConditions.push({ verifyStatus: 'DEAD' });
  } else if (mode === 'UNVERIFIED') {
    andConditions.push({ verifyStatus: { in: ['UNVERIFIED', 'TEMP_DEFERRED'] } });
  } else {
    // ALL_USABLE or ALL_VALID: exclude confirmed DEAD
    andConditions.push({ verifyStatus: { not: 'DEAD' } });
  }

  const q = filter.q?.trim();
  if (q) {
    andConditions.push({
      OR: [
        { email: { contains: q } },
        { emailDomain: { contains: q } },
        { companyName: { contains: q } },
        { regionName: { contains: q } },
        { categoryName: { contains: q } },
        { phone: { contains: q } },
        { address: { contains: q } },
        { websiteUrl: { contains: q } },
      ],
    });
  }

  return andConditions.length > 0 ? { AND: andConditions } : {};
}

function escapeXml(value: string): string {
  return value
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colIndexToLetter(index: number): string {
  let col = '';
  let n = index + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    col = String.fromCharCode(65 + rem) + col;
    n = Math.floor((n - 1) / 26);
  }
  return col;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildMinimalZip(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const crc = crc32(entry.data);
    const compressed = zlib.deflateRawSync(entry.data);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(entry.data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(entry.data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

export interface SimpleXlsxOptions {
  sheetName?: string;
  colWidths?: number[];
  headerFillRgb?: string;
  headerFontRgb?: string;
}

export function buildSimpleXlsxBuffer(
  headers: string[],
  rows: string[][],
  options?: SimpleXlsxOptions
): Buffer {
  const sheetName = escapeXml(options?.sheetName || 'Gmail Doanh Nghiep');
  const headerFillRgb = options?.headerFillRgb || 'FF1D4ED8';
  const headerFontRgb = options?.headerFontRgb || 'FFFFFFFF';

  const allRows = [headers, ...rows];
  const sheetRowsXml = allRows
    .map((cells, rIdx) => {
      const styleAttr = rIdx === 0 ? ' s="1"' : '';
      const cellsXml = cells
        .map((val, cIdx) => {
          const ref = `${colIndexToLetter(cIdx)}${rIdx + 1}`;
          return `<c r="${ref}" t="inlineStr"${styleAttr}><is><t xml:space="preserve">${escapeXml(
            String(val ?? '')
          )}</t></is></c>`;
        })
        .join('');
      return `<row r="${rIdx + 1}">${cellsXml}</row>`;
    })
    .join('');

  const colsXml =
    options?.colWidths && options.colWidths.length > 0
      ? `<cols>${options.colWidths
          .map(
            (w, idx) =>
              `<col min="${idx + 1}" max="${idx + 1}" width="${w}" customWidth="1"/>`
          )
          .join('')}</cols>`
      : '';

  const sheetXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    colsXml +
    `<sheetData>${sheetRowsXml}</sheetData>` +
    `</worksheet>`;

  const workbookXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets><sheet name="${sheetName}" sheetId="1" r:id="rId1"/></sheets></workbook>`;

  const stylesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="${headerFontRgb}"/><name val="Calibri"/></font></fonts>` +
    `<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="${headerFillRgb}"/></patternFill></fill></fills>` +
    `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs>` +
    `</styleSheet>`;

  const contentTypesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    `</Types>`;

  const rootRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `</Relationships>`;

  const wbRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `</Relationships>`;

  return buildMinimalZip([
    { name: '[Content_Types].xml', data: Buffer.from(contentTypesXml, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(rootRelsXml, 'utf8') },
    { name: 'xl/workbook.xml', data: Buffer.from(workbookXml, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(wbRelsXml, 'utf8') },
    { name: 'xl/styles.xml', data: Buffer.from(stylesXml, 'utf8') },
    { name: 'xl/worksheets/sheet1.xml', data: Buffer.from(sheetXml, 'utf8') },
  ]);
}

function escapeCsvCell(v: string): string {
  const s = v.replace(/\r?\n/g, ' ').trim();
  if (s.includes(',') || s.includes('"') || s.includes(';')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export async function generateGmailsExportBuffer(
  filter: GmailExportFilter,
  format: 'csv' | 'xlsx'
): Promise<{ buffer: Buffer; filename: string; contentType: string; totalRows: number }> {
  const rows = await prisma.businessGmail.findMany({
    where: buildGmailWhereClause(filter),
    orderBy: [{ verifyStatus: 'asc' }, { createdAt: 'desc' }],
  });

  const cols = UI_CONFIG.exportColumns;
  const headers = [
    cols.email,
    cols.emailType,
    cols.emailDomain,
    cols.verifyStatus,
    cols.verifyNote,
    cols.companyName,
    cols.regionName,
    cols.categoryName,
    cols.phone,
    cols.address,
    cols.websiteUrl,
    cols.foundOrigin,
    cols.foundOnUrl,
    cols.createdAt,
  ];

  const dataRows = rows.map((r) => [
    r.email,
    UI_CONFIG.statusLabels.emailTypeExport[r.emailType] || r.emailType,
    r.emailDomain,
    UI_CONFIG.statusLabels.verifyStatus[r.verifyStatus] || r.verifyStatus,
    r.verifyNote || '',
    r.companyName,
    r.regionName,
    r.categoryName,
    r.phone || '',
    r.address || '',
    r.websiteUrl || '',
    UI_CONFIG.statusLabels.foundOrigin[r.foundOrigin] || r.foundOrigin,
    r.foundOnUrl,
    r.createdAt.toISOString(),
  ]);

  const dateTag = new Date().toISOString().slice(0, 10);
  const typeTag =
    filter.emailType && filter.emailType !== 'ALL'
      ? `-${filter.emailType.toLowerCase()}`
      : '';
  if (format === 'xlsx') {
    return {
      buffer: buildSimpleXlsxBuffer(headers, dataRows),
      filename: `trangvang247-emails${typeTag}-${dateTag}.xlsx`,
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      totalRows: rows.length,
    };
  }

  const csvLines = [headers.map(escapeCsvCell).join(',')];
  for (const row of dataRows) {
    csvLines.push(row.map((c) => escapeCsvCell(String(c))).join(','));
  }

  return {
    buffer: Buffer.from('\uFEFF' + csvLines.join('\r\n'), 'utf8'),
    filename: `trangvang247-emails${typeTag}-${dateTag}.csv`,
    contentType: 'text/csv; charset=utf-8',
    totalRows: rows.length,
  };
}

const PMS_EMAIL_SHEET_NAME = 'Danh sách Email';
const PMS_EMAIL_HEADERS = ['Email *', 'Họ tên', 'Số điện thoại', 'Loại trừ (true/false)'];
const PMS_EMAIL_COL_WIDTHS = [32, 26, 18, 22];
const PMS_EMAIL_REGEX = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const PMS_EXCLUDED_DIRECTORY_EMAILS = new Set([
  'contact@trangvangvietnam.com',
  'cddoanhnghiepvietnam@gmail.com',
]);
const PMS_MOBILE_REGEX = /^0(?:3|5|7|8|9)\d{8}$/;
const PMS_HOTLINE_REGEX = /^1[89]00\d{4,6}$/;
const PMS_LANDLINE_OR_PHONE_REGEX = /^0\d{8,10}$/;
const PMS_JUNK_COMPANY_REGEX =
  /^(?:chưa\s*rõ|chưa\s*xác\s*định|không\s*rõ|unknown|n\/a|tuyển\s*(?:dụng|nhân\s*viên|gấp|kỹ\s*sư|kế\s*toán|công\s*nhân))/i;

const PMS_LEGAL_PREFIX_REGEX =
  /^(?:công\s*ty\s*(?:trách\s*nhiệm\s*hữu\s*hạn\s*(?:một\s*thành\s*viên)?|tnhh\s*(?:một\s*thành\s*viên|mtv)?|cổ\s*phần|cp)|cty\s*(?:tnhh\s*(?:mtv)?|cp)|doanh\s*nghiệp\s*tư\s*nhân|dntn|tập\s*đoàn|tổng\s*công\s*ty|hợp\s*tác\s*xã)\s*/i;

const PMS_ACTIVITY_TOKEN_REGEX =
  /^(?:thương\s*mại|tm|dịch\s*vụ|dv|sản\s*xuất|sx|xuất\s*nhập\s*khẩu|xnk|đầu\s*tư|xây\s*dựng|xd|kỹ\s*thuật|công\s*nghệ|phát\s*triển|vận\s*tải|quốc\s*tế|tổng\s*hợp|một\s*thành\s*viên|mtv)[\s\-&/,.]*/i;

function slugifyRegionForFilename(regionName?: string): string {
  const clean = (regionName || '').trim();
  if (!clean || clean === 'ALL') return 'all';
  const slug = clean
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug ? slug.slice(0, 32).replace(/-+$/g, '') : 'all';
}

function formatLocalTimestampForFilename(date: Date = new Date()): string {
  const yyyy = String(date.getFullYear());
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  return `${yyyy}${mm}${dd}-${hh}${min}`;
}

export function normalizePrimaryPhoneForPms(rawPhone?: string | null): string {
  const raw = String(rawPhone || '').trim();
  if (!raw || raw === '-') return '';

  const segments = raw.split(/\s*(?:\/|\||;|,|\s-\s|\bhoặc\b|\bhoac\b|\bor\b)\s*/i);
  const validCandidates: string[] = [];

  for (const seg of segments) {
    const trimmed = seg.trim();
    if (!trimmed) continue;

    // Keep digits and leading + only
    const stripped = trimmed.replace(/[^\d+]/g, '');
    let digits = stripped;

    if (stripped.startsWith('+84')) {
      const rest = stripped.slice(3).replace(/\D/g, '');
      if (rest.length >= 9 && rest.length <= 10) {
        digits = `0${rest}`;
      } else {
        digits = rest;
      }
    } else {
      const onlyDigits = stripped.replace(/\D/g, '');
      if (
        onlyDigits.startsWith('84') &&
        !onlyDigits.startsWith('840') &&
        (onlyDigits.length === 11 || onlyDigits.length === 12)
      ) {
        digits = `0${onlyDigits.slice(2)}`;
      } else {
        digits = onlyDigits;
      }
    }

    digits = digits.replace(/\D/g, '');

    if (PMS_HOTLINE_REGEX.test(digits) || PMS_LANDLINE_OR_PHONE_REGEX.test(digits)) {
      validCandidates.push(digits);
    }
  }

  if (validCandidates.length === 0) return '';
  const mobile = validCandidates.find((num) => PMS_MOBILE_REGEX.test(num));
  return mobile || validCandidates[0];
}

function toVietnameseTitleCase(input: string, originalWasAllCaps: boolean): string {
  return input
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => {
      const isShortAsciiAcronym =
        !originalWasAllCaps && /^[A-Z]{2,4}$/.test(word);
      if (isShortAsciiAcronym) return word;
      const lower = word.toLocaleLowerCase('vi-VN');
      return lower.charAt(0).toLocaleUpperCase('vi-VN') + lower.slice(1);
    })
    .join(' ');
}

function isJunkOrPlaceholderCompanyName(name: string): boolean {
  const clean = name.trim();
  if (!clean || clean === '-') return true;
  return PMS_JUNK_COMPANY_REGEX.test(clean);
}

export function formatRecipientNameForPms(
  companyName?: string | null,
  suggestedCompany?: string | null,
  mode: PmsRecipientNameMode = 'COMPANY_FULL',
  fallbackName = ''
): string {
  if (mode === 'BLANK') return '';

  const suggested = String(suggestedCompany || '').replace(/\s+/g, ' ').trim();
  const primary = String(companyName || '').replace(/\s+/g, ' ').trim();
  const fallback = String(fallbackName || '').replace(/\s+/g, ' ').trim();

  let chosen = '';
  if (suggested && !isJunkOrPlaceholderCompanyName(suggested)) {
    chosen = suggested;
  } else if (primary && !isJunkOrPlaceholderCompanyName(primary)) {
    chosen = primary;
  } else if (fallback) {
    chosen = fallback;
  }

  if (!chosen) return '';
  if (mode === 'COMPANY_FULL') return chosen;

  const originalWasAllCaps = chosen === chosen.toLocaleUpperCase('vi-VN');
  let core = chosen;

  const matchedLegalPrefix = PMS_LEGAL_PREFIX_REGEX.test(core);
  if (matchedLegalPrefix) {
    core = core.replace(PMS_LEGAL_PREFIX_REGEX, '').trim();
    // Strip chained business-activity descriptors right after legal prefix
    let guard = 0;
    while (guard < 8 && PMS_ACTIVITY_TOKEN_REGEX.test(core)) {
      const next = core.replace(PMS_ACTIVITY_TOKEN_REGEX, '').trim();
      if (next.length < 2) break;
      core = next;
      guard += 1;
    }
  }

  core = core.replace(/^[\-&/,.:\s]+/, '').trim();
  if (core.length < 2) {
    return toVietnameseTitleCase(chosen, originalWasAllCaps);
  }

  const titled = toVietnameseTitleCase(core, originalWasAllCaps);
  if (matchedLegalPrefix && !/^công\s*ty\b/i.test(titled)) {
    return `Công ty ${titled}`;
  }
  return titled;
}

export function buildPmsExportWhereClause(
  filter: GmailExportFilter,
  pmsOptions: PmsExportOptions = {}
): Prisma.BusinessGmailWhereInput {
  const andConditions: Prisma.BusinessGmailWhereInput[] = [];
  const exportMode: PmsExportMode =
    pmsOptions.pmsMode === 'ALL_RAW_NO_CHECK' ? 'ALL_RAW_NO_CHECK' : 'FILTERED_SAFE';

  if (pmsOptions.selectedIds && pmsOptions.selectedIds.length > 0) {
    andConditions.push({ id: { in: pmsOptions.selectedIds } });
  }

  if (exportMode === 'ALL_RAW_NO_CHECK') {
    if (!pmsOptions.ignoreUiFilters) {
      if (filter.emailType && filter.emailType !== 'ALL') {
        andConditions.push({ emailType: filter.emailType });
      }
      if (filter.regionName && filter.regionName !== 'ALL') {
        andConditions.push({ regionName: filter.regionName });
      }
      if (filter.categoryName && filter.categoryName !== 'ALL') {
        andConditions.push({ categoryName: filter.categoryName });
      }
      if (filter.origin && filter.origin !== 'ALL') {
        andConditions.push({ foundOrigin: filter.origin });
      }
      const q = filter.q?.trim();
      if (q) {
        andConditions.push({
          OR: [
            { email: { contains: q } },
            { emailDomain: { contains: q } },
            { companyName: { contains: q } },
            { regionName: { contains: q } },
            { categoryName: { contains: q } },
            { phone: { contains: q } },
            { address: { contains: q } },
            { websiteUrl: { contains: q } },
          ],
        });
      }
    }
    return andConditions.length > 0 ? { AND: andConditions } : {};
  }

  if (filter.emailType && filter.emailType !== 'ALL') {
    andConditions.push({ emailType: filter.emailType });
  }
  if (filter.regionName && filter.regionName !== 'ALL') {
    andConditions.push({ regionName: filter.regionName });
  }
  if (filter.categoryName && filter.categoryName !== 'ALL') {
    andConditions.push({ categoryName: filter.categoryName });
  }
  if (filter.origin && filter.origin !== 'ALL') {
    andConditions.push({ foundOrigin: filter.origin });
  }
  if (filter.sesTier && filter.sesTier !== 'ALL') {
    andConditions.push({ sesTier: filter.sesTier });
  }

  // Always protect sending reputation in FILTERED_SAFE mode
  andConditions.push({
    verifyStatus: { notIn: ['DEAD', 'DEAD_550', 'INVALID_SYNTAX', 'NO_MX'] },
  });
  andConditions.push({ auditStatus: { not: 'CONFIRMED_JUNK' } });

  const tier: PmsSafetyTier = pmsOptions.pmsSafetyTier || 'SES_SAFE_TIER_1';
  if (tier === 'SES_SAFE_TIER_1') {
    andConditions.push({ sesTier: 'SAFE_TIER_1' });
    andConditions.push({ isCatchAll: false });
    andConditions.push({ verifyStatus: { not: 'CATCH_ALL' } });
  } else if (tier === 'STRICT_LIVE_ONLY') {
    andConditions.push({ verifyStatus: 'LIVE' });
    andConditions.push({ isCatchAll: false });
  } else {
    andConditions.push({
      verifyStatus: { in: ['LIVE', 'SYNTAX_MX_OK', 'TEMP_DEFERRED', 'CATCH_ALL'] },
    });
  }

  const q = filter.q?.trim();
  if (q) {
    andConditions.push({
      OR: [
        { email: { contains: q } },
        { emailDomain: { contains: q } },
        { companyName: { contains: q } },
        { regionName: { contains: q } },
        { categoryName: { contains: q } },
        { phone: { contains: q } },
        { address: { contains: q } },
        { websiteUrl: { contains: q } },
      ],
    });
  }

  return andConditions.length > 0 ? { AND: andConditions } : {};
}

export interface PmsExportRowInput {
  email: string;
  companyName: string;
  suggestedCompany?: string | null;
  phone?: string | null;
  isCatchAll?: boolean;
  verifyStatus?: string | null;
  auditStatus?: string | null;
  sesTier?: string | null;
}

export function filterAndFormatPmsRows(
  records: PmsExportRowInput[],
  pmsOptions: PmsExportOptions = {},
  exclusionLookup?: ExclusionLookup
): Array<[string, string, string, string]> {
  const mode: PmsRecipientNameMode = pmsOptions.recipientNameMode || 'COMPANY_FULL';
  const fallbackName = pmsOptions.fallbackName || '';
  const isSafeMode = pmsOptions.pmsMode !== 'ALL_RAW_NO_CHECK';
  const safetyTier: PmsSafetyTier = pmsOptions.pmsSafetyTier || 'SES_SAFE_TIER_1';
  const applyStrictSanitizer = isSafeMode && (safetyTier === 'SES_SAFE_TIER_1' || safetyTier === 'STRICT_LIVE_ONLY');

  const seenEmails = new Set<string>();
  const dedupedRows: Array<[string, string, string, string]> = [];

  for (const r of records) {
    const normalizedEmail = applyStrictSanitizer
      ? normalizeStrictEmail(r.email || '')
      : String(r.email || '').trim().toLowerCase();

    if (!normalizedEmail || !normalizedEmail.includes('@') || !PMS_EMAIL_REGEX.test(normalizedEmail)) {
      continue;
    }
    if (PMS_EXCLUDED_DIRECTORY_EMAILS.has(normalizedEmail)) continue;
    if (seenEmails.has(normalizedEmail)) continue;

    // Defense-in-depth checks for SES Safe Mode exports
    if (applyStrictSanitizer) {
      if (r.isCatchAll === true || r.verifyStatus === 'CATCH_ALL' || r.verifyStatus === 'DEAD') {
        continue;
      }
      if (safetyTier === 'SES_SAFE_TIER_1' && r.sesTier && r.sesTier !== 'SAFE_TIER_1') {
        continue;
      }
      const localCheck = evaluateTiers1To3({
        rawEmail: normalizedEmail,
        auditStatus: r.auditStatus,
        exclusionLookup,
      });
      if (localCheck.rejected) continue;
      if (localCheck.isDomainPenalizedBounceCluster) continue;
      if (
        exclusionLookup &&
        localCheck.domain &&
        !PUBLIC_FREE_EMAIL_DOMAINS.has(localCheck.domain) &&
        (exclusionLookup.penalizedDomainMap.get(localCheck.domain) || 0) >=
          SES_SAFE_LIMITS.hardBounceDomainThreshold
      ) {
        continue;
      }
    }

    seenEmails.add(normalizedEmail);

    const recipientName = formatRecipientNameForPms(
      r.companyName,
      r.suggestedCompany,
      mode,
      fallbackName
    );
    const normalizedPhone = normalizePrimaryPhoneForPms(r.phone);

    // Column D MUST be exact lowercase string 'false'
    dedupedRows.push([normalizedEmail, recipientName, normalizedPhone, 'false']);
  }

  return dedupedRows;
}

export function buildPmsCsvFromFormattedRows(
  rows: Array<[string, string, string, string]>
): Buffer {
  const csvLines = [PMS_EMAIL_HEADERS.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    csvLines.push(row.map((c) => escapeCsvCell(String(c))).join(','));
  }
  return Buffer.from('\uFEFF' + csvLines.join('\r\n'), 'utf8');
}

export function buildPmsMarketingWorkbookFromRows(
  records: PmsExportRowInput[],
  pmsOptions: PmsExportOptions = {},
  exclusionLookup?: ExclusionLookup
): {
  buffer: Buffer;
  totalEligible: number;
  totalChunks: number;
  chunkPage: number;
  exportedRows: number;
} {
  const dedupedRows = filterAndFormatPmsRows(records, pmsOptions, exclusionLookup);

  const totalEligible = dedupedRows.length;
  const rawChunkSize = Number(pmsOptions.chunkSize || 0);
  const chunkSize = Number.isFinite(rawChunkSize) && rawChunkSize > 0 ? Math.floor(rawChunkSize) : 0;
  const totalChunks = chunkSize > 0 ? Math.max(1, Math.ceil(totalEligible / chunkSize)) : 1;
  const rawPage = Number(pmsOptions.chunkPage || 1);
  const chunkPage =
    Number.isFinite(rawPage) && rawPage >= 1
      ? Math.min(totalChunks, Math.floor(rawPage))
      : 1;

  const slicedRows =
    chunkSize > 0
      ? dedupedRows.slice((chunkPage - 1) * chunkSize, chunkPage * chunkSize)
      : dedupedRows;

  const buffer = buildSimpleXlsxBuffer(PMS_EMAIL_HEADERS, slicedRows, {
    sheetName: PMS_EMAIL_SHEET_NAME,
    colWidths: PMS_EMAIL_COL_WIDTHS,
    headerFillRgb: 'FFFDE68A',
    headerFontRgb: 'FF0F172A',
  });

  return {
    buffer,
    totalEligible,
    totalChunks,
    chunkPage,
    exportedRows: slicedRows.length,
  };
}

export async function previewPmsMarketingExportStats(
  filter: GmailExportFilter,
  pmsOptions: PmsExportOptions = {}
): Promise<PmsExportPreviewSummary> {
  const isSafeMode = pmsOptions.pmsMode !== 'ALL_RAW_NO_CHECK';
  const [rows, exclusionLookup] = await Promise.all([
    prisma.businessGmail.findMany({
      where: buildPmsExportWhereClause(filter, pmsOptions),
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        email: true,
        companyName: true,
        suggestedCompany: true,
        phone: true,
        isCatchAll: true,
        verifyStatus: true,
        auditStatus: true,
        sesTier: true,
      },
    }),
    isSafeMode ? loadExclusionLookup() : Promise.resolve(undefined),
  ]);

  const dedupedRows = filterAndFormatPmsRows(rows, pmsOptions, exclusionLookup);
  const totalEligible = dedupedRows.length;
  const rawChunkSize = Number(pmsOptions.chunkSize || 0);
  const chunkSize = Number.isFinite(rawChunkSize) && rawChunkSize > 0 ? Math.floor(rawChunkSize) : 0;
  const totalChunks = chunkSize > 0 ? Math.max(1, Math.ceil(totalEligible / chunkSize)) : 1;

  return {
    totalEligible,
    totalChunks,
    chunkSize,
    regionSlug: pmsOptions.ignoreUiFilters ? 'all' : slugifyRegionForFilename(filter.regionName),
  };
}

export async function exportPmsMarketingCsvBuffer(
  filter: GmailExportFilter,
  pmsOptions: PmsExportOptions = {}
): Promise<{
  buffer: Buffer;
  filename: string;
  contentType: string;
  totalRows: number;
  totalEligible: number;
  totalChunks: number;
  chunkPage: number;
}> {
  const isSafeMode = pmsOptions.pmsMode !== 'ALL_RAW_NO_CHECK';
  const [records, exclusionLookup] = await Promise.all([
    prisma.businessGmail.findMany({
      where: buildPmsExportWhereClause(filter, pmsOptions),
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        email: true,
        companyName: true,
        suggestedCompany: true,
        phone: true,
        isCatchAll: true,
        verifyStatus: true,
        auditStatus: true,
        sesTier: true,
      },
    }),
    isSafeMode ? loadExclusionLookup() : Promise.resolve(undefined),
  ]);

  const dedupedRows = filterAndFormatPmsRows(records, pmsOptions, exclusionLookup);
  const totalEligible = dedupedRows.length;
  const rawChunkSize = Number(pmsOptions.chunkSize || 0);
  const chunkSize = Number.isFinite(rawChunkSize) && rawChunkSize > 0 ? Math.floor(rawChunkSize) : 0;
  const totalChunks = chunkSize > 0 ? Math.max(1, Math.ceil(totalEligible / chunkSize)) : 1;
  const rawPage = Number(pmsOptions.chunkPage || 1);
  const chunkPage =
    Number.isFinite(rawPage) && rawPage >= 1
      ? Math.min(totalChunks, Math.floor(rawPage))
      : 1;

  const slicedRows =
    chunkSize > 0
      ? dedupedRows.slice((chunkPage - 1) * chunkSize, chunkPage * chunkSize)
      : dedupedRows;

  const buffer = buildPmsCsvFromFormattedRows(slicedRows);
  const regionSlug = pmsOptions.ignoreUiFilters ? 'all' : slugifyRegionForFilename(filter.regionName);
  const stamp = formatLocalTimestampForFilename();
  const prefix = isSafeMode ? 'pms-7days-safe' : 'pms-7days-all-emails';

  return {
    buffer,
    filename: `${prefix}-${regionSlug}-${slicedRows.length}rows-lo${chunkPage}-${stamp}.csv`,
    contentType: 'text/csv; charset=utf-8',
    totalRows: slicedRows.length,
    totalEligible,
    totalChunks,
    chunkPage,
  };
}

export async function exportPmsMarketingZipBuffer(
  filter: GmailExportFilter,
  pmsOptions: PmsExportOptions = {},
  innerFormat: 'csv' | 'xlsx' = 'csv'
): Promise<{
  buffer: Buffer;
  filename: string;
  contentType: string;
  totalRows: number;
  totalEligible: number;
  totalChunks: number;
  chunkPage: number;
}> {
  const isSafeMode = pmsOptions.pmsMode !== 'ALL_RAW_NO_CHECK';
  const [records, exclusionLookup] = await Promise.all([
    prisma.businessGmail.findMany({
      where: buildPmsExportWhereClause(filter, pmsOptions),
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        email: true,
        companyName: true,
        suggestedCompany: true,
        phone: true,
        isCatchAll: true,
        verifyStatus: true,
        auditStatus: true,
        sesTier: true,
      },
    }),
    isSafeMode ? loadExclusionLookup() : Promise.resolve(undefined),
  ]);

  const dedupedRows = filterAndFormatPmsRows(records, pmsOptions, exclusionLookup);
  const totalEligible = dedupedRows.length;
  const rawChunkSize = Number(pmsOptions.chunkSize || 0);
  const chunkSize =
    Number.isFinite(rawChunkSize) && rawChunkSize > 0
      ? Math.floor(rawChunkSize)
      : SES_SAFE_LIMITS.defaultPmsExportChunkSize;
  const totalChunks = Math.max(1, Math.ceil(totalEligible / chunkSize));
  const regionSlug = pmsOptions.ignoreUiFilters ? 'all' : slugifyRegionForFilename(filter.regionName);
  const stamp = formatLocalTimestampForFilename();
  const prefix = isSafeMode ? 'pms-7days-safe' : 'pms-7days-all-emails';

  const zipEntries: Array<{ name: string; data: Buffer }> = [];
  for (let page = 1; page <= totalChunks; page += 1) {
    const slice = dedupedRows.slice((page - 1) * chunkSize, page * chunkSize);
    if (slice.length === 0 && totalChunks > 1) continue;
    const entryName = `${prefix}-${regionSlug}-lo${page}-${slice.length}rows.${innerFormat}`;
    const data =
      innerFormat === 'xlsx'
        ? buildSimpleXlsxBuffer(PMS_EMAIL_HEADERS, slice, {
            sheetName: PMS_EMAIL_SHEET_NAME,
            colWidths: PMS_EMAIL_COL_WIDTHS,
            headerFillRgb: 'FFFDE68A',
            headerFontRgb: 'FF0F172A',
          })
        : buildPmsCsvFromFormattedRows(slice);
    zipEntries.push({ name: entryName, data });
  }

  return {
    buffer: buildMinimalZip(zipEntries),
    filename: `${prefix}-${regionSlug}-${totalChunks}lo-${totalEligible}rows-${stamp}.zip`,
    contentType: 'application/zip',
    totalRows: totalEligible,
    totalEligible,
    totalChunks,
    chunkPage: 1,
  };
}

export async function exportPmsMarketingExcelBuffer(
  filter: GmailExportFilter,
  pmsOptions: PmsExportOptions = {}
): Promise<{
  buffer: Buffer;
  filename: string;
  contentType: string;
  totalRows: number;
  totalEligible: number;
  totalChunks: number;
  chunkPage: number;
}> {
  const isSafeMode = pmsOptions.pmsMode !== 'ALL_RAW_NO_CHECK';
  const [records, exclusionLookup] = await Promise.all([
    prisma.businessGmail.findMany({
      where: buildPmsExportWhereClause(filter, pmsOptions),
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        email: true,
        companyName: true,
        suggestedCompany: true,
        phone: true,
        isCatchAll: true,
        verifyStatus: true,
        auditStatus: true,
        sesTier: true,
      },
    }),
    isSafeMode ? loadExclusionLookup() : Promise.resolve(undefined),
  ]);

  const built = buildPmsMarketingWorkbookFromRows(records, pmsOptions, exclusionLookup);
  const isAllRaw = pmsOptions.pmsMode === 'ALL_RAW_NO_CHECK';
  const regionSlug = pmsOptions.ignoreUiFilters ? 'all' : slugifyRegionForFilename(filter.regionName);
  const stamp = formatLocalTimestampForFilename();

  const filename = isAllRaw
    ? `pms-7days-all-emails-${regionSlug}-${built.exportedRows}rows-lo${built.chunkPage}-${stamp}.xlsx`
    : `pms-7days-safe-${regionSlug}-${built.exportedRows}rows-lo${built.chunkPage}-${stamp}.xlsx`;

  return {
    buffer: built.buffer,
    filename,
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    totalRows: built.exportedRows,
    totalEligible: built.totalEligible,
    totalChunks: built.totalChunks,
    chunkPage: built.chunkPage,
  };
}

export async function previewBatchRollback(batchId: string) {
  const batch = await prisma.scrapeBatch.findUnique({ where: { id: batchId } });
  if (!batch) {
    throw new Error('Không tìm thấy đợt chạy yêu cầu.');
  }
  const [sitesToDelete, gmailsToDelete] = await Promise.all([
    prisma.businessSite.count({
      where: { batchId, gmails: { every: { batchId } } },
    }),
    prisma.businessGmail.count({ where: { batchId } }),
  ]);
  return {
    batchId: batch.id,
    regionLabel: batch.regionLabel,
    categoryLabel: batch.categoryLabel,
    sitesToDelete,
    gmailsToDelete,
  };
}

export async function executeBatchRollback(batchId: string) {
  const preview = await previewBatchRollback(batchId);
  await prisma.$transaction(async (tx) => {
    await tx.businessGmail.deleteMany({ where: { batchId } });
    // Only remove BusinessSite owned by this batch that has zero remaining emails from other batches
    await tx.businessSite.deleteMany({
      where: { batchId, gmails: { none: {} } },
    });
    await tx.scrapeBatch.update({
      where: { id: batchId },
      data: { status: 'ROLLED_BACK', companiesFound: 0, websitesFound: 0, gmailsFound: 0 },
    });
  });
  return preview;
}
