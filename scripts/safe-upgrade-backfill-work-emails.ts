import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { prisma } from '../src/lib/prisma';
import { backfillCorporateEmailsFromExistingSites } from '../src/services/backfill-work-emails.service';

async function main() {
  console.log('=== KHOI PHUC & DONG BO EMAIL TEN MIEN CONG TY (BAO TOAN 100% DU LIEU) ===');

  const dbPath = path.resolve(process.cwd(), 'prisma/dev.db');
  assert.equal(fs.existsSync(dbPath), true, 'Khong tim thay prisma/dev.db');

  const backupDir = path.resolve(process.cwd(), 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const backupPath = path.join(backupDir, 'dev.db.auto-pre-upgrade.bak');

  if (!fs.existsSync(backupPath)) {
    fs.copyFileSync(dbPath, backupPath);
  }
  const srcSize = fs.statSync(dbPath).size;
  const bakSize = fs.statSync(backupPath).size;
  assert.ok(bakSize > 0 && srcSize >= bakSize, 'File sao luu pre-upgrade khong hop le');
  console.log(`1. Backup an toan tai backups/dev.db.auto-pre-upgrade.bak (${bakSize} bytes).`);

  const [sitesBefore, sitesWithWorkBefore, emailsBefore, gmailsOnlyBefore] = await Promise.all([
    prisma.businessSite.count(),
    prisma.businessSite.count({
      where: { OR: [{ workEmailsNote: { not: null } }, { directoryEmail: { not: null } }] },
    }),
    prisma.businessGmail.count(),
    prisma.businessGmail.count({
      where: { canonicalGmail: { endsWith: '@gmail.com' } },
    }),
  ]);

  console.log('2. Truoc khi backfill:', {
    businessSite: sitesBefore,
    businessSiteWithWorkEmail: sitesWithWorkBefore,
    totalInBusinessGmail: emailsBefore,
    gmailOnlyCount: gmailsOnlyBefore,
  });

  const res = await backfillCorporateEmailsFromExistingSites();
  for (const line of res.logs) console.log('  ', line);

  const [sitesAfter, emailsAfter, gmailsOnlyAfter] = await Promise.all([
    prisma.businessSite.count(),
    prisma.businessGmail.count(),
    prisma.businessGmail.count({
      where: { canonicalGmail: { endsWith: '@gmail.com' } },
    }),
  ]);

  console.log('3. Doi soat sau khi backfill:', {
    businessSiteBefore: sitesBefore,
    businessSiteAfter: sitesAfter,
    gmailBefore: gmailsOnlyBefore,
    gmailAfter: gmailsOnlyAfter,
    totalEmailsBefore: emailsBefore,
    totalEmailsAfter: emailsAfter,
    newlyRecoveredTotal: emailsAfter - emailsBefore,
    breakdown: res.totalsByType,
  });

  assert.equal(sitesAfter, sitesBefore, 'SO LUONG BusinessSite PHAI BAO TOAN 100%');
  assert.ok(gmailsOnlyAfter >= gmailsOnlyBefore, 'SO LUONG @gmail.com CU PHAI GIU NGUYEN 100%');

  console.log('=== HOAN TAT DONG BO AN TOAN 100% ===');
}

main()
  .catch((err) => {
    console.error('LOI BACKFILL:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
