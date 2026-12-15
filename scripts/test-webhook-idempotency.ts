import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { ALL_ZONES, INDUSTRIAL_CLUSTERS } from '../src/config/duc-hoa-zones';
import {
  deepExtractGmailsFromHtml,
  decodeCloudflareEmail,
  isBoilerplateOrThirdPartyGmail,
} from '../src/lib/website-scanner';
import { validateGoogleAccountPolicy } from '../src/lib/gmail-policy';
import { isDucHoaLocationMatch, isValidDucHoaEnterprise } from '../src/lib/normalizer';
import { resetSerperVariantMemory, serperSafeSearch } from '../src/services/serper.service';
import {
  assertLinkedinChannelEnabled,
  isLinkedinChannelEnabled,
  LinkedinChannelLockedError,
} from '../src/services/settings.service';
import {
  createVerifySessionContext,
  SmtpLineReader,
  verifyGmailLiveStatus,
} from '../src/services/verifier.service';
import { prisma } from '../src/lib/prisma';

function collectFilesRecursive(dir: string): string[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFilesRecursive(fullPath));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      files.push(fullPath);
    }
  }
  return files;
}

function encodeCloudflareEmail(email: string, keyByte = 0x5a): string {
  let hex = keyByte.toString(16).padStart(2, '0');
  for (let i = 0; i < email.length; i += 1) {
    hex += (email.charCodeAt(i) ^ keyByte).toString(16).padStart(2, '0');
  }
  return hex;
}

