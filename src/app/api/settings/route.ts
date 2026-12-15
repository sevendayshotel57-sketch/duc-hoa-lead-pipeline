import { NextRequest, NextResponse } from 'next/server';
import {
  getSystemSettings,
  SETTING_KEYS,
  setSystemSetting,
} from '@/services/settings.service';
import { UI_CONFIG } from '@/config/ui-config';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const settings = await getSystemSettings();
    return NextResponse.json(settings);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      linkedinEnabled?: boolean;
      confirmedDisableExtension?: boolean;
      verifySmtpEnabled?: boolean;
    };

    if (typeof body.linkedinEnabled === 'boolean') {
      if (body.linkedinEnabled && !body.confirmedDisableExtension) {
        return NextResponse.json(
          { error: UI_CONFIG.errors.mustConfirmLinkedinUnlock },
          { status: 400 }
        );
      }
      await setSystemSetting(
        SETTING_KEYS.LINKEDIN_ENABLED,
        body.linkedinEnabled ? 'true' : 'false'
      );
    }

    if (typeof body.verifySmtpEnabled === 'boolean') {
      await setSystemSetting(
        SETTING_KEYS.VERIFY_SMTP_ENABLED,
        body.verifySmtpEnabled ? 'true' : 'false'
      );
    }

    const updated = await getSystemSettings();
    return NextResponse.json(updated);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
