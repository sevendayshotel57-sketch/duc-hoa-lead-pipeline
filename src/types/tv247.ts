export type DirectorySourceId =
  | 'TRANGVANG247'
  | 'TRANGVANGVIETNAM'
  | 'CONGDONGDOANHNGHIEP'
  | 'ONLINEGOV'
  | 'DIACHIDOANHNGHIEP';

export type EmailProviderType = 'GMAIL' | 'CORPORATE' | 'OTHER_PROVIDER';

export type EmailStatusFilterMode =
  | 'ALL_USABLE'
  | 'ALL_INCLUDING_DEAD'
  | 'ALL_VALID'
  | 'LIVE'
  | 'CATCH_ALL_OR_MX'
  | 'UNVERIFIED'
  | 'DEAD';

export type GmailFoundOriginFilter =
  | 'ALL'
  | 'COMPANY_WEBSITE'
  | 'TV247_DIRECT'
  | 'TVVN_DIRECT'
  | 'CDDN_AUTH_DIRECT'
  | 'ONLINEGOV_DIRECT'
  | 'DCDN_DIRECT'
  | 'MULTI_MACHINE_IMPORT';

export type EmailOriginFilter = GmailFoundOriginFilter;

export interface CddnAuthStatus {
  status: 'AUTHENTICATED_UNLOCKED' | 'SESSION_EXPIRED_OR_LOCKED' | 'NOT_CONFIGURED';
  hasCookie: boolean;
  cookieCount: number;
  userLabel: string | null;
  verifiedAt: string | null;
  sampleUnlockPreview: string | null;
  message: string;
}

export interface DirectorySourceHealthItem {
  source: DirectorySourceId;
  status: 'ONLINE' | 'SLOW' | 'UPSTREAM_502' | 'CLOUDFLARE_BLOCKED' | 'OFFLINE';
  statusCode: number;
  latencyMs: number;
  recommendation: string;
}

export interface MultiSourceHealthStatus {
  sources: Record<DirectorySourceId, DirectorySourceHealthItem>;
  pendingWebsitesCount: number;
  cddnAuth: CddnAuthStatus;
  tvvnBridgeOpen?: boolean;
}

export interface TaxonomyItemData {
  id: string;
  type: 'REGION' | 'CATEGORY';
  code: string;
  name: string;
  url: string | null;
  parentCode?: string | null;
  companyCount?: number | null;
  letter?: string | null;
  isParentBold?: boolean;
}