async function main() {
  console.log('=== KIEM THU TOAN DIEN (KHONG GHI RAC VAO DEV.DB) ===');

  // 1. Default LinkedIn Kill-Switch must be OFF and block Serper + SignalHire
  const linkedinOn = await isLinkedinChannelEnabled();
  assert.equal(linkedinOn, false, 'Mac dinh linkedin_enabled phai la false');
  await assert.rejects(() => assertLinkedinChannelEnabled(), LinkedinChannelLockedError);

  let fetchCalledForLinkedin = false;
  const lkBlocked = await serperSafeSearch(['"KCN Tân Đức" LinkedIn Manager'], {
    apiKey: 'dummy-key',
    fetchFn: async () => {
      fetchCalledForLinkedin = true;
      return new Response('{}', { status: 200 });
    },
  });
  assert.equal(fetchCalledForLinkedin, false, 'Tuyet doi khong goi fetch khi co chu linkedin');
  assert.equal(lkBlocked.ok, false);
  assert.equal(lkBlocked.status, 403);
  console.log('1. PASS: Cong tac LinkedIn mac dinh TAT va chan cung 100% truy van LinkedIn.');

  // 2. Zero mock code + Zero emojis / decorative Unicode in UI & config
  const mockRoutePath = path.resolve(process.cwd(), 'src/app/api/webhooks/mock-callback/route.ts');
  assert.equal(fs.existsSync(mockRoutePath), false);

  const srcFiles = collectFilesRecursive(path.resolve(process.cwd(), 'src'));
  const forbiddenMockTokens = [
    'MOCK_EXTERNAL_APIS',
    'generateMockPlaces',
    'generateMockXrayResults',
    'mockVerifyGmail',
    'buildMockCallbackPayload',
    'triggerMockCallback',
  ];
  for (const filePath of srcFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    for (const token of forbiddenMockTokens) {
      assert.equal(content.includes(token), false, `Phat hien mock "${token}" trong ${filePath}`);
    }
    if (filePath.includes(`${path.sep}config${path.sep}ui-config.ts`) || filePath.includes(`${path.sep}components${path.sep}`)) {
      assert.equal(
        /\p{Extended_Pictographic}/u.test(content),
        false,
        `Phat hien emoji/icon Unicode trong ${filePath}`
      );
    }
  }
  console.log('2. PASS: Khong con ma gia lap va khong co emoji/Unicode trang tri trong UI.');

  // 3. 22 Duc Hoa industrial zones across 4 clusters & location match
  assert.equal(INDUSTRIAL_CLUSTERS.length, 4, 'Phai co du 4 cum cong nghiep Duc Hoa');
  assert.equal(ALL_ZONES.length, 22, 'Phai co du 22 vung KCN / CCN / truc Duc Hoa');
  assert.equal(
    isDucHoaLocationMatch('Tuyển tổng vụ tiếng Trung tại CCN Liên Hưng, Đức Hòa, Tây Ninh'),
    true
  );
  assert.equal(
    isDucHoaLocationMatch('Nhà máy tại KCN Tân Đức, Đức Hòa Hạ, Long An'),
    true
  );
  assert.equal(
    isDucHoaLocationMatch('Tuyển dụng KCN VSIP Thuận An, Bình Dương'),
    false
  );
  assert.equal(
    isDucHoaLocationMatch('Công ty TNHH ABC, Quận 12, TP.HCM'),
    false
  );
  assert.equal(
    isValidDucHoaEnterprise('Công ty May Mặc ABC', 'Đức Hòa Đông, Đức Hòa, Long An').valid,
    true
  );
  console.log('3. PASS: Ban do 4 cum / 22 vung Duc Hoa & bo loc dia ban hoat dong chinh xac.');

  // 4. BOILERPLATE_GMAIL_FILTER & deepExtractGmailsFromHtml (Cloudflare, [at], Chinese FDI, phone separation)
  assert.equal(isBoilerplateOrThirdPartyGmail('thietkeweb.abc@gmail.com', 'abc.vn', false), true);
  assert.equal(
    isBoilerplateOrThirdPartyGmail('doanhnghiepvathuongmai.vn@gmail.com', 'doanhnghiepvathuongmai.vn', false),
    true
  );
  assert.equal(isBoilerplateOrThirdPartyGmail('cskh.topcv@gmail.com', 'topcv.vn', false), true);
  assert.equal(
    isBoilerplateOrThirdPartyGmail('tuyendung.baobihaidang@gmail.com', 'baobihaidang.vn', true),
    false
  );

  const cfHex = encodeCloudflareEmail('tongvu.fdi@gmail.com', 0x42);
  const sampleHtml = `
    <html>
      <head><title>Công ty TNHH Nhựa Á Châu - KCN Hải Sơn</title></head>
      <body>
        <table>
          <tr><td>0909123456</td><td>hr.achau@gmail.com</td></tr>
          <tr><td>Phiên dịch tiếng Trung Tổng vụ:</td><td><span data-cfemail="${cfHex}">[email]</span></td></tr>
          <tr><td>Thu mua: thumua.achau [at] gmail.com</td><td><a href="mailto:ketoan.achau%40gmail.com?subject=HD">Email</a></td></tr>
          <tr><td>Footer:</td><td>thietkeweb.pro@gmail.com</td></tr>
        </table>
      </body>
    </html>
  `;
  const extracted = deepExtractGmailsFromHtml(sampleHtml, 'https://nhuaachau.vn/lien-he', {
    isCompanyOwnSite: true,
  });
  const gmMap = new Map(extracted.gmails.map((g) => [g.email, g]));
  assert.ok(gmMap.has('hr.achau@gmail.com'));
  assert.ok(gmMap.has('tongvu.fdi@gmail.com'));
  assert.ok(gmMap.has('thumua.achau@gmail.com'));
  assert.ok(gmMap.has('ketoan.achau@gmail.com'));
  assert.equal(gmMap.has('thietkeweb.pro@gmail.com'), false, 'Phai chan Gmail thiet ke web');
  assert.equal(
    gmMap.get('tongvu.fdi@gmail.com')?.department,
    'Tổng vụ / Tiếng Trung (FDI)',
    'Phai gan nhan Tong vu / Tieng Trung (FDI)'
  );
  assert.equal(decodeCloudflareEmail(cfHex), 'tongvu.fdi@gmail.com');
  console.log('4. PASS: BOILERPLATE_GMAIL_FILTER & deepExtractGmailsFromHtml giai ma chuan.');

  // 5. Google Policy + canonical dot deduplication
  assert.equal(validateGoogleAccountPolicy('ab@gmail.com').verifyStatus, 'INVALID');
  assert.equal(validateGoogleAccountPolicy('hr_co@gmail.com').verifyStatus, 'INVALID');
  assert.equal(
    validateGoogleAccountPolicy('a.dong.tf@gmail.com').canonicalGmail,
    'adongtf@gmail.com'
  );

  // 6. serperSafeSearch flat query & HTTP 400 degradation (without DB cache check)
  resetSerperVariantMemory();
  let attempt = 0;
  const sRes = await serperSafeSearch(
    ['"KCN Hải Sơn" Đức Hòa "gmail.com"', 'KCN Hải Sơn Đức Hòa gmail.com'],
    {
      patternKey: 'test_p',
      apiKey: 'dummy',
      fetchFn: async (_u, init) => {
        const body = JSON.parse(String(init?.body || '{}')) as { q?: string };
        assert.equal(/[()]/.test(body.q || ''), false);
        assert.equal(/\sOR\s/.test(body.q || ''), false);
        attempt += 1;
        if (attempt === 1) return new Response('bad pattern', { status: 400 });
        return new Response(JSON.stringify({ organic: [{ title: 'OK' }] }), { status: 200 });
      },
    }
  );
  assert.equal(sRes.ok, true);
  assert.equal(sRes.variantIndex, 1);
  console.log('5-6. PASS: Google Policy & serperSafeSearch ha bac HTTP 400 an toan.');

  // 7. RFC-5321 Multi-line SmtpLineReader & Layer 3->4 fallback
  const reader = new SmtpLineReader();
  reader.pushChunk('250-mx.google.com at your service\r\n250-SIZE 157286400\r\n');
  reader.pushChunk('250 SMTPUTF8\r\n');
  const multi250 = await reader.readResponse(1000);
  assert.equal(multi250.code, 250);
  assert.ok(multi250.response.includes('SMTPUTF8'));

  reader.pushChunk('550-5.1.1 The email account that you tried to reach does not exist.\r\n550 5.1.1 gsmtp\r\n');
  const multi550 = await reader.readResponse(1000);
  assert.equal(multi550.code, 550);

  const ctx = createVerifySessionContext('mv-key');
  const vRes = await verifyGmailLiveStatus('hr.tanduc@gmail.com', ctx, {
    resolveMxFn: async () => [{ exchange: 'gmail-smtp-in.l.google.com', priority: 5 }],
    fetchFn: async () =>
      new Response(JSON.stringify({ resultcode: 4, credits: 0, error: 'Insufficient credits' }), {
        status: 200,
      }),
    probePort25Fn: async () => ({ open: true }),
    smtpRcptCheckFn: async () => ({ code: 250, response: '250 2.1.5 OK' }),
  });
  assert.equal(ctx.millionVerifierEmpty, true);
  assert.equal(vRes.verifyStatus, 'VALID');
  assert.equal(vRes.verifyMethod, 'GOOGLE_SMTP_250');
  console.log('7. PASS: SmtpLineReader da dong RFC-5321 va luong fallback Lop 3->4 hoat dong chuan.');

  console.log('\n=== TAT CA 7 NHOM KIEM THU PART 6 DA VUOT QUA 100% ===');
}

main()
  .catch((err) => {
    console.error('KIEM THU THAT BAI:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
