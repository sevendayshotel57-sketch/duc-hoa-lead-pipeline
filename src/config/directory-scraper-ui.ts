import type { DirectorySourceId } from '@/types/tv247';

export const ALL_DIRECTORY_SOURCES: readonly DirectorySourceId[] = [
  'TRANGVANG247',
  'TRANGVANGVIETNAM',
  'CONGDONGDOANHNGHIEP',
  'ONLINEGOV',
] as const;

export const ONLINEGOV_PAGE_DEFAULTS = {
  defaultStartPage: 1,
  defaultEndPage: 20,
  fullCatalogFallbackMaxPage: 2800,
  maxInputPage: 6000,
} as const;

export const VIETNAM_63_PROVINCE_MST_PREFIXES: ReadonlyArray<{
  prefix: string;
  name: string;
}> = [
  { prefix: '01', name: 'Hà Nội' },
  { prefix: '02', name: 'Hải Phòng' },
  { prefix: '03', name: 'TP. Hồ Chí Minh' },
  { prefix: '04', name: 'Đà Nẵng' },
  { prefix: '05', name: 'Hà Nam' },
  { prefix: '06', name: 'Nam Định' },
  { prefix: '07', name: 'Thái Bình' },
  { prefix: '08', name: 'Hưng Yên' },
  { prefix: '09', name: 'Hải Dương' },
  { prefix: '10', name: 'Quảng Ninh' },
  { prefix: '11', name: 'Long An' },
  { prefix: '12', name: 'Tiền Giang' },
  { prefix: '13', name: 'Bến Tre' },
  { prefix: '14', name: 'Trà Vinh' },
  { prefix: '15', name: 'Vĩnh Long' },
  { prefix: '16', name: 'An Giang' },
  { prefix: '17', name: 'Kiên Giang' },
  { prefix: '18', name: 'Cần Thơ' },
  { prefix: '19', name: 'Cà Mau' },
  { prefix: '20', name: 'Bạc Liêu' },
  { prefix: '21', name: 'Sóc Trăng' },
  { prefix: '22', name: 'Đồng Tháp' },
  { prefix: '23', name: 'Bắc Ninh' },
  { prefix: '24', name: 'Bắc Giang' },
  { prefix: '25', name: 'Vĩnh Phúc' },
  { prefix: '26', name: 'Phú Thọ' },
  { prefix: '27', name: 'Ninh Bình' },
  { prefix: '28', name: 'Thanh Hóa' },
  { prefix: '29', name: 'Nghệ An' },
  { prefix: '30', name: 'Hà Tĩnh' },
  { prefix: '31', name: 'Quảng Bình' },
  { prefix: '32', name: 'Quảng Trị' },
  { prefix: '33', name: 'Thừa Thiên Huế' },
  { prefix: '34', name: 'Quảng Nam' },
  { prefix: '35', name: 'Bà Rịa - Vũng Tàu' },
  { prefix: '36', name: 'Đồng Nai' },
  { prefix: '37', name: 'Bình Dương' },
  { prefix: '38', name: 'Bình Phước' },
  { prefix: '39', name: 'Tây Ninh' },
  { prefix: '40', name: 'Quảng Ngãi' },
  { prefix: '41', name: 'Bình Định' },
  { prefix: '42', name: 'Khánh Hòa' },
  { prefix: '43', name: 'Ninh Thuận' },
  { prefix: '44', name: 'Phú Yên' },
  { prefix: '45', name: 'Gia Lai' },
  { prefix: '46', name: 'Thái Nguyên' },
  { prefix: '47', name: 'Bắc Kạn' },
  { prefix: '48', name: 'Cao Bằng' },
  { prefix: '49', name: 'Lạng Sơn' },
  { prefix: '50', name: 'Tuyên Quang' },
  { prefix: '51', name: 'Hà Giang' },
  { prefix: '52', name: 'Yên Bái' },
  { prefix: '53', name: 'Lào Cai' },
  { prefix: '54', name: 'Hòa Bình' },
  { prefix: '55', name: 'Sơn La' },
  { prefix: '56', name: 'Điện Biên' },
  { prefix: '57', name: 'Lai Châu' },
  { prefix: '58', name: 'Lâm Đồng' },
  { prefix: '59', name: 'Kon Tum' },
  { prefix: '60', name: 'Đắk Lắk' },
  { prefix: '61', name: 'Đắk Nông' },
  { prefix: '62', name: 'Bình Thuận' },
  { prefix: '63', name: 'Hậu Giang' },
] as const;

