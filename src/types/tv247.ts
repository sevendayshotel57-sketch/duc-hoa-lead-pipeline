export type EmailProviderType = 'GMAIL' | 'CORPORATE' | 'OTHER_PROVIDER';

export type EmailStatusFilterMode =
  | 'ALL_USABLE'
  | 'ALL_VALID'
  | 'LIVE'
  | 'CATCH_ALL_OR_MX'
  | 'UNVERIFIED'
  | 'DEAD';

export interface TaxonomyItemData {
  id: string;
  type: 'REGION' | 'CATEGORY';
  code: string;
  name: string;
  url: string | null;
}

export interface FunnelStatsData {
  totalCompanies: number;
  withWebsiteCount: number;
  pendingWebsitesCount: number;
  workEmailOnlyCount: number;
  webDeadCount: number;
  totalGmailsCount: number;
  corporateEmailsCount: number;
  gmailOnlyCount: number;
  otherProviderEmailsCount: number;
  liveGmailsCount: number;
  catchAllEmailsCount: number;
  syntaxMxOkCount: number;
  usableEmailsCount: number;
  deadGmailsCount: number;
  fromWebsiteGmailsCount: number;
  fromTv247GmailsCount: number;
  unverifiedGmailsCount: number;
  batchesCount: number;
}

export interface BusinessSiteGmailItem {
  id: string;
  email: string;
  emailType: EmailProviderType;
  emailDomain: string;
  verifyStatus: string;
  foundOnUrl: string;
}

export interface BusinessSiteData {
  id: string;
  dedupeKey: string;
  batchId: string;
  companyName: string;
  regionName: string;
  categoryName: string;
  address: string | null;
  phone: string | null;
  tv247ListingUrl: string;
  rawWebsiteUrl: string | null;
  websiteUrl: string | null;
  cleanDomain: string | null;
  directoryEmail: string | null;
  webCrawlStatus: string;
  httpStatus: number | null;
  subpagesScanned: number;
  workEmailsNote: string | null;
  errorNote: string | null;
  crawledAt: string | null;
  createdAt: string;
  gmails: BusinessSiteGmailItem[];
}

export interface BusinessGmailData {
  id: string;
  canonicalGmail: string;
  email: string;
  emailType: EmailProviderType;
  emailDomain: string;
  isCatchAll: boolean;
  businessId: string;
  batchId: string;
  companyName: string;
  regionName: string;
  categoryName: string;
  phone: string | null;
  address: string | null;
  websiteUrl: string | null;
  foundOnUrl: string;
  foundOrigin: string;
  verifyStatus: string;
  verifyNote: string | null;
  verifiedAt: string | null;
  createdAt: string;
}

export interface ScrapeBatchData {
  id: string;
  regionLabel: string;
  categoryLabel: string;
  sourceEntryUrl: string | null;
  companiesFound: number;
  websitesFound: number;
  gmailsFound: number;
  status: string;
  createdAt: string;
}

export interface TempChromeStatusData {
  isOpen: boolean;
  port: number;
  profileDir: string;
  currentUrl: string;
  lastAction: string;
}

export interface DashboardPayload {
  funnel: FunnelStatsData;
  filterOptions: {
    siteRegions: string[];
    siteCategories: string[];
    gmailRegions: string[];
    gmailCategories: string[];
  };
  sites: BusinessSiteData[];
  gmails: BusinessGmailData[];
  batches: ScrapeBatchData[];
  chromeStatus: TempChromeStatusData;
}

export interface PreviewBusinessItem {
  slug: string;
  tv247ListingUrl: string;
  companyName: string;
  regionName: string;
  categoryName: string;
  address: string | null;
  phone: string | null;
  rawWebsiteUrl: string | null;
  websiteUrl: string | null;
  cleanDomain: string | null;
  websiteStatus: 'VALID' | 'SOCIAL_SKIPPED' | 'MISSING';
  websiteSourceMethod: string;
  directoryGmails: Array<{ canonicalGmail: string; email: string }>;
  directoryWorkEmails: string[];
}
