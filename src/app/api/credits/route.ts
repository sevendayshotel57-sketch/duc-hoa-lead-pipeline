import { NextResponse } from 'next/server';
import { getSignalHireCredits } from '@/services/signalhire.service';
import { isLinkedinChannelEnabled } from '@/services/settings.service';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const linkedinEnabled = await isLinkedinChannelEnabled();
    if (!linkedinEnabled) {
      return NextResponse.json({
        locked: true,
        credits: 0,
        minThreshold: 1,
        sufficient: false,
        lowCreditWarning: false,
      });
    }
    const info = await getSignalHireCredits();
    return NextResponse.json({ locked: false, ...info });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Không thể kiểm tra credit SignalHire' },
      { status: 500 }
    );
  }
}