export const DIRECTORY_SCRAPER_UI = {
  selectAll4SourcesBtn: 'Chọn tất cả 4 nguồn',
  clearSourcesBtn: 'Bỏ chọn nguồn',
  selectAll4ToolsBtn: 'Chọn tất cả mục quét (Cả 4 công cụ)',
  selectCurrentToolBtn: 'Chọn tất cả công cụ đang xem',
  resetAll4ToolsBtn: 'Bỏ chọn tất cả (Đặt lại 4 công cụ)',
  tvvn: {
    selectedPrefix: 'Đã chọn:',
    selectAllFilteredBtn: 'Chọn tất cả đang lọc',
    selectAllParentBoldBtn: 'Chọn tất cả Ngành Cấp Cha',
    clearFilteredBtn: 'Bỏ chọn đang lọc',
    clearAllBtn: 'Bỏ chọn toàn bộ',
    provinceSearchPlaceholder: 'Tìm nhanh tỉnh / thành phố...',
    provinceSelectAllBtn: 'Chọn tất cả',
    provinceClearBtn: 'Bỏ chọn',
  },
  onlineGov: {
    selectAllPagesBtn: 'Chọn tất cả trang (Quét toàn bộ kho ~54.795 Website)',
    resetDefaultPagesBtn: 'Đặt lại mặc định (1 - 20)',
    selectAll63MstBtn: 'Chọn tất cả đầu MST tỉnh (63 tỉnh/thành)',
    clearMstBtn: 'Bỏ chọn',
    selectAllProvincesBtn: 'Chọn tất cả tỉnh',
    clearProvincesBtn: 'Bỏ chọn',
  },
  dual: {
    selectAllRegionAndCatBtn: 'Chọn tất cả Tỉnh & Ngành',
    clearRegionAndCatBtn: 'Bỏ chọn tất cả',
    selectAllPriorityRegionsBtn: 'Chọn tất cả KV trọng điểm',
    selectFilteredResultsPrefix: 'Chọn tất cả kết quả lọc',
  },
  summary: {
    title: 'Tóm tắt phạm vi quét đã chọn',
    tvvnDedupHint:
      'Đã bật Quét Vét /findex: hệ thống tự động khử trùng URL ngành, không quét lặp lại các ngành đã tích lẻ.',
  },
} as const;

/**
 * Pure UI formatter separating glued TrangVang247 region labels without mutating DB:
 * e.g. "Miền NamTWTP. Hồ Chí Minh6317 DN" -> "Miền Nam - TP. Hồ Chí Minh (6.317 DN)"
 *      "Miền TrungĐắk Lắk484 DN" -> "Miền Trung - Đắk Lắk (484 DN)"
 *      "Miền BắcNinh Bình704 DN" -> "Miền Bắc - Ninh Bình (704 DN)"
 */
export function formatTv247RegionDisplayName(rawName: string): string {
  const input = String(rawName || '').trim();
  if (!input) return '';

  const m = input.match(
    /^(Miền\s+(?:Bắc|Trung|Nam))(?:TW)?\s*(.+?)\s*(\d[\d.,]*)\s*DN$/i
  );
  if (m) {
    const area = m[1].trim();
    const province = m[2].trim();
    const rawNum = m[3].replace(/[^\d]/g, '');
    const formattedCount = rawNum ? Number(rawNum).toLocaleString('vi-VN') : m[3];
    return `${area} - ${province} (${formattedCount} DN)`;
  }

  const mNoCount = input.match(/^(Miền\s+(?:Bắc|Trung|Nam))(?:TW)?\s*(.+)$/i);
  if (mNoCount && !input.includes(' - ')) {
    return `${mNoCount[1].trim()} - ${mNoCount[2].trim()}`;
  }

  return input;
}
