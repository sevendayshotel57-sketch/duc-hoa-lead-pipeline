import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { PMS_TEMPLATE_SPEC } from '../src/config/pms-export-config';
import {
  buildPmsCsvBuffer,
  buildPmsExcelJsWorkbookBuffer,
  formatPmsBatchFilename,
  formatPmsSingleFilename,
  formatPmsZipFilename,
  normalizeEmailForPms,
  normalizeVietnamPhoneForPms,
  sanitizeRecipientNameForPms,
} from '../src/lib/pms-excel-exporter';
import {
  exportPmsMarketingZipBuffer,
  filterAndFormatPmsRows,
} from '../src/services/export-rollback.service';

async function main() {
  console.log('=== 1. Phone Normalization Tests ===');
  assert.equal(normalizeVietnamPhoneForPms('(028) 3812.3456'), '02838123456');
  assert.equal(normalizeVietnamPhoneForPms('0901.234.567'), '0901234567');
  assert.equal(normalizeVietnamPhoneForPms('+84 901 234 567'), '0901234567');
  assert.equal(normalizeVietnamPhoneForPms('84901234567'), '0901234567');
  assert.equal(normalizeVietnamPhoneForPms('0901.234.567 / 0902.345.678'), '0901234567');
  assert.equal(normalizeVietnamPhoneForPms('028-3812-3456; 0909 111 222'), '02838123456');
  assert.equal(normalizeVietnamPhoneForPms('0901234567-0902345678'), '0901234567');
  assert.equal(normalizeVietnamPhoneForPms('1900 1234'), '19001234');
  assert.equal(normalizeVietnamPhoneForPms('1800 545 580'), '1800545580');
  assert.equal(normalizeVietnamPhoneForPms('abc'), '');
  assert.equal(normalizeVietnamPhoneForPms('12345'), '');
  assert.equal(normalizeVietnamPhoneForPms('undefined'), '');
  assert.equal(normalizeVietnamPhoneForPms('null'), '');
  assert.equal(normalizeVietnamPhoneForPms(null), '');
  assert.equal(normalizeVietnamPhoneForPms('-'), '');

  console.log('=== 2. Recipient Name & Email Normalization Tests ===');
  assert.equal(normalizeEmailForPms(' \u200BInfo@Hotel7Days.COM.,; '), 'info@hotel7days.com');
  assert.equal(normalizeEmailForPms('mailto:SALES@Test.VN?subject=1'), 'sales@test.vn');
  assert.equal(normalizeEmailForPms('invalid-email'), '');
  assert.equal(sanitizeRecipientNameForPms('  Công ty\r\n\tTNHH   ABC  '), 'Công ty TNHH ABC');
  assert.equal(sanitizeRecipientNameForPms('undefined'), '');
  assert.equal(sanitizeRecipientNameForPms('NULL'), '');
  assert.equal(sanitizeRecipientNameForPms('A'.repeat(200)).length, PMS_TEMPLATE_SPEC.maxRecipientNameLength);

  console.log('=== 3. Filename Formatting Tests ===');
  assert.equal(formatPmsBatchFilename(1, 34, 'xlsx'), 'pms-7days-email-lo-01-of-34.xlsx');
  assert.equal(formatPmsBatchFilename(34, 34, 'csv'), 'pms-7days-email-lo-34-of-34.csv');
  assert.equal(formatPmsBatchFilename(5, 120, 'xlsx'), 'pms-7days-email-lo-005-of-120.xlsx');
  assert.equal(formatPmsSingleFilename('xlsx', new Date('2026-12-27T08:00:00Z')), 'pms-7days-email-20261227.xlsx');
  assert.equal(formatPmsZipFilename(new Date('2026-12-27T08:00:00Z')), 'pms-7days-email-batches-20261227.zip');

  console.log('=== 4. ExcelJS OpenXML Workbook Verification ===');
  const formattedRows = filterAndFormatPmsRows(
    [
      {
        email: '  SALES@ExampleCorp.VN ',
        companyName: 'Công ty\r\nTNHH\tMẫu A',
        phone: '(0901) 234.567 / 028.3812.3456',
      },
      {
        email: 'hr@secondcorp.com',
        companyName: 'undefined',
        phone: '+84 28 3812 3456',
      },
    ],
    { pmsMode: 'ALL_RAW_NO_CHECK', recipientNameMode: 'COMPANY_FULL' }
  );
  assert.equal(formattedRows.length, 2);

  const xlsxBuf = await buildPmsExcelJsWorkbookBuffer(formattedRows);
  const workbook = new ExcelJS.Workbook();
  // Cast through ArrayBuffer for ExcelJS TypeScript typing with Node 22+
  const ab = xlsxBuf.buffer.slice(xlsxBuf.byteOffset, xlsxBuf.byteOffset + xlsxBuf.byteLength) as ArrayBuffer;
  await workbook.xlsx.load(ab);

  assert.equal(workbook.worksheets.length, 1, 'Workbook must contain exactly 1 worksheet');
  const sheet = workbook.worksheets[0];
  assert.equal(sheet.name, 'Danh sách Email');

  // Check pageSetup & defaultRowHeight
  assert.equal(sheet.properties.defaultRowHeight, 15);
  assert.equal(sheet.pageSetup.orientation, 'portrait');
  assert.equal(sheet.pageSetup.fitToPage, true);
  assert.equal(sheet.pageSetup.fitToWidth, 1);
  assert.equal(sheet.pageSetup.fitToHeight, 1);
  assert.equal(sheet.pageSetup.margins?.left, 0.7);
  assert.equal(sheet.pageSetup.margins?.right, 0.7);
  assert.equal(sheet.pageSetup.margins?.top, 0.75);
  assert.equal(sheet.pageSetup.margins?.bottom, 0.75);
  assert.equal(sheet.pageSetup.margins?.header, 0.3);
  assert.equal(sheet.pageSetup.margins?.footer, 0.3);

  // Check headers & widths
  const headers = ['A1', 'B1', 'C1', 'D1'].map((ref) => sheet.getCell(ref).value);
  assert.deepEqual(headers, ['Email *', 'Họ tên', 'Số điện thoại', 'Loại trừ (true/false)']);
  const widths = [1, 2, 3, 4].map((idx) => sheet.getColumn(idx).width);
  assert.deepEqual(widths, [32, 26, 18, 22]);

  // Check row 1 style (Calibri 11 bold, fill FFFDE68A, no border)
  for (let c = 1; c <= 4; c += 1) {
    const cell = sheet.getRow(1).getCell(c);
    assert.equal(cell.font?.name, 'Calibri');
    assert.equal(cell.font?.size, 11);
    assert.equal(cell.font?.bold, true);
    const fill = cell.fill as ExcelJS.FillPattern | undefined;
    assert.equal(fill?.type, 'pattern');
    assert.equal(fill?.pattern, 'solid');
    assert.equal(fill?.fgColor?.argb, 'FFFDE68A');
    assert.equal(Object.keys(cell.border || {}).length, 0, `Header col ${c} should have no border`);
  }

  // Check row 2 values & types (strict String, leading 0 preserved, 'false' string NOT boolean)
  const c2 = sheet.getCell('C2');
  const d2 = sheet.getCell('D2');
  assert.equal(sheet.getCell('A2').value, 'sales@examplecorp.vn');
  assert.equal(sheet.getCell('B2').value, 'Công ty TNHH Mẫu A');
  assert.equal(c2.value, '0901234567');
  assert.equal(typeof c2.value, 'string', 'C2 must be string to preserve leading 0');
  assert.equal(c2.numFmt, '@');
  assert.equal(d2.value, 'false');
  assert.equal(typeof d2.value, 'string', 'D2 must be string "false", not boolean');
  assert.equal(d2.numFmt, '@');
  assert.equal(sheet.getCell('B3').value, '');
  assert.equal(sheet.getCell('C3').value, '02838123456');
  assert.equal(c2.font?.name, 'Calibri');
  assert.equal(c2.font?.size, 11);
  assert.equal(Boolean(c2.font?.bold), false);

  console.log('=== 5. CSV UTF-8 BOM Header Verification ===');
  const csvBuf = buildPmsCsvBuffer(formattedRows);
  assert.equal(csvBuf.subarray(0, 3).toString('hex'), 'efbbbf');
  assert.ok(
    csvBuf.toString('utf8').slice(1).startsWith('Email *,Họ tên,Số điện thoại,Loại trừ (true/false)')
  );

  console.log('=== 6. Live ZIP Packaging Smoke Test (Non-destructive) ===');
  const zipOut = await exportPmsMarketingZipBuffer(
    {},
    { pmsMode: 'ALL_RAW_NO_CHECK', ignoreUiFilters: true, chunkSize: 2000 },
    'xlsx'
  );
  assert.ok(zipOut.filename.endsWith('.zip'));
  assert.ok(zipOut.buffer.subarray(0, 2).toString('ascii') === 'PK', 'Output must be a valid ZIP');
  console.log(
    `ZIP test OK: ${zipOut.filename} (${zipOut.totalChunks} batches, ${zipOut.totalEligible} rows, ${(zipOut.buffer.length / 1024).toFixed(1)} KB)`
  );

  console.log('\nALL PMS EXCELJS EXPORT ASSERTIONS PASSED.');
}

main().catch((err) => {
  console.error('PMS EXCEL EXPORT VERIFICATION FAILED:', err);
  process.exit(1);
});
