// backend/src/config/prisma.ts
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import { env } from './env';
import { logger } from '../utils/logger';

const globalForPrisma = globalThis as unknown as {
  prisma: ReturnType<typeof createExtendedPrismaClient> | undefined;
};

function createExtendedPrismaClient(pool: pg.Pool) {
  const adapter = new PrismaPg(pool);

  return new PrismaClient({
    adapter,
    log: ['error'],
  }).$extends({
    query: {
      $allOperations(args) {
        if (env.NODE_ENV === 'development') {
          const start = performance.now();
          return args.query(args.args).then((result) => {
            const duration = performance.now() - start;
            if (duration > 100) {
              logger.warn(
                `⚠️ Spor upit unutar modela [${args.model}] — operacija [${args.operation}] trajala je ${duration.toFixed(1)}ms`,
              );
            }
            return result;
          });
        }
        return args.query(args.args);
      },
    },
  });
}

let prismaInstance: ReturnType<typeof createExtendedPrismaClient>;

if (!globalForPrisma.prisma) {
  const pool = new pg.Pool({
    connectionString: env.DATABASE_URL,
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 2000,
  });

  prismaInstance = createExtendedPrismaClient(pool);

  if (env.NODE_ENV !== 'production') {
    globalForPrisma.prisma = prismaInstance;
  }

  process.on('SIGINT', async () => {
    logger.info('🛑 Zatvaranje konekcija...');
    await prismaInstance.$disconnect();
    await pool.end();
    process.exit(0);
  });
  process.on('SIGTERM', async () => {
    await prismaInstance.$disconnect();
    await pool.end();
    process.exit(0);
  });
} else {
  prismaInstance = globalForPrisma.prisma;
}

export const prisma = prismaInstance;
