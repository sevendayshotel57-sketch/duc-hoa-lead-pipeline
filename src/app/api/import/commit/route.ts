import { NextRequest, NextResponse } from 'next/server';
import {
  commitMultiMachineImport,
  type UploadedSpreadsheetFile,
} from '@/services/import-merge.service';
import { UI_CONFIG } from '@/config/ui-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const formData = await request.formData();
    const rawFiles = formData.getAll('files');
    const sourceMachineName = String(formData.get('sourceMachineName') || '').trim();
    const markWebsitesCrawled = formData.get('markWebsitesCrawled') !== 'false';

    const files: UploadedSpreadsheetFile[] = [];
    for (const item of rawFiles) {
      if (item && typeof item === 'object' && 'arrayBuffer' in item && 'name' in item) {
        const f = item as File;
        const buf = Buffer.from(await f.arrayBuffer());
        if (buf.length > 0) {
          files.push({ fileName: f.name || 'upload.xlsx', buffer: buf });
        }
      }
    }

    if (files.length === 0) {
      return NextResponse.json(
        { error: UI_CONFIG.errors.noImportFilesSelected },
        { status: 400 }
      );
    }

    const result = await commitMultiMachineImport(files, {
      sourceMachineName,
      markWebsitesCrawled,
    });
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
