import assert from 'node:assert/strict';
import { SES_REASON_CODES } from '../src/config/email-filter-rules';
import {
  extractNormalizedEmailsFromText,
  normalizeStrictEmail,
  type ExclusionLookup,
} from '../src/services/ses-exclusion.service';
import {
  auditDomainTier4,
  classifyAfterDomainAuditConservative,
  classifyAfterEsmtpProbe,
  evaluateTiers1To3,
  isWebsiteCorroborated,
  probeOutboundPort25,
  runLocalDryRunPreview,
  type DomainAuditResult,
} from '../src/services/ses-safe-pipeline.service';
import {
  buildPmsCsvFromFormattedRows,
  filterAndFormatPmsRows,
} from '../src/services/export-rollback.service';
import {
  createSesSnapshot,
  deleteSesSnapshotFile,
  listSesSnapshots,
} from '../src/services/ses-snapshot.service';

async function main() {
  console.log('=== 1. Tier 1 Normalization & Extraction ===');
  assert.equal(normalizeStrictEmail(' \u200BInfo@Example.VN.,; '), 'info@example.vn');
  assert.equal(normalizeStrictEmail('\uFEFFmailto:SALES@Company.com?subject=hi'), 'sales@company.com');
  const parsed = extractNormalizedEmailsFromText(
    'a@one.vn, "b@two.vn"; c@three.vn\n\u200Ba@one.vn.\tinvalid-token'
  );
  assert.deepEqual(parsed, ['a@one.vn', 'b@two.vn', 'c@three.vn']);

  const mockLookup: ExclusionLookup = {
    sentSet: new Set(['sent@company.vn']),
    hardBounceSet: new Set(['b1@badcorp.vn', 'b2@badcorp.vn', 'g1@gmail.com', 'g2@gmail.com']),
    domainBounceCounts: new Map([['badcorp.vn', 2]]),
    penalizedDomainMap: new Map([['badcorp.vn', 2]]),
  };
  const seen = new Set<string>();

  const sentRes = evaluateTiers1To3({
    rawEmail: '  SENT@company.vn. ',
    exclusionLookup: mockLookup,
    seenNormalizedEmails: seen,
  });
  assert.equal(sentRes.rejected, true);
  assert.equal(sentRes.reasonCode, SES_REASON_CODES.DEAD_EXCLUDED_SENT);

  const hbRes = evaluateTiers1To3({
    rawEmail: 'b1@badcorp.vn',
    exclusionLookup: mockLookup,
    seenNormalizedEmails: seen,
  });
  assert.equal(hbRes.rejected, true);
  assert.equal(hbRes.reasonCode, SES_REASON_CODES.DEAD_EXCLUDED_HARD_BOUNCE);

  const dupA = evaluateTiers1To3({
    rawEmail: 'hello@unique.vn',
    exclusionLookup: mockLookup,
    seenNormalizedEmails: seen,
  });
  const dupB = evaluateTiers1To3({
    rawEmail: 'HELLO@unique.vn.',
    exclusionLookup: mockLookup,
    seenNormalizedEmails: seen,
  });
  assert.equal(dupA.rejected, false);
  assert.equal(dupB.rejected, true);
  assert.equal(dupB.reasonCode, SES_REASON_CODES.DEAD_DUPLICATE_IN_DB);

  // Corporate domain >=2 bounces gets penalized flag, gmail.com does NOT
  const corpPeer = evaluateTiers1To3({
    rawEmail: 'sales@badcorp.vn',
    exclusionLookup: mockLookup,
  });
  assert.equal(corpPeer.rejected, false);
  assert.equal(corpPeer.isDomainPenalizedBounceCluster, true);

  const gmailPeer = evaluateTiers1To3({
    rawEmail: 'someone.valid@gmail.com',
    exclusionLookup: mockLookup,
  });
  assert.equal(gmailPeer.rejected, false);
  assert.equal(gmailPeer.isDomainPenalizedBounceCluster, false);

  console.log('=== 2. Tier 2 Artifacts, Syntax & System Roles ===');
  for (const artifact of [
    'logo@2x.png',
    'banner@3x.webp',
    'icon.svg',
    'err@sentry.io',
    'abc@wixpress.com',
    'user@example.com',
    'user@yourdomain.com',
    'user@domain.com',
    'admin@localhost',
  ]) {
    const r = evaluateTiers1To3({ rawEmail: artifact });
    assert.equal(r.rejected, true, `Expected artifact rejected: ${artifact}`);
    assert.equal(r.reasonCode, SES_REASON_CODES.DEAD_SCRAPE_ARTIFACT, `Bad reason for ${artifact}: ${r.reasonCode}`);
  }

  for (const badSyntax of ['a..b@valid.vn', '.a@valid.vn', 'a@valid..vn', 'a@valid.c', 'noatsign.com']) {
    const r = evaluateTiers1To3({ rawEmail: badSyntax });
    assert.equal(r.rejected, true, `Expected bad syntax rejected: ${badSyntax}`);
  }

  for (const role of [
    'noreply@valid.vn',
    'no-reply@valid.vn',
    'do-not-reply@valid.vn',
    'mailer-daemon@valid.vn',
    'postmaster@valid.vn',
    'abuse@valid.vn',
    'bounce@valid.vn',
    'hostmaster@valid.vn',
    'webmaster@valid.vn',
    'daemon@valid.vn',
    'root@valid.vn',
    'test@valid.vn',
    'demo@valid.vn',
  ]) {
    const r = evaluateTiers1To3({ rawEmail: role });
    assert.equal(r.rejected, true, `Expected role rejected: ${role}`);
    assert.equal(r.reasonCode, SES_REASON_CODES.DEAD_SYSTEM_ROLE, `Bad reason for ${role}: ${r.reasonCode}`);
  }

  console.log('=== 3. Tier 3 Typo, Disposable & Legacy VN ISP ===');
  for (const typo of [
    'a@gmai.com',
    'a@gmial.com',
    'a@gamil.com',
    'a@gmail.com.vn',
    'a@gmail.vn',
    'a@yaho.com',
    'a@yahoo.com.v',
    'a@hotmai.com',
    'a@company.con',
    'a@company.cmo',
    'a@company.comm',
    'a@company.vnn',
  ]) {
    const r = evaluateTiers1To3({ rawEmail: typo });
    assert.equal(r.rejected, true, `Expected typo rejected: ${typo}`);
    const expectedCodes: string[] =
      typo === 'a@yahoo.com.v'
        ? [SES_REASON_CODES.DEAD_TYPO_DOMAIN, SES_REASON_CODES.DEAD_INVALID_SYNTAX]
        : [SES_REASON_CODES.DEAD_TYPO_DOMAIN];
    assert.ok(
      r.reasonCode && expectedCodes.includes(r.reasonCode),
      `Bad reason for ${typo}: ${r.reasonCode}`
    );
  }

  assert.equal(
    evaluateTiers1To3({ rawEmail: 'abc@mailinator.com' }).reasonCode,
    SES_REASON_CODES.DEAD_DISPOSABLE_DOMAIN
  );
  assert.equal(evaluateTiers1To3({ rawEmail: 'old@hcm.vnn.vn' }).isLegacyVnIsp, true);
  assert.equal(evaluateTiers1To3({ rawEmail: 'old@yahoo.com.vn' }).isLegacyVnIsp, true);
  assert.equal(evaluateTiers1To3({ rawEmail: 'old@fpt.vn' }).isLegacyVnIsp, true);

  console.log('=== 4. Tier 4 DNS/MX/Dangling/Parked ===');
  const nullMx = await auditDomainTier4('nullmx.vn', {
    resolveMxFn: async () => [{ exchange: '.', priority: 0 }],
  });
  assert.equal(nullMx.validMx, false);
  assert.equal(nullMx.deadReasonCode, SES_REASON_CODES.DEAD_NO_MX_OR_NULL_MX);

  const danglingMx = await auditDomainTier4('dangling.vn', {
    resolveMxFn: async () => [{ exchange: 'dead-mail.dangling.vn', priority: 10 }],
    resolve4Fn: async () => {
      throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
    },
    resolve6Fn: async () => {
      throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
    },
  });
  assert.equal(danglingMx.validMx, false);
  assert.equal(danglingMx.deadReasonCode, SES_REASON_CODES.DEAD_DANGLING_MX);

  const parked = await auditDomainTier4('parked.vn', {
    resolveMxFn: async () => [{ exchange: 'mail.sedoparking.com', priority: 10 }],
  });
  assert.equal(parked.validMx, false);
  assert.equal(parked.deadReasonCode, SES_REASON_CODES.DEAD_PARKED_DOMAIN);

  console.log('=== 5. Tier 5 Classification (Port 25 Blocked & Open) ===');
  const gwLiveDomain: DomainAuditResult = {
    domain: 'goodcorp.vn',
    validMx: true,
    mxHosts: ['aspmx.l.google.com'],
    primaryMxResolved: true,
    isParked: false,
    mailProvider: 'Google Workspace',
    hasValidSpf: true,
    websiteAlive: true,
    deadReasonCode: null,
    note: 'ok',
  };
  assert.equal(
    isWebsiteCorroborated({
      foundOrigin: 'COMPANY_WEBSITE',
      foundOnUrl: 'https://goodcorp.vn/lien-he',
      emailDomain: 'goodcorp.vn',
    }),
    true
  );
  assert.equal(
    isWebsiteCorroborated({
      foundOrigin: 'MULTI_MACHINE_IMPORT',
      foundOnUrl: 'https://www.trangvangvietnam.com/listings/123.html',
      emailDomain: 'goodcorp.vn',
    }),
    false
  );

  // Conservative SAFE_TIER_1 (GW + SPF + Web alive + corroborated)
  const safeCorp = classifyAfterDomainAuditConservative({
    local: evaluateTiers1To3({ rawEmail: 'sales@goodcorp.vn' }),
    domainAudit: gwLiveDomain,
    websiteCorroborated: true,
  });
  assert.equal(safeCorp.sesTier, 'SAFE_TIER_1');

  // Same domain but directory-only -> RISKY_TIER_2
  const dirOnlyCorp = classifyAfterDomainAuditConservative({
    local: evaluateTiers1To3({ rawEmail: 'sales@goodcorp.vn' }),
    domainAudit: gwLiveDomain,
    websiteCorroborated: false,
  });
  assert.equal(dirOnlyCorp.sesTier, 'RISKY_TIER_2');

  // Legacy VN ISP when Port 25 blocked -> DEAD_REJECTED
  const legacyBlocked = classifyAfterDomainAuditConservative({
    local: evaluateTiers1To3({ rawEmail: 'old@hcm.vnn.vn' }),
    domainAudit: { ...gwLiveDomain, domain: 'hcm.vnn.vn', mailProvider: 'Legacy VN ISP' },
    websiteCorroborated: false,
  });
  assert.equal(legacyBlocked.sesTier, 'DEAD_REJECTED');

  // Port 25 Open: Catch-All -> RISKY_TIER_2, Live -> SAFE_TIER_1, Legacy Live -> SAFE_TIER_1, 5xx -> DEAD
  assert.equal(
    classifyAfterEsmtpProbe({
      local: evaluateTiers1To3({ rawEmail: 'info@goodcorp.vn' }),
      domainAudit: gwLiveDomain,
      smtpOutcome: 'CATCH_ALL',
      detailNote: 'catch-all',
    }).sesTier,
    'RISKY_TIER_2'
  );
  assert.equal(
    classifyAfterEsmtpProbe({
      local: evaluateTiers1To3({ rawEmail: 'old@hcm.vnn.vn' }),
      domainAudit: { ...gwLiveDomain, domain: 'hcm.vnn.vn', mailProvider: 'Legacy VN ISP' },
      smtpOutcome: 'LIVE',
      detailNote: '250 ok',
    }).sesTier,
    'SAFE_TIER_1'
  );
  assert.equal(
    classifyAfterEsmtpProbe({
      local: evaluateTiers1To3({ rawEmail: 'bad@goodcorp.vn' }),
      domainAudit: gwLiveDomain,
      smtpOutcome: 'DEAD_5XX',
      detailNote: '550 user unknown',
    }).sesTier,
    'DEAD_REJECTED'
  );

  console.log('=== 6. Tier 6 PMS Safe CSV UTF-8 BOM & Defense-in-Depth ===');
  const exportRows = filterAndFormatPmsRows(
    [
      { email: 'sales@goodcorp.vn', companyName: 'Good Corp', phone: '0909123456', sesTier: 'SAFE_TIER_1', isCatchAll: false, verifyStatus: 'LIVE' },
      { email: 'sent@company.vn', companyName: 'Sent Co', sesTier: 'SAFE_TIER_1', isCatchAll: false, verifyStatus: 'LIVE' },
      { email: 'catchall@goodcorp.vn', companyName: 'Catch Co', sesTier: 'SAFE_TIER_1', isCatchAll: true, verifyStatus: 'CATCH_ALL' },
      { email: 'sales@badcorp.vn', companyName: 'Bad Corp', sesTier: 'SAFE_TIER_1', isCatchAll: false, verifyStatus: 'LIVE' },
      { email: 'logo@2x.png', companyName: 'Artifact', sesTier: 'SAFE_TIER_1', isCatchAll: false, verifyStatus: 'LIVE' },
      { email: 'risky@other.vn', companyName: 'Risky Co', sesTier: 'RISKY_TIER_2', isCatchAll: false, verifyStatus: 'SYNTAX_MX_OK' },
    ],
    { pmsMode: 'FILTERED_SAFE', pmsSafetyTier: 'SES_SAFE_TIER_1' },
    mockLookup
  );
  assert.equal(exportRows.length, 1);
  assert.equal(exportRows[0][0], 'sales@goodcorp.vn');
  assert.equal(exportRows[0][3], 'false');

  const csvBuf = buildPmsCsvFromFormattedRows(exportRows);
  assert.equal(csvBuf.subarray(0, 3).toString('hex'), 'efbbbf', 'CSV must start with UTF-8 BOM');
  const csvText = csvBuf.toString('utf8').slice(1);
  assert.ok(csvText.startsWith('Email *,Họ tên,Số điện thoại,Loại trừ (true/false)'));

  console.log('=== 7. Live Port 25 Probe ===');
  const probe = await probeOutboundPort25(true);
  console.log('Port 25 Probe:', JSON.stringify(probe));

  console.log('=== 8. Snapshot Create / List / Cleanup (Non-destructive) ===');
  const snap = await createSesSnapshot('verify-script-self-test');
  const snaps = listSesSnapshots();
  assert.ok(snaps.some((s) => s.fileName === snap.fileName));
  assert.equal(deleteSesSnapshotFile(snap.fileName), true);
  console.log(`Snapshot test OK (${snap.emailCount} emails, ${(snap.sizeBytes / 1024 / 1024).toFixed(2)} MB)`);

  console.log('=== 9. Read-only Local Dry-Run on Real DB ===');
  const dryRun = await runLocalDryRunPreview();
  console.log(
    JSON.stringify(
      {
        totalEmails: dryRun.totalEmails,
        safeTier1Count: dryRun.safeTier1Count,
        riskyTier2Count: dryRun.riskyTier2Count,
        deadRejectedCount: dryRun.deadRejectedCount,
        elapsedSec: dryRun.elapsedSec,
        topReasons: dryRun.reasonsBreakdown.slice(0, 12),
      },
      null,
      2
    )
  );

  console.log('\nALL SES SAFE PIPELINE VERIFICATION ASSERTIONS PASSED.');
}

main().catch((err) => {
  console.error('VERIFICATION FAILED:', err);
  process.exit(1);
});
