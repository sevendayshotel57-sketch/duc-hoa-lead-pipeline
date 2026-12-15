import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { detectRoleOrDepartment, validateGoogleAccountPolicy } from '@/lib/gmail-policy';
import { upsertGmailContact } from '@/services/gmail-store.service';
import { verifyAndSaveGmailContact } from '@/services/verifier.service';
import {
  assertLinkedinChannelEnabled,
  LinkedinChannelLockedError,
} from '@/services/settings.service';
import { UI_CONFIG } from '@/config/ui-config';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ leadId: string }> }
) {
  try {
    await assertLinkedinChannelEnabled();
    const { leadId } = await context.params;
    const body = (await request.json().catch(() => ({}))) as {
      gmail?: string;
      phone?: string;
      workEmail?: string;
    };

    const rawGmail = (body.gmail || '').trim();
    const policy = validateGoogleAccountPolicy(rawGmail);
    if (!policy.isGmailDomain) {
      return NextResponse.json(
        { error: UI_CONFIG.errors.invalidGmailInput },
        { status: 400 }
      );
    }

    const lead = await prisma.lead.findUnique({ where: { id: leadId } });
    if (!lead) {
      return NextResponse.json({ error: 'Không tìm thấy hồ sơ Lead.' }, { status: 404 });
    }

    const upserted = await upsertGmailContact({
      email: policy.displayEmail,
      zoneCode: lead.zoneCode,
      companyId: lead.companyId,
      companyName: lead.companyNameRef,
      contactPerson: lead.fullName,
      roleOrDepartment:
        lead.jobTitle || detectRoleOrDepartment(lead.headline || '', policy.displayEmail),
      phone: body.phone?.trim() || lead.personalPhone,
      workEmailBackup: body.workEmail?.trim() || lead.workEmail,
      sourceType: 'MANUAL_EXTENSION',
      sourceUrl: lead.linkedinUrl,
      evidenceSnippet: lead.headline || lead.jobTitle || 'Nhập thủ công từ Extension',
      runId: lead.runId,
    });

    if (!upserted) {
      return NextResponse.json(
        { error: UI_CONFIG.errors.invalidGmailInput },
        { status: 400 }
      );
    }

    const verifyResult = await verifyAndSaveGmailContact(upserted.id);
    const updatedLead = await prisma.lead.update({
      where: { id: lead.id },
      data: {
        personalGmail: policy.displayEmail,
        personalPhone: body.phone?.trim() || lead.personalPhone,
        workEmail: body.workEmail?.trim() || lead.workEmail,
        enrichStatus: 'ENRICHED',
        emailVerifyStatus: verifyResult?.verifyStatus || policy.verifyStatus,
        readyForOutreach: Boolean(verifyResult?.isLive),
      },
    });

    const savedContact = await prisma.gmailContact.findUnique({
      where: { id: upserted.id },
    });

    return NextResponse.json({
      lead: updatedLead,
      gmailContact: savedContact,
      verifyResult,
    });
  } catch (err) {
    if (err instanceof LinkedinChannelLockedError) {
      return NextResponse.json({ error: err.message, locked: true }, { status: 403 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : UI_CONFIG.errors.genericError },
      { status: 500 }
    );
  }
}
