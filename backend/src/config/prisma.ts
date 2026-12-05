import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import { env } from './env';
import { logger } from '../utils/logger';
import { formatUTCDate } from '../../../shared/index';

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
    result: {
      apartmentRate: {
        price: {
          needs: { price: true },
          compute(rate: { price: Prisma.Decimal }) {
            return rate.price ? Number(rate.price) : 0;
          },
        },
        startDate: {
          needs: { startDate: true },
          compute(rate: { startDate: Date }) {
            return rate.startDate instanceof Date && !isNaN(rate.startDate.getTime())
              ? formatUTCDate(rate.startDate)
              : '';
          },
        },
        endDate: {
          needs: { endDate: true },
          compute(rate: { endDate: Date }) {
            return rate.endDate instanceof Date && !isNaN(rate.endDate.getTime())
              ? formatUTCDate(rate.endDate)
              : '';
          },
        },
      },
      booking: {
        totalPrice: {
          needs: { totalPrice: true },
          compute(b: { totalPrice: Prisma.Decimal }) {
            return b.totalPrice ? Number(b.totalPrice) : 0;
          },
        },
        startDate: {
          needs: { startDate: true },
          compute(b: { startDate: Date }) {
            return b.startDate instanceof Date && !isNaN(b.startDate.getTime())
              ? formatUTCDate(b.startDate)
              : '';
          },
        },
        endDate: {
          needs: { endDate: true },
          compute(b: { endDate: Date }) {
            return b.endDate instanceof Date && !isNaN(b.endDate.getTime())
              ? formatUTCDate(b.endDate)
              : '';
          },
        },
      },
      reservationRequest: {
        startDate: {
          needs: { startDate: true },
          compute(r: { startDate: Date }) {
            return r.startDate instanceof Date && !isNaN(r.startDate.getTime())
              ? formatUTCDate(r.startDate)
              : '';
          },
        },
        endDate: {
          needs: { endDate: true },
          compute(r: { endDate: Date }) {
            return r.endDate instanceof Date && !isNaN(r.endDate.getTime())
              ? formatUTCDate(r.endDate)
              : '';
          },
        },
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

export type ExtendedTransactionClient = Omit<
  Prisma.TransactionClient,
  'apartmentRate' | 'booking' | 'reservationRequest'
> & {
  apartmentRate: (typeof prisma)['apartmentRate'];
  booking: (typeof prisma)['booking'];
  reservationRequest: (typeof prisma)['reservationRequest'];
};
