import { prisma, ensureSqliteWalMode } from '@/lib/prisma';

const globalInit = globalThis as unknown as {
  __mobileHarvestTableReady?: Promise<void>;
};

export async function ensureMobileHarvestTable(): Promise<void> {
  if (!globalInit.__mobileHarvestTableReady) {
    globalInit.__mobileHarvestTableReady = (async () => {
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
    })();
  }
  return globalInit.__mobileHarvestTableReady;
}
