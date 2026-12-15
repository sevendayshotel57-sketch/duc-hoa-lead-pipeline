import { normalizeAsciiLower } from '@/lib/normalizer';

export type CategoryTag =
  | 'Quản lý / Chủ doanh nghiệp'
  | 'Nhân sự / Tuyển dụng'
  | 'Tổng vụ / Tiếng Trung (FDI)'
  | 'Thu mua / Xuất nhập khẩu'
  | 'Kỹ thuật / Sản xuất'
  | 'Kế toán / Hành chính'
  | 'Kinh doanh / Dịch vụ'
  | 'Ứng viên / Cá nhân khu vực';

export type DepartmentLabel = CategoryTag;

export const STANDARD_CATEGORIES: CategoryTag[] = [
  'Quản lý / Chủ doanh nghiệp',
  'Nhân sự / Tuyển dụng',
  'Tổng vụ / Tiếng Trung (FDI)',
  'Thu mua / Xuất nhập khẩu',
  'Kỹ thuật / Sản xuất',
  'Kế toán / Hành chính',
  'Kinh doanh / Dịch vụ',
  'Ứng viên / Cá nhân khu vực',
];

export const STANDARD_DEPARTMENTS = STANDARD_CATEGORIES;

export interface GooglePolicyResult {
  valid: boolean;
  displayEmail: string;
  canonicalGmail: string;
  verifyStatus: 'UNVERIFIED' | 'INVALID';
  verifyMethod: 'NONE' | 'GOOGLE_POLICY';
  verifyNote: string | null;
  isGmailDomain: boolean;
}

const DUMMY_LOCAL_PARTS = new Set([
  'example',
  'yourname',
  'username',
  'testing',
  'noreply',
  'donotreply',
  '123456',
  '1234567',
  '12345678',
  '123456789',
  'abcdef',
  'abc123',
  'test123',
  'sample',
  'youremail',
  'emailtest',
  'noemail',
]);

