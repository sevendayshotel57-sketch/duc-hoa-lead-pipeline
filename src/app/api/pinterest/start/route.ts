import { NextResponse } from 'next/server';
import { startPinterestJob } from '@/services/pinterest-scraper.service';
import type { PinterestStartRequest } from '@/types/pinterest';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as Partial<PinterestStartRequest>;
    const payload: PinterestStartRequest = {
      outputRootDir: typeof body.outputRootDir === 'string' ? body.outputRootDir : undefined,
      selectedKeywords: Array.isArray(body.selectedKeywords) ? body.selectedKeywords : [],
      customKeywords: Array.isArray(body.customKeywords) ? body.customKeywords : [],
      maxImagesPerKeyword: Number(body.maxImagesPerKeyword) || 25,
      minWidth: Number(body.minWidth) || 800,
      minHeight: body.minHeight ? Number(body.minHeight) : 400,
      aspectFilter:
        body.aspectFilter === 'PORTRAIT' ||
        body.aspectFilter === 'LANDSCAPE' ||
        body.aspectFilter === 'SQUARE'
          ? body.aspectFilter
          : 'ALL',
      folderMode:
        body.folderMode === 'KEYWORD_SUBFOLDERS' ? 'KEYWORD_SUBFOLDERS' : 'GROUP_FOLDERS',
      concurrency: body.concurrency ? Number(body.concurrency) : 4,
      useHeadless: body.useHeadless !== false,
    };

    const status = await startPinterestJob(payload);
    return NextResponse.json(status);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Không thể khởi động tiến trình tải ảnh.';
    const code = message.includes('đang chạy') ? 409 : 400;
    return NextResponse.json({ error: message }, { status: code });
  }
}
