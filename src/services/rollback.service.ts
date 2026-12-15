import { prisma } from '@/lib/prisma';
import { UI_CONFIG } from '@/config/ui-config';

export interface RollbackResult {
  runId: string;
  dryRun: boolean;
  stage: string;
  previousStatus: string;
  companiesAffected: number;
  leadsAffected: number;
  protectedEnrichedLeads: number;
  warning: string | null;
  statusAfter: string;
}

export async function rollbackPipelineRun(
  runId: string,
  dryRun: boolean
): Promise<RollbackResult> {
  const run = await prisma.pipelineRun.findUnique({ where: { id: runId } });
  if (!run) {
    throw new Error(UI_CONFIG.errors.runNotFound);
  }

  const [companiesAffected, leadsToDeleteCount, protectedEnrichedLeads] = await Promise.all([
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
  ]);

  const warning =
    protectedEnrichedLeads > 0
      ? `Có ${protectedEnrichedLeads} hồ sơ đã ENRICHED thuộc đợt chạy này và sẽ được giữ nguyên tuyệt đối để bảo toàn dữ liệu đã tốn credit.`
      : null;

  if (dryRun) {
    return {
      runId: run.id,
      dryRun: true,
      stage: run.stage,
      previousStatus: run.status,
      companiesAffected,
      leadsAffected: leadsToDeleteCount,
      protectedEnrichedLeads,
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

    // FK companyId on Lead has onDelete: SetNull, so deleting companies preserves ENRICHED leads safely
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
          rollbackProtectedEnrichedLeads: protectedEnrichedLeads,
        }),
      },
    });

    return {
      deletedCompanies: deletedCompanies.count,
      deletedLeads: deletedLeads.count,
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
    protectedEnrichedLeads,
    warning,
    statusAfter: result.statusAfter,
  };
}
