import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { NextRequest } from 'next/server';
import ExcelJS from 'exceljs';

// Force Mock Sandbox mode and deterministic webhook secret for the test run
process.env.MOCK_EXTERNAL_APIS = 'true';
process.env.SIGNALHIRE_WEBHOOK_SECRET = process.env.SIGNALHIRE_WEBHOOK_SECRET || 'test-webhook-secret';
process.env.MIN_CREDITS_THRESHOLD = '10';

import { prisma } from '../src/lib/prisma';
import { runStage1Maps, runStage2Discover } from '../src/services/serper.service';
import {
  buildMockCallbackPayloadForJob,
  getDryRunSummary,
  processWebhookEvents,
  submitStage3EnrichBatch,
} from '../src/services/signalhire.service';
import { runStage4Verify } from '../src/services/verifier.service';
import { generateExportBuffer } from '../src/services/export.service';
import { rollbackPipelineRun } from '../src/services/rollback.service';
import { POST as webhookPostHandler } from '../src/app/api/webhooks/signalhire/route';

async function main() {
  console.log('=== BAT DAU KIEM THU DU AN DUC HOA LEAD PIPELINE (MOCK MODE) ===');

  const createdRunIds: string[] = [];
  const createdRequestIds: string[] = [];

  try {
    // Warm up Prisma SQLite connection so latency measurement reflects handler logic
    await prisma.$queryRaw`SELECT 1`;

    // 1. Stage 1: Google Maps (KCN Tan Duc & KCN Xuyen A) + deduplication check
    console.log('1. Kiem thu Tang 1 (Google Maps)...');
    const stage1First = await runStage1Maps({
      zoneCodes: ['KCN_TAN_DUC', 'KCN_XUYEN_A'],
      keywords: ['Công ty', 'Nhà máy'],
      maxPagesPerQuery: 1,
      enableWebsiteScrape: false,
    });
    createdRunIds.push(stage1First.runId);
    assert.ok(stage1First.companiesCreated >= 7, 'Phai tao it nhat 7 cong ty o Tan Duc & Xuyen A');

    const stage1Second = await runStage1Maps({
      zoneCodes: ['KCN_TAN_DUC', 'KCN_XUYEN_A'],
      keywords: ['Công ty'],
      maxPagesPerQuery: 1,
      enableWebsiteScrape: false,
    });
    createdRunIds.push(stage1Second.runId);
    assert.equal(stage1Second.companiesCreated, 0, 'Chay lai Tang 1 khong duoc tao trung cong ty');
    assert.ok(stage1Second.companiesUpdated >= 7, 'Chay lai Tang 1 phai upsert cap nhat cong ty');
    console.log(`   OK: Tao moi ${stage1First.companiesCreated}, chay lai trung lap = 0.`);

    // 2. Stage 2: LinkedIn Discovery (P1/P2 classification, EXCLUDED_TITLES filter, URL normalization)
    console.log('2. Kiem thu Tang 2 (LinkedIn X-Ray & Phan tang P1/P2)...');
    const stage2 = await runStage2Discover({
      zoneCodes: ['KCN_TAN_DUC', 'KCN_XUYEN_A'],
      enableSignalHireSearch: true,
    });
    createdRunIds.push(stage2.runId);
    assert.ok(stage2.leadsCreated > 0, 'Phai tim duoc ho so LinkedIn');
    assert.ok(stage2.p1Count > 0, 'Phai co ho so P1_MANAGER');
    assert.ok(stage2.p2Count > 0, 'Phai co ho so P2_OFFICE');
    assert.ok(stage2.excludedCount > 0, 'Phai loai bo cac ho so thuoc EXCLUDED_TITLES');
    assert.ok(stage2.duplicateSkippedCount > 0, 'Phai bo qua URL LinkedIn trung lap');

    const stage2Leads = await prisma.lead.findMany({ where: { runId: stage2.runId } });
    for (const lead of stage2Leads) {
      assert.ok(
        /^https:\/\/www\.linkedin\.com\/in\/[^/?#]+$/.test(lead.linkedinUrl),
        `URL LinkedIn chua duoc chuan hoa dung: ${lead.linkedinUrl}`
      );
      assert.ok(
        !/intern|thực tập|công nhân|driver|tài xế|linkedin member/i.test(
          `${lead.fullName} ${lead.jobTitle || ''}`
        ),
        `Ho so le ra phai bi loai bo: ${lead.fullName} - ${lead.jobTitle}`
      );
    }
    console.log(
      `   OK: ${stage2.leadsCreated} leads (P1=${stage2.p1Count}, P2=${stage2.p2Count}), loai=${stage2.excludedCount}, bo trung=${stage2.duplicateSkippedCount}.`
    );

    // 3. Dry-run Summary
    console.log('3. Kiem thu Dry-run Summary...');
    const dryRun = await getDryRunSummary({ zoneCodes: ['KCN_TAN_DUC', 'KCN_XUYEN_A'] });
    assert.equal(dryRun.totalPending, stage2Leads.length, 'Dry-run count phai khop so PENDING');
    assert.equal(dryRun.credits.mode, 'MOCK');
    console.log(`   OK: Dry-run PENDING=${dryRun.totalPending} (P1=${dryRun.totalP1}, P2=${dryRun.totalP2}).`);

    // 4. Stage 3 Enrich: Reject unconfirmed, then submit confirmed batch
    console.log('4. Kiem thu Tang 3 (Chan khi chua confirmed & khoa giao dich)...');
    await assert.rejects(
      () =>
        submitStage3EnrichBatch({
          confirmed: false,
          leadIds: stage2Leads.slice(0, 5).map((l) => l.id),
        }),
      /xác nhận/i
    );

    const batchLeadIds = stage2Leads.slice(0, 8).map((l) => l.id);
    const stage3 = await submitStage3EnrichBatch({
      confirmed: true,
      leadIds: batchLeadIds,
      maxBatchSize: 100,
    });
    createdRunIds.push(stage3.runId);
    assert.equal(stage3.jobs.length, 1);
    const jobRequestId = stage3.jobs[0].requestId;
    createdRequestIds.push(jobRequestId);

    const lockedCheck = await prisma.lead.findMany({ where: { id: { in: batchLeadIds } } });
    for (const l of lockedCheck) {
      assert.equal(l.enrichStatus, 'IN_PROGRESS', 'Lead phai bi khoa IN_PROGRESS truoc khi nhan callback');
    }
    console.log(`   OK: Da khoa ${batchLeadIds.length} leads va tao job ${jobRequestId}.`);

    // 5. Webhook Security + Idempotency + <100ms SLA
    console.log('5. Kiem thu Webhook SignalHire (Auth 401 + Idempotency 2 lan + <100ms)...');
    const secret = process.env.SIGNALHIRE_WEBHOOK_SECRET!;
    const mockPayload = await buildMockCallbackPayloadForJob(jobRequestId);
    const rawBody = JSON.stringify(mockPayload);

    // 5a. Invalid token -> 401
    const badReq = new NextRequest(
      'http://localhost:3000/api/webhooks/signalhire?token=wrong-token',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'request-id': jobRequestId },
        body: rawBody,
      }
    );
    const badRes = await webhookPostHandler(badReq);
    assert.equal(badRes.status, 401, 'Token sai phai tra ve HTTP 401');

    // 5b. Send identical Request-Id twice consecutively
    const t1Start = performance.now();
    const okReq1 = new NextRequest(
      `http://localhost:3000/api/webhooks/signalhire?token=${encodeURIComponent(secret)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'request-id': jobRequestId },
        body: rawBody,
      }
    );
    const okRes1 = await webhookPostHandler(okReq1);
    const t1Elapsed = performance.now() - t1Start;
    const json1 = (await okRes1.json()) as { ok: boolean; deduplicated: boolean };

    const t2Start = performance.now();
    const okReq2 = new NextRequest(
      `http://localhost:3000/api/webhooks/signalhire?token=${encodeURIComponent(secret)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'request-id': jobRequestId },
        body: rawBody,
      }
    );
    const okRes2 = await webhookPostHandler(okReq2);
    const t2Elapsed = performance.now() - t2Start;
    const json2 = (await okRes2.json()) as { ok: boolean; deduplicated: boolean };

    assert.equal(okRes1.status, 200);
    assert.equal(okRes2.status, 200);
    assert.equal(json1.ok, true);
    assert.equal(json2.ok, true);
    assert.equal(json1.deduplicated, false, 'Lan 1 khong phai trung lap');
    assert.equal(json2.deduplicated, true, 'Lan 2 phai duoc nhan dien deduplicated=true');
    assert.ok(t1Elapsed < 100, `Lan 1 mat ${t1Elapsed.toFixed(1)}ms (>100ms)`);
    assert.ok(t2Elapsed < 100, `Lan 2 mat ${t2Elapsed.toFixed(1)}ms (>100ms)`);

    // Allow any setImmediate queued by handler to settle, then ensure processed synchronously
    await new Promise((r) => setTimeout(r, 150));
    await processWebhookEvents(jobRequestId);

    const webhookCount = await prisma.webhookEvent.count({ where: { requestId: jobRequestId } });
    assert.equal(webhookCount, 1, 'Chi duoc ton tai duy nhat 1 WebhookEvent cho cung 1 Request-Id');

    const enrichedLeads = await prisma.lead.findMany({ where: { id: { in: batchLeadIds } } });
    const withGmail = enrichedLeads.filter(
      (l) => l.enrichStatus === 'ENRICHED' && l.personalGmail?.endsWith('@gmail.com')
    );
    assert.ok(withGmail.length >= 6, 'Phai cap nhat @gmail.com vao personalGmail cho cac lead');
    console.log(
      `   OK: Lan 1 (${t1Elapsed.toFixed(1)}ms), Lan 2 (${t2Elapsed.toFixed(1)}ms, deduplicated=true), WebhookEvent count=1, Enriched=${withGmail.length}.`
    );

    // 6. Stage 4 Verify
    console.log('6. Kiem thu Tang 4 (Verify Gmail & readyForOutreach)...');
    const stage4 = await runStage4Verify({
      leadIds: withGmail.map((l) => l.id),
    });
    createdRunIds.push(stage4.runId);
    assert.equal(stage4.checkedCount, withGmail.length);
    assert.ok(stage4.validCount > 0, 'Phai co Gmail VALID');

    const verifiedLeads = await prisma.lead.findMany({
      where: { id: { in: withGmail.map((l) => l.id) } },
    });
    for (const l of verifiedLeads) {
      assert.equal(
        l.readyForOutreach,
        l.emailVerifyStatus === 'VALID',
        'readyForOutreach chi duoc true khi emailVerifyStatus === VALID'
      );
    }
    console.log(`   OK: Verified ${stage4.checkedCount} Gmail (Valid=${stage4.validCount}).`);

    // 7. Export CSV (UTF-8 BOM) & XLSX
    console.log('7. Kiem thu Export CSV (UTF-8 BOM) & XLSX...');
    const csvExport = await generateExportBuffer({ onlyReady: true }, 'csv');
    const csvText = csvExport.buffer.toString('utf8');
    assert.ok(csvText.startsWith('\uFEFF'), 'File CSV bat buoc co UTF-8 BOM');
    assert.ok(csvText.includes('@gmail.com'), 'CSV phai chua du lieu Gmail');

    const xlsxExport = await generateExportBuffer({ onlyReady: true }, 'xlsx');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(
      xlsxExport.buffer.buffer.slice(
        xlsxExport.buffer.byteOffset,
        xlsxExport.buffer.byteOffset + xlsxExport.buffer.byteLength
      ) as ArrayBuffer
    );
    const sheet = wb.getWorksheet(1);
    assert.ok(sheet && sheet.rowCount >= 2, 'File XLSX phai co dong tieu de va du lieu');
    console.log(`   OK: CSV (${csvExport.buffer.length} bytes), XLSX (${sheet.rowCount - 1} dong du lieu).`);

    // 8. Safe Rollback test (protects ENRICHED leads)
    console.log('8. Kiem thu Rollback an toan theo run_id (Bao toan ENRICHED)...');
    const testRollbackRun = await prisma.pipelineRun.create({
      data: {
        stage: 'STAGE1_MAPS',
        zoneCodesJson: JSON.stringify(['KCN_TAN_DUC']),
        status: 'COMPLETED',
        summaryJson: '{}',
      },
    });
    createdRunIds.push(testRollbackRun.id);

    const testCompany = await prisma.company.create({
      data: {
        placeId: `test_rollback_place_${crypto.randomUUID()}`,
        runId: testRollbackRun.id,
        zoneCode: 'KCN_TAN_DUC',
        rawName: 'Công ty Test Rollback',
        normalizedName: 'Test Rollback',
      },
    });

    const pendingLead = await prisma.lead.create({
      data: {
        linkedinUrl: `https://www.linkedin.com/in/test-pending-${crypto.randomUUID()}`,
        companyId: testCompany.id,
        runId: testRollbackRun.id,
        zoneCode: 'KCN_TAN_DUC',
        companyNameRef: 'Test Rollback',
        fullName: 'Test Pending',
        segment: 'P2_OFFICE',
        source: 'XRAY_COMPANY',
        enrichStatus: 'PENDING',
      },
    });

    const protectedLead = await prisma.lead.create({
      data: {
        linkedinUrl: `https://www.linkedin.com/in/test-enriched-${crypto.randomUUID()}`,
        companyId: testCompany.id,
        runId: testRollbackRun.id,
        zoneCode: 'KCN_TAN_DUC',
        companyNameRef: 'Test Rollback',
        fullName: 'Test Enriched Protected',
        segment: 'P1_MANAGER',
        source: 'XRAY_COMPANY',
        enrichStatus: 'ENRICHED',
        personalGmail: 'protected.lead@gmail.com',
      },
    });

    const dryPreview = await rollbackPipelineRun(testRollbackRun.id, true);
    assert.equal(dryPreview.companiesAffected, 1);
    assert.equal(dryPreview.leadsAffected, 1);
    assert.equal(dryPreview.protectedEnrichedLeads, 1);

    const actualRollback = await rollbackPipelineRun(testRollbackRun.id, false);
    assert.equal(actualRollback.statusAfter, 'ROLLED_BACK');
    assert.equal(actualRollback.companiesAffected, 1);
    assert.equal(actualRollback.leadsAffected, 1);
    assert.equal(actualRollback.protectedEnrichedLeads, 1);

    const deletedPending = await prisma.lead.findUnique({ where: { id: pendingLead.id } });
    const stillExistsEnriched = await prisma.lead.findUnique({ where: { id: protectedLead.id } });
    assert.equal(deletedPending, null, 'Lead PENDING thuoc run_id phai bi xoa');
    assert.ok(stillExistsEnriched !== null, 'Lead ENRICHED tuyet doi khong duoc xoa');
    assert.equal(stillExistsEnriched.companyId, null, 'companyId phai duoc SetNull an toan');
    console.log('   OK: Rollback da xoa PENDING/Company va bao toan 100% lead ENRICHED.');

    // Clean up protected test lead & all test-created records so dev.db starts clean
    await prisma.lead.delete({ where: { id: protectedLead.id } });

    console.log('\n=== TAT CA CAC BAI KIEM THU DA VUOT QUA THANH CONG ===');
  } finally {
    // Cleanup test runs and related mock records created during this verification script
    if (createdRequestIds.length > 0) {
      await prisma.webhookEvent.deleteMany({
        where: { requestId: { in: createdRequestIds } },
      });
    }
    if (createdRunIds.length > 0) {
      await prisma.enrichmentJob.deleteMany({ where: { runId: { in: createdRunIds } } });
      await prisma.lead.deleteMany({ where: { runId: { in: createdRunIds } } });
      await prisma.company.deleteMany({ where: { runId: { in: createdRunIds } } });
      await prisma.pipelineRun.deleteMany({ where: { id: { in: createdRunIds } } });
    }
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('KIEM THU THAT BAI:', err);
  process.exit(1);
});
