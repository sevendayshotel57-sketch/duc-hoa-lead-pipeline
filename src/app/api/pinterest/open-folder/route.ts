import { NextResponse } from 'next/server';
import {
  openChromeForPinterestLogin,
  openPinterestOutputFolder,
} from '@/services/pinterest-scraper.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as {
      action?: 'OPEN_FOLDER' | 'OPEN_LOGIN_CHROME';
      outputRootDir?: string;
    };

    if (body.action === 'OPEN_LOGIN_CHROME') {
      const result = await openChromeForPinterestLogin();
      return NextResponse.json(result, { status: result.ok ? 200 : 500 });
    }

    const result = openPinterestOutputFolder(body.outputRootDir);
    return NextResponse.json(result);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Không thể thực hiện thao tác mở thư mục hoặc Chrome.';
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
