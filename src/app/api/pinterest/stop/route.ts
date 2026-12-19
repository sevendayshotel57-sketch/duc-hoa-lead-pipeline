import { NextResponse } from 'next/server';
import { stopPinterestJob } from '@/services/pinterest-scraper.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST() {
  try {
    const status = await stopPinterestJob();
    return NextResponse.json(status);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Không thể dừng tiến trình tải ảnh.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
