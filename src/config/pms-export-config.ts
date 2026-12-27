/**
 * Centralized template specification, defaults, and UI copy for
 * PMS 7Days Marketing Email import (`marketing-email-template.xlsx`).
 */

export const PMS_TEMPLATE_SPEC = {
  sheetName: 'Danh sách Email',
  columns: [
    { key: 'email', header: 'Email *', width: 32 },
    { key: 'name', header: 'Họ tên', width: 26 },
    { key: 'phone', header: 'Số điện thoại', width: 18 },
    { key: 'excluded', header: 'Loại trừ (true/false)', width: 22 },
  ] as const,
  headers: ['Email *', 'Họ tên', 'Số điện thoại', 'Loại trừ (true/false)'] as string[],
  colWidths: [32, 26, 18, 22] as number[],
  defaultRowHeight: 15,
  headerFillArgb: 'FFFDE68A',
  headerFont: {
    name: 'Calibri',
    size: 11,
    bold: true,
  },
  dataFont: {
    name: 'Calibri',
    size: 11,
    bold: false,
  },
  pageSetup: {
    orientation: 'portrait' as const,
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 1,
    margins: {
      left: 0.7,
      right: 0.7,
      top: 0.75,
      bottom: 0.75,
      header: 0.3,
      footer: 0.3,
    },
  },
  excludedDefaultValue: 'false',
  maxRecipientNameLength: 120,
} as const;

export const PMS_EXPORT_DEFAULTS = {
  defaultFormat: 'pms_xlsx' as const,
  defaultMode: 'FILTERED_SAFE' as const,
  defaultSafetyTier: 'SES_SAFE_TIER_1' as const,
  defaultChunkSize: 500,
  previewSampleRowsLimit: 3,
  collapsedBatchButtonLimit: 12,
} as const;

export const PMS_EXPORT_UI = {
  summaryLine:
    'Sheet: "Danh sách Email" | 4 cột: Email * - Họ tên - Số điện thoại - Loại trừ (true/false)',
  fileFormatOptions: [
    { code: 'pms_xlsx' as const, label: 'Excel chuẩn mẫu PMS (.xlsx - Khuyên dùng)' },
    { code: 'pms_csv' as const, label: 'CSV chuẩn PMS (UTF-8 BOM)' },
  ],
  chunkSizeOptions: [
    { value: 0, label: 'Tất cả SAFE_TIER_1 (1 file duy nhất)' },
    { value: 500, label: '500 email / lô (Kiểm soát Bounce SES)' },
    { value: 1000, label: '1.000 email / lô (Kiểm soát Bounce SES)' },
    { value: 200, label: '200 email / lô' },
    { value: 2000, label: '2.000 email / lô' },
  ],
  previewToggleLabel: 'Xem trước mẫu xuất (3 dòng đầu của lô đang chọn)',
  previewEmptyText: 'Không có dòng dữ liệu nào trong lô đang chọn.',
  expandAllBatchesPrefix: 'Xem tất cả',
  collapseBatchesLabel: 'Thu gọn danh sách lô',
  currentBatchInfoPrefix: 'Lô đang chọn:',
} as const;
