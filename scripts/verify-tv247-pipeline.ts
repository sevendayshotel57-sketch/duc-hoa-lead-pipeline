import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { prisma } from '../src/lib/prisma';
import { fetchHtmlSmart } from '../src/lib/async-queue';
import {
  classifyAndNormalizeAnyEmail,
  decodeCloudflareEmail,
  extractEmailsFromHtml,
  normalizeBusinessWebsiteUrl,
  validateGoogleAccountPolicy,
} from '../src/lib/email-extractor';
import {
  getTaxonomyGrouped,
  parseTrangVang247Url,
  previewTrangVang247,
  syncTaxonomyFromTrangVang247,
} from '../src/services/trangvang247.service';
import { crawlSingleWebsiteUrlForTest } from '../src/services/website-crawler.service';
import {
  createVerifyContext,
  SmtpLineReader,
  verifyGmailLiveStatus,
} from '../src/services/gmail-verifier.service';
import { buildSimpleXlsxBuffer } from '../src/services/export-rollback.service';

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

  console.log('\n=== TAT CA 5 NHOM NGHIEM THU DA DAT 100% ===');
}

main()
  .catch((err) => {
    console.error('NGHIEM THU THAT BAI:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
