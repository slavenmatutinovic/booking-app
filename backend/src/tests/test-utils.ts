// backend/src/tests/test-utils.ts
// =============================================================================
// 🧪 ZAJEDNIČKE TEST KONSTANTE I HELPERI
// =============================================================================

/**
 * Admin token za testove koji zahtevaju stvarnu autentikaciju
 * (ne mock-ovanu). Fallback vrednost radi u development okruženju.
 */
export const TEST_ADMIN_TOKEN =
  process.env.TEST_ADMIN_TOKEN || 'token=mock-admin-session-cookie-payload';

/**
 * Helper za kreiranje test apartmana
 */
export async function createTestApartment(name: string) {
  const { prisma } = await import('../config/prisma');
  return await prisma.apartment.create({
    data: { name, description: 'Test apartman' },
  });
}

/**
 * Helper za čišćenje test podataka
 */
export async function cleanupTestData() {
  const { prisma } = await import('../config/prisma');
  assertSafeTestDatabase();
  await prisma.$executeRawUnsafe('TRUNCATE TABLE "ReservationRequest", "Booking", "ApartmentRate"');
  await prisma.apartment.deleteMany({ where: { name: { startsWith: 'TEST-' } } });
}

// backend/src/tests/test-utils.ts
import { prisma } from '../config/prisma';
import { env } from '../config/env';

const ALLOWED_TEST_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', 'postgres', 'db']);

/**
 * SEC-15: Bezbednosni čuvar pre svake destruktivne operacije u testovima.
 * Odbija izvršavanje ako:
 *  1. NODE_ENV nije 'test'
 *  2. Host baze nije lokalni / CI kontejner (allowlist)
 *  3. Ime baze nema sufiks/oznaku '_test' ili '-test'
 */
export function assertSafeTestDatabase(databaseUrl: string = env.DATABASE_URL): void {
  if (env.NODE_ENV !== 'test') {
    throw new Error(
      `[SEC-15 BLOCKED] Destruktivni test cleanup je dozvoljen isključivo kada je NODE_ENV=test (trenutno: ${env.NODE_ENV}).`,
    );
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(databaseUrl);
  } catch {
    throw new Error('[SEC-15 BLOCKED] Neispravan DATABASE_URL format u test okruženju.');
  }

  const hostname = parsedUrl.hostname.toLowerCase();
  const dbName = parsedUrl.pathname.replace(/^\/+/, '').toLowerCase();

  if (!ALLOWED_TEST_HOSTS.has(hostname)) {
    throw new Error(
      `[SEC-15 BLOCKED] Host baze "${hostname}" nije na allowlist-i za testiranje (${Array.from(ALLOWED_TEST_HOSTS).join(', ')}).`,
    );
  }

  if (!/(^|[_-])test$/.test(dbName)) {
    throw new Error(
      `[SEC-15 BLOCKED] Naziv baze "${dbName}" mora imati sufiks "_test" ili "-test" (npr. booking_test) pre pokretanja deleteMany!`,
    );
  }
}

/**
 * Bezbedno brisanje svih test tabela tek nakon prolaska SEC-15 provere.
 */
export async function cleanAllTestTables(): Promise<void> {
  assertSafeTestDatabase();
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE "ReservationRequest", "Booking", "ApartmentRate", "Apartment"',
  );
}
