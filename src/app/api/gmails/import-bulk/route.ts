import { NextRequest, NextResponse } from 'next/server';
import { deepExtractGmailsFromHtml } from '@/lib/website-scanner';
import { upsertGmailContact } from '@/services/gmail-store.service';
import {
  createVerifySessionContext,
  verifyAndSaveGmailContact,
} from '@/services/verifier.service';
import { UI_CONFIG } from '@/config/ui-config';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      rawText?: string;
      zoneCode?: string;
      companyName?: string;
      verifyImmediately?: boolean;
    };

    const rawText = (body.rawText || '').trim();
    if (!rawText) {
      return NextResponse.json(
        { error: UI_CONFIG.errors.emptyBulkText },
        { status: 400 }
      );
    }

    const zoneCode = (body.zoneCode || 'KCN_TAN_DUC').trim();
    const companyName = body.companyName?.trim() || null;
    const verifyImmediately = body.verifyImmediately !== false;

    const extracted = deepExtractGmailsFromHtml(rawText, 'https://manual-import.local/paste', {
      isCompanyOwnSite: true,
    });

    let createdCount = 0;
    let duplicateCount = 0;
    let liveCount = 0;
    let invalidCount = 0;
    let syntaxMxCount = 0;

    const contactIdsToVerify: string[] = [];
    for (const item of extracted.gmails) {
      const saved = await upsertGmailContact({
        email: item.email,
        zoneCode,
        companyName: companyName || item.inferredCompanyName || 'Nhập thủ công hàng loạt',
        department: item.department,
        phone: item.phoneSnippet ?? extracted.phones[0] ?? null,
        workEmailBackup: extracted.workEmails[0] ?? null,
        addressSnippet: item.addressSnippet,
        sourceType: 'MANUAL_EXTENSION',
        sourceEngine: 'MANUAL_IMPORT',
        sourceUrl: null,
        evidenceSnippet: item.evidenceSnippet.slice(0, 220),
      });
      if (!saved) continue;
      if (saved.created) createdCount += 1;
      else duplicateCount += 1;
      contactIdsToVerify.push(saved.id);
    }

    if (verifyImmediately && contactIdsToVerify.length > 0) {
      const ctx = createVerifySessionContext();
      for (const id of contactIdsToVerify.slice(0, 40)) {
        const v = await verifyAndSaveGmailContact(id, ctx);
        if (!v) continue;
        if (v.verifyStatus === 'VALID') liveCount += 1;
        else if (v.verifyStatus === 'INVALID') invalidCount += 1;
        else if (v.verifyStatus === 'SYNTAX_MX_OK') syntaxMxCount += 1;
      }
    }

    return NextResponse.json({
      extractedTotal: extracted.gmails.length,
      createdCount,
      duplicateCount,
      liveCount,
      syntaxMxCount,
      invalidCount,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
