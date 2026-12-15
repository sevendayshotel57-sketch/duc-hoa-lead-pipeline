import ExcelJS from 'exceljs';
import { prisma } from '@/lib/prisma';
import { getZoneByCode } from '@/config/duc-hoa-zones';
import { UI_CONFIG } from '@/config/ui-config';

export interface ExportFilters {
  zoneCode?: string;
  segment?: string;
  enrichStatus?: string;
  emailVerifyStatus?: string;
  onlyReady?: boolean;
  search?: string;
}

function csvEscape(value: string): string {
  const safe = value.replace(/\r?\n/g, ' ');
  if (safe.includes(',') || safe.includes('"') || safe.includes('\n')) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

async function queryFilteredLeads(filters: ExportFilters) {
  const where: Record<string, unknown> = {};
  if (filters.zoneCode) where.zoneCode = filters.zoneCode;
  if (filters.segment) where.segment = filters.segment;
  if (filters.enrichStatus) where.enrichStatus = filters.enrichStatus;
  if (filters.emailVerifyStatus) where.emailVerifyStatus = filters.emailVerifyStatus;
  if (filters.onlyReady) where.readyForOutreach = true;

  const leads = await prisma.lead.findMany({
    where,
    include: { company: true },
    orderBy: [{ readyForOutreach: 'desc' }, { segment: 'asc' }, { createdAt: 'desc' }],
  });

  if (!filters.search?.trim()) {
    return leads;
  }

  const term = filters.search.trim().toLowerCase();
  return leads.filter((l) => {
    const haystack = [
      l.fullName,
      l.jobTitle || '',
      l.companyNameRef,
      l.personalGmail || '',
      l.workEmail || '',
      l.personalPhone || '',
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(term);
  });
}

function mapLeadToExportRow(lead: Awaited<ReturnType<typeof queryFilteredLeads>>[number]) {
  const zoneName = getZoneByCode(lead.zoneCode)?.name || lead.zoneCode;
  return [
    lead.fullName,
    lead.jobTitle || '',
    UI_CONFIG.statusLabels.segment[lead.segment] || lead.segment,
    lead.company?.rawName || lead.companyNameRef,
    zoneName,
    lead.personalGmail || '',
    lead.workEmail || '',
    lead.personalPhone || '',
    UI_CONFIG.statusLabels.emailVerifyStatus[lead.emailVerifyStatus] || lead.emailVerifyStatus,
    lead.readyForOutreach ? 'Có' : 'Không',
    UI_CONFIG.statusLabels.enrichStatus[lead.enrichStatus] || lead.enrichStatus,
    UI_CONFIG.statusLabels.source[lead.source] || lead.source,
    lead.linkedinUrl,
    lead.runId,
    lead.createdAt.toISOString(),
  ];
}

export async function generateExportBuffer(
  filters: ExportFilters,
  format: 'csv' | 'xlsx'
): Promise<{ buffer: Buffer; contentType: string; filename: string }> {
  const leads = await queryFilteredLeads(filters);
  const cols = UI_CONFIG.exportColumns;
  const headers = [
    cols.fullName,
    cols.jobTitle,
    cols.segment,
    cols.companyName,
    cols.zoneName,
    cols.personalGmail,
    cols.workEmail,
    cols.personalPhone,
    cols.emailVerifyStatus,
    cols.readyForOutreach,
    cols.enrichStatus,
    cols.source,
    cols.linkedinUrl,
    cols.runId,
    cols.createdAt,
  ];

  const dateTag = new Date().toISOString().slice(0, 10);

  if (format === 'csv') {
    const lines = [
      headers.map(csvEscape).join(','),
      ...leads.map((l) => mapLeadToExportRow(l).map((v) => csvEscape(String(v))).join(',')),
    ];
    // Prepend UTF-8 BOM so Windows Excel renders Vietnamese cleanly
    const csvContent = `\uFEFF${lines.join('\r\n')}`;
    return {
      buffer: Buffer.from(csvContent, 'utf8'),
      contentType: 'text/csv; charset=utf-8',
      filename: `duc-hoa-leads-${dateTag}.csv`,
    };
  }

  const workbook = new ExcelJS.Workbook();
  workbook.creator = UI_CONFIG.app.title;
  workbook.created = new Date();
  const sheet = workbook.addWorksheet('Duc Hoa Leads', {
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

  for (const lead of leads) {
    sheet.addRow(mapLeadToExportRow(lead));
  }

  const widths = [24, 26, 18, 34, 28, 30, 28, 16, 18, 14, 18, 18, 42, 36, 24];
  widths.forEach((w, idx) => {
    const col = sheet.getColumn(idx + 1);
    col.width = w;
  });

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return {
    buffer: Buffer.from(arrayBuffer),
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    filename: `duc-hoa-leads-${dateTag}.xlsx`,
  };
}
