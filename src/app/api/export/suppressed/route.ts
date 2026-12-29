import { NextRequest, NextResponse } from 'next/server';
import {
  addSuppressedEmails,
  clearSuppressedEmails,
  extractEmailsFromSuppressionInput,
  getSuppressedStats,
} from '@/lib/suppression-store';
import { UI_CONFIG } from '@/config/ui-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return NextResponse.json(getSuppressedStats());
}

export async function POST(request: NextRequest) {
  try {
    const contentType = request.headers.get('content-type') || '';

    if (contentType.includes('multipart/form-data')) {
      const formData = await request.formData();
      const rawText = String(formData.get('rawText') || '');
      const sourceNote = String(formData.get('sourceNote') || 'Maileroo / SES Suppressed File');
      const fileEntries = formData.getAll('files');
      const fileBuffers: Array<{ fileName: string; buffer: Buffer }> = [];

      for (const entry of fileEntries) {
        if (entry && typeof entry === 'object' && 'arrayBuffer' in entry && 'name' in entry) {
          const ab = await (entry as File).arrayBuffer();
          fileBuffers.push({
            fileName: (entry as File).name || 'suppressed.csv',
            buffer: Buffer.from(ab),
          });
        }
      }

      const extracted = extractEmailsFromSuppressionInput({ rawText, fileBuffers });
      const res = addSuppressedEmails(extracted, sourceNote);
      return NextResponse.json({
        ok: true,
        extractedCount: extracted.length,
        ...res,
        stats: getSuppressedStats(),
      });
    }

    const body = (await request.json().catch(() => ({}))) as {
      action?: 'ADD' | 'CLEAR';
      rawText?: string;
      emails?: string[];
      sourceNote?: string;
    };

    if (body.action === 'CLEAR') {
      clearSuppressedEmails();
      return NextResponse.json({ ok: true, stats: getSuppressedStats() });
    }

    const extracted = [
      ...(Array.isArray(body.emails) ? body.emails : []),
      ...extractEmailsFromSuppressionInput({ rawText: body.rawText || '' }),
    ];
    const res = addSuppressedEmails(extracted, body.sourceNote || 'Maileroo / SES Suppressed List');
    return NextResponse.json({
      ok: true,
      extractedCount: extracted.length,
      ...res,
      stats: getSuppressedStats(),
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
