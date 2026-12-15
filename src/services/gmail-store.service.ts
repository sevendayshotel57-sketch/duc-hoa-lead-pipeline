import { prisma } from '@/lib/prisma';
import {
  detectCategoryTag,
  isDummyGmail,
  mapLegacyDepartment,
  validateGoogleAccountPolicy,
} from '@/lib/gmail-policy';
import { extractDomain, isValidCorporateDomain } from '@/lib/normalizer';
import { isBoilerplateOrThirdPartyGmail } from '@/lib/website-scanner';

export type GmailSourceEngine =
  | 'GOOGLE_LINKEDIN_SAFE'
  | 'RECRUITMENT_PORTALS_DEEP'
  | 'PUBLIC_SOCIAL_CLASSIFIEDS'
  | 'OPEN_WEB_ALL_GMAILS'
  | 'MAPS_AND_COMPANY_WEBSITES'
  | 'MAPS_COMPANY_WEB'
  | 'YELLOW_PAGES_B2B'
  | 'JOB_PORTAL_HR'
  | 'FDI_CHINESE_GA'
  | 'DIRECT_GMAIL_OSINT'
  | 'ENTERPRISE_REGISTRY'
  | 'LINKEDIN_SIGNALHIRE'
  | 'MANUAL_IMPORT';

export type GmailSourceType =
  | 'MAPS_WEBSITE'
  | 'AUTO_DISCOVERED_WEB'
  | 'OSINT_KCN_JOB'
  | 'LINKEDIN_SNIPPET'
  | 'SIGNALHIRE_API'
  | 'MANUAL_EXTENSION'
  | GmailSourceEngine;

export interface UpsertGmailContactInput {
  email: string;
  zoneCode: string;
  companyId?: string | null;
  companyName?: string | null;
  contactPerson?: string | null;
  roleOrDepartment?: string | null;
  department?: string | null;
  categoryTag?: string | null;
  phone?: string | null;
  workEmailBackup?: string | null;
  addressSnippet?: string | null;
  sourceType?: GmailSourceType;
  sourceEngine?: GmailSourceEngine;
  sourceDomain?: string | null;
  sourceUrl?: string | null;
  evidenceSnippet?: string | null;
  runId?: string | null;
}

const ENGINE_PRIORITY: Record<string, number> = {
  LINKEDIN_SIGNALHIRE: 10,
  MANUAL_IMPORT: 9,
  MAPS_AND_COMPANY_WEBSITES: 8,
  MAPS_COMPANY_WEB: 7,
  GOOGLE_LINKEDIN_SAFE: 6,
  FDI_CHINESE_GA: 5,
  RECRUITMENT_PORTALS_DEEP: 5,
  YELLOW_PAGES_B2B: 4,
  PUBLIC_SOCIAL_CLASSIFIEDS: 4,
  ENTERPRISE_REGISTRY: 3,
  JOB_PORTAL_HR: 2,
  OPEN_WEB_ALL_GMAILS: 2,
  DIRECT_GMAIL_OSINT: 1,
};

function mapSourceTypeToEngine(
  sourceType?: string | null,
  sourceUrl?: string | null
): GmailSourceEngine {
  if (sourceType && sourceType in ENGINE_PRIORITY) {
    return sourceType as GmailSourceEngine;
  }
  const domain = extractDomain(sourceUrl) || '';
  if (domain.includes('linkedin.com')) {
    return 'GOOGLE_LINKEDIN_SAFE';
  }
  if (domain.includes('facebook.com') || domain.includes('fb.com')) {
    return 'PUBLIC_SOCIAL_CLASSIFIEDS';
  }
  if (domain.includes('yellowpages') || domain.includes('trangvang')) {
    return 'YELLOW_PAGES_B2B';
  }
  if (
    domain.includes('123job') ||
    domain.includes('vieclam') ||
    domain.includes('careerlink') ||
    domain.includes('careerviet') ||
    domain.includes('jobsgo') ||
    domain.includes('topcv') ||
    domain.includes('timviec365') ||
    domain.includes('joboko') ||
    domain.includes('mywork')
  ) {
    return 'RECRUITMENT_PORTALS_DEEP';
  }
  if (sourceType === 'SIGNALHIRE_API' || sourceType === 'LINKEDIN_SNIPPET') {
    return 'GOOGLE_LINKEDIN_SAFE';
  }
  if (sourceType === 'MANUAL_EXTENSION') return 'MANUAL_IMPORT';
  if (sourceType === 'OSINT_KCN_JOB') return 'DIRECT_GMAIL_OSINT';
  if (sourceType === 'AUTO_DISCOVERED_WEB') return 'ENTERPRISE_REGISTRY';
  return 'MAPS_COMPANY_WEB';
}

