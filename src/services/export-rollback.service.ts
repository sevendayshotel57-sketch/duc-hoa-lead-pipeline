import zlib from 'node:zlib';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { UI_CONFIG } from '@/config/ui-config';

import type { GmailFoundOriginFilter } from '@/types/tv247';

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

export function buildSimpleXlsxBuffer(headers: string[], rows: string[][]): Buffer {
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

  const sheetXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    `<sheetData>${sheetRowsXml}</sheetData>` +
    `</worksheet>`;

  const workbookXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets><sheet name="Gmail Doanh Nghiep" sheetId="1" r:id="rId1"/></sheets></workbook>`;

  const stylesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>` +
    `<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1D4ED8"/></patternFill></fill></fills>` +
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