function sanitizeRawEmailInput(rawEmail: string): string {
  return rawEmail
    .trim()
    .replace(/^mailto:/i, '')
    .split(/[?#]/)[0]
    .replace(/^[\s"'<>()[\]{}.,;:]+|[\s"'<>()[\]{}.,;:]+$/g, '')
    .toLowerCase();
}

export function validateGoogleAccountPolicy(rawEmail: string): GooglePolicyResult {
  const cleaned = sanitizeRawEmailInput(rawEmail);
  const parts = cleaned.split('@');

  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return {
      valid: false,
      displayEmail: cleaned,
      canonicalGmail: cleaned,
      verifyStatus: 'INVALID',
      verifyMethod: 'GOOGLE_POLICY',
      verifyNote: 'Định dạng email không hợp lệ',
      isGmailDomain: false,
    };
  }

  const [localRaw, domainRaw] = parts;
  const domain = domainRaw === 'googlemail.com' ? 'gmail.com' : domainRaw;

  if (domain !== 'gmail.com') {
    return {
      valid: false,
      displayEmail: `${localRaw}@${domainRaw}`,
      canonicalGmail: `${localRaw}@${domainRaw}`,
      verifyStatus: 'INVALID',
      verifyMethod: 'GOOGLE_POLICY',
      verifyNote: 'Không phải đuôi @gmail.com hợp lệ (tên miền sai hoặc gõ nhầm)',
      isGmailDomain: false,
    };
  }

  const baseLocal = localRaw.split('+')[0];
  const displayEmail = `${baseLocal}@gmail.com`;

  if (
    !baseLocal ||
    !/^[a-z0-9.]+$/.test(baseLocal) ||
    baseLocal.startsWith('.') ||
    baseLocal.endsWith('.') ||
    baseLocal.includes('..')
  ) {
    return {
      valid: false,
      displayEmail,
      canonicalGmail: displayEmail,
      verifyStatus: 'INVALID',
      verifyMethod: 'GOOGLE_POLICY',
      verifyNote: 'Sai cấu trúc tài khoản Google (chứa ký tự cấm _, - hoặc dấu chấm sai vị trí)',
      isGmailDomain: true,
    };
  }

  const cleanAlphaNum = baseLocal.replace(/\./g, '');
  if (cleanAlphaNum.length < 6 || cleanAlphaNum.length > 30) {
    return {
      valid: false,
      displayEmail,
      canonicalGmail: `${cleanAlphaNum}@gmail.com`,
      verifyStatus: 'INVALID',
      verifyMethod: 'GOOGLE_POLICY',
      verifyNote: `Độ dài tài khoản Google không hợp lệ (${cleanAlphaNum.length} ký tự, yêu cầu 6-30 ký tự)`,
      isGmailDomain: true,
    };
  }

  if (DUMMY_LOCAL_PARTS.has(cleanAlphaNum)) {
    return {
      valid: false,
      displayEmail,
      canonicalGmail: `${cleanAlphaNum}@gmail.com`,
      verifyStatus: 'INVALID',
      verifyMethod: 'GOOGLE_POLICY',
      verifyNote: 'Địa chỉ email mẫu/rác hệ thống (blacklist)',
      isGmailDomain: true,
    };
  }

  return {
    valid: true,
    displayEmail,
    canonicalGmail: `${cleanAlphaNum}@gmail.com`,
    verifyStatus: 'UNVERIFIED',
    verifyMethod: 'NONE',
    verifyNote: null,
    isGmailDomain: true,
  };
}

export function isDummyGmail(rawEmail: string): boolean {
  const cleaned = sanitizeRawEmailInput(rawEmail);
  const local = cleaned.split('@')[0]?.split('+')[0]?.replace(/\./g, '') || '';
  return DUMMY_LOCAL_PARTS.has(local) || local === 'test' || local === 'email' || local === 'name';
}

const CJK_FDI_KEYWORDS_REGEX = /(?:总务|采购|招聘|人事|中文|台干|总经理|厂长)/;

export function detectCategoryTag(contextText: string, email: string): CategoryTag {
  if (CJK_FDI_KEYWORDS_REGEX.test(contextText)) {
    return 'Tổng vụ / Tiếng Trung (FDI)';
  }

  const combined = normalizeAsciiLower(`${email} ${contextText}`);

  if (
    /\b(tong vu|tieng trung|tieng hoa|phien dich|chuyen gia|dai loan|trung quoc|chinese|mandarin)\b/.test(
      combined
    )
  ) {
    return 'Tổng vụ / Tiếng Trung (FDI)';
  }

  if (
    /\b(ung vien|tim viec|cv |ho so xin viec|sinh vien|thuc tap)\b/.test(combined)
  ) {
    return 'Ứng viên / Cá nhân khu vực';
  }

  if (
    /\b(giam doc|pho giam doc|tong giam doc|chu doanh nghiep|chu xuong|director|ceo|gm|general manager|plant manager|quan ly|truong phong|chu dau tu|quan doc)\b/.test(
      combined
    )
  ) {
    return 'Quản lý / Chủ doanh nghiệp';
  }

  if (
    /\b(nhan su|tuyen dung|hr|hcns|tuyendung|nhansu|recruitment|nop ho so|ung tuyen|phong van)\b/.test(
      combined
    )
  ) {
    return 'Nhân sự / Tuyển dụng';
  }

  if (
    /\b(thu mua|purchasing|procurement|mua hang|vat tu|xuat nhap khau|xnk|logistics|kho van)\b/.test(
      combined
    )
  ) {
    return 'Thu mua / Xuất nhập khẩu';
  }

  if (
    /\b(ky thuat|ky su|san xuat|co khi|dien|tu dong hoa|bao tri|kcs|qc|qa|engineer|production|nha may|xuong)\b/.test(
      combined
    )
  ) {
    return 'Kỹ thuật / Sản xuất';
  }

  if (
    /\b(ke toan|hanh chinh|tai chinh|accountant|ketoan|accounting|hoa don|thue|admin|van phong)\b/.test(
      combined
    )
  ) {
    return 'Kế toán / Hành chính';
  }

  return 'Kinh doanh / Dịch vụ';
}

export const detectRoleOrDepartment = detectCategoryTag;

export function mapLegacyDepartment(oldRole?: string | null): CategoryTag {
  if (!oldRole) return 'Kinh doanh / Dịch vụ';
  if ((STANDARD_CATEGORIES as string[]).includes(oldRole)) {
    return oldRole as CategoryTag;
  }
  if (oldRole === 'Quản lý / Giám đốc' || oldRole === 'Giám đốc / Quản lý') {
    return 'Quản lý / Chủ doanh nghiệp';
  }
  if (oldRole === 'Nhân sự - Hành chính') {
    return 'Nhân sự / Tuyển dụng';
  }
  if (oldRole === 'Thu mua') {
    return 'Thu mua / Xuất nhập khẩu';
  }
  if (oldRole === 'Kế toán') {
    return 'Kế toán / Hành chính';
  }
  if (
    oldRole === 'Kinh doanh / Liên hệ chung' ||
    oldRole === 'Kinh doanh' ||
    oldRole === 'Liên hệ doanh nghiệp'
  ) {
    return 'Kinh doanh / Dịch vụ';
  }
  return detectCategoryTag(oldRole, '');
}