function choosePreferredEngine(existingEngine: string, incomingEngine: string): string {
  const existingRank = ENGINE_PRIORITY[existingEngine] ?? 0;
  const incomingRank = ENGINE_PRIORITY[incomingEngine] ?? 0;
  return incomingRank >= existingRank ? incomingEngine : existingEngine;
}

function choosePreferredCategory(
  existingCat: string | null,
  incomingCat: string | null
): string | null {
  if (!incomingCat) return existingCat;
  if (
    !existingCat ||
    existingCat === 'Kinh doanh / Dịch vụ' ||
    existingCat === 'Kinh doanh / Liên hệ chung' ||
    existingCat === 'Liên hệ doanh nghiệp'
  ) {
    return incomingCat;
  }
  return existingCat;
}

const portalFooterTracker = new Map<string, Set<string>>();

function trackPortalDomainOccurrence(
  canonicalGmail: string,
  sourceDomain: string | null,
  companyKey: string
): boolean {
  if (!sourceDomain || isValidCorporateDomain(sourceDomain)) return false;
  const trackerKey = `${sourceDomain}::${canonicalGmail}`;
  let set = portalFooterTracker.get(trackerKey);
  if (!set) {
    set = new Set<string>();
    portalFooterTracker.set(trackerKey, set);
  }
  set.add(companyKey);
  return set.size >= 4;
}

export async function upsertGmailContact(
  input: UpsertGmailContactInput
): Promise<{ id: string; canonicalGmail: string; created: boolean } | null> {
  if (!input.email || isDummyGmail(input.email)) return null;

  const sourceDomain = input.sourceDomain ?? extractDomain(input.sourceUrl);
  const isCompanySite = Boolean(sourceDomain && isValidCorporateDomain(sourceDomain));
  if (isBoilerplateOrThirdPartyGmail(input.email, sourceDomain, isCompanySite)) {
    return null;
  }

  const policy = validateGoogleAccountPolicy(input.email);
  if (!policy.isGmailDomain) return null;

  const canonicalGmail = policy.valid ? policy.canonicalGmail : policy.displayEmail;

  const companyKey = (input.companyName || input.sourceUrl || input.zoneCode)
    .toLowerCase()
    .trim();
  if (trackPortalDomainOccurrence(canonicalGmail, sourceDomain, companyKey)) {
    await prisma.gmailContact
      .deleteMany({
        where: { canonicalGmail, sourceDomain: sourceDomain || undefined },
      })
      .catch(() => {});
    return null;
  }

  const categoryTag = mapLegacyDepartment(
    input.categoryTag ||
      input.department ||
      input.roleOrDepartment ||
      detectCategoryTag(
        `${input.companyName || ''} ${input.evidenceSnippet || ''}`,
        policy.displayEmail
      )
  );
  const sourceEngine =
    input.sourceEngine ?? mapSourceTypeToEngine(input.sourceType, input.sourceUrl);
  const sourceType = input.sourceType ?? sourceEngine;

  const existing = await prisma.gmailContact.findUnique({
    where: { canonicalGmail },
  });

  if (existing) {
    const shouldKeepExistingVerified =
      existing.verifyStatus === 'VALID' ||
      existing.verifyStatus === 'INVALID' ||
      existing.verifyStatus === 'SYNTAX_MX_OK';

    const preferredCat = choosePreferredCategory(
      existing.categoryTag || existing.department || existing.roleOrDepartment,
      categoryTag
    );

    const updated = await prisma.gmailContact.update({
      where: { canonicalGmail },
      data: {
        email: existing.email || policy.displayEmail,
        companyId: existing.companyId ?? input.companyId ?? null,
        companyName: existing.companyName ?? input.companyName ?? null,
        contactPerson: existing.contactPerson ?? input.contactPerson ?? null,
        categoryTag: preferredCat,
        department: preferredCat,
        roleOrDepartment: preferredCat,
        phone: existing.phone ?? input.phone ?? null,
        workEmailBackup: existing.workEmailBackup ?? input.workEmailBackup ?? null,
        addressSnippet: existing.addressSnippet ?? input.addressSnippet ?? null,
        sourceEngine: choosePreferredEngine(existing.sourceEngine, sourceEngine),
        sourceType: existing.sourceType || sourceType,
        sourceDomain: existing.sourceDomain ?? sourceDomain ?? null,
        sourceUrl: existing.sourceUrl ?? input.sourceUrl ?? null,
        evidenceSnippet: existing.evidenceSnippet ?? input.evidenceSnippet ?? null,
        runId: existing.runId ?? input.runId ?? null,
        ...(shouldKeepExistingVerified
          ? {}
          : {
              verifyStatus: policy.verifyStatus,
              verifyMethod: policy.verifyMethod,
              verifyNote: policy.verifyNote,
              isLive: false,
            }),
      },
    });
    return { id: updated.id, canonicalGmail: updated.canonicalGmail, created: false };
  }

  const created = await prisma.gmailContact.create({
    data: {
      canonicalGmail,
      email: policy.displayEmail,
      zoneCode: input.zoneCode,
      companyId: input.companyId ?? null,
      companyName: input.companyName ?? null,
      contactPerson: input.contactPerson ?? null,
      categoryTag,
      department: categoryTag,
      roleOrDepartment: categoryTag,
      phone: input.phone ?? null,
      workEmailBackup: input.workEmailBackup ?? null,
      addressSnippet: input.addressSnippet ?? null,
      sourceType,
      sourceEngine,
      sourceDomain: sourceDomain ?? null,
      sourceUrl: input.sourceUrl ?? null,
      evidenceSnippet: input.evidenceSnippet ?? null,
      verifyStatus: policy.verifyStatus,
      verifyMethod: policy.verifyMethod,
      verifyNote: policy.verifyNote,
      isLive: false,
      runId: input.runId ?? null,
    },
  });

  return { id: created.id, canonicalGmail: created.canonicalGmail, created: true };
}

