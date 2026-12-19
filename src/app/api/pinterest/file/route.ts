import fs from 'node:fs';
import { NextResponse } from 'next/server';
import { resolveImageFileForServing } from '@/services/pinterest-scraper.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const relativePath = searchParams.get('path') || '';
    const outputRootDir = searchParams.get('root') || undefined;
    const isDownload = searchParams.get('download') === '1';

    if (!relativePath) {
      return NextResponse.json({ error: 'Thiếu đường dẫn ảnh.' }, { status: 400 });
    }

    const resolved = resolveImageFileForServing({
      outputRootDir,
      relativePath,
    });

    if (!resolved) {
      return NextResponse.json(
        { error: 'Không tìm thấy ảnh hoặc đường dẫn không hợp lệ.' },
        { status: 404 }
      );
    }

    const buffer = fs.readFileSync(resolved.fullPath);
    const headers = new Headers();
    headers.set('Content-Type', resolved.contentType);
    headers.set('Content-Length', String(buffer.length));
    headers.set('Cache-Control', 'private, max-age=3600');

    if (isDownload) {
      const safeName = resolved.fileName.replace(/["\\\r\n]/g, '_');
      headers.set('Content-Disposition', `attachment; filename="${safeName}"`);
    }

    return new NextResponse(buffer, { status: 200, headers });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Lỗi đọc file ảnh.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
