// e2e/bookingFlow.spec.ts
import { test, expect } from '@playwright/test';

import { prisma } from '../backend/src/config/prisma';
import { env } from '../backend/src/config/env';

import { addDaysYMD, todayYMD } from '../shared/dates';
import { dateOnlyToPrismaDate } from '../backend/src/config/persistance/dateAdapter';

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL || 'admin@booking.local';
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD || env.ADMIN_SEED_PASSWORD;

if (!ADMIN_PASSWORD) {
  throw new Error(
    'SEC-16: Nedostaje E2E_ADMIN_PASSWORD ili ADMIN_SEED_PASSWORD u test/CI okruženju.',
  );
}

const TEST_GUEST = {
  name: 'Petar E2E Petrović',
  email: 'petar.e2e@example.com',
  phone: '+38164999888',
};

test.beforeAll(async () => {
  await prisma.reservationRequest.deleteMany({ where: { email: TEST_GUEST.email } });
  await prisma.booking.deleteMany({ where: { email: TEST_GUEST.email } });

  // Ako je baza prazna posle migrate reset, kreiramo testni apartman
  let firstApt = await prisma.apartment.findFirst({ where: { isDeleted: false } });
  if (!firstApt) {
    firstApt = await prisma.apartment.create({
      data: { name: 'Apartment 1', description: 'E2E Test Apartman' },
    });
  }

  await prisma.apartmentRate.deleteMany({ where: { apartmentId: firstApt.id } });
  const today = todayYMD();
  await prisma.apartmentRate.create({
    data: {
      apartmentId: firstApt.id,
      startDate: dateOnlyToPrismaDate(addDaysYMD(today, -1)),
      endDate: dateOnlyToPrismaDate(addDaysYMD(today, 365)),
      price: 100,
      capacity: 2,
    },
  });
});

test.afterAll(async () => {
  await prisma.reservationRequest.deleteMany({ where: { email: TEST_GUEST.email } });
  await prisma.booking.deleteMany({ where: { email: TEST_GUEST.email } });
  await prisma.$disconnect();
});

test.describe('Kritičan tok rezervacije: Od zahteva gosta do admin odobrenja', () => {
  test('Uspešan kompletan dvofazni ciklus rezervacije', async ({ browser }) => {
    const guestContext = await browser.newContext({ locale: 'sr-RS' });
    const guestPage = await guestContext.newPage();

    // ── FAZA 1: GOST ŠALJE ZAHTEV SA JAVNOG KALENDARA ────────────────────────
    await guestPage.goto('/calendar');

    const firstRowFreeCells = guestPage.locator('.row').first().locator('.cell.free');
    await expect(firstRowFreeCells.first()).toBeVisible({ timeout: 10_000 });

    await firstRowFreeCells.nth(2).dispatchEvent('mousedown');
    await firstRowFreeCells.nth(2).dispatchEvent('mouseup');

    const modal = guestPage.locator('.modal');
    await expect(modal).toBeVisible();
    await expect(modal.locator('.modal-title')).toHaveText('Zahtev za rezervaciju');

    await modal.getByPlaceholder('Vaše ime').fill(TEST_GUEST.name);
    await modal.getByPlaceholder('Email adresa').fill(TEST_GUEST.email);
    await modal.getByPlaceholder('Broj telefona (opcionalno)').fill(TEST_GUEST.phone);

    await modal.getByRole('button', { name: 'Pošalji zahtev' }).click();
    await expect(modal.locator('.modal-notice--error')).toBeHidden({ timeout: 5_000 });
    await expect(modal).toBeHidden({ timeout: 10_000 });

    // ── FAZA 2: EMAIL VERIFIKACIJA ───────────────────────────────────────────
    // ── FAZA 2: EMAIL VERIFIKACIJA (GET preview + klik na dugme -> POST potvrda) ──
    const createdRequest = await prisma.reservationRequest.findFirst({
      where: { email: TEST_GUEST.email, status: 'PENDING_EMAIL' },
      orderBy: { createdAt: 'desc' },
    });

    expect(createdRequest).not.toBeNull();
    expect(createdRequest?.emailToken).toBeTruthy();

    // Otvaramo frontend stranicu /verify (umesto direktnog API GET-a)

    const testVerifyToken = `e2e-verify-token-${Date.now()}`;
    const { hashEmailToken } = await import('../backend/src/utils/email/helpers');
    await prisma.reservationRequest.update({
      where: { id: createdRequest!.id },
      data: { emailToken: hashEmailToken(testVerifyToken) },
    });

    const verifyPage = await guestContext.newPage();
    await verifyPage.goto(`/verify?token=${encodeURIComponent(testVerifyToken)}`);

    // 1. Stranica učitava read-only pregled bez promene statusa u bazi
    await expect(verifyPage.locator('h1')).toContainText('Potvrdite vaš zahtev za rezervaciju');
    const stillPendingEmail = await prisma.reservationRequest.findUnique({
      where: { id: createdRequest!.id },
    });
    expect(stillPendingEmail?.status).toBe('PENDING_EMAIL');

    // 2. Gost klikom na dugme šalje atomski POST /api/bookings/verify
    await verifyPage.getByRole('button', { name: /Potvrdi zahtev za rezervaciju/i }).click();
    await expect(verifyPage.locator('h1')).toContainText('Email uspešno verifikovan');

    // ── FAZA 3: ADMIN PRIJAVA I ODOBRAVANJE ZAHTEVA ──────────────────────────
    const adminContext = await browser.newContext({ locale: 'sr-RS' });
    const adminPage = await adminContext.newPage();

    await adminPage.goto('/login');
    await adminPage.locator('input[type="email"]').fill(ADMIN_EMAIL);
    await adminPage.locator('input[type="password"]').fill(ADMIN_PASSWORD);
    await adminPage.locator('button[type="submit"]').click();

    await expect(adminPage).toHaveURL('/calendar');
    await adminPage.getByRole('button', { name: /Zahtevi na čekanju/i }).click();
    await expect(adminPage).toHaveURL('/admin/requests');

    const guestRow = adminPage.locator('tr', { hasText: TEST_GUEST.name });
    await expect(guestRow).toBeVisible();

    let lastDialogMessage = '';
    adminPage.on('dialog', async (dialog) => {
      lastDialogMessage = dialog.message();
      await dialog.accept();
    });

    await guestRow.getByRole('button', { name: /Odobri/i }).click();
    await expect.poll(() => lastDialogMessage, { timeout: 10_000 }).toContain('uspešno odobren');
    await expect(guestRow).toBeHidden({ timeout: 10_000 });

    // ── FAZA 4: VERIFIKACIJA POTVRĐENE REZERVACIJE NA KALENDARU ──────────────
    // 1. Tek nakon uspešnog odobravanja proveravamo da je rezervacija u bazi
    const confirmedBooking = await prisma.booking.findFirst({
      where: { email: TEST_GUEST.email, status: 'CONFIRMED' },
    });
    expect(confirmedBooking).not.toBeNull();

    // 2. Vraćamo se na kalendar (otvara se na tekućem datumu gde je rezervacija kreirana)
    await adminPage.getByRole('link', { name: /Nazad na Kalendar/i }).click();
    await expect(adminPage).toHaveURL('/calendar');

    await expect(adminPage.locator('.row').first()).toBeVisible({ timeout: 10_000 });

    // 3. Provera da je traka rezervacije vidljiva na kalendaru
    const bookingBar = adminPage.locator('.booking', { hasText: TEST_GUEST.name });
    await expect(bookingBar).toBeVisible({ timeout: 10_000 });

    await guestContext.close();
    await adminContext.close();
  });
});
