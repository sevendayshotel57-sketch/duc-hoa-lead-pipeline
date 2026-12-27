import ExcelJS from 'exceljs';
import { PMS_TEMPLATE_SPEC } from '@/config/pms-export-config';

const ZERO_WIDTH_AND_CTRL_REGEX = /[\u200B-\u200D\uFEFF\u00AD\u2060\u0000-\u001F\u007F]/g;
const PMS_EMAIL_BASIC_REGEX = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const PMS_VN_PHONE_REGEX = /^0\d{8,10}$/;
const PMS_VN_HOTLINE_REGEX = /^1[89]00\d{4,6}$/;

/**
 * Normalize email strictly for PMS 7Days import (column A).
 * Returns '' if empty or invalid syntax.
 */
export function normalizeEmailForPms(rawEmail?: string | null): string {
  if (!rawEmail) return '';
  const cleaned = String(rawEmail)
    .replace(ZERO_WIDTH_AND_CTRL_REGEX, '')
    .trim()
    .toLowerCase()
    .replace(/^mailto:/i, '')
    .split(/[?#]/)[0]
    .replace(/^[,;:)>\]"'<(\[]+/, '')
    .replace(/[.,;:)>\]"'<(\[]+$/, '')
    .trim();

  if (!cleaned || !PMS_EMAIL_BASIC_REGEX.test(cleaned)) {
    return '';
  }
  return cleaned;
}

/**
 * Sanitize recipient name for PMS 7Days import (column B).
 * Eliminates newlines, tabs, repeated whitespace, "undefined"/"null",
 * and truncates safely if longer than maxLength.
 */
export function sanitizeRecipientNameForPms(
  rawName?: string | null,
  maxLength: number = PMS_TEMPLATE_SPEC.maxRecipientNameLength
): string {
  if (rawName === null || rawName === undefined) return '';
  const cleaned = String(rawName)
    .replace(ZERO_WIDTH_AND_CTRL_REGEX, ' ')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (!cleaned || cleaned === '-') return '';
  const lower = cleaned.toLowerCase();
  if (lower === 'undefined' || lower === 'null' || lower === 'nan') return '';

  if (cleaned.length > maxLength) {
    return cleaned.slice(0, maxLength).trim();
  }
  return cleaned;
}

/**
 * Split raw scraped phone string into candidate segments.
 * Handles delimiters: `;`, `/`, `,`, `|`, ` - `, `hoặc`/`or`, double spaces,
 * and hyphen-joined dual numbers like `0901234567-0902345678`.
 */
function splitPhoneCandidates(raw: string): string[] {
  const primaryParts = raw
    .split(/\s*(?:\/|\||;|,|\s-\s|\bhoặc\b|\bhoac\b|\bor\b)\s*|\s{2,}/i)
    .map((p) => p.trim())
    .filter(Boolean);

  const candidates: string[] = [];
  for (const part of primaryParts) {
    // Handle dual numbers joined by a single hyphen without spaces (e.g. 0901234567-0902345678)
    const hyphenPieces = part.split('-').map((s) => s.trim()).filter(Boolean);
    if (
      hyphenPieces.length >= 2 &&
      hyphenPieces.every((hp) => hp.replace(/\D/g, '').length >= 8)
    ) {
      candidates.push(...hyphenPieces);
    } else {
      candidates.push(part);
    }
  }
  return candidates;
}

/**
 * Normalize Vietnamese phone number strictly as String for PMS 7Days import (column C).
 * - Takes the first valid phone number when multiple numbers are present.
 * - Converts `+84` or `84` prefix (with 9–10 trailing digits) to leading `0`.
 * - Strips dots, hyphens, parentheses, and spaces.
 * - Keeps only valid 9–11 digit numbers starting with `0`, or 8–10 digit `1800`/`1900` hotlines.
 * - Returns '' for invalid/junk inputs.
 */
export function normalizeVietnamPhoneForPms(rawPhone?: string | null): string {
  if (rawPhone === null || rawPhone === undefined) return '';
  const raw = String(rawPhone).replace(ZERO_WIDTH_AND_CTRL_REGEX, ' ').trim();
  if (!raw || raw === '-') return '';
  const lower = raw.toLowerCase();
  if (lower === 'undefined' || lower === 'null' || lower === 'nan') return '';

  const segments = splitPhoneCandidates(raw);

  for (const seg of segments) {
    const stripped = seg.replace(/[^\d+]/g, '');
    if (!stripped) continue;

    let digits = '';
    if (stripped.startsWith('+84')) {
      const rest = stripped.slice(3).replace(/\D/g, '');
      if (rest.startsWith('0') && rest.length >= 9 && rest.length <= 11) {
        digits = rest;
      } else if (rest.length >= 9 && rest.length <= 10) {
        digits = `0${rest}`;
      } else {
        digits = rest;
      }
    } else {
      const onlyDigits = stripped.replace(/\D/g, '');
      if (onlyDigits.startsWith('840') && onlyDigits.length >= 11 && onlyDigits.length <= 13) {
        digits = `0${onlyDigits.slice(3)}`;
      } else if (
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

    if (PMS_VN_HOTLINE_REGEX.test(digits) || PMS_VN_PHONE_REGEX.test(digits)) {
      return digits;
    }
  }

  return '';
}

function formatDateYyyymmdd(date: Date = new Date()): string {
  const yyyy = String(date.getFullYear());
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yyyy}${mm}${dd}`;
}

export function formatPmsBatchFilename(
  batchIndex: number,
  totalBatches: number,
  ext: 'xlsx' | 'csv'
): string {
  const padWidth = Math.max(2, String(Math.max(1, totalBatches)).length);
  const idx = String(Math.max(1, Math.floor(batchIndex))).padStart(padWidth, '0');
  const total = String(Math.max(1, Math.floor(totalBatches))).padStart(padWidth, '0');
  return `pms-7days-email-lo-${idx}-of-${total}.${ext}`;
}

export function formatPmsSingleFilename(ext: 'xlsx' | 'csv', date: Date = new Date()): string {
  return `pms-7days-email-${formatDateYyyymmdd(date)}.${ext}`;
}

export function formatPmsZipFilename(date: Date = new Date()): string {
  return `pms-7days-email-batches-${formatDateYyyymmdd(date)}.zip`;
}

/**
 * Generate an OpenXML `.xlsx` Buffer matching `marketing-email-template.xlsx` via ExcelJS:
 * - Single worksheet named exactly `Danh sách Email`
 * - Exact pageSetup, margins, defaultRowHeight = 15
 * - Exact 4 columns A1:D1 with widths [32, 26, 18, 22]
 * - Row 1 styled Calibri 11 Bold, solid fill #FDE68A (FFFDE68A), no border
 * - Rows 2+ styled Calibri 11 Regular, no fill/border, forced String & `@` text format
 * - Column D strictly lowercase string `'false'`
 */
export async function buildPmsExcelJsWorkbookBuffer(
  rows: Array<[string, string, string, string]>
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(PMS_TEMPLATE_SPEC.sheetName, {
    properties: {
      defaultRowHeight: PMS_TEMPLATE_SPEC.defaultRowHeight,
    },
    pageSetup: {
      orientation: PMS_TEMPLATE_SPEC.pageSetup.orientation,
      fitToPage: PMS_TEMPLATE_SPEC.pageSetup.fitToPage,
      fitToWidth: PMS_TEMPLATE_SPEC.pageSetup.fitToWidth,
      fitToHeight: PMS_TEMPLATE_SPEC.pageSetup.fitToHeight,
      margins: { ...PMS_TEMPLATE_SPEC.pageSetup.margins },
    },
  });

  sheet.columns = PMS_TEMPLATE_SPEC.columns.map((col) => ({
    header: col.header,
    key: col.key,
    width: col.width,
  }));

  const headerRow = sheet.getRow(1);
  headerRow.font = { ...PMS_TEMPLATE_SPEC.headerFont };
  headerRow.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: PMS_TEMPLATE_SPEC.headerFillArgb },
  };
  for (let c = 1; c <= PMS_TEMPLATE_SPEC.columns.length; c += 1) {
    const cell = headerRow.getCell(c);
    cell.value = String(PMS_TEMPLATE_SPEC.columns[c - 1].header);
    cell.font = { ...PMS_TEMPLATE_SPEC.headerFont };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: PMS_TEMPLATE_SPEC.headerFillArgb },
    };
  }

  for (let i = 0; i < rows.length; i += 1) {
    const [email, name, phone] = rows[i];
    const row = sheet.addRow([
      String(email ?? ''),
      String(name ?? ''),
      String(phone ?? ''),
      PMS_TEMPLATE_SPEC.excludedDefaultValue,
    ]);
    for (let c = 1; c <= PMS_TEMPLATE_SPEC.columns.length; c += 1) {
      const cell = row.getCell(c);
      cell.numFmt = '@';
      cell.font = { ...PMS_TEMPLATE_SPEC.dataFont };
    }
  }

  const rawBuf = await workbook.xlsx.writeBuffer();
  return Buffer.from(rawBuf as ArrayBuffer);
}

function escapeCsvCell(v: string): string {
  const s = v.replace(/\r?\n/g, ' ').trim();
  if (s.includes(',') || s.includes('"') || s.includes(';')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function buildPmsCsvBuffer(rows: Array<[string, string, string, string]>): Buffer {
  const csvLines = [PMS_TEMPLATE_SPEC.headers.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    csvLines.push(row.map((c) => escapeCsvCell(String(c))).join(','));
  }
  return Buffer.from('\uFEFF' + csvLines.join('\r\n'), 'utf8');
}
