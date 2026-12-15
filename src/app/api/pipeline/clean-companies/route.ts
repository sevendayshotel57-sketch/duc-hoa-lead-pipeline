import { NextResponse } from 'next/server';
import { cleanDatabaseRecords } from '@/services/cleanup.service';

export const dynamic = 'force-dynamic';

export async function POST() {
  try {
    const result = await cleanDatabaseRecords();
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Lỗi làm sạch dữ liệu DB' },
      { status: 500 }
    );
  }
}
