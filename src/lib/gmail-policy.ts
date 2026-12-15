import { normalizeAsciiLower } from '@/lib/normalizer';

export type DepartmentLabel =
  | 'Quản lý / Giám đốc'
  | 'Tổng vụ / Tiếng Trung (FDI)'
  | 'Nhân sự - Hành chính'
  | 'Thu mua / Xuất nhập khẩu'
  | 'Kế toán'
  | 'Kinh doanh / Liên hệ chung';

export const STANDARD_DEPARTMENTS: DepartmentLabel[] = [
  'Quản lý / Giám đốc',
  'Tổng vụ / Tiếng Trung (FDI)',
  'Nhân sự - Hành chính',
  'Thu mua / Xuất nhập khẩu',
  'Kế toán',
  'Kinh doanh / Liên hệ chung',
];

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

export function detectRoleOrDepartment(contextText: string, email: string): DepartmentLabel {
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
    /\b(giam doc|pho giam doc|tong giam doc|director|ceo|gm|general manager|plant manager|quan ly|truong phong|chu dau tu|quan doc)\b/.test(
      combined
    )
  ) {
    return 'Quản lý / Giám đốc';
  }

  if (
    /\b(nhan su|tuyen dung|hanh chinh|hr|hcns|tuyendung|nhansu|admin|recruitment|nop ho so|ung tuyen)\b/.test(
      combined
    )
  ) {
    return 'Nhân sự - Hành chính';
  }

  if (
    /\b(thu mua|purchasing|procurement|mua hang|vat tu|xuat nhap khau|xnk|logistics)\b/.test(
      combined
    )
  ) {
    return 'Thu mua / Xuất nhập khẩu';
  }

  if (/\b(ke toan|tai chinh|accountant|ketoan|accounting|hoa don|thue)\b/.test(combined)) {
    return 'Kế toán';
  }

  return 'Kinh doanh / Liên hệ chung';
}

export function mapLegacyDepartment(oldRole?: string | null): DepartmentLabel {
  if (!oldRole) return 'Kinh doanh / Liên hệ chung';
  if ((STANDARD_DEPARTMENTS as string[]).includes(oldRole)) {
    return oldRole as DepartmentLabel;
  }
  if (oldRole === 'Giám đốc / Quản lý') return 'Quản lý / Giám đốc';
  if (oldRole === 'Thu mua') return 'Thu mua / Xuất nhập khẩu';
  if (oldRole === 'Kinh doanh' || oldRole === 'Liên hệ doanh nghiệp') {
    return 'Kinh doanh / Liên hệ chung';
  }
  return detectRoleOrDepartment(oldRole, '');
}
