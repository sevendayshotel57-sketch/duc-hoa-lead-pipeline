import { NextResponse } from 'next/server';
import { getSesSafeJobStatus } from '@/services/ses-safe-pipeline.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return NextResponse.json(getSesSafeJobStatus(), {
    headers: { 'Cache-Control': 'no-store' },
  });
}
