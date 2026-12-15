import { prisma } from '@/lib/prisma';
import { UI_CONFIG } from '@/config/ui-config';

export interface RollbackResult {
  runId: string;
  dryRun: boolean;
  stage: string;
  previousStatus: string;
  companiesAffected: number;
  leadsAffected: number;
  gmailContactsAffected: number;
  protectedEnrichedLeads: number;
  protectedGmailContacts: number;
  warning: string | null;
  statusAfter: string;
}

const PROTECTED_GMAIL_SOURCES = ['SIGNALHIRE_API', 'MANUAL_EXTENSION'];

export async function rollbackPipelineRun(
  runId: string,
  dryRun: boolean
): Promise<RollbackResult> {
  const run = await prisma.pipelineRun.findUnique({ where: { id: runId } });
  if (!run) {
    throw new Error(UI_CONFIG.errors.runNotFound);
  }

  const [
    companiesAffected,
    leadsToDeleteCount,
    protectedEnrichedLeads,
    gmailContactsAffected,
    protectedGmailContacts,
  ] = await Promise.all([
    prisma.company.count({ where: { runId } }),
    prisma.lead.count({
      where: {
        runId,
        enrichStatus: { not: 'ENRICHED' },
      },
    }),
    prisma.lead.count({
      where: {
        runId,
        enrichStatus: 'ENRICHED',
      },
    }),
    prisma.gmailContact.count({
      where: {
        runId,
        sourceType: { notIn: PROTECTED_GMAIL_SOURCES },
      },
    }),
    prisma.gmailContact.count({
      where: {
        runId,
        sourceType: { in: PROTECTED_GMAIL_SOURCES },
      },
    }),
  ]);

  const totalProtected = protectedEnrichedLeads + protectedGmailContacts;
  const warning =
    totalProtected > 0
      ? `Có ${protectedEnrichedLeads} Lead VIP và ${protectedGmailContacts} Gmail VIP (SignalHire/Extension) thuộc đợt chạy này sẽ được giữ nguyên tuyệt đối.`
      : null;

  if (dryRun) {
    return {
      runId: run.id,
      dryRun: true,
      stage: run.stage,
      previousStatus: run.status,
      companiesAffected,
      leadsAffected: leadsToDeleteCount,
      gmailContactsAffected,
      protectedEnrichedLeads,
      protectedGmailContacts,
      warning,
      statusAfter: run.status,
    };
  }

  let existingSummary: Record<string, unknown> = {};
  try {
    existingSummary = JSON.parse(run.summaryJson || '{}') as Record<string, unknown>;
  } catch {
    existingSummary = {};
  }

  const result = await prisma.$transaction(async (tx) => {
    const deletedLeads = await tx.lead.deleteMany({
      where: {
        runId,
        enrichStatus: { not: 'ENRICHED' },
      },
    });

    const deletedGmails = await tx.gmailContact.deleteMany({
      where: {
        runId,
        sourceType: { notIn: PROTECTED_GMAIL_SOURCES },
      },
    });

    const deletedCompanies = await tx.company.deleteMany({
      where: { runId },
    });

    const updatedRun = await tx.pipelineRun.update({
      where: { id: runId },
      data: {
        status: 'ROLLED_BACK',
        summaryJson: JSON.stringify({
          ...existingSummary,
          rolledBackAt: new Date().toISOString(),
          rollbackDeletedCompanies: deletedCompanies.count,
          rollbackDeletedLeads: deletedLeads.count,
          rollbackDeletedGmails: deletedGmails.count,
          rollbackProtectedEnrichedLeads: protectedEnrichedLeads,
          rollbackProtectedGmails: protectedGmailContacts,
        }),
      },
    });

    return {
      deletedCompanies: deletedCompanies.count,
      deletedLeads: deletedLeads.count,
      deletedGmails: deletedGmails.count,
      statusAfter: updatedRun.status,
    };
  });

  return {
    runId: run.id,
    dryRun: false,
    stage: run.stage,
    previousStatus: run.status,
    companiesAffected: result.deletedCompanies,
    leadsAffected: result.deletedLeads,
    gmailContactsAffected: result.deletedGmails,
    protectedEnrichedLeads,
    protectedGmailContacts,
    warning,
    statusAfter: result.statusAfter,
  };
}
