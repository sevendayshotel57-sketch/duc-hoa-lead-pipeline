import { NextResponse } from 'next/server';
import { stopSesSafeJob } from '@/services/ses-safe-pipeline.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST() {
  return NextResponse.json(stopSesSafeJob());
}