export interface FunnelStatsData {
  totalCompanies: number;
  withWebsiteCount: number;
  pendingWebsitesCount: number;
  workEmailOnlyCount: number;
  webDeadCount: number;
  totalGmailsCount: number;
  totalRawGmailsCount?: number;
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
  sourceDirectory?: string;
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
  sourceDirectory?: string;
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
  sourceDirectory?: DirectorySourceId;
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

export interface NormalizedImportRow {
  canonicalGmail: string;
  email: string;
  emailType: EmailProviderType;
  emailDomain: string;
  companyName: string;
  regionName: string;
  categoryName: string;
  phone: string | null;
  address: string | null;
  websiteUrl: string | null;
  cleanDomain: string | null;
  foundOnUrl: string;
  verifyStatus: string;
  isCatchAll: boolean;
  verifyNote: string | null;
  sourceFileName: string;
}

export interface ImportPreviewSampleRow extends NormalizedImportRow {
  mergeAction: 'NEW' | 'UPGRADE' | 'SKIP';
}

export interface BlockedImportMismatchRow {
  email: string;
  companyName: string;
  foundOnUrl: string;
  reason: string;
  sourceFileName: string;
}

export interface ImportPreviewReport {
  filesCount: number;
  sheetsRead: number;
  totalRowsRead: number;
  uniqueEmailsInUpload: number;
  intraFileMerged: number;
  invalidRowsSkipped: number;
  blockedMismatchCount: number;
  suspectMismatchCount: number;
  blockedMismatchSamples: BlockedImportMismatchRow[];
  newTotal: number;
  newCorporate: number;
  newGmail: number;
  newOther: number;
  newUnverifiedCount: number;
  duplicateUpgradeCount: number;
  duplicateSkipCount: number;
  newWebsitesToMarkCrawled: number;
  detectedColumns: string[];
  sampleRows: ImportPreviewSampleRow[];
  fileSummaries: Array<{
    fileName: string;
    sheetsTotal: number;
    sheetsParsed: number;
    rowsExtracted: number;
    skippedSummarySheets: string[];
  }>;
}

export interface ImportCommitResult {
  batchId: string;
  sourceMachineName: string;
  filesCount: number;
  totalProcessed: number;
  blockedMismatchCount: number;
  createdCount: number;
  createdCorporate: number;
  createdGmail: number;
  createdOther: number;
  newUnverifiedCount: number;
  upgradedCount: number;
  skippedCount: number;
  websitesMarkedCount: number;
}

export type TurboSpeedProfileKey = 'STANDARD' | 'TURBO' | 'MAX_THROUGHPUT';

export type Tv247PaceModeKey = 'SINGLE_MACHINE' | 'MULTI_MACHINE_SAFE';

export interface Tv247HealthStatus {
  status: 'ONLINE' | 'SLOW' | 'UPSTREAM_502';
  statusCode: number;
  latencyMs: number;
  pendingWebsitesCount: number;
  recommendation: string;
}

export type AuditMismatchCategory =
  | 'CONFIRMED_JUNK'
  | 'NEEDS_GOOGLE_CHECK'
  | 'GOOGLE_VERIFIED_OK'
  | 'GOOGLE_SUGGEST_RENAME'
  | 'HARD_MISMATCH'
  | 'CROSS_COMPANY_DUPLICATE'
  | 'SUSPECT_CLUSTER';

export interface AuditMismatchItem {
  id: string;
  email: string;
  canonicalGmail: string;
  emailType: string;
  emailDomain: string;
  companyName: string;
  cleanDomain: string | null;
  foundOrigin: string;
  foundOnUrl: string;
  verifyStatus: string;
  auditStatus: string;
  auditNote: string | null;
  suggestedCompany: string | null;
  category: AuditMismatchCategory;
  reason: string;
  ruleCode: string;
}

export interface QuarantineFileInfo {
  fileName: string;
  createdAt: string;
  action: string;
  recordCount: number;
}

export interface AuditScanReport {
  totalScanned: number;
  confirmedJunkCount: number;
  needsGoogleCheckCount: number;
  googleVerifiedCount: number;
  googleRenameCount: number;
  confirmedJunkIds: string[];
  needsGoogleCheckIds: string[];
  confirmedJunkItems: AuditMismatchItem[];
  needsGoogleCheckItems: AuditMismatchItem[];
  googleVerifiedItems: AuditMismatchItem[];
  googleRenameItems: AuditMismatchItem[];
  hardMismatchCount: number;
  crossCompanyDuplicateCount: number;
  suspectClusterCount: number;
  totalFlagged: number;
  hardMismatchIds: string[];
  items: AuditMismatchItem[];
  quarantineFiles: QuarantineFileInfo[];
}

export type GeminiKeyTransport = 'AI_STUDIO' | 'VERTEX_EXPRESS';

export interface GeminiKeySlotStatus {
  index: number;
  maskedKey: string;
  status: 'READY' | 'COOLDOWN_429' | 'INVALID_AUTH';
  transport: GeminiKeyTransport;
  cooldownUntil: number;
  cooldownRemainingSec: number;
  activeModel: string | null;
  totalRequests: number;
  successCount: number;
  rateLimitHits: number;
  lastError?: string;
}

export interface GeminiConfigStatus {
  hasSavedKey: boolean;
  hasKey: boolean;
  keyPreview: string | null;
  maskedKey: string | null;
  source: 'DB' | 'ENV' | 'BOTH' | 'NONE';
  preferredModel: string;
  availableModels: string[];
  totalKeys: number;
  readyKeys: number;
  poolSlots: GeminiKeySlotStatus[];
}

export interface GeminiPoolTestResult {
  ok: boolean;
  readyCount: number;
  totalCount: number;
  activeModel: string;
  selectedModel: string;
  groundingSupported: boolean;
  availableModels: string[];
  keyPreview: string;
  maskedKey: string;
  slots: GeminiKeySlotStatus[];
  message: string;
}

export interface GoogleAuditItemOutcome {
  id: string;
  email: string;
  companyName: string;
  auditStatus: 'GOOGLE_VERIFIED_OK' | 'GOOGLE_SUGGEST_RENAME' | 'CONFIRMED_JUNK' | 'NEEDS_GOOGLE_CHECK';
  suggestedCompany: string | null;
  auditNote: string;
  usedWebSearch: boolean;
}

export interface GoogleVerifyBatchResult {
  ok: boolean;
  rateLimited: boolean;
  retryAfterSeconds: number;
  partialProcessed: number;
  processedCount: number;
  verifiedOkCount: number;
  suggestRenameCount: number;
  confirmedJunkCount: number;
  remainingNeedsCheck: number;
  usedModel: string;
  usedGroundingFallback: boolean;
  poolSlots?: GeminiKeySlotStatus[];
  readyKeysCount?: number;
  totalKeysCount?: number;
  parallelWorkers?: number;
  results?: GoogleAuditItemOutcome[];
  logs: string[];
}

export interface AuditCleanupResult {
  action: string;
  affectedCount: number;
  quarantineFileName: string | null;
  restoredFromFile?: string;
  message: string;
}

export type TurboEngineRunState =
  | 'IDLE'
  | 'RUNNING'
  | 'PAUSED'
  | 'STOPPING'
  | 'COMPLETED'
  | 'STOPPED'
  | 'ERROR';

export interface TurboLane1SourceProgress {
  source: DirectorySourceId;
  state: 'QUEUED' | 'RUNNING' | 'DONE' | 'STOPPED';
  totalCombos: number;
  completedCombos: number;
  pagesScanned: number;
  companiesSaved: number;
  skippedOldCount: number;
  currentLabel: string;
}

export interface TurboEngineStatus {
  state: TurboEngineRunState;
  mode: 'FULL_PIPELINE' | 'PENDING_ONLY';
  activeSources?: DirectorySourceId[];
  batchId: string | null;
  speedProfile: TurboSpeedProfileKey;
  tv247PaceMode: Tv247PaceModeKey;
  tv247CooldownActive: boolean;
  tv247CooldownMessage: string | null;
  earlyExitOnEmail: boolean;
  skipVerification: boolean;
  incrementalFastSkip?: boolean;
  autoGeminiAudit?: boolean;
  autoGeminiAuditedCount?: number;
  currentScopeLabel: string;
  totalCombinations: number;
  completedCombinations: number;
  elapsedSec: number;
  etaSeconds?: number | null;
  websitesPerMin: number;
  emailsPerMin: number;
  verifiedPerMin: number;
  lane1: {
    active: boolean;
    pagesScanned: number;
    companiesSaved: number;
    websitesQueued: number;
    directEmailsSaved: number;
    skippedOldCount?: number;
  };
  lane1BySource?: TurboLane1SourceProgress[];
  heartbeatSeq?: number;
  serverTimeIso?: string;
  lastActivityAgoMs?: number;
  livenessState?: TurboLivenessState;
  progressPctExact?: number;
  currentActionDetail?: string;
  httpRequestsTotal?: number;
  emptyCombosSkipped?: number;
  inFlightCount?: number;
  inFlightSample?: InFlightRequestItem[];
  lane2: {
    pending: number;
    active: number;
    completed: number;
    failed: number;
    hasGmailCount: number;
    workEmailOnlyCount: number;
    noEmailCount: number;
    deadCount: number;
    newEmailsSaved: number;
    agencyFiltered: number;
  };
  lane3: {
    enabled: boolean;
    corpPending: number;
    corpActive: number;
    corpCompleted: number;
    gmailPending: number;
    gmailActive: number;
    gmailCompleted: number;
    checkedCount: number;
    liveCount: number;
    catchAllCount: number;
    deadCount: number;
    syntaxMxCount: number;
    deferredCount: number;
  };
  errorMessage: string | null;
  logs: string[];
}

export type PmsRecipientNameMode = 'COMPANY_FULL' | 'COMPANY_SHORT' | 'BLANK';

export type PmsSafetyTier = 'LIVE_AND_VALID_MX' | 'STRICT_LIVE_ONLY';

export type PmsExportMode = 'FILTERED_SAFE' | 'ALL_RAW_NO_CHECK';

export interface PmsExportOptions {
  pmsMode?: PmsExportMode;
  ignoreUiFilters?: boolean;
  recipientNameMode?: PmsRecipientNameMode;
  pmsSafetyTier?: PmsSafetyTier;
  chunkSize?: number;
  chunkPage?: number;
  selectedIds?: string[];
  fallbackName?: string;
  onlyNewSinceLastExport?: boolean;
  markExportedWatermark?: boolean;
  compression?: boolean;
}

export type OnlineGovCrawlMode = 'INDEX_TIMKIEM_ALL' | 'INDEX_TIMKIEM_SEARCH' | 'PROVINCE_PORTAL';
export type OnlineGovRadioSearch = 'opt-domain-web-name-app' | 'opt-company-personal' | 'opt-mst';

export interface OnlineGovIndexRow {
  stt: number;
  rawDomain: string;
  websiteUrl: string | null;
  cleanDomain: string | null;
  websiteStatus: 'VALID' | 'SOCIAL_SKIPPED' | 'MISSING';
  companyName: string;
  taxCode: string | null;
  websiteType: string;
  detailUrl: string;
  regionName: string;
}

export interface OnlineGovIndexPreviewResult {
  totalWebsites: number;
  maxPage: number;
  page: number;
  pageUrl: string;
  lastSavedPage: number;
  rows: OnlineGovIndexRow[];
}

export interface TvvnFindexItem {
  catId: string;
  code: string;
  slug: string;
  name: string;
  url: string;
  mirrorUrl: string;
  companyCount: number;
  letter: string;
  isParentBold: boolean;
}

export interface PmsExportPreviewSummary {
  totalEligible: number;
  totalChunks: number;
  chunkSize: number;
  regionSlug: string;
  lastExportedAt?: string | null;
  newSinceLastExportCount?: number;
}

export type DiagnosticLevel = 'INFO' | 'SUCCESS' | 'WARN' | 'ERROR' | 'CRITICAL';

export type DiagnosticLane =
  | 'SYSTEM'
  | 'LANE1_DIR'
  | 'LANE2_WEB'
  | 'LANE3_SMTP'
  | 'CHROME_9222'
  | 'AUTH';

export interface DiagnosticEvent {
  seq: number;
  ts: string;
  epochMs: number;
  level: DiagnosticLevel;
  lane: DiagnosticLane;
  source: string;
  code: string;
  message: string;
  detail?: string;
  url?: string;
  httpStatus?: number;
  latencyMs?: number;
  autoAction?: string;
}

export interface DiagnosticActiveIssue {
  key: string;
  code: string;
  source: string;
  lane: DiagnosticLane;
  level: 'WARN' | 'ERROR' | 'CRITICAL';
  count: number;
  firstSeenAt: string;
  lastSeenAt: string;
  latestMessage: string;
  latestUrl?: string;
  autoAction?: string;
  resolved: boolean;
  resolvedAt?: string;
}

export interface DiagnosticSourceMetric {
  source: string;
  okCount: number;
  err403Count: number;
  err429Count: number;
  err5xxCount: number;
  timeoutCount: number;
  dnsErrCount: number;
  totalLatencyMs: number;
  requestCount: number;
  avgLatencyMs: number;
  lastStatus: string;
  lastUpdatedAt: string;
}

export interface InFlightRequestItem {
  id: string;
  lane: 'LANE1_DIR' | 'LANE2_WEB';
  source: string;
  url: string;
  elapsedMs: number;
}

export type TurboLivenessState =
  | 'IDLE'
  | 'ACTIVE_RECEIVING'
  | 'WAITING_REMOTE_SERVER'
  | 'STALLED_WARNING';

export interface DiagnosticLivenessSnapshot {
  totalHttpRequestsCompleted: number;
  lastNetworkActivityAtMs: number;
  inFlightCount: number;
  inFlightSample: InFlightRequestItem[];
}

export interface DiagnosticSnapshot {
  latestSeq: number;
  events: DiagnosticEvent[];
  activeIssues: DiagnosticActiveIssue[];
  sourceMetrics: DiagnosticSourceMetric[];
  liveness?: DiagnosticLivenessSnapshot;
}

export type VerifierEngineState =
  | 'IDLE'
  | 'RUNNING'
  | 'PAUSED'
  | 'STOPPING'
  | 'COMPLETED'
  | 'STOPPED'
  | 'ERROR';

export interface VerifierEngineStatus {
  state: VerifierEngineState;
  emailTypeFilter: 'ALL' | 'CORPORATE' | 'GMAIL' | 'OTHER_PROVIDER';
  regionFilter: string;
  batchIdFilter: string;
  reverifyAll: boolean;
  totalTargets: number;
  checkedCount: number;
  liveCount: number;
  catchAllCount: number;
  syntaxMxCount: number;
  deadCount: number;
  deferredCount: number;
  remainingCount: number;
  emailsPerMin: number;
  elapsedSec: number;
  etaSeconds: number | null;
  ispPort25Blocked: boolean;
  logs: string[];
  errorMessage: string | null;
}

export type MobileConfidenceTier = 'TIER_1' | 'TIER_2' | 'TIER_3';

export type MobileAiFilterMode = 'ALL' | 'UNVERIFIED' | 'AI_CONFIRMED' | 'AI_EXCLUDED';

export type MobileCarrier =
  | 'Viettel'
  | 'Vinaphone'
  | 'Mobifone'
  | 'Vietnamobile'
  | 'Khác';

export interface MobileLeadItem {
  phone: string;
  phoneE164?: string;
  carrier: MobileCarrier;
  companyName: string;
  newCommune: string;
  address: string;
  kcn: string | null;
  linkedEmails: string[];
  confidenceTier: MobileConfidenceTier;
  tierReason: string;
  sources: string[];
  companyCount: number;
  isAgencySuspect: boolean;
  aiVerified?: boolean;
  aiInDucHoa?: boolean | null;
  aiNewCommune?: string | null;
  aiReason?: string | null;
  aiExcluded?: boolean;
}

export interface MobileFilterSummary {
  totalAllMobile: number;
  tier1Count: number;
  tier2Count: number;
  tier3Count: number;
  agencySuspectCount: number;
  aiVerifiedDucHoaCount?: number;
  aiExcludedCount?: number;
  aiUnverifiedCount?: number;
  excludedDuplicateCount: number;
  excludedMstCount: number;
  excludedLandlineCount: number;
  excludedAgencyCount: number;
  excludedTotalCount: number;
  totalCompaniesScanned: number;
  totalRawPhoneTokens: number;
  communeBreakdown: Array<{ name: string; count: number }>;
  carrierBreakdown: Array<{ name: MobileCarrier; count: number }>;
  computedAt: string;
}

export interface MobileImportReport {
  filesCount: number;
  totalRowsRead: number;
  newTotal: number;
  newTier1: number;
  newTier2: number;
  newTier3: number;
  mergedDuplicateCount: number;
  rejectedCount: number;
}

export interface MobileAiAuditStatus {
  state: 'IDLE' | 'RUNNING' | 'PAUSED' | 'COMPLETED' | 'ERROR';
  totalTargets: number;
  processedCount: number;
  confirmedCount: number;
  excludedCount: number;
  demotedTier2Count: number;
  errorMessage: string | null;
  logs: string[];
}

export interface MobileFilterResponse {
  summary: MobileFilterSummary;
  items: MobileLeadItem[];
  pagination: {
    page: number;
    pageSize: number;
    totalFiltered: number;
    totalPages: number;
  };
  filterOptions: {
    communes: string[];
    carriers: MobileCarrier[];
  };
}

export type MobileHarvesterSourceId =
  | 'WAREHOUSE_WEB'
  | 'GOOGLE_MAPS'
  | 'PUBLIC_MST'
  | 'RECRUITMENT_KCN';

export type MobileHarvesterRunState =
  | 'IDLE'
  | 'RUNNING'
  | 'WAITING_CAPTCHA'
  | 'PAUSED'
  | 'STOPPING'
  | 'COMPLETED'
  | 'STOPPED'
  | 'ERROR';

export interface MobileHarvesterConfig {
  enabledSources: Record<MobileHarvesterSourceId, boolean>;
  // Source 1
  source1ScanWebsites: boolean;
  source1ScanDirectoryKeywords: boolean;
  source1MaxWebsites: number;
  // Source 2 (Google Maps)
  mapsAreas: string[];
  mapsCategories: string[];
  mapsMaxScrollsPerQuery: number;
  mapsUseChrome9222: boolean;
  // Source 3 (Public MST / Directory)
  mstUrls: string[];
  mstMaxPagesPerUrl: number;
  mstOnlyRecentYears: boolean;
  // Source 4 (Recruitment / Warehouse rental)
  recruitmentUrls: string[];
  recruitmentMaxPagesPerUrl: number;
}

export interface MobileHarvesterSourceProgress {
  source: MobileHarvesterSourceId;
  state:
    | 'IDLE'
    | 'QUEUED'
    | 'RUNNING'
    | 'WAITING_CAPTCHA'
    | 'PAUSED'
    | 'STOPPED'
    | 'DONE'
    | 'ERROR';
  totalUnits: number;
  completedUnits: number;
  leadsFound: number;
  tier1Saved: number;
  currentLabel: string;
}

export interface MobileHarvesterCheckpoint {
  updatedAt: string;
  source1DoneIds: string[];
  source2DoneQueries: string[];
  source3DonePages: string[];
  source4DonePages: string[];
  stats: Record<MobileHarvesterSourceId, { leadsFound: number; tier1Saved: number }>;
}

export interface MobileHarvesterSummary {
  tier1Total: number;
  targetTier1: number;
  fromMaps: number;
  fromWarehouseWeb: number;
  fromMstAndRecruitment: number;
  fromMst: number;
  fromRecruitment: number;
  harvestedTableTotal: number;
  agencySuspectTotal: number;
}

export interface PersistedScrapeJobInfo {
  id: string;
  status: string;
  config: MobileHarvesterConfig | null;
  totalQueries: number;
  completedCount: number;
  currentIndex: number;
  updatedAt: string;
}

export interface MobileHarvesterStatus {
  state: MobileHarvesterRunState;
  currentSource: MobileHarvesterSourceId | null;
  activeLabel: string;
  startedAt: string | null;
  elapsedSec: number;
  progressBySource: Record<MobileHarvesterSourceId, MobileHarvesterSourceProgress>;
  logs: string[];
  errorMessage: string | null;
  hasCheckpoint: boolean;
  checkpointUpdatedAt: string | null;
  persistedJob?: PersistedScrapeJobInfo | null;
  summary: MobileHarvesterSummary;
}


