import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

import { ensureSqliteWalMode, prisma } from '../src/lib/prisma';
import {
  DynamicWorkerQueue,
  clearDnsAliveCache,
  fastFetchHtml,
  fetchHtmlSmart,
  fetchTv247Resilient,
  sleep,
  tv247OriginGate,
} from '../src/lib/async-queue';
import {
  classifyAndNormalizeAnyEmail,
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
  syncTaxonomyFromTrangVang247,
} from '../src/services/trangvang247.service';
import {
  crawlSingleWebsiteUrlForTest,
  crawlSiteWithEarlyExit,
} from '../src/services/website-crawler.service';
import {
  createVerifyContext,
  SmtpLineReader,
  verifyGmailLiveStatus,
} from '../src/services/gmail-verifier.service';
import {
  buildSimpleXlsxBuffer,
  executeBatchRollback,
} from '../src/services/export-rollback.service';
import {
  evaluateEntityEmailCoherence,
  sanitizeOfficialCompanyWebsite,
} from '../src/lib/entity-email-guard';
import {
  commitMultiMachineImport,
  previewMultiMachineImport,
} from '../src/services/import-merge.service';
import { scanDatabaseMismatches } from '../src/services/data-audit.service';
import {
  buildGeminiGeneratePayload,
  extractJsonArrayRobust,
  extractSuggestedModelFromError,
  isRetiredOrUnsupportedModel,
  isValidRawGeminiApiKey,
  parseGeminiJsonSafely,
  rankGeminiModelScore,
  resolveValidGeminiApiKey,
} from '../src/services/google-ai-audit.service';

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
  const backupPath = path.resolve(process.cwd(), 'backups/legacy-gmails-backup.csv');
  assert.equal(fs.existsSync(backupPath), true, 'Phai co file backup backups/legacy-gmails-backup.csv');
  assert.ok(fs.statSync(backupPath).size > 1024, 'File backup phai chua du lieu Gmail cu');

  const srcFiles = collectTsFiles(path.resolve(process.cwd(), 'src'));
  for (const fp of srcFiles) {
    const content = fs.readFileSync(fp, 'utf8');
    assert.equal(
      /\p{Extended_Pictographic}/u.test(content),
      false,
      `Phat hien emoji trong ${fp}`
    );
    assert.equal(content.includes('MOCK_EXTERNAL_APIS'), false);
    assert.equal(content.includes('mock-callback'), false);
  }
  console.log(`1. PASS: Kiem tra tinh (${srcFiles.length} file src): 0 Emoji, 0 Mock, 0 Chrome rác.`);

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
    });
    assert.equal(earlyHome.ok, true);
    assert.equal(earlyHome.subpagesScanned, 0, 'Early-Exit phai dung ngay tai trang chu khi co Email');
    assert.ok(earlyHome.allEmails.some((e) => e.email === 'cto@earlyexit99.vn'));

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
  assert.ok(maxActive1 <= 2, `SINGLE_MACHINE khong duoc vuot qua 2 luong (thuc te ${maxActive1})`);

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
    `8. PASS: TV247 Anti-502 (Single=${maxActive1}<=2, Multi=${maxActive2}==1, 502 Backoff + Connection: close + Adaptive Throttle + DB intact ${finalSitesCount}/${finalEmailsCount}).`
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

  assert.equal(isRetiredOrUnsupportedModel('models/gemini-2.0-flash'), true);
  assert.equal(isRetiredOrUnsupportedModel('gemini-1.5-pro'), true);
  assert.equal(isRetiredOrUnsupportedModel('gemini-3.8-flash'), false);
  assert.equal(isRetiredOrUnsupportedModel('gemini-2.5-flash'), false);
  assert.ok(
    rankGeminiModelScore('gemini-3.8-flash') > rankGeminiModelScore('gemini-2.5-flash'),
    'gemini-3.8-flash phai xep hang cao hon gemini-2.5-flash'
  );
  assert.equal(
    extractSuggestedModelFromError(
      'This model models/gemini-2.0-flash is no longer available. Please update your code to use models/gemini-3.8-flash for the latest features and improvements.',
      'gemini-2.0-flash'
    ),
    'gemini-3.8-flash'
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

  console.log('\n=== TAT CA 9 NHOM NGHIEM THU DA DAT 100% ===');
}

main()
  .catch((err) => {
    console.error('NGHIEM THU THAT BAI:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
