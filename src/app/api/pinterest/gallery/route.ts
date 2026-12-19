import { NextResponse } from 'next/server';
import {
  deletePinterestImage,
  listPinterestGallery,
} from '@/services/pinterest-scraper.service';
import type { PinterestAspectFilter } from '@/types/pinterest';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const outputRootDir = searchParams.get('outputRootDir') || undefined;
    const groupId = searchParams.get('groupId') || 'ALL';
    const search = searchParams.get('search') || '';
    const aspectParam = (searchParams.get('aspectFilter') || 'ALL').toUpperCase();
    const aspectFilter: PinterestAspectFilter =
      aspectParam === 'PORTRAIT' ||
      aspectParam === 'LANDSCAPE' ||
      aspectParam === 'SQUARE'
        ? aspectParam
        : 'ALL';

    const result = listPinterestGallery({
      outputRootDir,
      groupId,
      search,
      aspectFilter,
    });
    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Không thể đọc thư viện ảnh.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    const body = (await req.json()) as {
      outputRootDir?: string;
      id?: string;
      relativePath?: string;
    };

    if (!body.id && !body.relativePath) {
      return NextResponse.json(
        { error: 'Thiếu mã ảnh hoặc đường dẫn ảnh cần xóa.' },
        { status: 400 }
      );
    }

    const result = deletePinterestImage({
      outputRootDir: body.outputRootDir,
      id: body.id,
      relativePath: body.relativePath,
    });
    return NextResponse.json({ ok: result.deleted, ...result });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Không thể xóa ảnh.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
