import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { ensureSqliteWalMode, prisma } from '../src/lib/prisma';
import {
  OnlineGovCookieJar,
  DynamicWorkerQueue,
  applyHostProtocolPreference,
  checkHostnameDnsWithTimeout,
  clearDnsAliveCache,
  clearHostProtocolPreference,
  computeDirectoryGateHardTimeoutMs,
  dcdnOriginGate,
  fastFetchHtml,
  fetchDcdnResilient,
  fetchDirectoryHtmlResilient,
  fetchHtmlSmart,
  fetchTv247Resilient,
  getHostProtocolPreference,
  resolveReachableWebsiteUrl,
  setHostProtocolPreference,
  sleep,
  tv247OriginGate,
  tvvnOriginGate,
  withHardTimeout,
} from '../src/lib/async-queue';
import {
  TVVN_PERSISTENT_PROFILE_DIR,
  getTempChromeStatus,
  isCloudflareChallengeHtml,
  shouldCloseChrome9222OnStart,
} from '../src/lib/chrome-temp-9222';
import {
  createEmptyKnownEntityMemoryIndex,
  extractDcdnListingId,
  shouldSkipTvvnDetailFetch,
} from '../src/lib/known-entity-index';
import { TURBO_SPEED_PROFILES, UI_CONFIG, UI_VISIBILITY_FLAGS } from '../src/config/ui-config';
import {
  formatCleanRegionDisplay,
  getSafeDisplayWebsite,
} from '../src/lib/ui-formatters';
import { diagnosticLogger } from '../src/lib/diagnostic-logger';
import {
  OGOV_CAT_PREFIX,
  OGOV_REGION_PREFIX,
  parseOnlineGovIndexTimKiemHtml,
  previewOnlineGov,
  previewOnlineGovIndexTimKiem,
  sortOnlineGovCategoryCodes,
  sortOnlineGovRegionCodes,
} from '../src/services/onlinegov.service';
import {
  buildIsolatedTurboCombos,
  computeTurboRates,
  detectDirectUrlSource,
  getTurboEngineStatus,
  isNativeTv247Slug,
  mapSelectedProvincesAcrossSources,
  resolveTurboExecutionFlags,
  runParallelSourceLanes,
} from '../src/services/turbo-engine.service';
import {
  classifyAndNormalizeAnyEmail,
  cleanGluedTrailingText,
  decodeCloudflareEmail,
  extractEmailsFromHtml,
  normalizeBusinessWebsiteUrl,
  validateGoogleAccountPolicy,
} from '../src/lib/email-extractor';
import {
  buildNormalizedTv247PageUrl,
  getTaxonomyGrouped,
  parseTrangVang247Url,
  previewTrangVang247,
  sortTv247PriorityRegions,
  syncTaxonomyFromTrangVang247,
} from '../src/services/trangvang247.service';
import {
  crawlSingleWebsiteUrlForTest,
  crawlSiteWithEarlyExit,
} from '../src/services/website-crawler.service';
import {
  createVerifyContext,
  detectMailProviderFromMx,
  getSharedVerifyContext,
  getVerifierEngineStatus,
  SmtpLineReader,
  verifyGmailLiveStatus,
} from '../src/services/gmail-verifier.service';
import { extractEmailsFromSuppressionInput } from '../src/lib/suppression-store';
import * as XLSX from 'xlsx';
import {
  buildPmsMarketingWorkbookFromRows,
  buildSimpleXlsxBuffer,
  executeBatchRollback,
  exportPmsMarketingExcelBuffer,
  formatRecipientNameForPms,
  normalizePrimaryPhoneForPms,
} from '../src/services/export-rollback.service';
import {
  evaluateEntityEmailCoherence,
  isGovernmentAgencyCompanyName,
  isHijackedOrParkedWebsite,
  sanitizeOfficialCompanyWebsite,
} from '../src/lib/entity-email-guard';
import {
  DCDN_CAT_PREFIX,
  DCDN_DEFAULT_CATEGORIES,
  DCDN_DEFAULT_REGIONS,
  DCDN_REGION_PREFIX,
  DCDN_SUB_PREFIX,
  buildDcdnOptimizedCombos,
  checkDcdnHealth,
  cleanDcdnPhone,
  normalizeDcdnListingUrl,
  parseDcdnDetailHtml,
  parseDcdnListHtml,
  parseDcdnTwoLevelMenuHtml,
  previewDcdn,
  syncDcdnTaxonomy,
} from '../src/services/diachidoanhnghiep.service';
import {
  commitMultiMachineImport,
  previewMultiMachineImport,
} from '../src/services/import-merge.service';
import { scanDatabaseMismatches } from '../src/services/data-audit.service';
import {
  GeminiKeyPoolManager,
  buildGeminiGeneratePayload,
  extractJsonArrayRobust,
  extractSuggestedModelFromError,
  isRetiredOrUnsupportedModel,
  isValidGeminiApiKeyFormat,
  isValidRawGeminiApiKey,
  parseGeminiJsonSafely,
  parseKeyPoolInput,
  rankGeminiModelScore,
  resolveValidGeminiApiKey,
  testAllGeminiPoolKeys,
} from '../src/services/google-ai-audit.service';
import {
  TVVN_FINDEX_PREFIX,
  TVVN_REGION_PREFIX,
  buildTvvnEntryUrl,
  checkTvvnHealth,
  clearTvvnBatchVisitedCache,
  extractTvvnCateProvinceLinks,
  extractTvvnCategoryLinksFromHtml,
  isTvvnCloudflareBlocked,
  normalizeTvvnFirstPageDedupeKey,
  parseTrangVangVietNamUrl,
  parseTvvnDetailHtml,
  parseTvvnFindexHtml,
  parseTvvnListingCardsHtml,
  resolveTvvnNormalizedKeywords,
  tryClaimTvvnFirstPageUrl,
} from '../src/services/trangvangvietnam.service';
import {
  CDDN_DEFAULT_CATEGORIES,
  buildCddnOptimizedCombos,
  checkCddnHealth,
  normalizeCookieHeaderInput,
  parseCddnListHtml,
  parseCddnProfileHtml,
  parseCddnUrl,
  previewCddn,
} from '../src/services/congdongdoanhnghiep.service';

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectTsFiles(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function encodeCfEmail(email: string, key = 0x52): string {
  let hex = key.toString(16).padStart(2, '0');
  for (let i = 0; i < email.length; i += 1) {
    hex += (email.charCodeAt(i) ^ key).toString(16).padStart(2, '0');
  }
  return hex;
}

async function main() {
  console.log('=== NGHIEM THU HE THONG TRANGVANG247 -> WEBSITE -> GMAIL SONG ===');

  // 1. Static source & cleanup checks
  assert.equal(
    fs.existsSync(path.resolve(process.cwd(), '.chrome-observer-profile')),
    false,
    '.chrome-observer-profile phai duoc xoa hoan toan'
  );
  const backupDir = path.resolve(process.cwd(), 'backups');
  const legacyCsv = path.join(backupDir, 'legacy-gmails-backup.csv');
  const hasValidBackup =
    (fs.existsSync(legacyCsv) && fs.statSync(legacyCsv).size > 1024) ||
    (fs.existsSync(backupDir) &&
      fs
        .readdirSync(backupDir)
        .some(
          (f) => f.endsWith('.bak') && fs.statSync(path.join(backupDir, f)).size > 1024
        ));
  assert.equal(hasValidBackup, true, 'Phai co file backup hop le trong backups/');

  const srcFiles = collectTsFiles(path.resolve(process.cwd(), 'src'));
  const scriptFiles = collectTsFiles(path.resolve(process.cwd(), 'scripts'));
  const leakPattern = new RegExp(`AQ\\.${'Ab8RN6'}[A-Za-z0-9._-]+`);
  for (const fp of [...srcFiles, ...scriptFiles]) {
    const content = fs.readFileSync(fp, 'utf8');
    assert.equal(
      /\p{Extended_Pictographic}/u.test(content),
      false,
      `Phat hien emoji trong ${fp}`
    );
    if (fp.includes(`${path.sep}src${path.sep}`)) {
      assert.equal(content.includes('MOCK_EXTERNAL_APIS'), false);
      assert.equal(content.includes('mock-callback'), false);
    }
    assert.equal(
      leakPattern.test(content),
      false,
      `Phat hien nguy co ro ri khoa API trong ${fp}`
    );
  }
  console.log(
    `1. PASS: Kiem tra tinh (${srcFiles.length} file src + ${scriptFiles.length} script): 0 Emoji, 0 Mock, 0 Key Leak, 0 Chrome rac.`
  );

  // 2. Unit checks: Email extractor, URL normalization, Google Policy, SMTP RFC-5321, XLSX
  const cfHex = encodeCfEmail('sales.namphong@gmail.com', 0x4b);
  assert.equal(decodeCloudflareEmail(cfHex), 'sales.namphong@gmail.com');

  const ext = extractEmailsFromHtml(
    `<html><body>
      <table><tr><td>0909123456</td><td>hr.xaydung@gmail.com</td></tr></table>
      <p>Hotline: 0912345678lethuy2026@gmail.com</p>
      <a data-cfemail="${cfHex}">[email]</a>
      <p>thietkeweb.abc@gmail.com contact@trangvang247.com info@namphong.vn</p>
    </body></html>`,
    'https://namphong.vn'
  );
  const gmSet = new Set(ext.gmails.map((g) => g.canonicalGmail));
  assert.equal(gmSet.has('hrxaydung@gmail.com'), true);
  assert.equal(gmSet.has('lethuy2026@gmail.com'), true);
  assert.equal(gmSet.has('salesnamphong@gmail.com'), true);
  assert.equal(gmSet.has('thietkewebabc@gmail.com'), false);
  assert.equal(ext.workEmails.includes('info@namphong.vn'), true);
  assert.equal(ext.workEmails.includes('contact@trangvang247.com'), false);

  assert.equal(validateGoogleAccountPolicy('A.B.CDef@gmail.com').canonicalGmail, 'abcdef@gmail.com');
  assert.equal(validateGoogleAccountPolicy('short@gmail.com').valid, false);
  assert.equal(normalizeBusinessWebsiteUrl('https://facebook.com/abc').status, 'SOCIAL_SKIPPED');
  assert.equal(normalizeBusinessWebsiteUrl('noithattido.vn').cleanDomain, 'noithattido.vn');
  assert.deepEqual(
    parseTrangVang247Url('https://trangvang247.com/ho-chi-minh/xay-dung?page=2'),
    {
      kind: 'LIST',
      provinceSlug: 'ho-chi-minh',
      categorySlug: 'xay-dung',
      keyword: undefined,
      page: 2,
    }
  );

  const reader = new SmtpLineReader();
  reader.pushChunk('250-mx.google.com at your service\r\n250 SMTPUTF8\r\n');
  assert.equal((await reader.readResponse(1000)).code, 250);

  const ctx = createVerifyContext();
  const r250 = await verifyGmailLiveStatus('test.live@gmail.com', ctx, {
    resolveMxFn: async () => [{ exchange: 'gmail-smtp-in.l.google.com', priority: 5 }],
    probePort25Fn: async () => ({ open: true }),
    smtpRcptCheckFn: async () => ({ code: 250, response: '250 2.1.5 OK' }),
  });
  assert.equal(r250.verifyStatus, 'LIVE');

  const r511 = await verifyGmailLiveStatus('test.dead@gmail.com', ctx, {
    resolveMxFn: async () => [{ exchange: 'gmail-smtp-in.l.google.com', priority: 5 }],
    probePort25Fn: async () => ({ open: true }),
    smtpRcptCheckFn: async () => ({ code: 550, response: '550-5.1.1 does not exist' }),
  });
  assert.equal(r511.verifyStatus, 'DEAD');

  // Multi-domain classifier & verifier tests
  assert.equal(classifyAndNormalizeAnyEmail('info@baobiankhang.com.vn').emailType, 'CORPORATE');
  assert.equal(classifyAndNormalizeAnyEmail('sales_hr@yahoo.com.vn').emailType, 'OTHER_PROVIDER');
  assert.equal(classifyAndNormalizeAnyEmail('logo@2x.png').valid, false);

  const corpCtx = createVerifyContext();
  const rCorpLive = await verifyGmailLiveStatus('contact@abccorp.vn', corpCtx, {
    resolveMxFn: async () => [{ exchange: 'mail.abccorp.vn', priority: 10 }],
    probePort25Fn: async () => ({ open: true }),
    smtpRcptCheckFn: async (_mx, em) =>
      em.startsWith('check-probe-')
        ? { code: 550, response: '550 5.1.1 user unknown' }
        : { code: 250, response: '250 OK' },
  });
  assert.equal(rCorpLive.verifyStatus, 'LIVE');
  assert.equal(rCorpLive.isCatchAll, false);

  const rCatchAll = await verifyGmailLiveStatus('sales@catchalldomain.vn', corpCtx, {
    resolveMxFn: async () => [{ exchange: 'mail.catchalldomain.vn', priority: 10 }],
    probePort25Fn: async () => ({ open: true }),
    smtpRcptCheckFn: async () => ({ code: 250, response: '250 Accepted' }),
  });
  assert.equal(rCatchAll.verifyStatus, 'CATCH_ALL');
  assert.equal(rCatchAll.isCatchAll, true);

  const rM365 = await verifyGmailLiveStatus('ceo@tapdoanlon.com.vn', corpCtx, {
    resolveMxFn: async () => [{ exchange: 'tapdoanlon-com-vn.mail.protection.outlook.com', priority: 0 }],
    probePort25Fn: async () => ({ open: true }),
    smtpRcptCheckFn: async () => ({
      code: 550,
      response: '550 5.7.1 Service unavailable, Client host blocked using Spamhaus',
    }),
  });
  assert.equal(rM365.verifyStatus, 'SYNTAX_MX_OK');

  const rNoDns = await verifyGmailLiveStatus('info@no-mx-domain-xyz123.vn', corpCtx, {
    resolveMxFn: async () => [],
    resolve4Fn: async () => [],
  });
  assert.equal(rNoDns.verifyStatus, 'DEAD');

  const xlsxBuf = buildSimpleXlsxBuffer(['Email', 'Cong ty'], [['abc@gmail.com', 'Nam Phong']]);
  assert.equal(xlsxBuf.subarray(0, 4).toString('binary'), 'PK\x03\x04');
  console.log('2. PASS: Email extractor, Cloudflare XOR, Google Policy, SMTP RFC-5321 & XLSX.');

  // 3. Live test 1: Sync taxonomy from trangvang247.com
  const syncRes = await syncTaxonomyFromTrangVang247();
  assert.ok(syncRes.regionsCount >= 30, `Khu vuc phai >= 30 (nhan duoc ${syncRes.regionsCount})`);
  assert.ok(syncRes.categoriesCount >= 15, `Danh muc phai >= 15 (nhan duoc ${syncRes.categoriesCount})`);
  const grouped = await getTaxonomyGrouped();
  for (const r of [...grouped.regions, ...grouped.categories]) {
    assert.equal(/\p{Extended_Pictographic}/u.test(r.name), false, `Emoji con sot trong taxonomy: ${r.name}`);
  }
  console.log(
    `3. PASS: Dong bo truc tiep trangvang247.com: ${syncRes.regionsCount} tinh/thanh, ${syncRes.categoriesCount} danh muc (0 emoji).`
  );

  // 4. Live test 2: Preview trang 1 thuc te tren trangvang247.com (TP.HCM x Xay dung)
  const preview = await previewTrangVang247({
    provinceSlug: 'ho-chi-minh',
    categorySlug: 'xay-dung',
  });
  assert.ok(preview.items.length >= 10, `Preview phai co >= 10 DN (nhan duoc ${preview.items.length})`);
  const withWeb = preview.items.filter((i) => i.websiteStatus === 'VALID' && i.websiteUrl);
  assert.ok(withWeb.length >= 5, `Phai boc duoc >= 5 website that (nhan duoc ${withWeb.length})`);
  console.log(
    `4. PASS: Quet Preview that trang 1 (TP.HCM x Xay dung): ${preview.items.length} DN, ${withWeb.length} website doc lap.`
  );

  // 5. Live test 3: Crawl 3 real company websites discovered from preview
  const sampleTargets = withWeb.slice(0, 3);
  let loadedAnyWeb = false;
  for (const target of sampleTargets) {
    assert.ok(target.websiteUrl);
    const crawlRes = await crawlSingleWebsiteUrlForTest(target.websiteUrl);
    console.log(
      `   -> Web ${target.cleanDomain}: ok=${crawlRes.ok} http=${crawlRes.httpStatus} subpages=${crawlRes.subpagesScanned} gmails=[${crawlRes.gmails.map((g) => g.email).join(', ')}] workEmails=[${crawlRes.workEmails.slice(0, 3).join(', ')}]`
    );
    if (crawlRes.ok) loadedAnyWeb = true;
  }
  assert.equal(loadedAnyWeb, true, 'It nhat 1/3 website doanh nghiep that phai truy cap thanh cong');
  console.log('5. PASS: Da truy cap thu website doanh nghiep that & cao trang con thanh cong.');

  // Quick sanity check on fetchHtmlSmart timeout/redirects export usage
  assert.equal(typeof fetchHtmlSmart, 'function');

  // 6. Round-trip Multi-Machine Excel (.xlsx) & CSV Smart Merge + Safe Rollback Isolation Test
  const [sitesBefore, emailsBefore, existingLiveRow] = await Promise.all([
    prisma.businessSite.count(),
    prisma.businessGmail.count(),
    prisma.businessGmail.findFirst({ where: { verifyStatus: 'LIVE' } }),
  ]);

  const xlsxHeaders = [
    'Địa chỉ Email',
    'Loại Email',
    'Tên miền Email',
    'Trạng thái xác thực',
    'Ghi chú máy chủ Mail',
    'Tên doanh nghiệp',
    'Khu vực',
    'Danh mục ngành nghề',
    'Số điện thoại',
    'Địa chỉ',
    'Website doanh nghiệp',
    'Trang nguồn tìm thấy',
  ];

  const xlsxSampleBuf = buildSimpleXlsxBuffer(xlsxHeaders, [
    [
      'roundtrip.corp.test@baobitest9988.vn',
      'Email doanh nghiệp',
      'baobitest9988.vn',
      'SỐNG 100% (250 OK)',
      '250 OK test',
      'Công Ty Bao Bì Test 9988',
      'TP. Hồ Chí Minh',
      'Xây dựng & Kiến trúc',
      '0909888777',
      'Quận 1, TP.HCM',
      'https://baobitest9988.vn',
      'https://baobitest9988.vn/lien-he',
    ],
    [
      'roundtrip.gmail.9988@gmail.com',
      'Gmail',
      'gmail.com',
      'Chưa kiểm tra',
      '',
      'Xưởng Cơ Khí Test 9988',
      'Tây Ninh',
      'Công nghệ & Phần mềm',
      '',
      'Đức Hòa, Tây Ninh',
      'https://cokhitest9988.vn',
      'https://cokhitest9988.vn/contact',
    ],
    ...(existingLiveRow
      ? [
          [
            existingLiveRow.email,
            'Gmail',
            existingLiveRow.emailDomain,
            'Chưa kiểm tra',
            '',
            existingLiveRow.companyName,
            existingLiveRow.regionName,
            existingLiveRow.categoryName,
            existingLiveRow.phone || '0900000000',
            existingLiveRow.address || '',
            existingLiveRow.websiteUrl || '',
            existingLiveRow.foundOnUrl,
          ],
        ]
      : []),
  ]);

  const csvRows = [
    'email,company,region,phone,website,status',
    'round.trip.gmail.9988@gmail.com,Xưởng Cơ Khí Test 9988,Tây Ninh,0911222333,https://cokhitest9988.vn,LIVE 250 OK',
  ].join('\r\n');

  const uploadFiles = [
    { fileName: 'may2_test.xlsx', buffer: xlsxSampleBuf },
    { fileName: 'may3_test.csv', buffer: Buffer.from('\uFEFF' + csvRows, 'utf8') },
  ];

  let batchId1: string | null = null;
  let batchId2: string | null = null;
  try {
    const dryRun = await previewMultiMachineImport(uploadFiles, { markWebsitesCrawled: true });
    assert.equal(dryRun.newTotal, 2, 'Phai nhan dien 2 email moi (1 Corporate + 1 Gmail)');
    assert.equal(dryRun.newCorporate, 1);
    assert.equal(dryRun.newGmail, 1);
    assert.equal(dryRun.intraFileMerged, 1, 'Phai hop nhat trung Gmail bo dau cham giua XLSX va CSV');

    const commit1 = await commitMultiMachineImport(uploadFiles, {
      sourceMachineName: 'TEST-MAY-02',
      markWebsitesCrawled: true,
    });
    batchId1 = commit1.batchId;
    assert.equal(commit1.createdCount, 2);

    // Verify intra-file merged row got upgraded to LIVE and received phone 0911222333 from CSV
    const mergedGmail = await prisma.businessGmail.findUnique({
      where: { canonicalGmail: 'roundtripgmail9988@gmail.com' },
    });
    assert.ok(mergedGmail);
    assert.equal(mergedGmail.verifyStatus, 'LIVE');
    assert.equal(mergedGmail.phone, '0911222333');
    assert.equal(mergedGmail.batchId, batchId1);

    // Verify existing LIVE row on main machine was NOT downgraded to UNVERIFIED
    if (existingLiveRow) {
      const stillLive = await prisma.businessGmail.findUnique({
        where: { id: existingLiveRow.id },
      });
      assert.equal(stillLive?.verifyStatus, 'LIVE');
      assert.equal(stillLive?.batchId, existingLiveRow.batchId);
    }

    // Second import attempting to downgrade roundtrip.corp.test@baobitest9988.vn -> UNVERIFIED
    const downgradeCsv = Buffer.from(
      '\uFEFFemail,company,status\r\nroundtrip.corp.test@baobitest9988.vn,Công Ty Bao Bì Test 9988,UNVERIFIED\r\nsecond.only@baobisecond99.vn,Công Ty Second 99,UNVERIFIED',
      'utf8'
    );
    const commit2 = await commitMultiMachineImport(
      [{ fileName: 'may4_downgrade_check.csv', buffer: downgradeCsv }],
      { sourceMachineName: 'TEST-MAY-04', markWebsitesCrawled: true }
    );
    batchId2 = commit2.batchId;

    const corpAfter2 = await prisma.businessGmail.findUnique({
      where: { canonicalGmail: 'roundtrip.corp.test@baobitest9988.vn' },
    });
    assert.equal(corpAfter2?.verifyStatus, 'LIVE', 'Khong duoc ghi de lui tu LIVE ve UNVERIFIED');
    assert.equal(corpAfter2?.batchId, batchId1, 'Phai giu nguyen batchId goc khi import trung');
  } finally {
    if (batchId2) {
      await executeBatchRollback(batchId2).catch(() => {});
      await prisma.scrapeBatch.delete({ where: { id: batchId2 } }).catch(() => {});
    }
    if (batchId1) {
      await executeBatchRollback(batchId1).catch(() => {});
      await prisma.scrapeBatch.delete({ where: { id: batchId1 } }).catch(() => {});
    }
  }

  const [sitesAfter, emailsAfter] = await Promise.all([
    prisma.businessSite.count(),
    prisma.businessGmail.count(),
  ]);
  assert.equal(sitesAfter, sitesBefore, 'BusinessSite count phai giu nguyen 100% sau test & rollback');
  assert.equal(emailsAfter, emailsBefore, 'BusinessGmail count phai giu nguyen 100% sau test & rollback');
  console.log(
    `6. PASS: Round-trip XLSX/CSV Smart Merge, chong ha bac LIVE & Rollback an toan (${sitesAfter} DN, ${emailsAfter} Email nguyen ven 100%).`
  );

  // 7. Turbo Streaming: SQLite WAL, DNS Fast-Fail, PDF 0-byte abort, 220KB cap, Early-Exit & 3-Lane Overlap
  const walMode = await ensureSqliteWalMode();
  assert.equal(walMode, 'wal', 'SQLite WAL mode phai duoc kich hoat');

  clearDnsAliveCache();
  const dnsDeadStart = Date.now();
  const dnsDeadRes = await fastFetchHtml('https://nonexistent-turbo-test-99887766.vn', {
    dnsTimeoutMs: 1200,
  });
  const dnsDeadMs = Date.now() - dnsDeadStart;
  assert.equal(dnsDeadRes.ok, false);
  assert.equal(dnsDeadRes.skipReason, 'DNS_DEAD');
  assert.ok(dnsDeadMs < 1800, `DNS Fast-Fail phai huy duoi 1800ms (thuc te ${dnsDeadMs}ms)`);

  const mockServer = http.createServer((req, res) => {
    if (req.url === '/big.pdf') {
      res.writeHead(200, { 'Content-Type': 'application/pdf' });
      res.end(Buffer.alloc(512 * 1024, 65));
      return;
    }
    if (req.url === '/huge.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      const headHtml = '<html><body><p>sales@hugecorp9988.vn</p>';
      const pad = 'x'.repeat(500 * 1024);
      res.end(headHtml + pad + '</body></html>');
      return;
    }
    if (req.url === '/home-with-email') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        '<html><body><a href="/lien-he">Lien he</a><p>Email: cto@earlyexit99.vn</p></body></html>'
      );
      return;
    }
    if (req.url === '/home-no-email') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        '<html><body><a href="/lien-he">Lien he</a><a href="/bao-mat">Chinh sach bao mat</a></body></html>'
      );
      return;
    }
    if (req.url === '/home-generic-email') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        '<html><body><a href="/lien-he-gmail">Lien he</a><p>Email: info@contactfirst99.vn</p></body></html>'
      );
      return;
    }
    if (req.url === '/home-infor-vanphong') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        '<html><body><a href="/lien-he-gmail">Lien he</a><p>infor@generic-only99.vn | vanphong@generic-only99.vn</p></body></html>'
      );
      return;
    }
    if (req.url === '/lien-he-gmail') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><body><p>Giam doc: giamdoc.contactfirst99@gmail.com</p></body></html>');
      return;
    }
    if (req.url === '/lien-he') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><body><p>Lien he qua email info@earlyexit99.vn</p></body></html>');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<html><body>Empty</body></html>');
  });

  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
  try {
    const addr = mockServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;

    const pdfRes = await fastFetchHtml(`${base}/big.pdf`);
    assert.equal(pdfRes.ok, false);
    assert.equal(pdfRes.bytesRead, 0, 'Tep PDF phai bi huy sau 0 byte body');
    assert.ok(pdfRes.skipReason?.startsWith('NON_HTML'));

    const hugeRes = await fastFetchHtml(`${base}/huge.html`, { maxBytes: 220 * 1024 });
    assert.equal(hugeRes.ok, true);
    assert.ok(hugeRes.bytesRead <= 220 * 1024, 'Stream HTML phai cat som khong qua 220KB');
    assert.ok(hugeRes.body.includes('sales@hugecorp9988.vn'));

    const earlyHome = await crawlSiteWithEarlyExit(`${base}/home-with-email`, {
      earlyExitOnEmail: true,
      contactFirstCrawl: false,
    });
    assert.equal(earlyHome.ok, true);
    assert.equal(earlyHome.subpagesScanned, 0, 'Early-Exit phai dung ngay tai trang chu khi co Email');
    assert.ok(earlyHome.allEmails.some((e) => e.email === 'cto@earlyexit99.vn'));

    const contactFirstFound = await crawlSiteWithEarlyExit(`${base}/home-generic-email`, {
      earlyExitOnEmail: true,
      contactFirstCrawl: true,
    });
    assert.equal(contactFirstFound.ok, true);
    assert.ok(
      contactFirstFound.subpagesScanned >= 1,
      'Contact-First phai mo trang /lien-he khi trang chu chi co info@'
    );
    assert.ok(
      contactFirstFound.allEmails.some((e) => e.email === 'giamdoc.contactfirst99@gmail.com'),
      'Contact-First phai bat duoc @gmail.com tu trang /lien-he'
    );

    const genericInforFound = await crawlSiteWithEarlyExit(`${base}/home-infor-vanphong`, {
      earlyExitOnEmail: true,
      contactFirstCrawl: true,
    });
    assert.equal(genericInforFound.ok, true);
    assert.ok(
      genericInforFound.subpagesScanned >= 1,
      'Trang chu chi co infor@/vanphong@ khong duoc dung o 0 trang con'
    );
    assert.ok(
      genericInforFound.allEmails.some((e) => e.email === 'giamdoc.contactfirst99@gmail.com')
    );

    const subpageFound = await crawlSiteWithEarlyExit(`${base}/home-no-email`, {
      earlyExitOnEmail: true,
    });
    assert.equal(subpageFound.ok, true);
    assert.ok(subpageFound.allEmails.some((e) => e.email === 'info@earlyexit99.vn'));
  } finally {
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  }

  // Rolling queue producer-consumer overlap proof
  let lane2FirstRunAt = 0;
  let lane1DoneAt = 0;
  const processedSeq: number[] = [];
  const q = new DynamicWorkerQueue<number>(
    async (n) => {
      if (lane2FirstRunAt === 0) lane2FirstRunAt = Date.now();
      await sleep(10);
      processedSeq.push(n);
    },
    { concurrency: 4 }
  );
  q.pushMany([1, 2]);
  await sleep(60);
  q.pushMany([3, 4]);
  lane1DoneAt = Date.now();
  q.markProducerDone();
  await q.waitIdle();
  assert.equal(processedSeq.length, 4);
  assert.ok(
    lane2FirstRunAt > 0 && lane2FirstRunAt <= lane1DoneAt,
    'Lan 2 phai bat dau xu ly goi dau truoc khi Lan 1 ket thuc'
  );

  console.log(
    `7. PASS: Turbo Streaming (SQLite WAL=${walMode}, DNS Fast-Fail=${dnsDeadMs}ms, PDF 0-byte abort, 220KB cap, Early-Exit & 3-Lane Overlap).`
  );

  // 8. Asymmetric tv247OriginGate, HTTP 502 Exponential Backoff + Connection: close & URL Pagination
  const normPageUrl = buildNormalizedTv247PageUrl(
    'https://trangvang247.com/tim-kiem?province=ho-chi-minh&category=xay-dung',
    4
  );
  assert.equal(
    normPageUrl,
    'https://trangvang247.com/tim-kiem?province=ho-chi-minh&category=xay-dung&page=4'
  );
  assert.equal((normPageUrl.match(/\?/g) || []).length, 1);

  tv247OriginGate.resetThrottleForTest();
  tv247OriginGate.setMode('SINGLE_MACHINE');
  let curActive1 = 0;
  let maxActive1 = 0;
  await Promise.all(
    Array.from({ length: 8 }, () =>
      tv247OriginGate.schedule(
        async () => {
          curActive1 += 1;
          if (curActive1 > maxActive1) maxActive1 = curActive1;
          await sleep(15);
          curActive1 -= 1;
        },
        { minDelayOverrideMs: 5, maxDelayOverrideMs: 10 }
      )
    )
  );
  assert.ok(maxActive1 <= 4, `SINGLE_MACHINE khong duoc vuot qua 4 luong (thuc te ${maxActive1})`);

  tv247OriginGate.setMode('MULTI_MACHINE_SAFE');
  let curActive2 = 0;
  let maxActive2 = 0;
  await Promise.all(
    Array.from({ length: 6 }, () =>
      tv247OriginGate.schedule(
        async () => {
          curActive2 += 1;
          if (curActive2 > maxActive2) maxActive2 = curActive2;
          await sleep(15);
          curActive2 -= 1;
        },
        { minDelayOverrideMs: 5, maxDelayOverrideMs: 10 }
      )
    )
  );
  assert.equal(maxActive2, 1, `MULTI_MACHINE_SAFE phai khoa cung 1 luong (thuc te ${maxActive2})`);

  tv247OriginGate.resetThrottleForTest();
  tv247OriginGate.setMode('SINGLE_MACHINE');

  const recordedConnections: string[] = [];
  let attemptCounter = 0;
  const gatewayServer = http.createServer((req, res) => {
    attemptCounter += 1;
    recordedConnections.push(String(req.headers.connection || ''));
    if (attemptCounter <= 2) {
      res.writeHead(502, { 'Content-Type': 'text/html' });
      res.end('<html><body>502 Bad Gateway</body></html>');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, attempt: attemptCounter }));
  });

  await new Promise<void>((resolve) => gatewayServer.listen(0, '127.0.0.1', () => resolve()));
  try {
    const addr = gatewayServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const retryLogs: string[] = [];

    const res502 = await fetchTv247Resilient(`http://127.0.0.1:${port}/api/search?page=2`, {
      expectJson: true,
      maxRetries: 4,
      retryDelaysMs: [25, 40, 60, 80],
      minGateDelayOverrideMs: 5,
      maxGateDelayOverrideMs: 10,
      onRetryLog: (msg) => retryLogs.push(msg),
    });

    assert.equal(res502.ok, true);
    assert.equal(res502.status, 200);
    assert.equal(res502.attempts, 3, 'Phai thanh cong o lan thu 3 sau 2 lan 502');
    assert.equal(res502.usedConnectionClose, true);
    assert.equal(res502.upstreamOverloaded, true);
    assert.equal(recordedConnections[1], 'close', 'Lan retry 1 phai ep Connection: close');
    assert.equal(recordedConnections[2], 'close', 'Lan retry 2 phai ep Connection: close');
    assert.ok(retryLogs.length === 2, 'Phai ghi 2 dong log retry 502');

    const gateState = tv247OriginGate.getState();
    assert.equal(gateState.isThrottled, true, 'Sau khi gap 502 phai bat Adaptive Throttling');
    assert.equal(gateState.effectiveConcurrency, 1, 'Sau khi gap 502 phai ha concurrency ve 1');
  } finally {
    tv247OriginGate.resetThrottleForTest();
    tv247OriginGate.setMode('SINGLE_MACHINE');
    await new Promise<void>((resolve) => gatewayServer.close(() => resolve()));
  }

  const [finalSitesCount, finalEmailsCount] = await Promise.all([
    prisma.businessSite.count(),
    prisma.businessGmail.count(),
  ]);
  assert.equal(finalSitesCount, sitesBefore);
  assert.equal(finalEmailsCount, emailsBefore);

  console.log(
    `8. PASS: TV247 Anti-502 (Single=${maxActive1}<=4, Multi=${maxActive2}==1, 502 Backoff + Connection: close + Adaptive Throttle + DB intact ${finalSitesCount}/${finalEmailsCount}).`
  );

  // 9. Entity-Email Coherence Guard, Multi-Machine Import Blocking & Live DB Dry-Run Audit
  const c1 = evaluateEntityEmailCoherence({
    email: 'toasoan.mtcsth@gmail.com',
    emailType: 'GMAIL',
    emailDomain: 'gmail.com',
    companyName: 'Công ty TNHH dệt nhuộm Thịnh Phát',
  });
  assert.equal(c1.severity, 'HARD_MISMATCH');

  const c2 = evaluateEntityEmailCoherence({
    email: 'banbientap.thvpl@gmail.com',
    emailType: 'GMAIL',
    emailDomain: 'gmail.com',
    companyName: 'Công ty TNHH dệt nhuộm Thịnh Phát',
  });
  assert.equal(c2.severity, 'HARD_MISMATCH');

  const c3 = evaluateEntityEmailCoherence({
    email: 'info@sikido.vn',
    emailType: 'CORPORATE',
    emailDomain: 'sikido.vn',
    companyName: 'Công ty TNHH Bao Bì An Khang',
    cleanCompanyDomain: 'baobiankhang.com',
  });
  assert.equal(c3.severity, 'HARD_MISMATCH');

  const c4 = evaluateEntityEmailCoherence({
    email: 'detnhuomthinhphat@gmail.com',
    emailType: 'GMAIL',
    emailDomain: 'gmail.com',
    companyName: 'Công ty TNHH dệt nhuộm Thịnh Phát',
    foundOnUrl: 'https://trangvang247.com/doanh-nghiep/det-nhuom-thinh-phat',
    foundOrigin: 'TV247_DIRECT',
  });
  assert.equal(c4.severity, 'OK');

  const c5 = evaluateEntityEmailCoherence({
    email: 'nguyenvanan1980@gmail.com',
    emailType: 'GMAIL',
    emailDomain: 'gmail.com',
    companyName: 'Công ty TNHH dệt nhuộm Thịnh Phát',
    cleanCompanyDomain: 'detnhuomthinhphat.com',
    foundOnUrl: 'https://detnhuomthinhphat.com/lien-he',
    foundOrigin: 'COMPANY_WEBSITE',
  });
  assert.equal(c5.severity, 'OK');
  assert.equal(c5.auditBucket, 'LOCAL_MATCH_OK');

  // 6 real user examples verification
  const real1 = evaluateEntityEmailCoherence({
    email: 'mtvhoathao@gmail.com',
    emailType: 'GMAIL',
    emailDomain: 'gmail.com',
    companyName: 'Công ty TNHH MTV HOA THAO',
    foundOnUrl: 'https://hosocongty.vn/cong-ty-tnhh-mtv-hoa-thao',
    foundOrigin: 'MULTI_MACHINE_IMPORT',
  });
  assert.equal(real1.auditBucket, 'LOCAL_MATCH_OK', 'mtvhoathao phai khop MTV HOA THAO');

  const real2 = evaluateEntityEmailCoherence({
    email: 'quocham@gmail.com',
    emailType: 'GMAIL',
    emailDomain: 'gmail.com',
    companyName: 'Công ty TNHH Quốc Hâm',
    foundOnUrl: 'https://masothue.com/quoc-ham',
    foundOrigin: 'MULTI_MACHINE_IMPORT',
  });
  assert.equal(real2.auditBucket, 'LOCAL_MATCH_OK', 'quocham phai khop Quoc Ham');

  const real3 = evaluateEntityEmailCoherence({
    email: 'qcqatest.sieuviet@gmail.com',
    emailType: 'GMAIL',
    emailDomain: 'gmail.com',
    companyName: 'Tuyển Nhân Viên Kho',
    foundOrigin: 'MULTI_MACHINE_IMPORT',
  });
  assert.equal(real3.auditBucket, 'CONFIRMED_JUNK', 'qcqatest.sieuviet phai vao CONFIRMED_JUNK');

  const real4 = evaluateEntityEmailCoherence({
    email: 'chenshijie2015@gmail.com',
    emailType: 'GMAIL',
    emailDomain: 'gmail.com',
    companyName: 'Công ty TNHH MTV HOA THAO',
    foundOrigin: 'MULTI_MACHINE_IMPORT',
  });
  assert.equal(real4.auditBucket, 'NEEDS_GOOGLE_CHECK', 'chenshijie2015 phai vao NEEDS_GOOGLE_CHECK');

  const real5 = evaluateEntityEmailCoherence({
    email: 'sonjonux.com@gmail.com',
    emailType: 'GMAIL',
    emailDomain: 'gmail.com',
    companyName: 'Công Ty TNHH Một Thành Viên Tường Danh Long An',
    foundOrigin: 'MULTI_MACHINE_IMPORT',
  });
  assert.equal(real5.auditBucket, 'NEEDS_GOOGLE_CHECK', 'sonjonux phai vao NEEDS_GOOGLE_CHECK');

  const real6 = evaluateEntityEmailCoherence({
    email: 'vkdthaisonduchoa@gmail.com',
    emailType: 'GMAIL',
    emailDomain: 'gmail.com',
    companyName: 'CÔNG TY TNHH TM SX DV SƠN ĐỨC',
    foundOrigin: 'MULTI_MACHINE_IMPORT',
  });
  assert.equal(real6.auditBucket, 'NEEDS_GOOGLE_CHECK', 'vkdthaisonduchoa phai vao NEEDS_GOOGLE_CHECK');

  const real7 = evaluateEntityEmailCoherence({
    email: 'quangthanh.namson@gmail.com',
    emailType: 'GMAIL',
    emailDomain: 'gmail.com',
    companyName: 'Công ty TNHH Bảo hộ lao động Nam Sơn',
    foundOrigin: 'MULTI_MACHINE_IMPORT',
  });
  assert.equal(real7.auditBucket, 'LOCAL_MATCH_OK', 'quangthanh.namson phai khop Nam Son');

  assert.equal(isValidRawGeminiApiKey('••••••••••••••••'), false, 'Masked dots key phai bi tu choi');
  assert.equal(
    isValidRawGeminiApiKey('AIza...mask*12345678901234567890123456'),
    false,
    'Key chua dau sao hoac ngan/ky tu la phai bi tu choi'
  );
  assert.equal(
    isValidRawGeminiApiKey('AIzaSyD123456789012345678901234567890'),
    true,
    'Key AIza hop le phai duoc chap nhan'
  );
  const resolvedMasked = await resolveValidGeminiApiKey('••••••••••••••••');
  assert.ok(
    ['DB', 'ENV', 'NONE'].includes(resolvedMasked.source),
    'Khong duoc luu de chuoi masked len DB'
  );

  const searchPayload = buildGeminiGeneratePayload('test prompt', true) as {
    tools?: unknown[];
    generationConfig?: Record<string, unknown>;
  };
  assert.ok(Array.isArray(searchPayload.tools) && searchPayload.tools.length === 1);
  assert.equal(
    searchPayload.generationConfig?.responseMimeType,
    undefined,
    'Khong duoc gui responseMimeType khi bat google_search'
  );

  const semanticPayload = buildGeminiGeneratePayload('test prompt', false) as {
    tools?: unknown[];
    generationConfig?: Record<string, unknown>;
  };
  assert.equal(semanticPayload.tools, undefined);
  assert.equal(semanticPayload.generationConfig?.responseMimeType, 'application/json');

  const robustParsed = extractJsonArrayRobust<{ id: string; verdict: string; reason: string }>(
    'Kết quả tìm kiếm [nguồn 1]:\n```json\n[{"id":"1","verdict":"VERIFIED_MATCH","reason":"ok"}]\n```'
  );
  assert.equal(robustParsed.length, 1);
  assert.equal(robustParsed[0]?.verdict, 'VERIFIED_MATCH');

  assert.equal(isRetiredOrUnsupportedModel('models/gemini-2.5-flash-lite'), true);
  assert.equal(isRetiredOrUnsupportedModel('gemini-2.5-flash'), true);
  assert.equal(isRetiredOrUnsupportedModel('models/gemini-2.0-flash'), true);
  assert.equal(isRetiredOrUnsupportedModel('gemini-1.5-pro'), true);
  assert.equal(isRetiredOrUnsupportedModel('models/gemini-3.5-flash-lite'), false);
  assert.equal(isRetiredOrUnsupportedModel('gemini-3.8-flash'), false);
  assert.equal(isRetiredOrUnsupportedModel('gemini-3.5-flash-thinking'), false);
  assert.equal(rankGeminiModelScore('gemini-2.5-flash'), -1);
  assert.ok(
    rankGeminiModelScore('gemini-3.5-flash-lite') > rankGeminiModelScore('gemini-3.8-flash'),
    'gemini-3.5-flash-lite phai duoc uu tien cao nhat cho kiem toan'
  );
  assert.equal(
    extractSuggestedModelFromError(
      'This model models/gemini-2.5-flash-lite is no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite for the latest features and improvements.',
      'gemini-2.5-flash-lite'
    ),
    'gemini-3.5-flash-lite'
  );

  const parsedFence = parseGeminiJsonSafely<{ results: Array<{ id: string; verdict: string }> }>({
    candidates: [
      {
        content: {
          parts: [
            { text: 'Kết quả đối chiếu Google:\n```json\n{"results":[{"id":"1","verdict":"VERIFIED_MATCH"}]}\n```' },
          ],
        },
      },
    ],
  });
  assert.equal(parsedFence.results[0]?.verdict, 'VERIFIED_MATCH');

  for (const nonComp of [
    'https://gmail.com',
    'https://thuvienphapluat.vn/doanh-nghiep',
    'https://masothue.com/110011',
    'https://vnexpress.net/tin-tuc',
    'https://sikido.vn',
    'https://dangkykinhdoanh.gov.vn',
  ]) {
    const san = sanitizeOfficialCompanyWebsite(nonComp);
    assert.equal(san.cleanDomain, null, `${nonComp} khong duoc phep coi la website cong ty`);
  }

  const mismatchCsv = Buffer.from(
    [
      '\uFEFFĐịa chỉ Email,Tên doanh nghiệp,Website doanh nghiệp,Trang nguồn tìm thấy',
      'toasoan.mtcsth@gmail.com,Công ty TNHH dệt nhuộm Thịnh Phát,gmail.com,https://moitruong.net.vn',
      'banbientap.thvpl@gmail.com,Công ty TNHH dệt nhuộm Thịnh Phát,thuvienphapluat.vn,https://thuvienphapluat.vn',
      'lienhe.thinhphat9999@gmail.com,Công ty TNHH dệt nhuộm Thịnh Phát,https://detnhuomthinhphat.com,https://detnhuomthinhphat.com/lien-he',
    ].join('\r\n'),
    'utf8'
  );
  const importAuditPreview = await previewMultiMachineImport([
    { fileName: 'test_mismatch_block.csv', buffer: mismatchCsv },
  ]);
  assert.equal(importAuditPreview.blockedMismatchCount, 2, 'Phai chan dung 2 dong toasoan & banbientap');
  assert.equal(importAuditPreview.newTotal, 1, 'Phai giu lai 1 dong Gmail hop le');

  const auditScan = await scanDatabaseMismatches();
  const [afterAuditSites, afterAuditEmails] = await Promise.all([
    prisma.businessSite.count(),
    prisma.businessGmail.count(),
  ]);
  assert.equal(afterAuditSites, sitesBefore);
  assert.equal(afterAuditEmails, emailsBefore);

  console.log(
    `9. PASS: Entity-Email Guard & Google Audit Dry-Run (${auditScan.totalScanned} Email -> CONFIRMED_JUNK=${auditScan.confirmedJunkCount}, NEEDS_GOOGLE_CHECK=${auditScan.needsGoogleCheckCount}, GOOGLE_VERIFIED=${auditScan.googleVerifiedCount}, GOOGLE_RENAME=${auditScan.googleRenameCount}, DB intact ${afterAuditSites}/${afterAuditEmails}).`
  );
  for (const sample of auditScan.confirmedJunkItems.slice(0, 6)) {
    console.log(`   -> [CONFIRMED_JUNK] ${sample.email} | ${sample.companyName} | ${sample.reason}`);
  }
  for (const sample of auditScan.needsGoogleCheckItems.slice(0, 6)) {
    console.log(`   -> [NEEDS_GOOGLE_CHECK] ${sample.email} | ${sample.companyName} | ${sample.reason}`);
  }

  // 10. Multi-source B2B (TrangVangVietNam + CongDongDoanhNghiep + Directory Guard + Live VBC Preview)
  const junkTvvn = evaluateEntityEmailCoherence({
    email: 'contact@trangvangvietnam.com',
    emailType: 'CORPORATE',
    emailDomain: 'trangvangvietnam.com',
    companyName: 'Công ty TNHH Bao Bì Á Châu',
    foundOrigin: 'TVVN_DIRECT',
  });
  assert.equal(junkTvvn.auditBucket, 'CONFIRMED_JUNK');

  const junkVbc = evaluateEntityEmailCoherence({
    email: 'cddoanhnghiepvietnam@gmail.com',
    emailType: 'GMAIL',
    emailDomain: 'gmail.com',
    companyName: 'Công ty TNHH Dịch vụ Bảo vệ Bách Thắng',
    foundOrigin: 'CDDN_AUTH_DIRECT',
  });
  assert.equal(junkVbc.auditBucket, 'CONFIRMED_JUNK');

  const validTvvn = evaluateEntityEmailCoherence({
    email: 'kinhdoanh.achau@gmail.com',
    emailType: 'GMAIL',
    emailDomain: 'gmail.com',
    companyName: 'Công ty TNHH Bao Bì Á Châu',
    foundOrigin: 'TVVN_DIRECT',
  });
  assert.equal(validTvvn.auditBucket, 'LOCAL_MATCH_OK');

  const validCddn = evaluateEntityEmailCoherence({
    email: 'hanhchinh.bachthang@gmail.com',
    emailType: 'GMAIL',
    emailDomain: 'gmail.com',
    companyName: 'Công ty TNHH Dịch vụ Bảo vệ Bách Thắng',
    foundOrigin: 'CDDN_AUTH_DIRECT',
  });
  assert.equal(validCddn.auditBucket, 'LOCAL_MATCH_OK');

  for (const dirUrl of [
    'https://congdongdoanhnghiep.vn/doanh-nghiep/test',
    'https://yellowpages.com.vn/test',
    'https://niengiamtrangvang.com/test',
  ]) {
    assert.equal(sanitizeOfficialCompanyWebsite(dirUrl).cleanDomain, null);
  }

  // Test TrangVangVietNam URL & HTML parsers (including Cloudflare XOR email + hotline filtering)
  assert.equal(
    parseTrangVangVietNamUrl('https://trangvangvietnam.com/psearch/email.html?page=3').page,
    3
  );
  assert.equal(
    isTvvnCloudflareBlocked(403, '<title>Attention Required! | Cloudflare</title>'),
    true
  );

  // Encode "ketoan.baobiminhanh@gmail.com" with XOR key 0x2a
  const rawPlainEmail = 'ketoan.baobiminhanh@gmail.com';
  let tvvnCfHex = '2a';
  for (let idx = 0; idx < rawPlainEmail.length; idx += 1) {
    tvvnCfHex += (rawPlainEmail.charCodeAt(idx) ^ 0x2a).toString(16).padStart(2, '0');
  }
  const tvvnSampleListHtml = `
    <html><body>
      <div class="w-100 h-auto shadow">
        <a href="/listings/1187999/cong-ty-bao-bi-minh-anh.html">Công Ty TNHH Bao Bì Minh Anh</a>
        <div>Địa chỉ: Lô B2, KCN Tân Đức, Đức Hòa, Long An</div>
        <div>Điện thoại: 0272 377 8899</div>
        <a href="https://baobiminhanh.vn">baobiminhanh.vn</a>
        <a href="/cdn-cgi/l/email-protection" data-cfemail="${tvvnCfHex}">[email protected]</a>
        <a href="mailto:contact@trangvangvietnam.com">Hotline TVVN</a>
      </div>
      <footer>CÔNG TY CỔ PHẦN CÔNG NGHỆ VÀ THÔNG TIN DOANH NGHIỆP VIỆT - contact@trangvangvietnam.com</footer>
      <a href="/psearch/email.html?page=2">Trang 2</a>
    </body></html>
  `;
  const tvvnParsedList = parseTvvnListingCardsHtml(
    tvvnSampleListHtml,
    'https://trangvangvietnam.com/psearch/email.html?page=1'
  );
  assert.equal(tvvnParsedList.items.length, 1);
  assert.equal(tvvnParsedList.hasNextPage, true);
  assert.equal(tvvnParsedList.items[0]?.cleanDomain, 'baobiminhanh.vn');
  assert.ok(
    tvvnParsedList.items[0]?.directGmails.some((g) => g.email === 'ketoan.baobiminhanh@gmail.com')
  );
  assert.ok(
    !tvvnParsedList.items[0]?.directWorkEmails.includes('contact@trangvangvietnam.com'),
    'Phai loai sach contact@trangvangvietnam.com'
  );

  const tvvnDet = parseTvvnDetailHtml(
    `<html><body><h1>Công Ty TNHH Bao Bì Minh Anh</h1>
      <a href="https://yellowpages.com.vn/test">YP</a>
      <a href="https://baobiminhanh.vn">Website</a>
      <a href="mailto:sales.minhanh@gmail.com">sales.minhanh@gmail.com</a>
      <footer>contact@trangvangvietnam.com</footer></body></html>`,
    'https://trangvangvietnam.com/listings/1187999/cong-ty-bao-bi-minh-anh.html'
  );
  assert.equal(tvvnDet.cleanDomain, 'baobiminhanh.vn');
  assert.ok(tvvnDet.directGmails.some((g) => g.email === 'sales.minhanh@gmail.com'));

  // Test VBC parsers (locked vs unlocked, cookie normalize, pagination ?trang=N, footer removal)
  assert.equal(
    normalizeCookieHeaderInput('Cookie: sid=abc;\n next-auth=xyz '),
    'sid=abc; next-auth=xyz'
  );
  assert.equal(parseCddnUrl('https://congdongdoanhnghiep.vn/ma-so-thue?kv=Hồ Chí Minh&trang=4').page, 4);

  const cddnListParsed = parseCddnListHtml(
    `<main>
      <a href="/doanh-nghiep/dich-vu-bao-ve-bach-thang">Bách Thắng</a>
      <a href="/doanh-nghiep?trang=2">Trang 2</a>
    </main><footer><a href="mailto:cddoanhnghiepvietnam@gmail.com">Mail</a></footer>`,
    'https://congdongdoanhnghiep.vn/doanh-nghiep?trang=1'
  );
  assert.equal(cddnListParsed.profileUrls.length, 1);
  assert.equal(cddnListParsed.hasNextPage, true);

  const cddnLockedProf = parseCddnProfileHtml(
    `<main><h1>Công ty TNHH Dịch vụ Bảo vệ Bách Thắng</h1>
      <ul class="pf-contact">
        <li><small>Website</small><a href="https://baovebachthang.vn/">baovebachthang.vn</a></li>
        <li><small>Email</small><span class="locked">••••@<!-- -->gmail.com</span></li>
      </ul>
      <div class="op-lock">Đăng nhập để xem đầy đủ thông tin liên hệ.</div>
    </main>
    <footer class="site-footer"><a href="mailto:cddoanhnghiepvietnam@gmail.com">Support</a></footer>`,
    'https://congdongdoanhnghiep.vn/doanh-nghiep/dich-vu-bao-ve-bach-thang'
  );
  assert.equal(cddnLockedProf.isEmailLocked, true);
  assert.equal(cddnLockedProf.maskedEmailDomain, 'gmail.com');
  assert.equal(cddnLockedProf.cleanDomain, 'baovebachthang.vn');
  assert.equal(cddnLockedProf.directGmails.length, 0);

  const cddnUnlockedProf = parseCddnProfileHtml(
    `<main><h1>Công ty TNHH Dịch vụ Bảo vệ Bách Thắng</h1>
      <ul class="pf-contact">
        <li><small>Website</small><a href="https://baovebachthang.vn/">baovebachthang.vn</a></li>
        <li><small>Email</small><a href="mailto:baovebachthang.vn@gmail.com">baovebachthang.vn@gmail.com</a></li>
      </ul>
    </main>
    <footer class="site-footer"><a href="mailto:cddoanhnghiepvietnam@gmail.com">Support</a></footer>`,
    'https://congdongdoanhnghiep.vn/doanh-nghiep/dich-vu-bao-ve-bach-thang'
  );
  assert.equal(cddnUnlockedProf.isEmailLocked, false);
  assert.deepEqual(
    cddnUnlockedProf.directGmails.map((g) => g.email),
    ['baovebachthang.vn@gmail.com']
  );

  // Live read-only checks against both new sites (zero DB mutations)
  const [liveTvvnHealth, liveCddnHealth, liveCddnPreview] = await Promise.all([
    checkTvvnHealth(),
    checkCddnHealth(),
    previewCddn({ provinceSlug: 'CDDN_REGION_ho-chi-minh' }),
  ]);
  assert.ok(['ONLINE', 'SLOW', 'CLOUDFLARE_BLOCKED', 'OFFLINE', 'UPSTREAM_502'].includes(liveTvvnHealth.status));
  assert.equal(liveCddnHealth.status, 'ONLINE');
  assert.ok(liveCddnPreview.items.length >= 1, 'Preview VBC phai tra ve it nhat 1 ho so that');
  for (const item of liveCddnPreview.items) {
    assert.ok(
      !item.directoryGmails.some((g) => g.email === 'cddoanhnghiepvietnam@gmail.com'),
      'Khong bao gio ro ri cddoanhnghiepvietnam@gmail.com'
    );
  }

  // Live HTTP 0 elimination checks + strict source isolation + Chrome 9222 lock-down
  const [cddnHomeRes, cddnHcmRes, tvvnHomeRes, tvvnEmailRes] = await Promise.all([
    fetchDirectoryHtmlResilient('https://congdongdoanhnghiep.vn/doanh-nghiep'),
    fetchDirectoryHtmlResilient('https://congdongdoanhnghiep.vn/doanh-nghiep-tai/ho-chi-minh'),
    fetchDirectoryHtmlResilient('https://www.trangvangvietnam.com/'),
    fetchDirectoryHtmlResilient('https://www.trangvangvietnam.com/psearch/email.html?page=1'),
  ]);
  assert.equal(cddnHomeRes.status, 200, `VBC home must not be HTTP 0 (got ${cddnHomeRes.status})`);
  assert.ok(cddnHomeRes.body.length > 10_000, 'VBC home HTML length > 10KB');
  assert.ok(
    parseCddnListHtml(cddnHomeRes.body, 'https://congdongdoanhnghiep.vn/doanh-nghiep').profileUrls
      .length >= 1,
    'VBC home must parse real /doanh-nghiep/ links'
  );
  assert.equal(cddnHcmRes.status, 200, `VBC HCM must not be HTTP 0 (got ${cddnHcmRes.status})`);
  assert.ok(cddnHcmRes.body.length > 10_000, 'VBC HCM HTML length > 10KB');

  assert.notEqual(tvvnHomeRes.status, 0, 'TVVN home must NEVER return HTTP 0');
  assert.ok(
    tvvnHomeRes.status === 200 || tvvnHomeRes.status === 403,
    `TVVN home unexpected status ${tvvnHomeRes.status}`
  );
  assert.notEqual(tvvnEmailRes.status, 0, 'TVVN email page must NEVER return HTTP 0');
  assert.ok(
    tvvnEmailRes.status === 200 || tvvnEmailRes.status === 403,
    `TVVN email unexpected status ${tvvnEmailRes.status}`
  );

  // Strict source isolation checks
  const isolatedPlan = buildIsolatedTurboCombos({
    mode: 'FULL_PIPELINE',
    sources: ['TRANGVANGVIETNAM'],
    regionCodes: ['ho-chi-minh', 'TVVN_REGION_tp-ho-chi-minh'],
    categoryCodes: ['xay-dung', 'TVVN_CAT_psearch-email'],
  });
  assert.deepEqual(isolatedPlan.selectedSources, ['TRANGVANGVIETNAM']);
  assert.ok(isolatedPlan.combos.length >= 1, 'Isolated combos must produce TVVN work');
  assert.ok(
    isolatedPlan.combos.every((c) => c.source === 'TRANGVANGVIETNAM'),
    'Must NEVER emit TRANGVANG247 combo when TRANGVANG247 is unchecked'
  );
  assert.equal(isolatedPlan.combos[0].source, 'TRANGVANGVIETNAM');
  assert.equal(isolatedPlan.combos[0].provinceSlug, undefined);
  assert.equal(isolatedPlan.combos[0].categorySlug, 'TVVN_CAT_psearch-email');

  // Global /psearch/email.html deduplication test across 3 provinces + 1 local category
  const globalDedupPlan = buildIsolatedTurboCombos({
    mode: 'FULL_PIPELINE',
    sources: ['TRANGVANGVIETNAM'],
    regionCodes: [
      'TVVN_REGION_tp-ho-chi-minh',
      'TVVN_REGION_ha-noi',
      'TVVN_REGION_binh-duong',
    ],
    categoryCodes: ['TVVN_CAT_psearch-email', 'TVVN_CAT_xay-dung'],
  });
  assert.equal(globalDedupPlan.combos.length, 4, 'Phai tao dung 4 to hop (1 global + 3 tinh)');
  assert.equal(globalDedupPlan.combos[0].provinceSlug, undefined);
  assert.equal(globalDedupPlan.combos[0].categorySlug, 'TVVN_CAT_psearch-email');
  assert.ok(
    globalDedupPlan.combos.every((c) => c.source === 'TRANGVANGVIETNAM'),
    'Khong duoc phat sinh to hop TRANGVANG247'
  );

  // Watchdog + Hanging stream hard timeout + OriginGate slot release test
  let cleanedUpHang = false;
  await assert.rejects(
    () =>
      withHardTimeout(
        new Promise<void>(() => {}),
        120,
        () => {
          cleanedUpHang = true;
        }
      ),
    /HARD_TIMEOUT_120ms/
  );
  assert.equal(cleanedUpHang, true, 'withHardTimeout phai goi onTimeoutCleanup khi qua han');

  const hangSockets = new Set<import('node:net').Socket>();
  const hangServer = http.createServer((_req, _res) => {
    // Deliberately keep connection open and never reply
  });
  hangServer.on('connection', (sock) => {
    hangSockets.add(sock);
    sock.on('close', () => hangSockets.delete(sock));
  });
  await new Promise<void>((resolve) => hangServer.listen(0, '127.0.0.1', () => resolve()));
  try {
    const addr = hangServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const t0 = Date.now();
    const hangRes = await fetchDirectoryHtmlResilient(`http://127.0.0.1:${port}/listings/treo`, {
      gate: tvvnOriginGate,
      sourceTag: 'TVVN_TEST',
      totalTimeoutMs: 450,
      headerTimeoutMs: 350,
      maxRetries: 0,
      minGateDelayOverrideMs: 0,
      maxGateDelayOverrideMs: 0,
    });
    const hangElapsed = Date.now() - t0;
    assert.equal(hangRes.status, 0);
    assert.ok(
      hangRes.errorCode === 'HARD_WALL_TIMEOUT' || hangRes.errorCode === 'HEADER_TIMEOUT',
      `Expected timeout errorCode, got ${hangRes.errorCode}`
    );
    assert.ok(hangElapsed < 1500, `Hard timeout phai cat < 1500ms (thuc te ${hangElapsed}ms)`);

    // Confirm tvvnOriginGate slot was released cleanly in finally
    let slotOk = false;
    await tvvnOriginGate.schedule(
      async () => {
        slotOk = true;
      },
      { minDelayOverrideMs: 0, maxDelayOverrideMs: 0, hardTimeoutMs: 500 }
    );
    assert.equal(slotOk, true, 'tvvnOriginGate phai giai phong slot sau khi request treo bi cat');
  } finally {
    for (const sock of hangSockets) {
      try {
        sock.destroy();
      } catch {
        // ignore
      }
    }
    await new Promise<void>((resolve) => hangServer.close(() => resolve()));
  }

  // Mandatory DNS precheck before Chrome 9222 test
  clearDnsAliveCache();
  const deadDnsStart = Date.now();
  const deadDnsRes = await crawlSiteWithEarlyExit('https://nonexistent-invalid-9999.vn', {
    useChrome9222: true,
  });
  const deadDnsElapsed = Date.now() - deadDnsStart;
  assert.equal(deadDnsRes.ok, false);
  assert.equal(deadDnsRes.errorNote, 'DNS_NOT_RESOLVED');
  assert.ok(deadDnsElapsed < 2500, `Dead DNS phai cat < 2.5s (thuc te ${deadDnsElapsed}ms)`);

  const gocloudDns = await checkHostnameDnsWithTimeout('www.gocloud.vn', 2000);
  if (!gocloudDns.ok) {
    const gocloudStart = Date.now();
    const gocloudRes = await crawlSiteWithEarlyExit('https://www.gocloud.vn', {
      useChrome9222: true,
    });
    const gocloudElapsed = Date.now() - gocloudStart;
    assert.equal(gocloudRes.ok, false);
    assert.equal(gocloudRes.errorNote, 'DNS_NOT_RESOLVED');
    assert.ok(gocloudElapsed < 2500, `gocloud dead DNS phai cat < 2.5s (${gocloudElapsed}ms)`);
  }

  // Independent Turbo speed gauge tests
  const rateZeroVerify = computeTurboRates({
    elapsedActiveMs: 465_000,
    startedAtMs: 1,
    websitesCompleted: 95,
    totalEmailsFoundInRun: 95,
    verifiedCompletedInRun: 0,
  });
  assert.equal(rateZeroVerify.websitesPerMin, 12.3);
  assert.equal(rateZeroVerify.emailsPerMin, 12.3);
  assert.equal(rateZeroVerify.verifiedPerMin, 0, 'Xac thuc/phut phai la 0 khi verifiedCompletedInRun=0');

  const rateWithVerify = computeTurboRates({
    elapsedActiveMs: 465_000,
    startedAtMs: 1,
    websitesCompleted: 95,
    totalEmailsFoundInRun: 95,
    verifiedCompletedInRun: 31,
  });
  assert.equal(rateWithVerify.verifiedPerMin, 4);

  assert.throws(
    () =>
      buildIsolatedTurboCombos({
        mode: 'FULL_PIPELINE',
        sources: [],
        regionCodes: ['ho-chi-minh'],
        categoryCodes: ['xay-dung'],
      }),
    /Vui lòng tích chọn ít nhất 1 nguồn danh bạ để bắt đầu\./
  );

  assert.equal(
    detectDirectUrlSource('https://www.trangvangvietnam.com/psearch/email.html'),
    'TRANGVANGVIETNAM'
  );
  assert.equal(
    detectDirectUrlSource('https://congdongdoanhnghiep.vn/doanh-nghiep'),
    'CONGDONGDOANHNGHIEP'
  );

  const chromeSt = await getTempChromeStatus();
  assert.equal(chromeSt.isOpen, false, 'Chrome 9222 must remain closed when useChrome9222 is false');

  // 10b. Deep Recall & High Precision checks (Glued-TLD, JSON-LD/\u0040, Parked/Hijacked Guard, www. Fallback, MX+SPF)
  assert.equal(
    cleanGluedTrailingText('kinhdoanh@baobiankhang.com.vnhotline'),
    'kinhdoanh@baobiankhang.com.vn'
  );
  assert.equal(
    cleanGluedTrailingText('lethuy88@gmail.comlienhe'),
    'lethuy88@gmail.com'
  );
  assert.equal(cleanGluedTrailingText('sales@baobi.vnsdt'), 'sales@baobi.vn');
  assert.equal(
    classifyAndNormalizeAnyEmail('kinhdoanh@baobiankhang.com.vnhotline').email,
    'kinhdoanh@baobiankhang.com.vn'
  );
  assert.equal(
    classifyAndNormalizeAnyEmail('lethuy88@gmail.comlienhe').email,
    'lethuy88@gmail.com'
  );

  const deepHtmlExt = extractEmailsFromHtml(
    `<html><head>
      <script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","email":"schema.org99@gmail.com"}</script>
      <script>window.__DATA__ = {"email":"ketoan\\u0040congtyabc.vn"};</script>
    </head><body>
      <p>Lien he: kd@abc.vn/hr.abc99@gmail.com</p>
    </body></html>`
  );
  assert.ok(
    deepHtmlExt.allEmails.some((e) => e.email === 'schema.org99@gmail.com'),
    'Phai trich xuat duoc email trong JSON-LD'
  );
  assert.ok(
    deepHtmlExt.allEmails.some((e) => e.email === 'ketoan@congtyabc.vn'),
    'Phai giai ma duoc email \\u0040 trong script'
  );
  assert.ok(
    deepHtmlExt.allEmails.some((e) => e.email === 'kd@abc.vn') &&
      deepHtmlExt.allEmails.some((e) => e.email === 'hr.abc99@gmail.com'),
    'Phai tach duoc da email noi bang dau /'
  );

  assert.equal(
    isHijackedOrParkedWebsite(
      '<html><head><title>This domain is for sale - SedoParking</title></head><body>Buy this domain</body></html>'
    ).isBad,
    true,
    'Phai chan ten mien do ban (Parked)'
  );
  assert.equal(
    isHijackedOrParkedWebsite(
      '<html><head><title>Nhà cái cá cược tài xỉu nổ hũ Kubet</title></head><body>Xóc đĩa casino trực tuyến</body></html>'
    ).isBad,
    true,
    'Phai chan ten mien het han bi chiem lam web ca cuoc'
  );
  assert.equal(
    isHijackedOrParkedWebsite(
      '<html><head><title>Công ty TNHH Cơ Khí Bao Bì Đức Hòa</title></head><body>Chuyên sản xuất bao bì nhựa công nghiệp tại Long An. Liên hệ: sales@baobiduchoa.vn</body></html>'
    ).isBad,
    false,
    'Khong duoc chan nham website doanh nghiep san xuat binh thuong'
  );

  const notFoundErr = Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
  const mockDnsNoWww = {
    resolve4Fn: async (h: string) => {
      if (h === 'baobiankhang.com.vn') return ['103.1.2.3'];
      throw notFoundErr;
    },
    lookupFn: async (h: string) => {
      if (h === 'baobiankhang.com.vn') return { address: '103.1.2.3', family: 4 };
      throw notFoundErr;
    },
    retryDelayMs: 1,
  };
  const rescuedStripWww = await resolveReachableWebsiteUrl(
    'http://www.baobiankhang.com.vn/lien-he',
    500,
    mockDnsNoWww
  );
  assert.equal(rescuedStripWww.ok, true);
  assert.equal(rescuedStripWww.switchedWww, true);
  assert.equal(rescuedStripWww.resolvedUrl, 'http://baobiankhang.com.vn/lien-he');

  const mockDnsWithWww = {
    resolve4Fn: async (h: string) => {
      if (h === 'www.cokhithinhphat.vn') return ['103.4.5.6'];
      throw notFoundErr;
    },
    lookupFn: async (h: string) => {
      if (h === 'www.cokhithinhphat.vn') return { address: '103.4.5.6', family: 4 };
      throw notFoundErr;
    },
    retryDelayMs: 1,
  };
  const rescuedAddWww = await resolveReachableWebsiteUrl(
    'https://cokhithinhphat.vn/',
    500,
    mockDnsWithWww
  );
  assert.equal(rescuedAddWww.ok, true);
  assert.equal(rescuedAddWww.switchedWww, true);
  assert.equal(rescuedAddWww.resolvedUrl, 'https://www.cokhithinhphat.vn/');

  assert.equal(
    detectMailProviderFromMx(['aspmx.l.google.com', 'alt1.aspmx.l.google.com']),
    'Google Workspace'
  );
  const mxSpfRes = await verifyGmailLiveStatus('ketoan@anhkhang-demo.vn', createVerifyContext(), {
    resolveMxFn: async () => [{ exchange: 'aspmx.l.google.com', priority: 1 }],
    resolveTxtFn: async () => [['v=spf1 include:_spf.google.com ~all']],
    probePort25Fn: async () => ({ open: false, reason: 'Blocked' }),
  });
  assert.equal(mxSpfRes.verifyStatus, 'SYNTAX_MX_OK');
  assert.ok(mxSpfRes.verifyNote.includes('Google Workspace'));
  assert.ok(mxSpfRes.verifyNote.includes('MX + SPF'));

  // 10c. Anti-Cartesian VBC compression, Round-Robin 3:1 priority, truncated ellipsis rejection & accented TVVN /srch/ URLs
  const manyCddnRegions = Array.from({ length: 10 }, (_, i) => `CDDN_REGION_tinh-${i + 1}`);
  const manyCddnCats = Array.from({ length: 15 }, (_, i) => `CDDN_CAT_nganh-${i + 1}`);
  const compressedVbcCombos = buildCddnOptimizedCombos({
    regionCodes: manyCddnRegions,
    categoryCodes: manyCddnCats,
  });
  assert.equal(
    compressedVbcCombos.length,
    1,
    `VBC 10x15 phai duoc nen thanh 1 luot toan quoc (thuc te ${compressedVbcCombos.length})`
  );
  assert.equal(compressedVbcCombos[0].categorySlug, 'CDDN_CAT_CDDN_FULL_SITEMAP');

  const rrPlan = buildIsolatedTurboCombos({
    mode: 'FULL_PIPELINE',
    sources: ['CONGDONGDOANHNGHIEP', 'TRANGVANGVIETNAM'],
    regionCodes: ['CDDN_REGION_ho-chi-minh', 'TVVN_REGION_tp-ho-chi-minh'],
    categoryCodes: ['CDDN_CAT_co-khi-che-tao', 'TVVN_CAT_psearch-email', 'TVVN_CAT_bao-bi'],
  });
  assert.equal(
    rrPlan.combos[0].source,
    'TRANGVANGVIETNAM',
    'Round-Robin phai uu tien nguon san luong cao len dau'
  );
  assert.equal(rrPlan.combos[0].categorySlug, 'TVVN_CAT_psearch-email');
  assert.equal(rrPlan.combos.length, 3);

  const truncNorm = normalizeBusinessWebsiteUrl('http://www........vinhtien.com');
  assert.equal(truncNorm.status, 'INVALID');
  assert.equal(truncNorm.websiteUrl, null);
  const truncSan = sanitizeOfficialCompanyWebsite('www........abc.vn');
  assert.deepEqual(truncSan, { websiteUrl: null, cleanDomain: null });

  const accentedSrch = buildTvvnEntryUrl({
    provinceSlug: 'TVVN_REGION_tp-ho-chi-minh',
    categorySlug: 'TVVN_CAT_bao-bi',
    page: 1,
  });
  assert.ok(accentedSrch.url.includes('tp._h%E1%BB%93_ch%C3%AD_minh_(tphcm)'));
  assert.ok(accentedSrch.url.includes('bao_b%C3%AC'));

  // 10d. Cross-source province mapping + 34-category TVVN expansion + category tree link extractor
  const tv247AllProvinces = Array.from({ length: 34 }, (_, i) => `tinh-${i + 1}`);
  const mappedTvvn = mapSelectedProvincesAcrossSources(tv247AllProvinces, 'TRANGVANGVIETNAM');
  assert.ok(mappedTvvn.length >= 34, `Phai anh xa du 34 tinh cho TVVN (thuc te ${mappedTvvn.length})`);
  assert.ok(mappedTvvn.every((c) => c.startsWith('TVVN_REGION_')));

  const massHarvestPlan = buildIsolatedTurboCombos({
    mode: 'FULL_PIPELINE',
    sources: ['TRANGVANGVIETNAM', 'CONGDONGDOANHNGHIEP'],
    regionCodes: ['ho-chi-minh', 'ha-noi', ...tv247AllProvinces.slice(2)],
    categoryCodes: Array.from({ length: 10 }, (_, i) => `cat-${i + 1}`),
  });
  const massTvvnCombos = massHarvestPlan.combos.filter((c) => c.source === 'TRANGVANGVIETNAM');
  assert.ok(
    massTvvnCombos.length >= 1 && massTvvnCombos.length <= 2,
    `V2.9.0: Chon 34 tinh + nhieu nganh phai gop gon TVVN ve /psearch/email.html + /categories/ auto-sweep (thuc te ${massTvvnCombos.length})`
  );
  assert.ok(
    massTvvnCombos.some((c) => c.tvvnFindexAutoSweep === true),
    'V2.9.0: TVVN dien rong >= 18 tinh phai bat tvvnFindexAutoSweep toan quoc'
  );
  assert.equal(
    massHarvestPlan.combos.filter((c) => c.source === 'TRANGVANG247').length,
    0,
    'Khong duoc phat sinh TRANGVANG247 khi TRANGVANG247 khong duoc chon'
  );
  assert.ok(
    massHarvestPlan.combos.filter((c) => c.source === 'CONGDONGDOANHNGHIEP').length <= 3,
    'VBC phai duoc nen gon khong nhan cheo 34x15'
  );

  const extractedCats = extractTvvnCategoryLinksFromHtml(
    `<div>
      <a href="/categories/205310/bao-ho-lao-dong.html">Bảo hộ lao động</a>
      <a href="/cateprovinces/205310/bao-ho-lao-dong-o-tai-tphcm.html">Bảo hộ lao động tại TPHCM</a>
    </div>`
  );
  assert.equal(extractedCats.length, 2);
  assert.equal(
    extractedCats[0].url,
    'https://www.trangvangvietnam.com/categories/205310/bao-ho-lao-dong.html'
  );
  assert.equal(
    extractedCats[1].url,
    'https://www.trangvangvietnam.com/cateprovinces/205310/bao-ho-lao-dong-o-tai-tphcm.html'
  );

  const [group10SitesCount, group10EmailsCount] = await Promise.all([
    prisma.businessSite.count(),
    prisma.businessGmail.count(),
  ]);
  assert.equal(group10SitesCount, sitesBefore);
  assert.equal(group10EmailsCount, emailsBefore);

  console.log(
    `10. PASS: Multi-Source B2B (TVVN health=${liveTvvnHealth.status}/${liveTvvnHealth.statusCode}, VBC health=${liveCddnHealth.status}, VBC live preview=${liveCddnPreview.items.length} ho so, 0 footer leak, DB intact ${group10SitesCount}/${group10EmailsCount}).`
  );

  // 11. PMS 7Days Marketing Excel Export (Sheet Name, Exact 4 Headers, String Cells, Phone Normalize, Short Name, Dedupe & Chunking)
  assert.equal(normalizePrimaryPhoneForPms('0272 377 8899 / +84 901.234.567'), '0901234567');
  assert.equal(normalizePrimaryPhoneForPms('84912345678'), '0912345678');
  assert.equal(normalizePrimaryPhoneForPms('(028) 3812-3456'), '02838123456');
  assert.equal(normalizePrimaryPhoneForPms('1900 1234'), '19001234');
  assert.equal(normalizePrimaryPhoneForPms('-'), '');

  assert.equal(
    formatRecipientNameForPms('Chưa rõ tên đơn vị...', null, 'COMPANY_FULL'),
    ''
  );
  assert.equal(
    formatRecipientNameForPms('Tuyển Nhân Viên Kho', null, 'COMPANY_FULL'),
    ''
  );
  assert.equal(
    formatRecipientNameForPms('Tên cũ', 'Công ty TNHH An Khang', 'COMPANY_FULL'),
    'Công ty TNHH An Khang'
  );
  assert.equal(
    formatRecipientNameForPms(
      'CÔNG TY TNHH THƯƠNG MẠI DỊCH VỤ SẢN XUẤT AN KHANG',
      null,
      'COMPANY_SHORT'
    ),
    'Công ty An Khang'
  );
  assert.equal(
    formatRecipientNameForPms('Công ty TNHH An Khang', null, 'BLANK'),
    ''
  );

  const samplePmsRows = [
    {
      email: '  Sales@AnKhang.VN ',
      companyName: 'CÔNG TY TNHH THƯƠNG MẠI DỊCH VỤ SẢN XUẤT AN KHANG',
      suggestedCompany: null,
      phone: '0272 377 8899 / +84 901.234.567',
    },
    {
      email: 'sales@ankhang.vn',
      companyName: 'Duplicate Email Row',
      suggestedCompany: null,
      phone: '0988776655',
    },
    {
      email: 'hr@minhanh.com.vn',
      companyName: 'Công ty TNHH Bao Bì Minh Anh',
      suggestedCompany: null,
      phone: '0912 345 678',
    },
  ];

  const builtAll = buildPmsMarketingWorkbookFromRows(samplePmsRows, {
    recipientNameMode: 'COMPANY_SHORT',
  });
  assert.equal(builtAll.totalEligible, 2, 'Phai khu trung lap email cung chu thuong');
  assert.equal(builtAll.exportedRows, 2);

  const wbAll = XLSX.read(builtAll.buffer, { type: 'buffer' });
  assert.deepEqual(wbAll.SheetNames, ['Danh sách Email']);
  const wsAll = wbAll.Sheets['Danh sách Email'];
  assert.equal(wsAll['A1']?.v, 'Email *');
  assert.equal(wsAll['B1']?.v, 'Họ tên');
  assert.equal(wsAll['C1']?.v, 'Số điện thoại');
  assert.equal(wsAll['D1']?.v, 'Loại trừ (true/false)');

  assert.equal(wsAll['A2']?.t, 's');
  assert.equal(wsAll['A2']?.v, 'sales@ankhang.vn');
  assert.equal(wsAll['B2']?.v, 'Công ty An Khang');
  assert.equal(wsAll['C2']?.t, 's');
  assert.equal(wsAll['C2']?.v, '0901234567');
  assert.equal(wsAll['D2']?.t, 's');
  assert.equal(wsAll['D2']?.v, 'false');

  const chunk1 = buildPmsMarketingWorkbookFromRows(samplePmsRows, {
    chunkSize: 1,
    chunkPage: 1,
  });
  const chunk2 = buildPmsMarketingWorkbookFromRows(samplePmsRows, {
    chunkSize: 1,
    chunkPage: 2,
  });
  assert.equal(chunk1.totalChunks, 2);
  const wsC1 = XLSX.read(chunk1.buffer, { type: 'buffer' }).Sheets['Danh sách Email'];
  const wsC2 = XLSX.read(chunk2.buffer, { type: 'buffer' }).Sheets['Danh sách Email'];
  assert.equal(wsC1['A2']?.v, 'sales@ankhang.vn');
  assert.equal(wsC2['A2']?.v, 'hr@minhanh.com.vn');

  const livePmsExport = await exportPmsMarketingExcelBuffer(
    {},
    { pmsSafetyTier: 'LIVE_AND_VALID_MX', chunkSize: 200, chunkPage: 1 }
  );
  assert.ok(livePmsExport.filename.startsWith('pms-7days-emails-'));
  assert.ok(livePmsExport.filename.endsWith('.xlsx'));
  const liveWb = XLSX.read(livePmsExport.buffer, { type: 'buffer' });
  assert.deepEqual(liveWb.SheetNames, ['Danh sách Email']);
  const liveWs = liveWb.Sheets['Danh sách Email'];
  assert.equal(liveWs['A1']?.v, 'Email *');
  assert.equal(liveWs['B1']?.v, 'Họ tên');
  assert.equal(liveWs['C1']?.v, 'Số điện thoại');
  assert.equal(liveWs['D1']?.v, 'Loại trừ (true/false)');

  const [group11SitesCount, group11EmailsCount] = await Promise.all([
    prisma.businessSite.count(),
    prisma.businessGmail.count(),
  ]);
  assert.equal(group11SitesCount, sitesBefore);
  assert.equal(group11EmailsCount, emailsBefore);

  console.log(
    `11. PASS: PMS 7Days Excel Export (sheet="Danh sách Email", 4 exact headers, string phone/false, dedupe/chunk OK, live eligible=${livePmsExport.totalEligible}, DB intact ${group11SitesCount}/${group11EmailsCount}).`
  );

  // 12. V2.7.0: ONLINEGOV (Live HCM & Tay Ninh + .gov.vn Guard) + TVVN CF403 Persistent Profile + Diagnostic Logger
  for (const govEmail of [
    { email: 'soct@tayninh.gov.vn', domain: 'tayninh.gov.vn' },
    { email: 'hotro@online.gov.vn', domain: 'online.gov.vn' },
    { email: 'info@moit.gov.vn', domain: 'moit.gov.vn' },
  ]) {
    const govGuard = evaluateEntityEmailCoherence({
      email: govEmail.email,
      emailType: 'CORPORATE',
      emailDomain: govEmail.domain,
      companyName: 'Công ty TNHH Bao Bì An Khang',
      foundOrigin: 'ONLINEGOV_DIRECT',
    });
    assert.equal(govGuard.valid, false, `${govEmail.email} phai bi chan`);
    assert.equal(govGuard.auditBucket, 'CONFIRMED_JUNK');
  }

  assert.ok(
    TVVN_PERSISTENT_PROFILE_DIR.toLowerCase().startsWith(os.tmpdir().toLowerCase()),
    'TVVN_PERSISTENT_PROFILE_DIR phai nam trong os.tmpdir() ngoai thu muc du an'
  );
  assert.equal(
    isCloudflareChallengeHtml(403, '<html><head><title>Just a moment...</title></head></html>'),
    true
  );
  assert.equal(
    isCloudflareChallengeHtml(200, '<html><body><h1>Trang Vang Viet Nam</h1></body></html>'),
    false
  );

  assert.equal(
    detectDirectUrlSource('https://dichvucong.online.gov.vn/website-banhang-79'),
    'ONLINEGOV'
  );
  const ogovPlan = buildIsolatedTurboCombos({
    mode: 'FULL_PIPELINE',
    sources: ['ONLINEGOV', 'TRANGVANGVIETNAM'],
    regionCodes: [`${OGOV_REGION_PREFIX}79`, `${OGOV_REGION_PREFIX}80`],
    categoryCodes: [`${OGOV_CAT_PREFIX}website-banhang`],
  });
  assert.ok(ogovPlan.combos.some((c) => c.source === 'ONLINEGOV'));
  assert.ok(ogovPlan.combos.some((c) => c.source === 'TRANGVANGVIETNAM'));

  // Diagnostic Logger unit check
  diagnosticLogger.clearLogs();
  const ev1 = diagnosticLogger.log({
    level: 'WARN',
    lane: 'LANE1_DIR',
    source: 'TRANGVANGVIETNAM',
    code: 'TEST_CF_403',
    message: 'Test warning 1',
  });
  const ev2 = diagnosticLogger.log({
    level: 'ERROR',
    lane: 'LANE1_DIR',
    source: 'TRANGVANGVIETNAM',
    code: 'TEST_CF_403',
    message: 'Test warning 2',
  });
  assert.ok(ev2.seq > ev1.seq, 'seq phai tang dan');
  const snap1 = diagnosticLogger.getSnapshot(20);
  const testIssue = snap1.activeIssues.find((i) => i.code === 'TEST_CF_403');
  assert.ok(testIssue && testIssue.count === 2 && !testIssue.resolved);
  diagnosticLogger.resolveIssue('TRANGVANGVIETNAM', 'TEST_CF_403', 'Recovered');
  const snap2 = diagnosticLogger.getSnapshot(20);
  const resolvedIssue = snap2.activeIssues.find((i) => i.code === 'TEST_CF_403');
  assert.ok(resolvedIssue && resolvedIssue.resolved === true);
  diagnosticLogger.recordRequestMetric('ONLINEGOV', { ok: true, httpStatus: 200, latencyMs: 300 });
  diagnosticLogger.recordRequestMetric('ONLINEGOV', { ok: true, httpStatus: 200, latencyMs: 500 });
  const ogovMetric = diagnosticLogger.getSnapshot(10).sourceMetrics.find((m) => m.source === 'ONLINEGOV');
  assert.equal(ogovMetric?.avgLatencyMs, 400);
  diagnosticLogger.clearLogs();

  // Live read-only ONLINEGOV checks (HCM 79 & Tay Ninh 80)
  const [ogovHcm, ogovTn] = await Promise.all([
    previewOnlineGov({ provinceSlug: 'OGOV_REGION_79', categorySlug: 'OGOV_CAT_website-banhang' }),
    previewOnlineGov({ provinceSlug: 'OGOV_REGION_80', categorySlug: 'OGOV_CAT_website-banhang' }),
  ]);
  assert.ok(ogovHcm.items.length >= 5, `ONLINEGOV HCM phai co >= 5 ho so (thuc te ${ogovHcm.items.length})`);
  assert.ok(ogovTn.items.length >= 5, `ONLINEGOV Tay Ninh phai co >= 5 ho so (thuc te ${ogovTn.items.length})`);
  for (const it of [...ogovHcm.items, ...ogovTn.items]) {
    assert.ok(
      !it.directoryWorkEmails.some((em) => em.toLowerCase().endsWith('.gov.vn')),
      'Khong duoc ro ri email .gov.vn cua Bo/So Cong Thuong'
    );
  }

  const [group12SitesCount, group12EmailsCount] = await Promise.all([
    prisma.businessSite.count(),
    prisma.businessGmail.count(),
  ]);
  assert.equal(group12SitesCount, sitesBefore);
  assert.equal(group12EmailsCount, emailsBefore);

  console.log(
    `12. PASS: V2.7.0 (ONLINEGOV HCM=${ogovHcm.items.length}, TayNinh=${ogovTn.items.length}, 0 .gov.vn leak, TVVN CF403 profile in tmpdir, DiagnosticLogger SSE/issues OK, DB intact ${group12SitesCount}/${group12EmailsCount}).`
  );

  // 13. V2.7.2: 4 Diagnostic Log Fixes + 5-Key AQ. Pool Format/Failover/Live Health Check
  const syntheticAqKey1 = '  AQ.TestSyntheticKeyPool000000000000000000000001  ';
  const syntheticAqKey2 = 'AQ.TestSyntheticKeyPool000000000000000000000002';
  const syntheticAqKey3 = 'AQ.TestSyntheticKeyPool000000000000000000000003';
  const syntheticAiza = 'AIzaSyDTestSynthetic000000000000000000001';

  assert.equal(isValidGeminiApiKeyFormat(syntheticAqKey1), true, 'Phai chap nhan khoa AQ. hop le');
  assert.equal(isValidGeminiApiKeyFormat(syntheticAiza), true, 'Phai chap nhan khoa AIza hop le');
  assert.equal(isValidGeminiApiKeyFormat('AQ.Ab8...****'), false, 'Phai tu choi khoa AQ. co dau *');
  assert.equal(isValidGeminiApiKeyFormat('••••••••••••'), false, 'Phai tu choi chuoi cham mat khau');
  assert.equal(isValidGeminiApiKeyFormat('AQ.short'), false, 'Phai tu choi khoa AQ. qua ngan');

  const parsedPool = parseKeyPoolInput(
    `${syntheticAqKey1}\n${syntheticAqKey2}, ${syntheticAqKey2}; "AQ.Ab8...****"\n${syntheticAiza}`
  );
  assert.equal(parsedPool.length, 3, 'parseKeyPoolInput phai khu trung va loai khoa loi/mat na');

  // Pool manager instant failover test (< 50ms)
  const testMgr = new GeminiKeyPoolManager();
  testMgr.syncKeys([syntheticAqKey1.trim(), syntheticAqKey2, syntheticAqKey3]);
  testMgr.markCooldown429(syntheticAqKey1.trim(), 20_000, 'mock 429');
  testMgr.markInvalidAuth(syntheticAqKey2, 'mock 401');
  const failoverStart = Date.now();
  const failoverOut = await testMgr.executeWithFailover(async (slot) => {
    return slot.index;
  });
  const failoverElapsed = Date.now() - failoverStart;
  assert.equal(failoverOut.result, 3, 'Phai xoay ngay sang Key #3 khi Key #1 429 va Key #2 401');
  assert.ok(failoverElapsed < 50, `Failover phai < 50ms (thuc te ${failoverElapsed}ms)`);

  // Parked / hijacked false-positive fixes
  for (const safeSample of [
    {
      name: 'Cải tạo nhà',
      domain: 'f24.vn',
      html: '<html><head><title>Dịch vụ cải tạo nhà trọn gói tại TP.HCM</title></head><body><h1>Sửa chữa và cải tạo nhà cửa</h1><p>Bạn cần tư vấn vui lòng gọi 0909123456.</p></body></html>',
    },
    {
      name: 'Bán cá hồi',
      domain: 'cahoigiatot.com',
      html: '<html><head><title>Bán cá hồi Na Uy tươi sống giá tốt</title></head><body><h1>Chuyên bán cá hồi nhập khẩu</h1><p>Giao hàng nhanh tại TPHCM và Bình Dương.</p></body></html>',
    },
    {
      name: 'Đất lô đẹp',
      domain: '38land.com',
      html: '<html><head><title>Đất lô đẹp khu vực Long An giá đầu tư</title></head><body><h1>Chuyên đất lô đẹp thổ cư</h1><p>Hỗ trợ pháp lý sổ hồng riêng.</p></body></html>',
    },
    {
      name: 'Whitelist MST VN',
      domain: 'baotriso1.com',
      html: '<html><head><title>Bảo trì thiết bị gia dụng</title></head><body><p>MST: 0108123456 - Trụ sở tại Hà Nội. Bạn cần hỗ trợ kỹ thuật nhanh.</p></body></html>',
    },
  ]) {
    assert.equal(
      isHijackedOrParkedWebsite(safeSample.html, safeSample.domain).isBad,
      false,
      `Khong duoc chan nham doanh nghiep Viet Nam (${safeSample.name})`
    );
  }
  assert.equal(
    isHijackedOrParkedWebsite(
      '<html><head><title>Nhà cái uy tín - cá độ bóng đá</title></head><body><h1>Tài xỉu online</h1></body></html>',
      'hijacked-demo.com'
    ).isBad,
    true,
    'Phai chan web ca cuoc co dau >= 2 cum doc lap'
  );

  // Disposable, role-trap & typo mail checks
  assert.equal(
    evaluateEntityEmailCoherence({
      email: 'user@mailinator.com',
      emailType: 'CORPORATE',
      emailDomain: 'mailinator.com',
      companyName: 'Công ty ABC',
    }).auditBucket,
    'CONFIRMED_JUNK'
  );
  assert.equal(
    evaluateEntityEmailCoherence({
      email: 'abuse@abc.vn',
      emailType: 'CORPORATE',
      emailDomain: 'abc.vn',
      companyName: 'Công ty ABC',
    }).auditBucket,
    'CONFIRMED_JUNK'
  );
  assert.equal(
    evaluateEntityEmailCoherence({
      email: 'sales@gmai.com',
      emailType: 'OTHER_PROVIDER',
      emailDomain: 'gmai.com',
      companyName: 'Công ty ABC',
    }).auditBucket,
    'NEEDS_GOOGLE_CHECK'
  );

  // TVVN .html suffix & compound keyword normalization
  for (const [catCode, expectedKwEncoded] of [
    ['TVVN_CAT_du-lich-khach-san', 'kh%C3%A1ch_s%E1%BA%A1n.html'],
    ['TVVN_CAT_van-tai-giao-nhan', 'v%E1%BA%ADn_t%E1%BA%A3i.html'],
    ['TVVN_CAT_giay-carton', 'bao_b%C3%AC.html'],
    ['TVVN_CAT_inox-thep', 'inox.html'],
    ['TVVN_CAT_ke-toan-kiem-toan', 'k%E1%BA%BF_to%C3%A1n.html'],
    ['TVVN_CAT_luat-tu-van', 'lu%E1%BA%ADt.html'],
  ] as const) {
    const built = buildTvvnEntryUrl({
      provinceSlug: 'TVVN_REGION_tp-ho-chi-minh',
      categorySlug: catCode,
      page: 1,
    });
    assert.ok(
      built.url.includes(expectedKwEncoded),
      `TVVN URL cho ${catCode} phai chua ${expectedKwEncoded} (thuc te: ${built.url})`
    );
  }

  // ONLINEGOV CookieJar & Priority Ordering
  const testJar = new OnlineGovCookieJar();
  testJar.capture([
    'ASP.NET_SessionId=abc123xyz; path=/; HttpOnly; SameSite=Lax',
    '__RequestVerificationToken=tok999; path=/; Secure',
  ]);
  assert.equal(
    testJar.toHeader(),
    'ASP.NET_SessionId=abc123xyz; __RequestVerificationToken=tok999'
  );
  const sortedOgovRegs = sortOnlineGovRegionCodes([
    'OGOV_REGION_04',
    'OGOV_REGION_14',
    'OGOV_REGION_75',
    'OGOV_REGION_79',
    'OGOV_REGION_01',
    'OGOV_REGION_80',
  ]);
  assert.deepEqual(sortedOgovRegs, [
    'OGOV_REGION_79',
    'OGOV_REGION_80',
    'OGOV_REGION_75',
    'OGOV_REGION_01',
    'OGOV_REGION_14',
    'OGOV_REGION_04',
  ]);
  const sortedOgovCats = sortOnlineGovCategoryCodes([
    'OGOV_CAT_list-new',
    'OGOV_CAT_website-ccdv',
    'OGOV_CAT_website-banhang',
  ]);
  assert.deepEqual(sortedOgovCats, [
    'OGOV_CAT_website-banhang',
    'OGOV_CAT_website-ccdv',
    'OGOV_CAT_list-new',
  ]);

  // Live 5-Key AQ. Pool health check (prints ONLY masked keys)
  const poolHealth = await testAllGeminiPoolKeys();
  assert.equal(poolHealth.totalCount, 5, `Phai nap du 5 khoa trong be (thuc te ${poolHealth.totalCount})`);
  for (const s of poolHealth.slots) {
    assert.ok(s.maskedKey.includes('...') && s.maskedKey.length <= 16, 'Khoa phai duoc che mat na');
    console.log(
      `   -> Key #${s.index} ${s.maskedKey} -> ${s.status} (${s.transport} | ${s.activeModel || 'N/A'})`
    );
  }

  const [group13SitesCount, group13EmailsCount] = await Promise.all([
    prisma.businessSite.count(),
    prisma.businessGmail.count(),
  ]);
  assert.equal(group13SitesCount, sitesBefore);
  assert.equal(group13EmailsCount, emailsBefore);

  console.log(
    `13. PASS: V2.7.2 (AQ. pool ${poolHealth.readyCount}/${poolHealth.totalCount} ready, failover=${failoverElapsed}ms, parked guard OK, TVVN .html OK, ONLINEGOV priority OK, DB intact ${group13SitesCount}/${group13EmailsCount}).`
  );

  // 14. V2.8.0: PMS All-Raw Export (No Check) + 3 Native Catalogs (/findex, /doanh-nghiep, IndexTimKiem 54.795 web)
  // Test 14.1: PMS ALL_RAW_NO_CHECK includes UNVERIFIED & UNCHECKED rows
  const [unverifiedDbCount, rawAllCount] = await Promise.all([
    prisma.businessGmail.count({ where: { verifyStatus: 'UNVERIFIED' } }),
    prisma.businessGmail.count(),
  ]);
  const allRawExport = await exportPmsMarketingExcelBuffer(
    { statusMode: 'LIVE', regionName: 'NonExistentRegionXYZ' },
    { pmsMode: 'ALL_RAW_NO_CHECK', ignoreUiFilters: true, chunkSize: 0, chunkPage: 1 }
  );
  assert.ok(
    allRawExport.filename.startsWith('pms-7days-all-emails-all-'),
    `Ten file all-raw phai dung tien to (thuc te: ${allRawExport.filename})`
  );
  assert.ok(
    allRawExport.totalRows >= unverifiedDbCount,
    `ALL_RAW_NO_CHECK phai bao gom ca UNVERIFIED (${allRawExport.totalRows} < ${unverifiedDbCount})`
  );
  assert.ok(
    allRawExport.totalRows >= rawAllCount - 200,
    `ALL_RAW_NO_CHECK phai xuat gan nhu toan bo kho (${allRawExport.totalRows} vs DB ${rawAllCount})`
  );
  const allRawWb = XLSX.read(allRawExport.buffer, { type: 'buffer' });
  assert.deepEqual(allRawWb.SheetNames, ['Danh sách Email']);
  const allRawWs = allRawWb.Sheets['Danh sách Email'];
  assert.equal(allRawWs['A1']?.v, 'Email *');
  assert.equal(allRawWs['B1']?.v, 'Họ tên');
  assert.equal(allRawWs['C1']?.v, 'Số điện thoại');
  assert.equal(allRawWs['D1']?.v, 'Loại trừ (true/false)');
  assert.equal(allRawWs['D2']?.t, 's');
  assert.equal(allRawWs['D2']?.v, 'false');

  // Verify excluded directory emails never appear in PMS export
  const syntheticAllRaw = buildPmsMarketingWorkbookFromRows(
    [
      { email: 'contact@trangvangvietnam.com', companyName: 'TVVN Admin', phone: '1900545580' },
      { email: 'cddoanhnghiepvietnam@gmail.com', companyName: 'VBC Admin', phone: '0900000000' },
      { email: '  Unverified.Lead@ExampleVN.COM ', companyName: 'Cty Mau', phone: '+84 912.345.678' },
      { email: 'invalid-no-at', companyName: 'Bad', phone: '' },
    ],
    { pmsMode: 'ALL_RAW_NO_CHECK' }
  );
  assert.equal(syntheticAllRaw.totalEligible, 1, 'Phai loai email quan tri san va chuoi thieu @');
  const synWs = XLSX.read(syntheticAllRaw.buffer, { type: 'buffer' }).Sheets['Danh sách Email'];
  assert.equal(synWs['A2']?.v, 'unverified.lead@examplevn.com');
  assert.equal(synWs['C2']?.t, 's');
  assert.equal(synWs['C2']?.v, '0912345678');
  assert.equal(synWs['D2']?.v, 'false');

  // Test 14.2: Platform domain filter (systeme.io skipped, toancars.com/tecnic.vn kept)
  assert.equal(sanitizeOfficialCompanyWebsite('https://tipsyguide.systeme.io/welcome').cleanDomain, null);
  assert.equal(sanitizeOfficialCompanyWebsite('toancars.com').cleanDomain, 'toancars.com');
  assert.equal(sanitizeOfficialCompanyWebsite('tecnic.vn').cleanDomain, 'tecnic.vn');

  // Test 14.3: ONLINEGOV IndexTimKiem HTML parser + Live check
  const sampleOgovHtml = `<html><body>
    <div>Danh sách website Số lượng: 54795</div>
    <div id="BoxWeb">
      <table>
        <thead><tr><th>STT</th><th>Địa chỉ miền</th><th>Doanh nghiệp, cá nhân</th><th>Mã số thuế</th><th>Loại</th><th>Xem chi tiết</th></tr></thead>
        <tbody>
          <tr><td>1</td><td>https://tipsyguide.systeme.io/welcome</td><td>Hộ KD TIPSY</td><td>079303004265</td><td>TMĐT bán hàng</td><td><a href="/Home/WebDetails/144299">Xem</a></td></tr>
          <tr><td>2</td><td>toancars.com</td><td>CÔNG TY TNHH TM TOÀN CARS</td><td>3703436719</td><td>TMĐT bán hàng</td><td><a href="/Home/WebDetails/144294">Xem</a></td></tr>
          <tr><td>3</td><td>tecnic.vn</td><td>CÔNG TY CP TECNIC</td><td>0110912898</td><td>TMĐT bán hàng</td><td><a href="/Home/WebDetails/144291">Xem</a></td></tr>
        </tbody>
      </table>
      <ul class="pagination"><li><a onclick="GetSearchResultWeb(5480)">5480</a></li></ul>
    </div>
  </body></html>`;
  const parsedOgovSample = parseOnlineGovIndexTimKiemHtml(sampleOgovHtml, 'https://dichvucong.online.gov.vn/searchProfile/IndexTimKiem?KeySearch=');
  assert.equal(parsedOgovSample.totalWebsites, 54795);
  assert.equal(parsedOgovSample.maxPage, 5480);
  assert.equal(parsedOgovSample.rows[0]?.websiteStatus, 'SOCIAL_SKIPPED', 'systeme.io phai bi loai');
  assert.equal(parsedOgovSample.rows[1]?.websiteStatus, 'VALID');
  assert.equal(parsedOgovSample.rows[1]?.cleanDomain, 'toancars.com');
  assert.equal(parsedOgovSample.rows[1]?.regionName, 'Bình Dương');
  assert.equal(parsedOgovSample.rows[2]?.cleanDomain, 'tecnic.vn');

  const liveOgovIndex = await previewOnlineGovIndexTimKiem({ keySearch: '', page: 1 });
  assert.ok(liveOgovIndex.totalWebsites >= 50000, `Kho IndexTimKiem phai >= 50000 (thuc te ${liveOgovIndex.totalWebsites})`);
  assert.ok(liveOgovIndex.rows.length >= 5, `Trang 1 IndexTimKiem phai co >= 5 dong (thuc te ${liveOgovIndex.rows.length})`);

  // Test 14.4: TVVN /findex parser + zero Cartesian product
  const sampleFindexHtml = `<html><body>
    <div>Trang 1 / 69</div>
    <p class="p-0 m-0 pb-2 fw-semibold"><a href="https://www.yellowpages.vn/cls/257460/vat-lieu-chong-tham.html">Vật Liệu Chống Thấm <span class="counter_number">(457)</span></a></p>
    <p class="p-0 m-0 pb-2"><a href="https://www.trangvangvietnam.com/categories/246510/cong-ty-du-lich.html"><strong>Công Ty Du Lịch</strong> (3778)</a></p>
  </body></html>`;
  const parsedFindex = parseTvvnFindexHtml(sampleFindexHtml, 'https://www.yellowpages.vn/cate');
  assert.equal(parsedFindex.totalPages, 69);
  assert.equal(parsedFindex.items.length, 2);
  assert.equal(parsedFindex.items[0]?.companyCount, 457);
  assert.equal(parsedFindex.items[0]?.isParentBold, true);
  assert.equal(parsedFindex.items[0]?.url, 'https://www.trangvangvietnam.com/categories/257460/vat-lieu-chong-tham.html');
  assert.equal(parsedFindex.items[1]?.companyCount, 3778);
  assert.equal(parsedFindex.items[1]?.isParentBold, true);

  const sampleCateProvLinks = extractTvvnCateProvinceLinks(
    `<a href="https://www.yellowpages.vn/class/246510/cong-ty-du-lich-o_tp.-ho-chi-minh.html">TP. Hồ Chí Minh (TPHCM)</a>
     <a href="https://www.trangvangvietnam.com/cateprovinces/246510/cong-ty-du-lich-o-tai-long-an.html">Long An</a>`
  );
  assert.equal(sampleCateProvLinks.length, 2);
  assert.equal(sampleCateProvLinks[0]?.provinceCode, 'tp-ho-chi-minh');
  assert.equal(sampleCateProvLinks[1]?.provinceCode, 'long-an');

  const tvvnNoCross = buildIsolatedTurboCombos({
    mode: 'FULL_PIPELINE',
    sources: ['TRANGVANGVIETNAM'],
    regionCodes: [`${TVVN_REGION_PREFIX}tp-ho-chi-minh`, `${TVVN_REGION_PREFIX}long-an`, `${TVVN_REGION_PREFIX}tay-ninh`],
    categoryCodes: [`${TVVN_FINDEX_PREFIX}257460`, `${TVVN_FINDEX_PREFIX}246510`],
  });
  assert.equal(tvvnNoCross.combos.length, 2, 'TVVN_FINDEX_* khong duoc nhan cheo tinh x nganh');

  // Test 14.5: CDDN 19 exact industries + zero Cartesian product
  assert.ok(CDDN_DEFAULT_CATEGORIES.length >= 20, `CDDN phai co du 19 nganh goc + sitemap (thuc te ${CDDN_DEFAULT_CATEGORIES.length})`);
  const cddnMulti = buildCddnOptimizedCombos({
    regionCodes: ['CDDN_REGION_ho-chi-minh', 'CDDN_REGION_ha-noi'],
    categoryCodes: ['CDDN_CAT_bat-dong-san', 'CDDN_CAT_co-khi-che-tao'],
  });
  assert.equal(cddnMulti.length, 1, 'CDDN chon nhieu muc phai gop 1 luot quet tong');

  const [group14SitesCount, group14EmailsCount] = await Promise.all([
    prisma.businessSite.count(),
    prisma.businessGmail.count(),
  ]);
  assert.equal(group14SitesCount, sitesBefore);
  assert.equal(group14EmailsCount, emailsBefore);

  console.log(
    `14. PASS: V2.8.0 (PMS ALL_RAW=${allRawExport.totalRows} rows incl. ${unverifiedDbCount} UNVERIFIED, ONLINEGOV IndexTimKiem live=${liveOgovIndex.totalWebsites} web/${liveOgovIndex.rows.length} rows, TVVN /findex OK no-Cartesian, CDDN ${CDDN_DEFAULT_CATEGORIES.length - 1} native industries OK, DB intact ${group14SitesCount}/${group14EmailsCount}).`
  );

  // 15. V2.8.2: TVVN first-page URL dedupe per batchId + luat-tu-van keyword split + CF_TURNSTILE_CHALLENGE ack
  const tưVấnPlan = resolveTvvnNormalizedKeywords('tư vấn doanh nghiệp', 'TVVN_CAT_luat-tu-van');
  assert.equal(tưVấnPlan.primary, 'luật', 'luat-tu-van phai tach rieng sang tu khoa luat');
  assert.deepEqual(tưVấnPlan.fallbacks, ['tư vấn']);

  const keyA = normalizeTvvnFirstPageDedupeKey(
    'https://www.trangvangvietnam.com/srch/t%C3%A2y_ninh/k%E1%BA%BF_to%C3%A1n.html?page=1'
  );
  const keyB = normalizeTvvnFirstPageDedupeKey(
    'https://trangvangvietnam.com/srch/TÂY_NINH/KẾ_TOÁN.html?page=1'
  );
  assert.equal(keyA, keyB, 'normalizeTvvnFirstPageDedupeKey phai bo domain, decode UTF-8 va chu thuong');
  assert.equal(keyA, '/srch/tây_ninh/kế_toán.html?page=1');

  const testBatchA = 'TEST_V282_BATCH_A';
  const testBatchB = 'TEST_V282_BATCH_B';
  try {
    clearTvvnBatchVisitedCache(testBatchA);
    clearTvvnBatchVisitedCache(testBatchB);
    const c1 = tryClaimTvvnFirstPageUrl(
      testBatchA,
      'https://www.trangvangvietnam.com/srch/t%C3%A2y_ninh/k%E1%BA%BF_to%C3%A1n.html?page=1'
    );
    const c2 = tryClaimTvvnFirstPageUrl(
      testBatchA,
      'https://trangvangvietnam.com/srch/TÂY_NINH/KẾ_TOÁN.html?page=1'
    );
    const c3 = tryClaimTvvnFirstPageUrl(
      testBatchB,
      'https://www.trangvangvietnam.com/srch/t%C3%A2y_ninh/k%E1%BA%BF_to%C3%A1n.html?page=1'
    );
    assert.equal(c1.claimed, true);
    assert.equal(c2.claimed, false, 'Lan 2 cung batchId phai bi khu trung');
    assert.equal(c3.claimed, true, 'BatchId khac phai duoc phep quet lai');
  } finally {
    clearTvvnBatchVisitedCache(testBatchA);
    clearTvvnBatchVisitedCache(testBatchB);
  }

  diagnosticLogger.clearLogs();
  diagnosticLogger.log({
    level: 'WARN',
    lane: 'CHROME_9222',
    source: 'TRANGVANGVIETNAM',
    code: 'CF_TURNSTILE_CHALLENGE',
    message: 'Simulated 30-min Turnstile challenge',
    url: 'https://www.trangvangvietnam.com/srch/t%C3%A2y_ninh/k%E1%BA%BF_to%C3%A1n.html?page=1',
  });
  assert.equal(
    diagnosticLogger.hasUnresolvedIssue('TRANGVANGVIETNAM', 'CF_TURNSTILE_CHALLENGE'),
    true
  );
  const acked = diagnosticLogger.acknowledgeChallengePassed({
    source: 'TRANGVANGVIETNAM',
    url: 'https://www.trangvangvietnam.com/srch/t%C3%A2y_ninh/k%E1%BA%BF_to%C3%A1n.html?page=1',
    durationMs: 4250,
    htmlBytes: 85120,
  });
  assert.equal(acked, true);
  assert.equal(
    diagnosticLogger.hasUnresolvedIssue('TRANGVANGVIETNAM', 'CF_TURNSTILE_CHALLENGE'),
    false
  );
  const snapV282 = diagnosticLogger.getSnapshot(20);
  const turnstileIssue = snapV282.activeIssues.find((i) => i.code === 'CF_TURNSTILE_CHALLENGE');
  assert.equal(turnstileIssue?.resolved, true, 'CF_TURNSTILE_CHALLENGE phai duoc danh dau resolved=true');
  const passedEvent = snapV282.events.find((e) => e.code === 'CF_CHALLENGE_PASSED');
  assert.ok(passedEvent && passedEvent.level === 'INFO' && passedEvent.latencyMs === 4250);
  diagnosticLogger.clearLogs();

  const [group15SitesCount, group15EmailsCount] = await Promise.all([
    prisma.businessSite.count(),
    prisma.businessGmail.count(),
  ]);
  assert.equal(group15SitesCount, sitesBefore);
  assert.equal(group15EmailsCount, emailsBefore);

  console.log(
    `15. PASS: V2.8.2 (TVVN dedupe key/batch OK, luat-tu-van split OK, CF_TURNSTILE_CHALLENGE auto-resolved + CF_CHALLENGE_PASSED INFO OK, DB intact ${group15SitesCount}/${group15EmailsCount}).`
  );

  // 16. V2.9.0: Parallel 4-source Lane 1, KnownEntityMemoryIndex 0ms skip, Chrome 9222 preserve, SSL host cache, anti-explosion combos
  // 16.1 Parallel 4-source execution (slow TVVN 1200ms must NOT block other 3 sources)
  const parStart = Date.now();
  const parFinishMs: Record<string, number> = {};
  await runParallelSourceLanes(
    [
      { source: 'TRANGVANGVIETNAM' as const, id: 'tvvn' },
      { source: 'TRANGVANG247' as const, id: 'tv247' },
      { source: 'CONGDONGDOANHNGHIEP' as const, id: 'cddn' },
      { source: 'ONLINEGOV' as const, id: 'ogov' },
    ],
    async (task) => {
      await sleep(task.source === 'TRANGVANGVIETNAM' ? 1200 : 40);
      parFinishMs[task.source] = Date.now() - parStart;
    }
  );
  const parTotalMs = Date.now() - parStart;
  assert.ok(parFinishMs.TRANGVANG247 < 400, `TV247 bi chan sau TVVN (${parFinishMs.TRANGVANG247}ms)`);
  assert.ok(parFinishMs.CONGDONGDOANHNGHIEP < 400, `CDDN bi chan sau TVVN (${parFinishMs.CONGDONGDOANHNGHIEP}ms)`);
  assert.ok(parFinishMs.ONLINEGOV < 400, `ONLINEGOV bi chan sau TVVN (${parFinishMs.ONLINEGOV}ms)`);
  assert.ok(parTotalMs < 1800, `Tong thoi gian 4 nguon song song phai < 1800ms (${parTotalMs}ms)`);

  // 16.2 KnownEntityMemoryIndex 0ms detail skip
  const memIdx = createEmptyKnownEntityMemoryIndex();
  memIdx.registerSite({
    id: 'site-old-1',
    dedupeKey: 'cong-ty-cu.vn',
    cleanDomain: 'cong-ty-cu.vn',
    listingUrl: 'https://www.trangvangvietnam.com/listings/998877/cong-ty-cu.html',
  });
  const skipOld = shouldSkipTvvnDetailFetch(
    {
      listingUrl: 'https://www.trangvangvietnam.com/listings/998877/cong-ty-cu.html',
      cleanDomain: null,
      rawWebsiteUrl: null,
      websiteUrl: null,
      directGmails: [],
      directWorkEmails: [],
    },
    memIdx
  );
  assert.deepEqual(skipOld, { skip: true, reason: 'KNOWN_IN_DB' });
  const skipComplete = shouldSkipTvvnDetailFetch(
    {
      listingUrl: 'https://www.trangvangvietnam.com/listings/112233/cong-ty-moi-du.html',
      cleanDomain: 'congtymoidu.vn',
      rawWebsiteUrl: 'https://congtymoidu.vn',
      websiteUrl: 'https://congtymoidu.vn',
      directGmails: [{ canonicalGmail: 'a@gmail.com', email: 'a@gmail.com' }],
      directWorkEmails: [],
    },
    memIdx
  );
  assert.deepEqual(skipComplete, { skip: true, reason: 'COMPLETE_CARD' });
  const needDet = shouldSkipTvvnDetailFetch(
    {
      listingUrl: 'https://www.trangvangvietnam.com/listings/445566/cong-ty-moi-thieu.html',
      cleanDomain: 'congtymoithieu.vn',
      rawWebsiteUrl: 'https://congtymoithieu..',
      websiteUrl: 'https://congtymoithieu.vn',
      directGmails: [],
      directWorkEmails: [],
    },
    memIdx
  );
  assert.deepEqual(needDet, { skip: false, reason: 'NEED_DETAIL' });

  // 16.3 Chrome 9222 bridge preservation on TURBO_START
  assert.equal(
    shouldCloseChrome9222OnStart({
      useChrome9222: false,
      sources: ['TRANGVANG247', 'TRANGVANGVIETNAM'],
      allowTvvnCfBridge: true,
    }),
    false
  );
  assert.equal(
    shouldCloseChrome9222OnStart({
      useChrome9222: false,
      sources: ['TRANGVANG247'],
      allowTvvnCfBridge: true,
    }),
    true
  );

  // 16.4 hostProtocolPreference SSL downgrade cache
  clearHostProtocolPreference();
  setHostProtocolPreference('https://demo-old-ssl.vn', 'http:');
  assert.equal(getHostProtocolPreference('demo-old-ssl.vn'), 'http:');
  assert.equal(
    applyHostProtocolPreference('https://demo-old-ssl.vn/lien-he'),
    'http://demo-old-ssl.vn/lien-he'
  );
  assert.equal(
    applyHostProtocolPreference('https://fresh-ssl-site.vn/lien-he'),
    'https://fresh-ssl-site.vn/lien-he'
  );
  clearHostProtocolPreference();

  // 16.5 TVVN >=18 provinces anti-explosion + TV247 priority region sort
  const wideProvinces = Array.from({ length: 22 }, (_, i) => `${TVVN_REGION_PREFIX}tinh-${i + 1}`);
  const legacyCats = Array.from({ length: 10 }, (_, i) => `TVVN_CAT_nganh-${i + 1}`);
  const collapsedTvvn = buildIsolatedTurboCombos({
    mode: 'FULL_PIPELINE',
    sources: ['TRANGVANGVIETNAM'],
    regionCodes: wideProvinces,
    categoryCodes: legacyCats,
  });
  assert.ok(
    collapsedTvvn.combos.length <= 2,
    `TVVN chon 22 tinh phai tu gop <= 2 luong thay vi 220 (thuc te ${collapsedTvvn.combos.length})`
  );
  const sortedTv247 = sortTv247PriorityRegions([
    'yen-bai',
    'ha-giang',
    'ho-chi-minh',
    'tay-ninh',
    'ha-noi',
  ]);
  assert.equal(sortedTv247[0], 'ho-chi-minh');
  assert.ok(sortedTv247.indexOf('ha-noi') < sortedTv247.indexOf('yen-bai'));

  // 16.6 Upgraded Lane-2 worker tiers + DB intact check
  assert.equal(TURBO_SPEED_PROFILES.STANDARD.websiteConcurrency, 20);
  assert.equal(TURBO_SPEED_PROFILES.TURBO.websiteConcurrency, 48);
  assert.equal(TURBO_SPEED_PROFILES.MAX_THROUGHPUT.websiteConcurrency, 80);

  const [group16SitesCount, group16EmailsCount] = await Promise.all([
    prisma.businessSite.count(),
    prisma.businessGmail.count(),
  ]);
  assert.equal(group16SitesCount, sitesBefore);
  assert.equal(group16EmailsCount, emailsBefore);

  console.log(
    `16. PASS: V2.9.0 (4-source parallel fast=${Math.max(parFinishMs.TRANGVANG247, parFinishMs.CONGDONGDOANHNGHIEP, parFinishMs.ONLINEGOV)}ms/total=${parTotalMs}ms, RAM index 0ms skip OK, Chrome 9222 preserve OK, SSL host cache OK, TVVN anti-explosion=${collapsedTvvn.combos.length} combos, profiles=20/48/80, DB intact ${group16SitesCount}/${group16EmailsCount}).`
  );

  // 17. V3.0.0: Clean Bento UI Restructure (glued province fix, <a HTML debris filter, compressed 7000-row PMS < 750 KB)
  const hcmClean = formatCleanRegionDisplay('Miền NamTWTP. Hồ Chí Minh6317 DN');
  assert.equal(hcmClean.cleanName, 'TP. Hồ Chí Minh');
  assert.equal(hcmClean.regionGroup, 'Miền Nam');
  assert.equal(hcmClean.countLabel, '6.317');

  const hnClean = formatCleanRegionDisplay('Miền BắcTWHà Nội8581 DN');
  assert.equal(hnClean.cleanName, 'Hà Nội');
  assert.equal(hnClean.regionGroup, 'Miền Bắc');
  assert.equal(hnClean.countLabel, '8.581');

  const tnClean = formatCleanRegionDisplay('Miền NamTây Ninh473 DN');
  assert.equal(tnClean.cleanName, 'Tây Ninh');
  assert.equal(tnClean.regionGroup, 'Miền Nam');
  assert.equal(tnClean.countLabel, '473');

  const tv247TaxV3 = await getTaxonomyGrouped();
  assert.ok(
    tv247TaxV3.regions.every((r) => !r.code.startsWith('OGOV_')),
    'getTaxonomyGrouped() phai loai tru OGOV_REGION_* de khong nhan doi 68 dong'
  );

  assert.equal(getSafeDisplayWebsite('<a'), null);
  assert.equal(getSafeDisplayWebsite('<a href="https://abc.vn">'), null);
  assert.equal(getSafeDisplayWebsite('javascript:alert(1)'), null);
  assert.equal(getSafeDisplayWebsite('   '), null);
  assert.equal(
    getSafeDisplayWebsite('https://www.congtyabc.com.vn/lien-he')?.label,
    'congtyabc.com.vn'
  );

  const sample7000 = await prisma.businessGmail.findMany({
    take: 7000,
    select: {
      email: true,
      companyName: true,
      suggestedCompany: true,
      phone: true,
    },
  });
  const pms7000 = buildPmsMarketingWorkbookFromRows(sample7000, {
    pmsMode: 'ALL_RAW_NO_CHECK',
    chunkSize: 7000,
    chunkPage: 1,
    compression: true,
  });
  assert.equal(pms7000.buffer.subarray(0, 2).toString('ascii'), 'PK');
  assert.ok(
    pms7000.buffer.length < 750 * 1024,
    `File PMS 7000 dong nen phai < 750 KB (thuc te ${Math.round(pms7000.buffer.length / 1024)} KB)`
  );
  const wb7000 = XLSX.read(pms7000.buffer, { type: 'buffer' });
  assert.deepEqual(wb7000.SheetNames, ['Danh sách Email']);

  assert.equal(UI_VISIBILITY_FLAGS.showHeaderLegacyExportButtons, false);
  assert.equal(UI_VISIBILITY_FLAGS.defaultExpandAdvancedSettings, false);
  assert.equal(UI_VISIBILITY_FLAGS.showVerboseVerifyNoteInline, false);

  const [group17SitesCount, group17EmailsCount] = await Promise.all([
    prisma.businessSite.count(),
    prisma.businessGmail.count(),
  ]);
  assert.equal(group17SitesCount, sitesBefore);
  assert.equal(group17EmailsCount, emailsBefore);

  console.log(
    `17. PASS: V3.0.0 (Region clean OK, HTML <a guard OK, TV247 regions=${tv247TaxV3.regions.length} no-OGOV, PMS ${pms7000.exportedRows} rows=${Math.round(pms7000.buffer.length / 1024)}KB < 750KB, DB intact ${group17SitesCount}/${group17EmailsCount}).`
  );

  // 18. DIACHIDOANHNGHIEP (5th parallel B2B directory source)
  assert.equal(
    normalizeDcdnListingUrl('/m/?x=21214/du-lich-resort/cong-ty-viet-du&nbsp;'),
    'https://diachidoanhnghiep.com/?x=21214/du-lich-resort/cong-ty-viet-du'
  );
  assert.equal(cleanDcdnPhone('0915.050.067'), null);
  assert.equal(cleanDcdnPhone('0915 050 067 / 028-38448358'), '028-38448358');

  const dcdnSampleHtml = `<html><body>
    <div>Đăng ký Doanh nghiệp vào Danh bạ 0915.050.067 - Email: truyenthongcongnghe@gmail.com</div>
    <table><tbody><tr>
      <td><a href="?x=30001/dich-vu/cong-ty-tnhh-ad-company">Logo</a></td>
      <td><table><tbody>
        <tr><td><a class="dento" href="?x=30001/dich-vu/cong-ty-tnhh-ad-company&nbsp;">Công ty TNHH AD Company</a></td></tr>
        <tr><td class="textbody">Địa chỉ: 123 Nguyễn Huệ, TP.HCM</td></tr>
        <tr><td class="textbody">Email: tdnguyenminh@ gmail.com Đại diện: Nguyễn Minh</td></tr>
        <tr><td class="textbody">Điện thoại: 0915.050.067 / 0909123456</td></tr>
        <tr><td class="textbody">Website: adcompany.com.vn</td></tr>
      </tbody></table></td>
    </tr></tbody></table>
    <table><tbody><tr>
      <td><table><tbody>
        <tr><td><a class="dento" href="?x=30002/co-quan/cong-an-tinh-long-an">Công an Tỉnh Long An</a></td></tr>
        <tr><td class="textbody">Email: congan@longan.gov.vn</td></tr>
      </tbody></table></td>
    </tr></tbody></table>
    <table><tbody><tr>
      <td><table><tbody>
        <tr><td><a class="dento" href="?x=30003/co-quan/chi-cuc-thue-huyen-duc-hoa">Chi cục Thuế Huyện Đức Hòa</a></td></tr>
        <tr><td class="textbody">Email: thue@example.vn</td></tr>
      </tbody></table></td>
    </tr></tbody></table>
    <table><tbody><tr>
      <td><table><tbody>
        <tr><td><a class="dento" href="?x=30004/co-quan/so-nong-nghiep-tinh">Sở Nông nghiệp và PTNT</a></td></tr>
        <tr><td class="textbody">Email: snn@example.vn</td></tr>
      </tbody></table></td>
    </tr></tbody></table>
    <table><tbody><tr>
      <td><table><tbody>
        <tr><td><a class="dento" href="?x=30005/xay-dung/cong-ty-san-admin">Công ty Sàn Admin</a></td></tr>
        <tr><td class="textbody">Email: truyenthongcongnghe@gmail.com</td></tr>
        <tr><td class="textbody">Website: diachidoanhnghiep.com</td></tr>
      </tbody></table></td>
    </tr></tbody></table>
    <a href="?diadanh=90/ho-chi-minh&page=2">2</a>
    <a href="?diadanh=90/ho-chi-minh&page=5">5</a>
  </body></html>`;

  const parsedDcdnList = parseDcdnListHtml(
    dcdnSampleHtml,
    'https://diachidoanhnghiep.com/?diadanh=90/ho-chi-minh&page=1',
    'TP. Hồ Chí Minh',
    'Tổng hợp'
  );
  assert.equal(parsedDcdnList.maxPage, 5);
  assert.equal(parsedDcdnList.hasNextPage, true);
  assert.equal(parsedDcdnList.companies.length, 2, 'Phai loai bo 3 co quan hanh chinh/nha nuoc');
  const adCo = parsedDcdnList.companies[0];
  assert.equal(adCo.listingUrl, 'https://diachidoanhnghiep.com/?x=30001/dich-vu/cong-ty-tnhh-ad-company');
  assert.equal(adCo.cleanDomain, 'adcompany.com.vn');
  assert.equal(adCo.websiteUrl, 'https://adcompany.com.vn/');
  assert.equal(adCo.phone, '0909123456');
  assert.equal(adCo.directEmails[0]?.email, 'tdnguyenminh@gmail.com');
  const adminCo = parsedDcdnList.companies[1];
  assert.equal(adminCo.directEmails.length, 0, 'Phai chan truyenthongcongnghe@gmail.com');
  assert.equal(adminCo.cleanDomain, null, 'Phai chan website diachidoanhnghiep.com');

  const dcdnDetailHtml = `<html><body>
    <div>0915.050.067 - Email: truyenthongcongnghe@gmail.com</div>
    <table><tbody>
      <tr><td class="tieude">Công ty TNHH Du lịch Việt Du</td></tr>
      <tr><td class="textbody">ĐC: 52/2 Út Tịch, TP.HCM</td></tr>
      <tr><td class="textbody">Email: sales@dulichvietdu.com</td></tr>
      <tr><td class="textbody">Điện thoại: 0915.050.067 / 0903123456</td></tr>
      <tr><td class="textbody">Website: http://dulichvietdu.com.vn</td></tr>
    </tbody></table>
  </body></html>`;
  const parsedDcdnDet = parseDcdnDetailHtml(
    dcdnDetailHtml,
    'https://diachidoanhnghiep.com/?x=21214/du-lich/viet-du'
  );
  assert.equal(parsedDcdnDet.companyName, 'Công ty TNHH Du lịch Việt Du');
  assert.equal(parsedDcdnDet.phone, '0903123456');
  assert.equal(parsedDcdnDet.cleanDomain, 'dulichvietdu.com.vn');
  assert.equal(parsedDcdnDet.directEmails[0]?.email, 'sales@dulichvietdu.com');

  // Guard checks
  assert.equal(isGovernmentAgencyCompanyName('Công an Tỉnh Long An'), true);
  assert.equal(isGovernmentAgencyCompanyName('Chi cục Thuế Huyện Đức Hòa'), true);
  assert.equal(isGovernmentAgencyCompanyName('Sở Nông nghiệp'), true);
  assert.equal(
    evaluateEntityEmailCoherence({
      email: 'info@congtyabc.vn',
      emailType: 'CORPORATE',
      emailDomain: 'congtyabc.vn',
      companyName: 'Công an Tỉnh Long An',
      foundOrigin: 'DCDN_DIRECT',
    }).ruleCode,
    'GOV_AGENCY_ENTITY'
  );
  assert.equal(
    evaluateEntityEmailCoherence({
      email: 'truyenthongcongnghe@gmail.com',
      emailType: 'GMAIL',
      emailDomain: 'gmail.com',
      companyName: 'Công ty ABC',
      foundOrigin: 'DCDN_DIRECT',
    }).auditBucket,
    'CONFIRMED_JUNK'
  );
  assert.equal(
    evaluateEntityEmailCoherence({
      email: 'admin@diachidoanhnghiep.com',
      emailType: 'CORPORATE',
      emailDomain: 'diachidoanhnghiep.com',
      companyName: 'Công ty ABC',
      foundOrigin: 'DCDN_DIRECT',
    }).auditBucket,
    'CONFIRMED_JUNK'
  );
  assert.equal(
    evaluateEntityEmailCoherence({
      email: 'contact.minh@gmail.com',
      emailType: 'GMAIL',
      emailDomain: 'gmail.com',
      companyName: 'Công ty TNHH Minh Phát',
      foundOrigin: 'DCDN_DIRECT',
    }).auditBucket,
    'LOCAL_MATCH_OK'
  );

  // RAM index DCDN listing ID 0ms skip
  assert.equal(
    extractDcdnListingId('https://diachidoanhnghiep.com/m/?x=21214/du-lich/viet-du'),
    '21214'
  );
  const dcdnMemIdx = createEmptyKnownEntityMemoryIndex();
  dcdnMemIdx.registerSite({
    id: 'dcdn-1',
    dedupeKey: 'dulichvietdu.com.vn',
    cleanDomain: 'dulichvietdu.com.vn',
    listingUrl: 'https://diachidoanhnghiep.com/?x=21214/du-lich/viet-du',
  });
  assert.equal(
    dcdnMemIdx.hasDcdnListingId('https://diachidoanhnghiep.com/m/?x=21214/other'),
    true
  );

  // Gate concurrency & Idle-Body Early Cut mock server test
  dcdnOriginGate.setMode('SINGLE_MACHINE');
  assert.equal(dcdnOriginGate.getEffectiveConcurrency(), 3, 'DCDN SINGLE_MACHINE /m/ phai concurrency=3');
  dcdnOriginGate.setMode('MULTI_MACHINE_SAFE');
  assert.equal(dcdnOriginGate.getEffectiveConcurrency(), 1, 'DCDN MULTI_MACHINE_SAFE phai concurrency=1');
  dcdnOriginGate.setMode('SINGLE_MACHINE');

  assert.equal(
    computeDirectoryGateHardTimeoutMs(30000),
    35000,
    'gateHardTimeoutMs voi totalTimeoutMs=30000 phai dat 35000ms (khong cat som o 25000ms)'
  );
  assert.equal(computeDirectoryGateHardTimeoutMs(undefined), 25000);

  // Idle-body early cut test: server sends 6KB HTML with ?x=9999 and hangs socket open 10s
  const idleServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    const chunk = `<html><body><a href="?x=9999/test">Test</a>${'<div>ok</div>'.repeat(500)}`;
    res.write(chunk);
    // Intentionally keep socket open to simulate hanging PHP footer query
    setTimeout(() => {
      try { res.end('</body></html>'); } catch { /* destroyed by early cut */ }
    }, 10_000);
  });
  await new Promise<void>((resolve) => idleServer.listen(0, '127.0.0.1', () => resolve()));
  const idleAddr = idleServer.address();
  const idlePort = typeof idleAddr === 'object' && idleAddr ? idleAddr.port : 0;
  try {
    const tCut0 = Date.now();
    const cutRes = await fetchDirectoryHtmlResilient(`http://127.0.0.1:${idlePort}/slow-footer`, {
      headerTimeoutMs: 5000,
      totalTimeoutMs: 10_000,
      idleBodyCutMs: 400,
      maxRetries: 0,
      silentDiagnostic: true,
    });
    const cutMs = Date.now() - tCut0;
    assert.equal(cutRes.ok, true, 'Idle-body early cut phai tra ok=true');
    assert.equal(cutRes.status, 200, 'Idle-body early cut phai tra status=200');
    assert.ok(cutMs < 1500, `Idle-body early cut phai cat trong < 1500ms (thuc te ${cutMs}ms)`);
  } finally {
    await new Promise<void>((resolve) => idleServer.close(() => resolve()));
  }

  // Observer keep-open preservation check
  assert.equal(
    shouldCloseChrome9222OnStart({
      useChrome9222: false,
      observerKeepOpen: true,
      sources: ['DIACHIDOANHNGHIEP'],
    }),
    false,
    'Khong duoc dong Chrome 9222 khi observerKeepOpen=true'
  );

  // 2-level menu parser test (?n= parents -> ?s= subcategories)
  const sampleMenuHtml = `<html><body>
    <a href="?n=12/dich-vu-thuong-mai-xnk">Dịch vụ - Thương mại - XNK</a>
    <a href="?s=109/dich-vu-thuong-mai-xnk/thuong-mai">Thương mại</a>
    <a href="?s=110/dich-vu-thuong-mai-xnk/tang-le-ma-chay">Tang lễ, ma chay</a>
    <a href="?n=80/bo-so-ban-nganh">Bộ - Sở - Ban ngành</a>
    <a href="?s=201/bo-so-ban-nganh/so-nong-nghiep">Sở Nông nghiệp</a>
  </body></html>`;
  const parsedMenu = parseDcdnTwoLevelMenuHtml(sampleMenuHtml);
  assert.ok(parsedMenu.parents.length >= 39, `Phai co >= 39 muc cha ?n= (thuc te ${parsedMenu.parents.length})`);
  const sub109 = parsedMenu.subcategories.find((s) => s.subId === '109');
  assert.ok(sub109 && sub109.parentSlug === 'dich-vu-thuong-mai-xnk' && !sub109.isAdmin);
  const sub110 = parsedMenu.subcategories.find((s) => s.subId === '110');
  assert.ok(sub110 && sub110.isAdmin === true, 'Tang le, ma chay phai duoc danh dau non-B2B');
  const sub201 = parsedMenu.subcategories.find((s) => s.subId === '201');
  assert.ok(sub201 && sub201.isAdmin === true, 'Muc con cua Bo - So - Ban nganh phai la non-B2B');

  // Combo planner: NEVER auto-inject vnr500; dedupe parent when child selected; collapse wide regions
  const dcdnEmptyFallback = buildDcdnOptimizedCombos({});
  assert.equal(dcdnEmptyFallback.length, 1);
  assert.equal(dcdnEmptyFallback[0]?.provinceSlug, `${DCDN_REGION_PREFIX}ho-chi-minh`, 'Khong duoc tu chen vnr500 khi khong chon');

  const dcdnDedupeParentSub = buildDcdnOptimizedCombos({
    regionCodes: [`${DCDN_REGION_PREFIX}ho-chi-minh`],
    categoryCodes: [
      `${DCDN_CAT_PREFIX}dich-vu-thuong-mai-xnk`,
      `${DCDN_SUB_PREFIX}109`,
    ],
  });
  assert.equal(dcdnDedupeParentSub.length, 1, 'Phai loai muc cha trung lap khi da chon muc con');
  assert.equal(dcdnDedupeParentSub[0]?.categorySlug, `${DCDN_SUB_PREFIX}109`);

  const dcdnWideWithSubs = buildDcdnOptimizedCombos({
    regionCodes: [
      `${DCDN_REGION_PREFIX}toan-quoc`,
      ...DCDN_DEFAULT_REGIONS.map((r) => `${DCDN_REGION_PREFIX}${r.code}`),
    ],
    categoryCodes: [`${DCDN_SUB_PREFIX}109`, `${DCDN_CAT_PREFIX}xay-dung-xay-lap`],
  });
  assert.equal(dcdnWideWithSubs.length, 2, 'Chon dien rong + 2 nganh/muc con chi chay dung 2 combo do');

  const dcdnOnlyProvs = buildDcdnOptimizedCombos({
    regionCodes: [
      `${DCDN_REGION_PREFIX}toan-quoc`,
      ...DCDN_DEFAULT_REGIONS.map((r) => `${DCDN_REGION_PREFIX}${r.code}`),
    ],
    categoryCodes: [],
  });
  assert.equal(dcdnOnlyProvs.length, DCDN_DEFAULT_REGIONS.length, 'Chi chon 63 tinh + toan-quoc => 63 tinh (bo toan-quoc)');
  assert.equal(dcdnOnlyProvs[0]?.provinceSlug, `${DCDN_REGION_PREFIX}ho-chi-minh`);

  // 2 provinces x 2 categories keeps session cross-filter
  const dcdn2x2 = buildDcdnOptimizedCombos({
    regionCodes: ['ho-chi-minh', 'tay-ninh'].map((c) => `${DCDN_REGION_PREFIX}${c}`),
    categoryCodes: ['dich-vu-thuong-mai-xnk', 'xay-dung-xay-lap'].map((c) => `${DCDN_CAT_PREFIX}${c}`),
  });
  assert.equal(dcdn2x2.length, 4, '2 tinh x 2 nganh giu nguyen 4 to hop session');

  assert.equal(
    detectDirectUrlSource('https://diachidoanhnghiep.com/?diadanh=90/ho-chi-minh'),
    'DIACHIDOANHNGHIEP'
  );
  const dcdnIsolated = buildIsolatedTurboCombos({
    mode: 'FULL_PIPELINE',
    sources: ['DIACHIDOANHNGHIEP'],
    regionCodes: [`${DCDN_REGION_PREFIX}ho-chi-minh`],
    categoryCodes: [`${DCDN_CAT_PREFIX}vnr500`],
  });
  assert.ok(dcdnIsolated.combos.every((c) => c.source === 'DIACHIDOANHNGHIEP'));

  assert.ok(
    tv247TaxV3.regions.every((r) => !r.code.startsWith('DCDN_')),
    'TV247 getTaxonomyGrouped() phai loai tru DCDN_'
  );

  const pmsExcludeDcdnAdmin = buildPmsMarketingWorkbookFromRows(
    [
      { email: 'truyenthongcongnghe@gmail.com', companyName: 'DCDN Admin', phone: '0915050067' },
      { email: 'sales@dulichvietdu.com', companyName: 'Du lịch Việt Du', phone: '0903123456' },
    ],
    { pmsMode: 'ALL_RAW_NO_CHECK' }
  );
  assert.equal(pmsExcludeDcdnAdmin.totalEligible, 1, 'PMS export phai loai truyenthongcongnghe@gmail.com');

  // Live read-only sequential 2-page stateless check (verify 0 HARD_TIMEOUT_CUT)
  diagnosticLogger.clearLogs();
  const dcdnHealth = await checkDcdnHealth();
  assert.equal(dcdnHealth.source, 'DIACHIDOANHNGHIEP');
  assert.ok(
    ['ONLINE', 'SLOW', 'UPSTREAM_502', 'CLOUDFLARE_BLOCKED', 'OFFLINE'].includes(dcdnHealth.status)
  );
  let dcdnLiveSummary = `live=${dcdnHealth.status}/${dcdnHealth.statusCode} (upstream timeout)`;
  if (dcdnHealth.status === 'ONLINE' || dcdnHealth.status === 'SLOW') {
    const p1 = await fetchDcdnResilient('https://diachidoanhnghiep.com/?diadanh=90/ho-chi-minh&page=1');
    const p2 = await fetchDcdnResilient('https://diachidoanhnghiep.com/?diadanh=90/ho-chi-minh&page=2');
    assert.equal(p1.status, 200, `DCDN page 1 phai HTTP 200 (thuc te ${p1.status})`);
    assert.equal(p2.status, 200, `DCDN page 2 phai HTTP 200 (thuc te ${p2.status})`);
    const parsedP1 = parseDcdnListHtml(
      p1.body,
      'https://diachidoanhnghiep.com/?diadanh=90/ho-chi-minh&page=1',
      'TP. Hồ Chí Minh',
      'Tổng hợp'
    );
    const parsedP2 = parseDcdnListHtml(
      p2.body,
      'https://diachidoanhnghiep.com/?diadanh=90/ho-chi-minh&page=2',
      'TP. Hồ Chí Minh',
      'Tổng hợp'
    );
    assert.ok(parsedP1.companies.length >= 5, `Trang 1 phai >= 5 DN (thuc te ${parsedP1.companies.length})`);
    assert.ok(parsedP2.companies.length >= 5, `Trang 2 phai >= 5 DN (thuc te ${parsedP2.companies.length})`);
    for (const it of [...parsedP1.companies, ...parsedP2.companies]) {
      assert.ok(
        !it.directEmails.some((g) => g.email.toLowerCase() === 'truyenthongcongnghe@gmail.com'),
        'Khong duoc ro ri truyenthongcongnghe@gmail.com'
      );
      assert.ok(
        !(it.phone || '').replace(/\D/g, '').includes('0915050067'),
        'Khong duoc ro ri hotline 0915050067'
      );
    }
    const hardTimeoutHits = diagnosticLogger
      .getSnapshot(50)
      .events.filter((e) => e.source === 'DIACHIDOANHNGHIEP' && e.code === 'HARD_TIMEOUT_CUT').length;
    assert.equal(hardTimeoutHits, 0, `Khong duoc co HARD_TIMEOUT_CUT tren DCDN (thuc te ${hardTimeoutHits})`);
    dcdnLiveSummary = `2-page live p1=${parsedP1.companies.length}(${p1.elapsedMs}ms)/p2=${parsedP2.companies.length}(${p2.elapsedMs}ms), 0 HARD_TIMEOUT_CUT`;
  }
  diagnosticLogger.clearLogs();

  const [group18SitesCount, group18EmailsCount] = await Promise.all([
    prisma.businessSite.count(),
    prisma.businessGmail.count(),
  ]);
  assert.equal(group18SitesCount, sitesBefore);
  assert.equal(group18EmailsCount, emailsBefore);

  console.log(
    `18. PASS: DIACHIDOANHNGHIEP (health=${dcdnHealth.status}/${dcdnHealth.statusCode}, ${dcdnLiveSummary}, idle-cut OK, 2-level ?s= tree OK, observer keep-open OK, 0 admin/gov leak, RAM ID skip OK, PMS exclude OK, DB intact ${group18SitesCount}/${group18EmailsCount}).`
  );

  // 19. Decoupled 2-lane harvester (Tab 1) & stateful background VerifierEngine (Tab 2)
  assert.equal(
    fs.existsSync(path.resolve(process.cwd(), 'src/components/EmailVerifyAuditTab.tsx')),
    true,
    'Phai ton tai src/components/EmailVerifyAuditTab.tsx'
  );
  assert.equal(UI_CONFIG.tabs.harvest, '1. Quét & Lấy Email');
  assert.equal(UI_CONFIG.tabs.verify, '2. Kiểm Tra & Lọc Email');
  assert.equal(UI_CONFIG.tabs.gmails, '3. Kho Email & Xuất PMS');
  assert.equal(UI_CONFIG.tabs.companies, '4. Website Doanh Nghiệp');

  const defaultFlags = resolveTurboExecutionFlags();
  assert.equal(defaultFlags.skipVerification, true, 'Mac dinh Tab 1 phai tat xac thuc SMTP');
  assert.equal(defaultFlags.autoGeminiAudit, false, 'Mac dinh Tab 1 phai tat hau kiem Gemini nen');
  const explicitBypassFalse = resolveTurboExecutionFlags({
    skipVerification: false,
    autoGeminiAudit: true,
  });
  assert.equal(explicitBypassFalse.skipVerification, false);
  assert.equal(explicitBypassFalse.autoGeminiAudit, false, 'autoGeminiAudit luon tat o Tab 1');

  const idleTurbo = getTurboEngineStatus();
  assert.equal(idleTurbo.state, 'IDLE');
  assert.equal(idleTurbo.skipVerification, true, 'TurboEngine IDLE phai co skipVerification=true');
  assert.equal(idleTurbo.lane3.enabled, false, 'TurboEngine IDLE phai co lane3.enabled=false');

  const idleVerifier = getVerifierEngineStatus();
  assert.equal(idleVerifier.state, 'IDLE');
  assert.equal(idleVerifier.checkedCount, 0);
  assert.equal(Array.isArray(idleVerifier.logs), true);

  const compatVerify = await verifyGmailLiveStatus('info@example-compat.vn', createVerifyContext(), {
    resolveMxFn: async () => [{ exchange: 'mail.example-compat.vn', priority: 10 }],
    resolveTxtFn: async () => [['v=spf1 mx -all']],
    probePort25Fn: async () => ({ open: true }),
    smtpRcptCheckFn: async (_mx, email) =>
      email.startsWith('info@')
        ? { code: 250, response: '250 2.1.5 Ok' }
        : { code: 550, response: '550 5.1.1 User unknown' },
  });
  assert.equal(compatVerify.verifyStatus, 'LIVE');

  const [group19SitesCount, group19EmailsCount] = await Promise.all([
    prisma.businessSite.count(),
    prisma.businessGmail.count(),
  ]);
  assert.equal(group19SitesCount, sitesBefore);
  assert.equal(group19EmailsCount, emailsBefore);

  console.log(
    `19. PASS: Tach 2 lan Quet (Tab 1) & VerifierEngine nen (Tab 2) (4 tabs OK, Turbo IDLE skipVerification=true/lane3=false, VerifierEngine IDLE OK, verifyGmailLiveStatus compat OK, DB intact ${group19SitesCount}/${group19EmailsCount}).`
  );

  // 20. Anti cross-source combo leak on TRANGVANG247 (fix 21,182 ghost combos) + In-Flight Liveness Tracker
  assert.equal(isNativeTv247Slug('ho-chi-minh'), true);
  assert.equal(isNativeTv247Slug('xay-dung'), true);
  assert.equal(isNativeTv247Slug('TVVN_FINDEX_123'), false);
  assert.equal(isNativeTv247Slug('DCDN_SUB_109'), false);
  assert.equal(isNativeTv247Slug('DCDN_CAT_xay-dung'), false);
  assert.equal(isNativeTv247Slug('DCDN_REGION_90'), false);
  assert.equal(isNativeTv247Slug('TVVN_REGION_tp-ho-chi-minh'), false);

  const tv247NativeRegions = Array.from({ length: 34 }, (_, i) => `tinh-test-${i + 1}`);
  const tv247NativeCats = ['xay-dung', 'co-khi', 'logistics', 'bao-bi', 'dien-tu'];
  const mixedRegions = [
    ...tv247NativeRegions,
    'DCDN_REGION_90',
    'TVVN_REGION_tp-ho-chi-minh',
    'CDDN_REGION_hcm',
    'OGOV_REGION_79',
  ];
  const mixedCats = [
    ...tv247NativeCats,
    ...Array.from({ length: 50 }, (_, i) => `TVVN_FINDEX_${1000 + i}`),
    ...Array.from({ length: 50 }, (_, i) => `DCDN_SUB_${200 + i}`),
    ...Array.from({ length: 20 }, (_, i) => `DCDN_CAT_cat-${i}`),
  ];

  const leakCheckResult = buildIsolatedTurboCombos({
    mode: 'FULL_PIPELINE',
    sources: ['TRANGVANG247'],
    regionCodes: mixedRegions,
    categoryCodes: mixedCats,
  });
  assert.equal(
    leakCheckResult.combos.length,
    34 * 5,
    `TRANGVANG247 chi duoc tao dung 170 chang thuan TV247 (thuc te ${leakCheckResult.combos.length})`
  );
  for (const combo of leakCheckResult.combos) {
    assert.equal(combo.source, 'TRANGVANG247');
    assert.ok(isNativeTv247Slug(combo.provinceSlug || ''), `Lo ma tinh cheo: ${combo.provinceSlug}`);
    assert.ok(isNativeTv247Slug(combo.categorySlug || ''), `Lo ma nganh cheo: ${combo.categorySlug}`);
  }

  const liveBefore = diagnosticLogger.getLivenessSnapshot();
  const testReqUrl = 'https://trangvang247.com/api/search?page=1';
  const testReqId = diagnosticLogger.beginInFlight('LANE1_DIR', 'TRANGVANG247', testReqUrl);
  const liveDuring = diagnosticLogger.getLivenessSnapshot();
  assert.ok(liveDuring.inFlightCount >= 1, 'inFlightCount phai >= 1 khi dang mo request');
  assert.ok(
    liveDuring.inFlightSample.some((item) => item.url === testReqUrl),
    'inFlightSample phai chua URL dang tai'
  );
  diagnosticLogger.endInFlight(testReqId);
  const liveAfter = diagnosticLogger.getLivenessSnapshot();
  assert.equal(liveAfter.inFlightCount, liveBefore.inFlightCount, 'inFlightCount phai quay ve ban dau sau endInFlight');
  assert.equal(
    liveAfter.totalHttpRequestsCompleted,
    liveBefore.totalHttpRequestsCompleted + 1,
    'totalHttpRequestsCompleted phai tang dung 1'
  );

  const [group20SitesCount, group20EmailsCount] = await Promise.all([
    prisma.businessSite.count(),
    prisma.businessGmail.count(),
  ]);
  assert.equal(group20SitesCount, sitesBefore);
  assert.equal(group20EmailsCount, emailsBefore);

  console.log(
    `20. PASS: Chong ro ri 21.182 chang TV247 (34x5=170 thuan, 0 TVVN/DCDN leak) & InFlight Liveness Tracker OK (DB intact ${group20SitesCount}/${group20EmailsCount}).`
  );

  // 21. Audit P0-P2 fixes: Maileroo suppression filter, shared verify context, TVVN placeholder strip
  const suppressedExtracted = extractEmailsFromSuppressionInput({
    rawText: 'bounce1@example-b2b.vn, J.Doe.Test@gmail.com\nbad@test.vn',
  });
  assert.ok(suppressedExtracted.includes('bounce1@example-b2b.vn'));
  assert.ok(suppressedExtracted.includes('jdoetest@gmail.com'));
  const wbSuppressed = buildPmsMarketingWorkbookFromRows(
    [
      { email: 'bounce1@example-b2b.vn', companyName: 'Cty A', phone: '0901112223' },
      { email: 'j.doe.test@gmail.com', companyName: 'Cty B', phone: '0902223334' },
      { email: 'valid@example-b2b.vn', companyName: 'Cty C', phone: '0903334445' },
    ],
    { pmsMode: 'ALL_RAW_NO_CHECK' },
    new Set(suppressedExtracted)
  );
  assert.equal(wbSuppressed.totalEligible, 1, 'PMS export phai loai tru email trong danh sach Suppressed');

  assert.equal(
    getSharedVerifyContext() === getSharedVerifyContext(),
    true,
    'getSharedVerifyContext phai giu singleton cache xuyen suot phien'
  );

  const tvvnSystemPolluted = parseTvvnListingCardsHtml(
    `<html><body><div class="listings_center">
      <h2><a href="https://www.trangvangvietnam.com/listings/12345/cong-ty-test.html">Công Ty Test TVVN</a></h2>
      <p>Địa chỉ: 0934 498 168 CÔNG TY CỔ PHẦN CÔNG NGHỆ VÀ THÔNG TIN DOANH NGHIỆP VIỆT</p>
      <p>Email: contact@testtvvn.vn | 0934 498 168</p>
      <p>${'Mô tả ngành nghề sản xuất kinh doanh thương mại dịch vụ xuất nhập khẩu. '.repeat(16)}</p>
    </div></body></html>`,
    'https://www.trangvangvietnam.com/srch/ho_chi_minh/xay_dung.html',
    'TP. Hồ Chí Minh',
    'Tổng hợp'
  );
  assert.equal(tvvnSystemPolluted.items.length, 0, 'Phai loai bo khoi/the chua hotline va ten don vi van hanh TVVN');

  const tvvnCardClean = parseTvvnListingCardsHtml(
    `<html><body><div class="listings_center">
      <h2><a href="https://www.trangvangvietnam.com/listings/12346/cong-ty-sach.html">Công Ty Sạch TVVN</a></h2>
      <p>Địa chỉ: 123 Nguyễn Văn Linh, Quận 7, TP. HCM</p>
      <p>Điện thoại: 0909 123 456 | Email: contact@sach-tvvn.vn</p>
    </div></body></html>`,
    'https://www.trangvangvietnam.com/srch/ho_chi_minh/xay_dung.html',
    'TP. Hồ Chí Minh',
    'Tổng hợp'
  );
  assert.equal(tvvnCardClean.items.length, 1, 'Phai parse duoc 1 the cong ty TVVN hop le');
  assert.equal(tvvnCardClean.items[0]?.companyName, 'Công Ty Sạch TVVN');

  const [group21SitesCount, group21EmailsCount] = await Promise.all([
    prisma.businessSite.count(),
    prisma.businessGmail.count(),
  ]);
  assert.equal(group21SitesCount, sitesBefore);
  assert.equal(group21EmailsCount, emailsBefore);

  console.log(
    `21. PASS: Maileroo Suppressed exclusion, shared VerifyContext cache & TVVN placeholder filter OK (DB intact ${group21SitesCount}/${group21EmailsCount}).`
  );

  console.log('\n=== TAT CA 21 NHOM NGHIEM THU DA DAT 100% ===');
}

main()
  .catch((err) => {
    console.error('NGHIEM THU THAT BAI:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
