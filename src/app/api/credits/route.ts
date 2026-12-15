import { NextResponse } from 'next/server';
import { getSignalHireCredits } from '@/services/signalhire.service';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const info = await getSignalHireCredits();
    return NextResponse.json(info);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Không thể kiểm tra credit SignalHire' },
      { status: 500 }
    );
  }
}
