import { prisma } from '@/lib/prisma';
import { formatTimeLog } from '@/lib/rate-limiter';
import {
  extractCoreBrand,
  extractDomain,
  isValidCorporateDomain,
  isValidDucHoaEnterprise,
  normalizeCompanyName,
} from '@/lib/normalizer';
import { isBoilerplateOrThirdPartyGmail } from '@/lib/website-scanner';
import { syncBackfillGmailsFromDb } from '@/services/gmail-store.service';

export const MOCK_EMAIL_REGEX = /\.[0-9a-f]{4}@gmail\.com$/i;
export const MOCK_FAKE_DOMAINS = ['kcnhuuthanhidi.com.vn', 'kcnnamthuandai.com.vn'];

export interface CleanupResult {
  runId: string;
  totalScanned: number;
  removedCompanies: number;
  removedMockLeads: number;
  removedMockGmails: number;
  updatedCompanies: number;
  protectedCount: number;
  syncedBackfillCount: number;
  remainingCompanies: number;
  logs: string[];
}

function containsFakeDomain(value?: string | null): boolean {
  if (!value) return false;
  const lower = value.toLowerCase();
  return MOCK_FAKE_DOMAINS.some((d) => lower.includes(d));
}

export function buildGoogleMapsSearchUrl(rawName: string, address?: string | null): string {
  const q = [rawName, address || 'Đức Hòa, Long An'].filter(Boolean).join(' ');
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
}

