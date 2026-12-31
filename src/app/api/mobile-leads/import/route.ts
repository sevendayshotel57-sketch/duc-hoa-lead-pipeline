import { NextRequest, NextResponse } from 'next/server';
import * as XLSX from 'xlsx';
import { prisma } from '@/lib/prisma';
import { ensureMobileHarvestTable } from '@/services/mobile-harvest-schema';
import {
  extractValidMobiles,
  invalidateMobileFilterCache,
  normalizeVN,
} from '@/services/mobile-filter.service';
import { ingestRawMobileLead } from '@/services/duc-hoa-mobile-pipeline.service';
import type { MobileHarvesterSourceId, MobileImportReport } from '@/types/tv247';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function pickField(row: Record<string, unknown>, matchers: RegExp[]): string {
  for (const key of Object.keys(row)) {
    const normKey = normalizeVN(key);
    if (matchers.some((re) => re.test(normKey))) {
      const val = row[key];
      if (val !== undefined && val !== null && String(val).trim() !== '') {
        return String(val).trim();
      }
    }
  }
  return '';
}

function mapSourceToken(raw: string): MobileHarvesterSourceId {
  const n = normalizeVN(raw);
  if (n.includes('google') || n.includes('maps')) return 'GOOGLE_MAPS';
  if (n.includes('mst') || n.includes('tax')) return 'PUBLIC_MST';
  if (n.includes('tuyen dung') || n.includes('hr') || n.includes('kho xuong') || n.includes('recruitment')) {
    return 'RECRUITMENT_KCN';
  }
  return 'WAREHOUSE_WEB';
}

function parseRowsFromBuffer(fileName: string, buf: Buffer): Record<string, unknown>[] {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.json')) {
    const parsed = JSON.parse(buf.toString('utf8')) as unknown;
    if (Array.isArray(parsed)) return parsed as Record<string, unknown>[];
    if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { items?: unknown }).items)) {
      return (parsed as { items: Record<string, unknown>[] }).items;
    }
    return [];
  }

  const wb = XLSX.read(buf, { type: 'buffer' });
  const rows: Record<string, unknown>[] = [];
  for (const sheetName of wb.SheetNames) {
    const ws = wb.Sheets[sheetName];
    if (!ws) continue;
    const sheetRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, {
      defval: '',
    });
    rows.push(...sheetRows);
  }
  return rows;
}

export async function POST(req: NextRequest) {
  try {
    await ensureMobileHarvestTable();
    const formData = await req.formData();
    const files = formData
      .getAll('files')
      .filter((f): f is File => f instanceof File && f.size > 0);
    const singleFile = formData.get('file');
    if (files.length === 0 && singleFile instanceof File && singleFile.size > 0) {
      files.push(singleFile);
    }

    if (files.length === 0) {
      return NextResponse.json(
        { error: 'Vui lòng chọn ít nhất 1 file (.xlsx, .csv hoặc .json).' },
        { status: 400 }
      );
    }

    // Snapshot existing phones for accurate new vs merged counts
    const existingRows = (await prisma.$queryRawUnsafe(
      `SELECT "phone" FROM "MobileHarvestLead"`
    )) as Array<{ phone: string }>;
    const existingPhones = new Set(existingRows.map((r) => r.phone));

    const report: MobileImportReport = {
      filesCount: files.length,
      totalRowsRead: 0,
      newTotal: 0,
      newTier1: 0,
      newTier2: 0,
      newTier3: 0,
      mergedDuplicateCount: 0,
      rejectedCount: 0,
    };

    for (const file of files) {
      const arrayBuf = await file.arrayBuffer();
      const rows = parseRowsFromBuffer(file.name, Buffer.from(arrayBuf));

      for (const row of rows) {
        report.totalRowsRead += 1;

        const rawPhone = pickField(row, [
          /^phone$/,
          /^sdt$/,
          /sdt di dong/,
          /so dien thoai/,
          /dien thoai/,
          /mobile/,
          /hotline/,
          /phonee164/,
          /zalo/,
        ]);
        const companyName =
          pickField(row, [/^companyname$/, /ten doanh nghiep/, /ten dn/, /company/, /doanh nghiep/, /ten co so/]) ||
          'DN nhập từ file';
        const address = pickField(row, [/^address$/, /dia chi/, /tru so/]);
        const kcn = pickField(row, [/^kcn$/, /khu cong nghiep/, /cum cong nghiep/]);
        const taxCode = pickField(row, [/^taxcode$/, /^mst$/, /ma so thue/]);
        const emailsRaw = pickField(row, [/^linkedemails$/, /^email/, /gmail/]);
        const sourceRaw = pickField(row, [/^sources?$/, /nguon/]);
        const newCommuneRaw = pickField(row, [/^newcommune$/, /xa moi/]);
        const websiteUrl = pickField(row, [/^website/, /^web$/]);

        const extracted = extractValidMobiles(rawPhone, taxCode || null);
        if (extracted.mobiles.length === 0) {
          report.rejectedCount += 1;
          continue;
        }

        const effectiveAddress = [address, kcn].filter(Boolean).join(', ');
        const linkedEmails = emailsRaw
          ? emailsRaw
              .split(/[;,]/)
              .map((s) => s.trim())
              .filter((s) => s.includes('@'))
          : [];

        const alreadyExisted = extracted.mobiles.every((m) => existingPhones.has(m));
        const res = await ingestRawMobileLead({
          source: mapSourceToken(sourceRaw),
          companyName,
          rawPhones: extracted.mobiles,
          taxCode: taxCode || null,
          address: effectiveAddress || null,
          websiteUrl: websiteUrl || null,
          linkedEmails,
          knownCommuneFallback: newCommuneRaw && newCommuneRaw !== 'Ngoài Đức Hòa' ? newCommuneRaw : null,
        });

        if (res.saved === 0) {
          report.rejectedCount += 1;
          continue;
        }

        if (alreadyExisted) {
          report.mergedDuplicateCount += 1;
        } else {
          // Check which tier(s) were newly created
          for (const m of extracted.mobiles) {
            if (existingPhones.has(m)) {
              report.mergedDuplicateCount += 1;
              continue;
            }
            const inserted = (await prisma.$queryRawUnsafe(
              `SELECT "confidenceTier" FROM "MobileHarvestLead" WHERE "phone" = ? LIMIT 1`,
              m
            )) as Array<{ confidenceTier: string }>;
            const t = inserted[0]?.confidenceTier;
            if (t) {
              existingPhones.add(m);
              report.newTotal += 1;
              if (t === 'TIER_1') report.newTier1 += 1;
              else if (t === 'TIER_2') report.newTier2 += 1;
              else report.newTier3 += 1;
            }
          }
        }
      }
    }

    invalidateMobileFilterCache();

    return NextResponse.json(report, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    console.error('[api/mobile-leads/import] error:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Lỗi khi nhập file.' },
      { status: 500 }
    );
  }
}
