import { prisma, ensureSqliteWalMode } from '@/lib/prisma';

const globalInit = globalThis as unknown as {
  __mobileHarvestTableReadyV2?: Promise<void>;
};

async function addColumnIfMissing(table: string, colDef: string): Promise<void> {
  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE "${table}" ADD COLUMN ${colDef};`);
  } catch {
    // Column already exists in SQLite — safe to ignore
  }
}

export async function ensureMobileHarvestTable(): Promise<void> {
  if (!globalInit.__mobileHarvestTableReadyV2) {
    globalInit.__mobileHarvestTableReadyV2 = (async () => {
      await ensureSqliteWalMode();
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS "MobileHarvestLead" (
          "id" TEXT NOT NULL PRIMARY KEY,
          "phone" TEXT NOT NULL,
          "phoneE164" TEXT NOT NULL,
          "carrier" TEXT NOT NULL,
          "companyName" TEXT NOT NULL,
          "taxCode" TEXT,
          "foundingDate" TEXT,
          "address" TEXT,
          "newCommune" TEXT NOT NULL,
          "kcn" TEXT,
          "confidenceTier" TEXT NOT NULL DEFAULT 'TIER_1',
          "tierReason" TEXT,
          "websiteUrl" TEXT,
          "mapsUrl" TEXT,
          "lat" REAL,
          "lng" REAL,
          "category" TEXT,
          "audienceTag" TEXT,
          "linkedEmails" TEXT,
          "sources" TEXT NOT NULL DEFAULT '',
          "companyNamesJson" TEXT,
          "companyCount" INTEGER NOT NULL DEFAULT 1,
          "isAgencySuspect" BOOLEAN NOT NULL DEFAULT false,
          "aiVerified" INTEGER NOT NULL DEFAULT 0,
          "aiInDucHoa" INTEGER,
          "aiNewCommune" TEXT,
          "aiReason" TEXT,
          "aiVerifiedAt" TEXT,
          "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
      `);
      await prisma.$executeRawUnsafe(
        `CREATE UNIQUE INDEX IF NOT EXISTS "MobileHarvestLead_phone_key" ON "MobileHarvestLead"("phone");`
      );
      await prisma.$executeRawUnsafe(
        `CREATE INDEX IF NOT EXISTS "MobileHarvestLead_confidenceTier_idx" ON "MobileHarvestLead"("confidenceTier");`
      );
      await prisma.$executeRawUnsafe(
        `CREATE INDEX IF NOT EXISTS "MobileHarvestLead_newCommune_idx" ON "MobileHarvestLead"("newCommune");`
      );
      await prisma.$executeRawUnsafe(
        `CREATE INDEX IF NOT EXISTS "MobileHarvestLead_carrier_idx" ON "MobileHarvestLead"("carrier");`
      );
      await prisma.$executeRawUnsafe(
        `CREATE INDEX IF NOT EXISTS "MobileHarvestLead_isAgencySuspect_idx" ON "MobileHarvestLead"("isAgencySuspect");`
      );

      // Safe additive columns for existing dev.db tables (zero data loss)
      await addColumnIfMissing('MobileHarvestLead', `"aiVerified" INTEGER NOT NULL DEFAULT 0`);
      await addColumnIfMissing('MobileHarvestLead', `"aiInDucHoa" INTEGER`);
      await addColumnIfMissing('MobileHarvestLead', `"aiNewCommune" TEXT`);
      await addColumnIfMissing('MobileHarvestLead', `"aiReason" TEXT`);
      await addColumnIfMissing('MobileHarvestLead', `"aiVerifiedAt" TEXT`);

      // Persistent job table for Tab 6 (Pause / Shutdown / Resume across restarts)
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS "duc_hoa_scrape_jobs" (
          "id" TEXT NOT NULL PRIMARY KEY,
          "status" TEXT NOT NULL,
          "config_json" TEXT NOT NULL,
          "total_queries" INTEGER NOT NULL DEFAULT 0,
          "completed_queries_json" TEXT NOT NULL DEFAULT '[]',
          "current_index" INTEGER NOT NULL DEFAULT 0,
          "stats_json" TEXT NOT NULL DEFAULT '{}',
          "updated_at" TEXT NOT NULL
        );
      `);
      await prisma.$executeRawUnsafe(
        `CREATE INDEX IF NOT EXISTS "duc_hoa_scrape_jobs_status_idx" ON "duc_hoa_scrape_jobs"("status");`
      );
    })();
  }
  return globalInit.__mobileHarvestTableReadyV2;
}
