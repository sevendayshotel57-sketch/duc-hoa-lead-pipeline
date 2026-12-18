import { PrismaClient } from '@prisma/client';

if (!process.env.UV_THREADPOOL_SIZE) {
  process.env.UV_THREADPOOL_SIZE = '16';
}

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
  __tv247SqliteWalPromise: Promise<string> | undefined;
};

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['error', 'warn'] : ['error'],
  });

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}

/**
 * Enable SQLite WAL mode and tuned pragmas once per process so concurrent
 * streaming workers do not hit SQLITE_BUSY or disk stalls.
 */
export async function ensureSqliteWalMode(): Promise<string> {
  if (!globalForPrisma.__tv247SqliteWalPromise) {
    globalForPrisma.__tv247SqliteWalPromise = (async () => {
      try {
        const modeRows = (await prisma.$queryRawUnsafe('PRAGMA journal_mode = WAL;')) as Array<{
          journal_mode?: string;
        }>;
        await prisma.$queryRawUnsafe('PRAGMA synchronous = NORMAL;');
        await prisma.$queryRawUnsafe('PRAGMA temp_store = MEMORY;');
        await prisma.$queryRawUnsafe('PRAGMA cache_size = -32000;');
        await prisma.$queryRawUnsafe('PRAGMA busy_timeout = 5000;');
        const mode = modeRows?.[0]?.journal_mode || 'wal';
        return String(mode).toLowerCase();
      } catch {
        // Fallback safely if SQLite is temporarily busy during startup
        return 'unknown';
      }
    })();
  }
  return globalForPrisma.__tv247SqliteWalPromise;
}
