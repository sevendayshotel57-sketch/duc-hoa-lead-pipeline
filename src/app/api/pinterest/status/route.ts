import { NextResponse } from 'next/server';
import { getPinterestStatus } from '@/services/pinterest-scraper.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const outputRootDir = searchParams.get('outputRootDir') || undefined;
    const status = getPinterestStatus(outputRootDir);
    return NextResponse.json(status);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Không thể lấy trạng thái tải ảnh.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
