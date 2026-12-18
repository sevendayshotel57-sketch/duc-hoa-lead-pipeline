import { NextRequest, NextResponse } from 'next/server';
import {
  executeMismatchCleanup,
  scanDatabaseMismatches,
} from '@/services/data-audit.service';
import { UI_CONFIG } from '@/config/ui-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const report = await scanDatabaseMismatches();
    return NextResponse.json(report);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      action?:
        | 'PURGE_HARD_MISMATCHES'
        | 'PURGE_CONFIRMED_JUNK'
        | 'PURGE_SELECTED_IDS'
        | 'UNLINK_WRONG_COMPANY_NAME'
        | 'APPLY_GOOGLE_RENAMES'
        | 'UPDATE_SINGLE_ROW'
        | 'RESTORE_LAST_QUARANTINE';
      ids?: string[];
      id?: string;
      companyName?: string;
      fileName?: string;
    };

    if (!body.action) {
      return NextResponse.json({ error: 'Thiếu action xử lý kiểm toán.' }, { status: 400 });
    }

    const result = await executeMismatchCleanup({
      action: body.action,
      ids: body.ids,
      id: body.id,
      companyName: body.companyName,
      fileName: body.fileName,
    });

    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
