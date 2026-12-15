import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import * as ducHoaZones from '../src/config/duc-hoa-zones';
import {
  buildVisualTaskQueue,
  DIRECT_DIRECTORY_PORTALS,
  RECRUITMENT_PORTALS,
} from '../src/config/recruitment-sources';
import {
  clearGoogleWebCooldown,
  detectBlockedSignal,
  getChromeParallelTabs,
  isBlockedLinkedinUrl,
  isGoogleWebInCooldown,
  markGoogleWebBlockedCooldown,
  setChromeParallelTabs,
  SPEED_DWELL_MS,
  unwrapSearchRedirectUrl,
} from '../src/lib/chrome-observer';
import {
  deepExtractGmailsFromHtml,
  decodeCloudflareEmail,
  isBoilerplateOrThirdPartyGmail,
  STRICT_PLATFORM_BLACKLIST,
} from '../src/lib/website-scanner';
import { validateGoogleAccountPolicy } from '../src/lib/gmail-policy';
import {
  classifyLeadTitle,
  isDucHoaLocationMatch,
  isValidDucHoaEnterprise,
} from '../src/lib/normalizer';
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
import {
  HARD_JUNK_DOMAINS,
  inspectSerpAndBailoutIfIrrelevant,
  isHardJunkDomain,
  resolveVisualEngineOrder,
  scoreSerpCard,
} from '../src/services/visual-harvester.service';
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
  console.log('=== KIEM THU TOC DO TURBO + EARLY BAILOUT <20MS + CDP POOL DA TAB ===');

  // 1. Static source verification
  const pkg = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8')
  ) as { dependencies?: Record<string, string> };
  assert.ok(pkg.dependencies?.['puppeteer-core']);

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
    assert.equal(
      content.includes('setRequestInterception'),
      false,
      `Khong duoc su dung setRequestInterception trong ${filePath}`
    );
    assert.equal(
      content.includes('google.com/search?q='),
      false,
      `Khong duoc nhay thang google.com/search?q= trong ${filePath}`
    );
    assert.equal(content.includes('num=20'), false, `Khong duoc dung &num=20 trong ${filePath}`);
    assert.equal(content.includes('--enable-automation'), false);
    assert.equal(
      content.includes('--disable-blink-features=AutomationControlled'),
      false,
      `Phai bo co canh bao vang AutomationControlled trong ${filePath}`
    );
    assert.equal(content.includes('%40gmail.com'), false);

    for (const token of forbiddenMockTokens) {
      assert.equal(content.includes(token), false, `Phat hien mock "${token}" trong ${filePath}`);
    }
    assert.equal(
      /\p{Extended_Pictographic}/u.test(content),
      false,
      `Phat hien emoji/icon Unicode trang tri trong ${filePath}`
    );
  }

  const chromeObserverSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/lib/chrome-observer.ts'),
    'utf8'
  );
  assert.equal(chromeObserverSrc.includes('keyboard.type'), false);
  assert.equal(chromeObserverSrc.includes('smartScrollAndReveal'), false);
  assert.equal(chromeObserverSrc.includes("behavior: 'smooth'"), false);
  assert.ok(chromeObserverSrc.includes('workerPages'));
  assert.ok(chromeObserverSrc.includes('Network.setBlockedURLs'));
  assert.ok(chromeObserverSrc.includes('*://*.linkedin.com/*'));
  assert.ok(chromeObserverSrc.includes('*://*.licdn.com/*'));
  assert.ok(chromeObserverSrc.includes('*://*.google-analytics.com/*'));
  assert.ok(chromeObserverSrc.includes('*.woff2'));
  assert.equal(SPEED_DWELL_MS.TURBO, 0);
  assert.equal(getChromeParallelTabs(), 3);
  setChromeParallelTabs(5);
  assert.equal(getChromeParallelTabs(), 5);
  setChromeParallelTabs(3);

  const zonesSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/config/duc-hoa-zones.ts'),
    'utf8'
  );
  assert.equal(zonesSrc.includes("'KCN Ánh Hồng Đức Hòa'"), false);

  const visualHarvesterSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/services/visual-harvester.service.ts'),
    'utf8'
  );
  assert.equal(visualHarvesterSrc.includes('smartScrollAndReveal'), false);
  assert.ok(visualHarvesterSrc.includes('inspectSerpAndBailoutIfIrrelevant'));
  console.log('1. PASS: Chrome TURBO 0ms, bo co vang, Pool 3/5 tab, CDP chan rac & LinkedIn.');

  // 2. <20ms Early-Bailout Gatekeeper Tests
  assert.ok(HARD_JUNK_DOMAINS.includes('support.google.com'));
  assert.ok(HARD_JUNK_DOMAINS.includes('workspace.google.com'));
  assert.equal(isHardJunkDomain('https://support.google.com/mail/answer/56256'), true);
  assert.equal(isHardJunkDomain('https://vieclamlongan.vn/tuyen-dung-123'), false);

  // Rule 2: Bing dropped site:linkedin.com and returned support.google.com / workspace.google.com
  const mismatchDecision = inspectSerpAndBailoutIfIrrelevant({
    query: 'site:linkedin.com "gmail.com" "KCN Ánh Hồng"',
    cards: [
      {
        title: 'Create a Gmail account - Gmail Help',
        link: 'https://support.google.com/mail/answer/56256',
        snippet: 'Sign up for Google Mail.',
      },
      {
        title: 'Google Workspace Email',
        link: 'https://workspace.google.com/products/gmail/',
        snippet: 'Business email for teams.',
      },
      {
        title: 'Google Home',
        link: 'https://www.google.com/',
        snippet: 'Search the world information.',
      },
    ],
  });
  assert.equal(mismatchDecision.bailout, true);
  assert.equal(mismatchDecision.reason, 'SITE_DOMAIN_MISMATCH');
  assert.ok(
    mismatchDecision.elapsedMs < 20,
    `Thoi gian cat som phai < 20ms (thuc te: ${mismatchDecision.elapsedMs}ms)`
  );

  // Rule 1: .b_no or "Bao gồm kết quả cho"
  const rewrittenDecision = inspectSerpAndBailoutIfIrrelevant({
    query: '"KCN Resco" "gmail.com"',
    hasNoResultsBanner: false,
    bannerText: 'Bao gồm kết quả cho KCN Reso. Bạn có chỉ muốn kết quả cho...',
    cards: [
      {
        title: 'Wikipedia',
        link: 'https://en.wikipedia.org/wiki/Main_Page',
        snippet: 'Encyclopedia',
      },
    ],
  });
  assert.equal(rewrittenDecision.bailout, true);
  assert.equal(rewrittenDecision.reason, 'EMPTY_OR_REWRITTEN_SERP');
  assert.ok(rewrittenDecision.elapsedMs < 20);

  // Rule 3: Top 4 all scored <= 0
  const top4TrashDecision = inspectSerpAndBailoutIfIrrelevant({
    query: '"gmail.com" "KCN Xuyen A"',
    cards: [
      {
        title: 'Microsoft Office',
        link: 'https://www.office.com/',
        snippet: 'Sign in',
      },
      {
        title: 'WikiHow Guide',
        link: 'https://www.wikihow.com/Make-Email',
        snippet: 'Tutorial',
      },
      {
        title: 'Random Blog',
        link: 'https://example-unrelated.org/post',
        snippet: 'Weather in London today',
      },
      {
        title: 'Random Forum',
        link: 'https://forum-other.net/topic',
        snippet: 'Music lyrics',
      },
    ],
  });
  assert.equal(top4TrashDecision.bailout, true);
  assert.equal(top4TrashDecision.reason, 'TOP4_IRRELEVANT');
  assert.ok(top4TrashDecision.elapsedMs < 20);

  // Rule 4: Valid Duc Hoa recruitment portal passes & filters detailCandidates >= 3
  const validDecision = inspectSerpAndBailoutIfIrrelevant({
    query: '"gmail.com" "KCN Tân Đức" tuyển dụng',
    cards: [
      {
        title: 'Tuyển nhân sự KCN Tân Đức - Đức Hòa Long An',
        link: 'https://vieclamlongan.vn/tuyen-dung-kcn-tan-duc-123.html',
        snippet: 'Gửi CV về hr.tanduc.mfg@gmail.com hoặc liên hệ phòng HCNS.',
      },
      {
        title: 'Google Support Junk',
        link: 'https://support.google.com/accounts',
        snippet: 'Help',
      },
      {
        title: 'LinkedIn Snippet Only',
        link: 'https://www.linkedin.com/in/abc',
        snippet: 'KCN Tân Đức Long An tuyendung@gmail.com',
      },
    ],
  });
  assert.equal(validDecision.bailout, false);
  assert.equal(validDecision.detailCandidates.length, 1);
  assert.equal(
    validDecision.detailCandidates[0].link,
    'https://vieclamlongan.vn/tuyen-dung-kcn-tan-duc-123.html'
  );
  assert.ok(scoreSerpCard(validDecision.detailCandidates[0]) >= 5);
  assert.ok(validDecision.elapsedMs < 20);
  console.log(
    `2. PASS: Bo loc cat som 4 luat + 24 junk domains hoat dong trong ${validDecision.elapsedMs}ms (<20ms).`
  );

  // 3. Anti-403 cooldown + redirect unwrap + LinkedIn kill switch
  assert.equal(
    detectBlockedSignal({ httpStatus: 403, url: 'https://www.google.com/search', bodyText: '' }),
    true
  );
  clearGoogleWebCooldown();
  assert.deepEqual(
    resolveVisualEngineOrder('ANTI_403_AUTO', 'BING', false),
    ['BING', 'YAHOO', 'DUCKDUCKGO']
  );
  markGoogleWebBlockedCooldown(60_000);
  assert.equal(isGoogleWebInCooldown(), true);
  clearGoogleWebCooldown();

  const encodedTarget = Buffer.from('https://www.linkedin.com/posts/abc', 'utf8').toString('base64url');
  assert.equal(
    isBlockedLinkedinUrl(unwrapSearchRedirectUrl(`https://www.bing.com/ck/a?u=a1${encodedTarget}`)),
    true
  );
  assert.equal(await isLinkedinChannelEnabled(), false);
  await assert.rejects(() => assertLinkedinChannelEnabled(), LinkedinChannelLockedError);

  let fetchCalled = false;
  const blockedSerper = await serperSafeSearch(['"KCN Tân Đức" LinkedIn Manager'], {
    apiKey: 'dummy',
    fetchFn: async () => {
      fetchCalled = true;
      return new Response('{}', { status: 200 });
    },
  });
  assert.equal(fetchCalled, false);
  assert.equal(blockedSerper.status, 403);
  console.log('3. PASS: Anti-403 + Zero-Touch LinkedIn Firewall an toan 100%.');

  // 4. Priority queue ordering + 11 direct portal URLs + clean Bing queries (no /posts after site:)
  assert.ok(RECRUITMENT_PORTALS.length >= 18);
  const directDomains = new Set([
    ...RECRUITMENT_PORTALS.filter((p) => p.searchUrl).map((p) => p.domain),
    ...DIRECT_DIRECTORY_PORTALS.map((d) => d.domain),
  ]);
  for (const requiredDomain of [
    'trangvangvietnam.com',
    'vieclamlongan.vn',
    '123job.vn',
    'jobsgo.vn',
    'vieclam24h.vn',
    'careerlink.vn',
    'careerviet.vn',
    'timviec365.vn',
    'vieclamtot.com',
    'joboko.com',
    'hosocongty.vn',
  ]) {
    assert.ok(directDomains.has(requiredDomain));
  }

  const queue = buildVisualTaskQueue(
    [
      'GOOGLE_LINKEDIN_SAFE',
      'RECRUITMENT_PORTALS_DEEP',
      'PUBLIC_SOCIAL_CLASSIFIEDS',
      'OPEN_WEB_ALL_GMAILS',
    ],
    ['KCN_TAN_DUC', 'KCN_ANH_HONG']
  );
  assert.equal(queue[0].mode, 'SERPER_TURBO_TO_CHROME');
  for (const t of queue) {
    assert.equal(isBlockedLinkedinUrl(t.queryOrUrl), false);
    assert.equal(t.queryOrUrl.includes('@gmail.com'), false);
    assert.equal(t.queryOrUrl.includes('site:linkedin.com/posts'), false);
  }
  console.log(`4. PASS: Hang doi uu tien Serper Turbo -> San truc tiep -> SERP sach (${queue.length} tasks).`);

  // 5. Open Gmail policy + RFC-5321 SMTP verification
  assert.equal('EXCLUDED_TITLES' in ducHoaZones, false);
  assert.equal(classifyLeadTitle('Nguyễn Văn An', 'Công nhân sản xuất').excluded, false);
  assert.equal(STRICT_PLATFORM_BLACKLIST.includes('timviec365'), true);
  assert.equal(
    isBoilerplateOrThirdPartyGmail('hotro.timviec365@gmail.com', 'timviec365.vn', false),
    true
  );

  const cfHex = encodeCloudflareEmail('tongvu.fdi@gmail.com', 0x42);
  const sampleHtml = `
    <html><body><table>
      <tr><td>0909123456</td><td>hr.achau@gmail.com</td></tr>
      <tr><td>Tiếng Trung:</td><td><span data-cfemail="${cfHex}">[email]</span></td></tr>
    </table></body></html>
  `;
  const extracted = deepExtractGmailsFromHtml(sampleHtml, 'https://nhuaachau.vn/lien-he', {
    isCompanyOwnSite: true,
  });
  const gmMap = new Map(extracted.gmails.map((g) => [g.email, g]));
  assert.ok(gmMap.has('hr.achau@gmail.com'));
  assert.ok(gmMap.has('tongvu.fdi@gmail.com'));
  assert.equal(decodeCloudflareEmail(cfHex), 'tongvu.fdi@gmail.com');
  assert.equal(isDucHoaLocationMatch('KCN Tân Đức, Đức Hòa, Long An'), true);
  assert.equal(isValidDucHoaEnterprise('Công ty May Mặc ABC', 'Đức Hòa Đông, Long An').valid, true);
  assert.equal(validateGoogleAccountPolicy('a.dong.tf@gmail.com').canonicalGmail, 'adongtf@gmail.com');

  resetSerperVariantMemory();
  const reader = new SmtpLineReader();
  reader.pushChunk('250-mx.google.com at your service\r\n250 SMTPUTF8\r\n');
  assert.equal((await reader.readResponse(1000)).code, 250);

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
  assert.equal(vRes.verifyStatus, 'VALID');
  assert.equal(vRes.verifyMethod, 'GOOGLE_SMTP_250');
  console.log('5. PASS: Boc tach DOM/Cloudflare, Google Policy & RFC-5321 SMTP chuan.');

  console.log('\n=== TAT CA 5 NHOM KIEM THU TURBO & EARLY BAILOUT DA VUOT QUA 100% ===');
}

main()
  .catch((err) => {
    console.error('KIEM THU THAT BAI:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
