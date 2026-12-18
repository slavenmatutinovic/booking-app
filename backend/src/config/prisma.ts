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
        if (env.NODE_ENV !== 'development') {
          return args.query(args.args);
        }

        const ready =
          pool.totalCount > 0
            ? Promise.resolve()
            : pool
                .connect()
                .then((client) => {
                  client.release();
                })
                .catch(() => undefined);

        return ready.then(() => {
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
        });
      },
    },
  });
}

let prismaInstance: ReturnType<typeof createExtendedPrismaClient>;

let poolInstance: pg.Pool | undefined;

if (!globalForPrisma.prisma) {
  poolInstance = new pg.Pool({
    connectionString: env.DATABASE_URL,
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 2000,
  });

  poolInstance.on('error', (err) => {
    logger.error({ err }, 'Neočekivana greška na neaktivnom PostgreSQL klijentu u pool-u');
  });

  prismaInstance = createExtendedPrismaClient(poolInstance);

  if (env.NODE_ENV !== 'production') {
    globalForPrisma.prisma = prismaInstance;
  }
} else {
  prismaInstance = globalForPrisma.prisma;
}

export const disconnectPrisma = async (): Promise<void> => {
  await prismaInstance.$disconnect();
  if (poolInstance) {
    await poolInstance.end();
  }
};

export const prisma = prismaInstance;
