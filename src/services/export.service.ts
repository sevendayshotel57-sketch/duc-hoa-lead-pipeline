import ExcelJS from 'exceljs';
import { prisma } from '@/lib/prisma';
import { ALL_ZONES, getZoneByCode } from '@/config/duc-hoa-zones';
import { UI_CONFIG } from '@/config/ui-config';

export type VaultStatusMode = 'all_valid' | 'live_only' | 'syntax_mx' | 'invalid' | 'all';

export interface ExportFilters {
  statusMode?: VaultStatusMode;
  clusterCode?: string;
  zoneCode?: string;
  department?: string;
  sourceEngine?: string;
  search?: string;
}

function csvEscape(value: string): string {
  const safe = value.replace(/\r?\n/g, ' ');
  if (safe.includes(',') || safe.includes('"') || safe.includes('\n')) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

async function queryFilteredRows(filters: ExportFilters): Promise<string[][]> {
  const where: Record<string, unknown> = {};

  if (filters.zoneCode) {
    where.zoneCode = filters.zoneCode;
  } else if (filters.clusterCode) {
    const clusterZoneCodes = ALL_ZONES.filter(
      (z) => z.clusterCode === filters.clusterCode
    ).map((z) => z.code);
    if (clusterZoneCodes.length > 0) {
      where.zoneCode = { in: clusterZoneCodes };
    }
  }

  if (filters.department) {
    where.OR = [
      { categoryTag: filters.department },
      { department: filters.department },
    ];
  }
  if (filters.sourceEngine) where.sourceEngine = filters.sourceEngine;

  const mode = filters.statusMode || 'all_valid';
  if (mode === 'live_only') {
    where.isLive = true;
  } else if (mode === 'syntax_mx') {
    where.verifyStatus = { in: ['VALID', 'SYNTAX_MX_OK'] };
  } else if (mode === 'invalid') {
    where.verifyStatus = 'INVALID';
  } else if (mode === 'all_valid') {
    where.verifyStatus = { not: 'INVALID' };
  }

  const contacts = await prisma.gmailContact.findMany({
    where,
    include: {
      company: {
        select: {
          rawName: true,
          address: true,
        },
      },
    },
    orderBy: [{ isLive: 'desc' }, { updatedAt: 'desc' }],
  });

  const term = filters.search?.trim().toLowerCase() || '';
  const filtered = term
    ? contacts.filter((c) =>
        [
          c.email,
          c.companyName || '',
          c.company?.rawName || '',
          c.addressSnippet || '',
          c.company?.address || '',
          c.contactPerson || '',
          c.categoryTag || c.department || c.roleOrDepartment || '',
          c.phone || '',
          c.workEmailBackup || '',
          c.evidenceSnippet || '',
        ]
          .join(' ')
          .toLowerCase()
          .includes(term)
      )
    : contacts;

  return filtered.map((c) => {
    const zoneName = getZoneByCode(c.zoneCode)?.name || c.zoneCode;
    return [
      c.email,
      UI_CONFIG.statusLabels.verifyStatus[c.verifyStatus] || c.verifyStatus,
      UI_CONFIG.statusLabels.verifyMethod[c.verifyMethod] || c.verifyMethod,
      c.verifyNote || '',
      c.company?.rawName || c.companyName || '',
      zoneName,
      c.addressSnippet || c.company?.address || '',
      c.contactPerson || '',
      c.categoryTag || c.department || c.roleOrDepartment || '',
      c.phone || '',
      c.workEmailBackup || '',
      UI_CONFIG.statusLabels.sourceEngine[c.sourceEngine] || c.sourceEngine,
      c.sourceDomain || '',
      c.sourceUrl || '',
      c.evidenceSnippet || '',
      c.verifiedAt ? c.verifiedAt.toISOString() : '',
    ];
  });
}

export async function generateExportBuffer(
  filters: ExportFilters,
  format: 'csv' | 'xlsx'
): Promise<{ buffer: Buffer; contentType: string; filename: string }> {
  const rows = await queryFilteredRows(filters);
  const cols = UI_CONFIG.exportColumns;
  const headers = [
    cols.email,
    cols.verifyStatus,
    cols.verifyMethod,
    cols.verifyNote,
    cols.companyName,
    cols.zoneName,
    cols.addressSnippet,
    cols.contactPerson,
    cols.department,
    cols.phone,
    cols.workEmailBackup,
    cols.sourceEngine,
    cols.sourceDomain,
    cols.sourceUrl,
    cols.evidenceSnippet,
    cols.verifiedAt,
  ];

  const dateTag = new Date().toISOString().slice(0, 10);

  if (format === 'csv') {
    const lines = [
      headers.map(csvEscape).join(','),
      ...rows.map((r) => r.map((v) => csvEscape(String(v))).join(',')),
    ];
    const csvContent = `\uFEFF${lines.join('\r\n')}`;
    return {
      buffer: Buffer.from(csvContent, 'utf8'),
      contentType: 'text/csv; charset=utf-8',
      filename: `duc-hoa-gmails-${dateTag}.csv`,
    };
  }

  const workbook = new ExcelJS.Workbook();
  workbook.creator = UI_CONFIG.app.title;
  workbook.created = new Date();
  const sheet = workbook.addWorksheet('Kho Gmail Duc Hoa', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  const headerRow = sheet.addRow(headers);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF0F172A' },
  };
  headerRow.alignment = { vertical: 'middle' };

  for (const row of rows) {
    sheet.addRow(row);
  }

  const widths = [30, 18, 22, 36, 34, 24, 34, 22, 24, 16, 26, 26, 22, 40, 44, 24];
  widths.forEach((w, idx) => {
    const col = sheet.getColumn(idx + 1);
    col.width = w;
  });

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return {
    buffer: Buffer.from(arrayBuffer),
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    filename: `duc-hoa-gmails-${dateTag}.xlsx`,
  };
}
