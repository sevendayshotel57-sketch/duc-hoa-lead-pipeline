import { NextRequest, NextResponse } from 'next/server';
import {
  clearExclusions,
  extractNormalizedEmailsFromFile,
  extractNormalizedEmailsFromText,
  getExclusionStats,
  importExclusions,
} from '@/services/ses-exclusion.service';
import { UI_CONFIG } from '@/config/ui-config';
import type { ExclusionSourceType } from '@/types/tv247';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function parseSourceType(raw: unknown): ExclusionSourceType {
  return raw === 'HARD_BOUNCE_SUPPRESSION' ? 'HARD_BOUNCE_SUPPRESSION' : 'SENT_HISTORY';
}

export async function GET() {
  try {
    const stats = await getExclusionStats();
    return NextResponse.json(stats, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const contentType = (request.headers.get('content-type') || '').toLowerCase();
    let emails: string[] = [];
    let sourceType: ExclusionSourceType = 'SENT_HISTORY';
    let sourceLabel = '';

    if (contentType.includes('multipart/form-data')) {
      const formData = await request.formData();
      sourceType = parseSourceType(formData.get('sourceType'));
      sourceLabel = String(formData.get('sourceLabel') || '').trim();
      const rawText = String(formData.get('rawText') || '');
      if (rawText.trim()) {
        emails.push(...extractNormalizedEmailsFromText(rawText));
      }
      const files = formData.getAll('files');
      const fileNames: string[] = [];
      for (const item of files) {
        if (item instanceof File && item.size > 0) {
          const buf = Buffer.from(await item.arrayBuffer());
          emails.push(...extractNormalizedEmailsFromFile(buf, item.name));
          fileNames.push(item.name);
        }
      }
      if (!sourceLabel && fileNames.length > 0) {
        sourceLabel = fileNames.join(', ');
      }
    } else {
      const body = (await request.json().catch(() => ({}))) as {
        rawText?: string;
        emails?: string[];
        sourceType?: string;
        sourceLabel?: string;
      };
      sourceType = parseSourceType(body.sourceType);
      sourceLabel = body.sourceLabel?.trim() || '';
      if (Array.isArray(body.emails)) {
        emails.push(...body.emails.map((v) => String(v || '')));
      }
      if (typeof body.rawText === 'string' && body.rawText.trim()) {
        emails.push(...extractNormalizedEmailsFromText(body.rawText));
      }
    }

    if (emails.length === 0) {
      return NextResponse.json(
        { error: 'Không tìm thấy địa chỉ email hợp lệ nào trong dữ liệu tải lên hoặc dán vào.' },
        { status: 400 }
      );
    }

    const result = await importExclusions({ emails, sourceType, sourceLabel });
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const raw = request.nextUrl.searchParams.get('sourceType') || 'ALL';
    const target: ExclusionSourceType | 'ALL' =
      raw === 'SENT_HISTORY' || raw === 'HARD_BOUNCE_SUPPRESSION' ? raw : 'ALL';
    const result = await clearExclusions(target);
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
