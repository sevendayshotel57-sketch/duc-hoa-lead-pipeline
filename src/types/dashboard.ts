export interface SystemSettingsState {
  linkedinEnabled: boolean;
  verifySmtpEnabled: boolean;
}

export interface CreditsData {
  locked?: boolean;
  credits: number;
  minThreshold: number;
  sufficient: boolean;
  lowCreditWarning: boolean;
  error?: string;
}

export interface DashboardStats {
  totalCompanies: number;
  totalGmails: number;
  liveGmails: number;
  syntaxMxGmails: number;
  unverifiedGmails: number;
  invalidGmails: number;
  cachedQueriesCount: number;
  totalLeads: number;
  pendingLeads: number;
  p1PendingLeads: number;
}

export interface GmailContactRow {
  id: string;
  canonicalGmail: string;
  email: string;
  zoneCode: string;
  companyId: string | null;
  companyName: string | null;
  contactPerson: string | null;
  roleOrDepartment: string | null;
  department: string | null;
  categoryTag: string | null;
  phone: string | null;
  workEmailBackup: string | null;
  addressSnippet: string | null;
  sourceType: string;
  sourceEngine: string;
  sourceDomain: string | null;
  sourceUrl: string | null;
  evidenceSnippet: string | null;
  verifyStatus: string;
  verifyMethod: string;
  verifyNote: string | null;
  isLive: boolean;
  runId: string | null;
  verifiedAt: string | null;
  createdAt: string;
  company?: {
    rawName: string;
    website: string | null;
    googleMapsUrl: string | null;
  } | null;
}

export interface CompanyRow {
  id: string;
  placeId: string;
  zoneCode: string;
  rawName: string;
  normalizedName: string;
  coreBrand: string | null;
  englishName: string | null;
  address: string | null;
  googleMapsUrl: string | null;
  phone: string | null;
  website: string | null;
  websiteDomain: string | null;
  websiteStatus: string;
  publicGmail: string | null;
  status: string;
  createdAt: string;
  _count?: {
    gmailContacts: number;
  };
}

export interface LeadRow {
  id: string;
  linkedinUrl: string;
  companyId: string | null;
  companyNameRef: string;
  zoneCode: string;
  fullName: string;
  jobTitle: string | null;
  headline: string | null;
  segment: string;
  personalGmail: string | null;
  workEmail: string | null;
  personalPhone: string | null;
  emailVerifyStatus: string;
  enrichStatus: string;
  source: string;
  readyForOutreach: boolean;
  createdAt: string;
  company?: {
    rawName: string;
    website: string | null;
    googleMapsUrl: string | null;
  } | null;
}

export interface EnrichmentJobRow {
  id: string;
  requestId: string;
  runId: string;
  batchSize: number;
  status: string;
  creditsBefore: number | null;
  creditsAfter: number | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface WebhookEventRow {
  id: string;
  requestId: string;
  processed: boolean;
  errorLog: string | null;
  receivedAt: string;
  processedAt: string | null;
}

export interface PipelineRunRow {
  id: string;
  stage: string;
  zoneCodesJson: string;
  status: string;
  summaryJson: string;
  createdAt: string;
}

export interface ChromeObserverStatusData {
  isOpen: boolean;
  port: number;
  executablePath: string | null;
  profileDir: string;
  currentUrl: string;
  currentSourceLabel: string;
  currentActionText: string;
  activeEngineBadge: string;
  searchMode: 'ANTI_403_AUTO' | 'GOOGLE_FIRST_FALLBACK';
  googleWebCooldownUntil: number;
  waitingForCaptcha: boolean;
  captchaMessage: string;
  paused: boolean;
  skipRequested: boolean;
  speedMode: 'TURBO' | 'FAST' | 'OBSERVE';
  parallelTabs: 1 | 3 | 5;
  sessionGmailsFound: number;
  sessionPagesVisited: number;
  sessionValidPagesScanned: number;
  sessionJunkPagesBailed: number;
  linkedinBlockedRequestsCount: number;
  lastUpdatedAt: string;
}

export interface DashboardPayload {
  settings: SystemSettingsState;
  stats: DashboardStats;
  gmailContacts: GmailContactRow[];
  companies: CompanyRow[];
  leads: LeadRow[];
  jobs: EnrichmentJobRow[];
  webhooks: WebhookEventRow[];
  runs: PipelineRunRow[];
}