export async function syncBackfillGmailsFromDb(): Promise<{
  syncedFromCompanies: number;
  syncedFromLeads: number;
  upgradedExisting: number;
}> {
  let syncedFromCompanies = 0;
  let syncedFromLeads = 0;
  let upgradedExisting = 0;

  const existingContacts = await prisma.gmailContact.findMany({
    where: {
      OR: [{ categoryTag: null }, { department: null }, { sourceDomain: null }],
    },
  });

  for (const gc of existingContacts) {
    const nextCat = mapLegacyDepartment(
      gc.categoryTag || gc.department || gc.roleOrDepartment
    );
    const nextEngine = mapSourceTypeToEngine(gc.sourceType, gc.sourceUrl);
    const nextDomain = gc.sourceDomain ?? extractDomain(gc.sourceUrl);
    if (
      gc.categoryTag !== nextCat ||
      gc.department !== nextCat ||
      gc.sourceEngine !== nextEngine ||
      gc.sourceDomain !== nextDomain
    ) {
      await prisma.gmailContact.update({
        where: { id: gc.id },
        data: {
          categoryTag: nextCat,
          department: nextCat,
          roleOrDepartment: nextCat,
          sourceEngine: nextEngine,
          sourceDomain: nextDomain,
        },
      });
      upgradedExisting += 1;
    }
  }

  const companies = await prisma.company.findMany({
    where: { publicGmail: { not: null } },
  });
  for (const c of companies) {
    if (!c.publicGmail) continue;
    const res = await upsertGmailContact({
      email: c.publicGmail,
      zoneCode: c.zoneCode,
      companyId: c.id,
      companyName: c.rawName,
      phone: c.phone,
      addressSnippet: c.address,
      sourceType: c.websiteStatus === 'AUTO_DISCOVERED' ? 'AUTO_DISCOVERED_WEB' : 'MAPS_WEBSITE',
      sourceEngine:
        c.websiteStatus === 'AUTO_DISCOVERED' ? 'ENTERPRISE_REGISTRY' : 'MAPS_COMPANY_WEB',
      sourceUrl: c.website,
      evidenceSnippet: `Website doanh nghiệp: ${c.website || c.rawName}`,
      runId: c.runId,
    });
    if (res?.created) syncedFromCompanies += 1;
  }

  const leads = await prisma.lead.findMany({
    where: { personalGmail: { not: null } },
  });
  for (const l of leads) {
    if (!l.personalGmail) continue;
    const isManual = l.source === 'MANUAL_EXTENSION';
    const cat = mapLegacyDepartment(
      l.jobTitle || detectCategoryTag(l.headline || '', l.personalGmail)
    );
    const res = await upsertGmailContact({
      email: l.personalGmail,
      zoneCode: l.zoneCode,
      companyId: l.companyId,
      companyName: l.companyNameRef,
      contactPerson: l.fullName,
      categoryTag: cat,
      department: cat,
      phone: l.personalPhone,
      workEmailBackup: l.workEmail,
      sourceType: isManual ? 'MANUAL_EXTENSION' : 'LINKEDIN_SNIPPET',
      sourceEngine: isManual ? 'MANUAL_IMPORT' : 'GOOGLE_LINKEDIN_SAFE',
      sourceUrl: l.linkedinUrl,
      evidenceSnippet: l.headline || l.jobTitle || 'Hồ sơ nhân sự',
      runId: l.runId,
    });
    if (res?.created) syncedFromLeads += 1;
  }

  return { syncedFromCompanies, syncedFromLeads, upgradedExisting };
}
