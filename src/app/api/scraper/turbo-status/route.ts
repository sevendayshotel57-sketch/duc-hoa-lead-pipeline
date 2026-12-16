import { NextResponse } from 'next/server';
import { getTurboEngineStatus } from '@/services/turbo-engine.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return NextResponse.json(getTurboEngineStatus());
}