export async function cleanDatabaseRecords(): Promise<CleanupResult> {
  const companies = await prisma.company.findMany({
    include: {
      leads: {
        select: {
          id: true,
          enrichStatus: true,
          personalGmail: true,
          workEmail: true,
          signalhireUid: true,
        },
      },
    },
    orderBy: { createdAt: 'asc' },
  });

  const run = await prisma.pipelineRun.create({
    data: {
      stage: 'CLEAN_DB',
      zoneCodesJson: JSON.stringify(Array.from(new Set(companies.map((c) => c.zoneCode)))),
      status: 'RUNNING',
    },
  });

  const logs: string[] = [];
  let removedCompanies = 0;
  let removedMockLeads = 0;
  let removedMockGmails = 0;
  let updatedCompanies = 0;
  let protectedCount = 0;

  try {
    // 1. Purge any legacy mock leads, mock gmail contacts, and mock webhook/job records
    const allLeads = await prisma.lead.findMany({
      select: { id: true, personalGmail: true, workEmail: true, signalhireUid: true },
    });
    const mockLeadIds = allLeads
      .filter(
        (l) =>
          (l.personalGmail && MOCK_EMAIL_REGEX.test(l.personalGmail)) ||
          containsFakeDomain(l.workEmail) ||
          Boolean(l.signalhireUid?.startsWith('mock_uid_') || l.signalhireUid?.startsWith('sh_uid_'))
      )
      .map((l) => l.id);

    if (mockLeadIds.length > 0) {
      const delLeads = await prisma.lead.deleteMany({
        where: { id: { in: mockLeadIds } },
      });
      removedMockLeads = delLeads.count;
      logs.push(formatTimeLog(`Đã xóa ${removedMockLeads} hồ sơ Lead giả lập cũ.`));
    }

    const allGmails = await prisma.gmailContact.findMany({
      select: {
        id: true,
        email: true,
        canonicalGmail: true,
        workEmailBackup: true,
        sourceUrl: true,
        sourceDomain: true,
      },
    });
    const mockGmailIds = allGmails
      .filter((g) => {
        const domain = g.sourceDomain || extractDomain(g.sourceUrl);
        const ownSite = Boolean(domain && isValidCorporateDomain(domain));
        return (
          MOCK_EMAIL_REGEX.test(g.email) ||
          containsFakeDomain(g.workEmailBackup) ||
          containsFakeDomain(g.sourceUrl) ||
          isBoilerplateOrThirdPartyGmail(g.email, domain, ownSite)
        );
      })
      .map((g) => g.id);

    if (mockGmailIds.length > 0) {
      const delGmails = await prisma.gmailContact.deleteMany({
        where: { id: { in: mockGmailIds } },
      });
      removedMockGmails = delGmails.count;
      logs.push(formatTimeLog(`Đã xóa ${removedMockGmails} bản ghi Gmail giả lập cũ.`));
    }

    await prisma.enrichmentJob.deleteMany({
      where: { requestId: { startsWith: 'mock_req_' } },
    });
    await prisma.webhookEvent.deleteMany({
      where: { requestId: { startsWith: 'mock_req_' } },
    });

    // 2. Clean invalid/outside-area companies and backfill coreBrand + googleMapsUrl
    for (const company of companies) {
      const isMockCompany =
        company.placeId.startsWith('mock_cid_') ||
        containsFakeDomain(company.website) ||
        containsFakeDomain(company.websiteDomain);

      const validation = isValidDucHoaEnterprise(company.rawName, company.address);
      const hasRealEnrichedLeads = company.leads.some(
        (l) =>
          l.enrichStatus === 'ENRICHED' &&
          !(l.personalGmail && MOCK_EMAIL_REGEX.test(l.personalGmail)) &&
          !containsFakeDomain(l.workEmail)
      );

      if (isMockCompany || !validation.valid) {
        if (hasRealEnrichedLeads && !isMockCompany) {
          protectedCount += 1;
          logs.push(
            formatTimeLog(
              `[Bảo toàn] ${company.rawName}: có Lead ENRICHED thật nên giữ lại (${validation.rejectReason}).`
            )
          );
          continue;
        }

        const reason = isMockCompany
          ? 'Dữ liệu giả lập cũ'
          : validation.rejectReason || validation.status;

        await prisma.$transaction(async (tx) => {
          await tx.rejectedRecord.create({
            data: {
              runId: run.id,
              stage: 'MAPS',
              rawTitle: company.rawName,
              rawAddressOrUrl: company.address || 'Không có địa chỉ',
              rejectReason: reason,
            },
          });
          await tx.lead.deleteMany({
            where: {
              companyId: company.id,
              enrichStatus: { not: 'ENRICHED' },
            },
          });
          await tx.gmailContact.deleteMany({
            where: {
              companyId: company.id,
              sourceType: { notIn: ['SIGNALHIRE_API', 'MANUAL_EXTENSION'] },
            },
          });
          await tx.company.delete({
            where: { id: company.id },
          });
        });

        removedCompanies += 1;
        logs.push(formatTimeLog(`[Đã loại] ${company.rawName} -> ${reason}`));
        continue;
      }

      const cleanNorm = normalizeCompanyName(company.rawName);
      const cleanBrand = extractCoreBrand(company.rawName);
      const domain = company.websiteDomain || extractDomain(company.website);
      const mapsUrl = company.googleMapsUrl || buildGoogleMapsSearchUrl(company.rawName, company.address);

      let nextWebsiteStatus = company.websiteStatus;
      if (!company.website) {
        nextWebsiteStatus = 'MISSING';
      } else if (domain && !isValidCorporateDomain(domain)) {
        nextWebsiteStatus = 'DIRECTORY_SKIPPED';
      }

      const needsUpdate =
        cleanNorm !== company.normalizedName ||
        cleanBrand !== company.coreBrand ||
        mapsUrl !== company.googleMapsUrl ||
        nextWebsiteStatus !== company.websiteStatus ||
        (company.publicGmail && MOCK_EMAIL_REGEX.test(company.publicGmail));

      if (needsUpdate) {
        await prisma.company.update({
          where: { id: company.id },
          data: {
            normalizedName: cleanNorm,
            coreBrand: cleanBrand,
            googleMapsUrl: mapsUrl,
            websiteDomain: domain,
            websiteStatus: nextWebsiteStatus,
            ...(company.publicGmail && MOCK_EMAIL_REGEX.test(company.publicGmail)
              ? { publicGmail: null }
              : {}),
          },
        });
        updatedCompanies += 1;
      }
    }

    const backfill = await syncBackfillGmailsFromDb();
    const syncedBackfillCount = backfill.syncedFromCompanies + backfill.syncedFromLeads;
    const remainingCompanies = companies.length - removedCompanies;

    const summary = {
      totalScanned: companies.length,
      removedCompanies,
      removedMockLeads,
      removedMockGmails,
      updatedCompanies,
      protectedCount,
      syncedBackfillCount,
      remainingCompanies,
    };

    await prisma.pipelineRun.update({
      where: { id: run.id },
      data: {
        status: 'COMPLETED',
        summaryJson: JSON.stringify(summary),
      },
    });

    logs.push(
      formatTimeLog(
        `Hoàn tất dọn DB: Quét ${companies.length} công ty, loại ${removedCompanies} bản ghi rác/ngoài Đức Hòa, cập nhật chuẩn hóa ${updatedCompanies} công ty, đồng bộ ${syncedBackfillCount} Gmail vào Kho trung tâm, còn ${remainingCompanies} doanh nghiệp hợp lệ.`
      )
    );

    return {
      runId: run.id,
      ...summary,
      logs,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Lỗi dọn dữ liệu DB';
    await prisma.pipelineRun.update({
      where: { id: run.id },
      data: {
        status: 'FAILED',
        summaryJson: JSON.stringify({ error: msg }),
      },
    });
    throw err;
  }
}
