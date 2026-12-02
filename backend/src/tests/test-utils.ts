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
  await prisma.reservationRequest.deleteMany({});
  await prisma.booking.deleteMany({});
  await prisma.apartmentRate.deleteMany({});
  await prisma.apartment.deleteMany({ where: { name: { startsWith: 'TEST-' } } });
}
