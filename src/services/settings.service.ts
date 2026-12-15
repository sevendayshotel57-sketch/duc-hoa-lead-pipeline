import { prisma } from '@/lib/prisma';

export const SETTING_KEYS = {
  LINKEDIN_ENABLED: 'linkedin_enabled',
  VERIFY_SMTP_ENABLED: 'verify_smtp_enabled',
} as const;

export class LinkedinChannelLockedError extends Error {
  statusCode = 403;

  constructor(
    message = 'Kênh LinkedIn đang ở trạng thái TẮT (bảo vệ tài khoản). Hệ thống đã chặn mọi truy vấn linkedin.com và SignalHire API.'
  ) {
    super(message);
    this.name = 'LinkedinChannelLockedError';
  }
}

export async function isLinkedinChannelEnabled(): Promise<boolean> {
  const row = await prisma.systemSetting.findUnique({
    where: { key: SETTING_KEYS.LINKEDIN_ENABLED },
  });
  if (!row) {
    await prisma.systemSetting
      .upsert({
        where: { key: SETTING_KEYS.LINKEDIN_ENABLED },
        update: {},
        create: { key: SETTING_KEYS.LINKEDIN_ENABLED, value: 'false' },
      })
      .catch(() => {});
    return false;
  }
  return row.value === 'true';
}

export async function getSystemSettings(): Promise<{
  linkedinEnabled: boolean;
  verifySmtpEnabled: boolean;
}> {
  const [linkedinRow, smtpRow] = await Promise.all([
    prisma.systemSetting.findUnique({
      where: { key: SETTING_KEYS.LINKEDIN_ENABLED },
    }),
    prisma.systemSetting.findUnique({
      where: { key: SETTING_KEYS.VERIFY_SMTP_ENABLED },
    }),
  ]);

  if (!linkedinRow) {
    await prisma.systemSetting
      .upsert({
        where: { key: SETTING_KEYS.LINKEDIN_ENABLED },
        update: {},
        create: { key: SETTING_KEYS.LINKEDIN_ENABLED, value: 'false' },
      })
      .catch(() => {});
  }

  return {
    linkedinEnabled: linkedinRow?.value === 'true',
    verifySmtpEnabled: smtpRow ? smtpRow.value !== 'false' : true,
  };
}

export async function setSystemSetting(key: string, value: string): Promise<void> {
  await prisma.systemSetting.upsert({
    where: { key },
    update: { value },
    create: { key, value },
  });
}

export async function assertLinkedinChannelEnabled(): Promise<void> {
  const enabled = await isLinkedinChannelEnabled();
  if (!enabled) {
    throw new LinkedinChannelLockedError();
  }
}
