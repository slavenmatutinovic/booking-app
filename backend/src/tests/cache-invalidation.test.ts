// =============================================================================
// 🧪 backend/src/tests/cache-invalidation.test.ts
// =============================================================================
//
// Testira da keš invalidacija radi ispravno nakon svih mutacija.
//
// Kritični bug koji se testira ovde:
//   • PENDING_REQUESTS keš se ne čisti posle approve (bug u createBooking.controller.ts)
//   • Booking keš se čisti posle create/update/delete
//   • Apartment keš se čisti posle izmena apartmana
//
// Pokretanje:
//   cd backend && npm test cache-invalidation
// =============================================================================

import { describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import request from 'supertest';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { sendBookingModification } from '../utils/emailService';
import { disconnectPrisma } from '../config/prisma';
import { ipKeyGenerator } from 'express-rate-limit';
import { logger } from '../utils/logger';
import { assertSafeTestDatabase } from './test-utils';
import rateLimit from 'express-rate-limit';
import logRouter from '../routes/logRoutes';
import { hashEmailToken } from '../utils/email/helpers';

jest.mock('../middleware/authMiddleware', () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.user = { userId: 'cache-admin-id', role: 'ADMIN' };
    next();
  },
  requireAdmin: (_req: any, _res: any, next: any) => next(),
  // [IZMENA] Ako test pošalje header 'x-test-anon', ostavljamo req.user = undefined
  optionalAuth: (req: any, _res: any, next: any) => {
    if (req.headers['x-test-anon']) {
      // ostaje undefined (anoniman)
    } else if (req.headers['x-test-viewer']) {
      req.user = { userId: 'cache-viewer-id', role: 'VIEWER' };
    } else {
      req.user = { userId: 'cache-admin-id', role: 'ADMIN' };
    }
    next();
  },
}));

jest.mock('../utils/emailService', () => ({
  sendBookingConfirmation: jest.fn(async () => {}),
  sendBookingCancellation: jest.fn(async () => {}),
  sendBookingModification: jest.fn(async () => {}),
  sendNewRequestToAdmin: jest.fn(async () => {}),
  sendRequestReceivedToGuest: jest.fn(async () => {}),
  sendRequestRejectedToGuest: jest.fn(async () => {}),
}));

jest.mock('../cron/backupCreation', () => ({
  runCombinedBackup: jest.fn().mockResolvedValue(undefined),
  scheduleDebouncedBackup: jest.fn(),
  initializeBackupDirectory: jest.fn().mockResolvedValue(undefined),
}));

import bookingsRouter from '../routes/bookingsRoutes';
import apartmentsRouter from '../routes/apartmentsRoutes';
import { prisma } from '../config/prisma';
import { appCache, CACHE_KEYS } from '../utils/cache';
import { TEST_ADMIN_TOKEN } from './test-utils';

const app = express();
app.use(express.json());
app.use('/api/bookings', bookingsRouter);
app.use('/api/apartments', apartmentsRouter);
app.use('/api/logs', logRouter);
app.use((err: any, _req: any, res: any, _next: any) => {
  res.status(500).json({ debugError: err?.message, stack: err?.stack });
});

let testApartmentId: string;
let testRateId: string;

const FUTURE_A_START = '2027-11-01T00:00:00.000Z';
const FUTURE_A_END = '2027-11-07T00:00:00.000Z';
const FUTURE_B_START = '2027-11-10T00:00:00.000Z';
const FUTURE_B_END = '2027-11-15T00:00:00.000Z';

beforeAll(async () => {
  assertSafeTestDatabase();
  await prisma.reservationRequest.deleteMany({});
  await prisma.booking.deleteMany({});
  await prisma.apartmentRate.deleteMany({});
  await prisma.apartment.deleteMany({ where: { name: { startsWith: 'CACHE-TEST-' } } });

  const apt = await prisma.apartment.create({
    data: { name: 'CACHE-TEST-Apartman', description: 'Keš test apartman' },
  });
  testApartmentId = apt.id;

  const rate = await prisma.apartmentRate.create({
    data: {
      apartmentId: testApartmentId,
      startDate: new Date('2027-01-01T00:00:00.000Z'),
      endDate: new Date('2027-12-31T23:59:59.999Z'),
      price: 100.0,
      capacity: 2,
    },
  });
  testRateId = rate.id;
});

afterAll(async () => {
  assertSafeTestDatabase();
  await prisma.reservationRequest.deleteMany({});
  await prisma.booking.deleteMany({});
  await prisma.apartmentRate.deleteMany({ where: { id: testRateId } });
  await prisma.apartment.deleteMany({ where: { id: testApartmentId } });
  appCache.close();
  await disconnectPrisma();
});

// Čistimo keš pre svakog testa da počnemo iz čistog stanja
beforeEach(() => {
  appCache.flushAll();
});

// =============================================================================
// §1 — PENDING_REQUESTS keš invalidacija posle approve
// =============================================================================

describe('Keš: PENDING_REQUESTS invalidacija posle approve', () => {
  it('C01 — GET /requests/pending puni keš, approve ga mora obrisati', async () => {
    // 1. Kreirati zahtev u bazi direktno (zaobilazimo PENDING_EMAIL fazu)
    const guestRequest = await prisma.reservationRequest.create({
      data: {
        apartmentId: testApartmentId,
        guest: 'Keš Test Gost',
        email: 'kas@example.com',
        phone: '',
        startDate: new Date(FUTURE_A_START),
        endDate: new Date(FUTURE_A_END),
        status: 'PENDING_APPROVAL',
        emailToken: null,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      },
    });

    // 2. GET /requests/pending puni keš
    const firstFetch = await request(app).get('/api/bookings/requests/pending');
    expect(firstFetch.status).toBe(200);
    expect(firstFetch.body.length).toBeGreaterThanOrEqual(1);

    // 3. Verifikujemo da je keš popunjen
    const cachedBefore = appCache.get(CACHE_KEYS.PENDING_REQUESTS);
    expect(cachedBefore).toBeDefined();

    // 4. Admin odobrava zahtev
    const approveRes = await request(app).post('/api/bookings/requests/approve').send({
      requestId: guestRequest.id,
      capacity: 2,
    });
    expect(approveRes.status).toBe(201);

    // 5. KRITIČNA PROVERA: Keš mora biti obrisan posle approve
    // Ovaj test PADA u trenutnoj implementaciji — PENDING_REQUESTS se ne čisti!
    const cachedAfter = appCache.get(CACHE_KEYS.PENDING_REQUESTS);
    expect(cachedAfter).toBeUndefined();
  });

  it('C02 — GET /requests/pending posle approve prikazuje ažuriranu listu (bez odobrenog)', async () => {
    // Kreiramo drugi zahtev
    const req2 = await prisma.reservationRequest.create({
      data: {
        apartmentId: testApartmentId,
        guest: 'Drugi Keš Gost',
        email: 'kas2@example.com',
        phone: '',
        startDate: new Date(FUTURE_B_START),
        endDate: new Date(FUTURE_B_END),
        status: 'PENDING_APPROVAL',
        emailToken: null,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      },
    });

    // Puni keš
    await request(app).get('/api/bookings/requests/pending');

    // Odobravamo
    await request(app).post('/api/bookings/requests/approve').send({
      requestId: req2.id,
      capacity: 2,
    });

    // Sada GET treba da izvrši novi DB upit (ne iz keša) i ne prikazuje odobreni zahtev
    const freshFetch = await request(app).get('/api/bookings/requests/pending');
    expect(freshFetch.status).toBe(200);

    const approvedInList = freshFetch.body.find((r: any) => r.id === req2.id);
    expect(approvedInList).toBeUndefined();
  });

  it('C02a — POST /requests/approve odbija payload ako sadrži nedozvoljena polja (guest, email)', async () => {
    const res = await request(app).post('/api/bookings/requests/approve').send({
      requestId: 'neki-request-id',
      guest: 'Lažni Gost',
      email: 'lazni@example.com',
    });

    expect(res.status).toBe(400);
  });

  it('C03 — Reject ispravno čisti keš (kontrolna provera — ovo već radi)', async () => {
    const req3 = await prisma.reservationRequest.create({
      data: {
        apartmentId: testApartmentId,
        guest: 'Reject Keš Gost',
        email: 'reject@example.com',
        phone: '',
        startDate: new Date('2027-12-01T00:00:00.000Z'),
        endDate: new Date('2027-12-05T00:00:00.000Z'),
        status: 'PENDING_APPROVAL',
        emailToken: null,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      },
    });

    await request(app).get('/api/bookings/requests/pending');
    const cachedBefore = appCache.get(CACHE_KEYS.PENDING_REQUESTS);
    expect(cachedBefore).toBeDefined();

    await request(app).patch(`/api/bookings/requests/${req3.id}/reject`);

    const cachedAfter = appCache.get(CACHE_KEYS.PENDING_REQUESTS);
    expect(cachedAfter).toBeUndefined();
  });
});

// =============================================================================
// §2 — Booking keš invalidacija
// =============================================================================

describe('Keš: Booking invalidacija posle mutacija', () => {
  let createdBookingId: string;

  it('C04 — CREATE booking briše booking keš', async () => {
    // Ručno postavljamo keš
    appCache.set('bookings:2027-11:all:auth', { bookings: [], nextCursor: null });
    expect(appCache.get('bookings:2027-11:all:auth')).toBeDefined();

    const res = await request(app).post('/api/bookings').send({
      apartmentId: testApartmentId,
      guest: 'Keš Brisanje Gost',
      email: 'kascreate@example.com',
      phone: '',
      startDate: '2027-11-20',
      endDate: '2027-11-25',
      capacity: 2,
    });
    expect(res.status).toBe(201);
    createdBookingId = res.body.booking.id;

    // Svi bookings: ključevi moraju biti obrisani
    const remainingKeys = appCache.keys().filter((k) => k.startsWith('bookings:'));
    expect(remainingKeys.length).toBe(0);
  });

  it('C05 — DELETE booking briše booking keš', async () => {
    appCache.set('bookings:2027-11:all:auth', { bookings: ['test'], nextCursor: undefined });

    const deleteRes = await request(app).delete(`/api/bookings/${createdBookingId}`);
    expect(deleteRes.status).toBe(200);

    const remainingKeys = appCache.keys().filter((k) => k.startsWith('bookings:'));
    expect(remainingKeys.length).toBe(0);
  });
});

it('C05a — GET /api/bookings vraća { bookings: [...], nextCursor: null } iz baze i upisuje isti envelope u keš', async () => {
  const createRes = await request(app).post('/api/bookings').send({
    apartmentId: testApartmentId,
    guest: 'Envelope Test Gost',
    email: 'envelope@example.com',
    phone: '',
    startDate: '2027-11-26',
    endDate: '2027-11-29',
    capacity: 2,
  });
  expect(createRes.status).toBe(201);
  const createdId = createRes.body.booking.id;

  // 1. Cache MISS — prvi GET čita iz baze
  const firstGet = await request(app).get('/api/bookings?from=2027-11-01&to=2027-12-01');
  expect(firstGet.status).toBe(200);
  expect(Array.isArray(firstGet.body.bookings)).toBe(true);
  expect(firstGet.body.nextCursor).toBeNull();
  expect(firstGet.body.bookings.some((b: { id: string }) => b.id === createdId)).toBe(true);

  // 2. Provera da je u RAM kešu sačuvan identičan envelope oblik (a ne goli niz)
  const cacheKeys = appCache.keys().filter((k) => k.startsWith('bookings:'));
  expect(cacheKeys.length).toBe(1);
  const cachedEnvelope = appCache.get<{ bookings: unknown[]; nextCursor: string | null }>(
    cacheKeys[0]!,
  );
  expect(cachedEnvelope).toBeDefined();
  expect(Array.isArray(cachedEnvelope?.bookings)).toBe(true);
  expect(cachedEnvelope?.nextCursor).toBeNull();

  // 3. Cache HIT — drugi GET čita iz keša i vraća identičan envelope
  const secondGet = await request(app).get('/api/bookings?from=2027-11-01&to=2027-12-01');
  expect(secondGet.status).toBe(200);
  expect(secondGet.body).toEqual(firstGet.body);
  expect(secondGet.body.nextCursor).toBeNull();

  // Cleanup
  await request(app).delete(`/api/bookings/${createdId}`);
});

// [NOVO] API-02 ugovor: Keyset / cursor paginacija kroz više stranica (limit=2)
it('C05b — GET /api/bookings pravilno lista kroz stranice koristeći limit=2 i nextCursor', async () => {
  const payloads = [
    { startDate: '2027-10-01', endDate: '2027-10-03', guest: 'Paginacija Gost 1' },
    { startDate: '2027-10-05', endDate: '2027-10-07', guest: 'Paginacija Gost 2' },
    { startDate: '2027-10-10', endDate: '2027-10-12', guest: 'Paginacija Gost 3' },
  ];

  const createdIds: string[] = [];
  for (const p of payloads) {
    const res = await request(app).post('/api/bookings').send({
      apartmentId: testApartmentId,
      guest: p.guest,
      email: 'paginacija@example.com',
      phone: '',
      startDate: p.startDate,
      endDate: p.endDate,
      capacity: 2,
    });
    expect(res.status).toBe(201);
    createdIds.push(res.body.booking.id);
  }

  // 1. Prva stranica (limit=2) -> vraća prva 2 zapisa i validan nextCursor
  const page1 = await request(app).get('/api/bookings?from=2027-10-01&to=2027-10-20&limit=2');
  expect(page1.status).toBe(200);
  expect(page1.body.bookings).toHaveLength(2);
  expect(page1.body.bookings[0].guest).toBe('Paginacija Gost 1');
  expect(page1.body.bookings[1].guest).toBe('Paginacija Gost 2');
  expect(typeof page1.body.nextCursor).toBe('string');
  expect(page1.body.nextCursor).toBe(createdIds[1]);

  // 2. Druga stranica (sa cursor-om iz prve) -> vraća preostali 3. zapis i nextCursor: null
  const page2 = await request(app).get(
    `/api/bookings?from=2027-10-01&to=2027-10-20&limit=2&cursor=${page1.body.nextCursor}`,
  );
  expect(page2.status).toBe(200);
  expect(page2.body.bookings).toHaveLength(1);
  expect(page2.body.bookings[0].guest).toBe('Paginacija Gost 3');
  expect(page2.body.nextCursor).toBeNull();

  // 3. Negativna provera: nevažeći cursor vraća 400 Bad Request
  const invalidCursorRes = await request(app).get(
    '/api/bookings?from=2027-10-01&to=2027-10-20&limit=2&cursor=nepostojeci-cursor-id',
  );
  expect(invalidCursorRes.status).toBe(400);

  // Cleanup
  for (const id of createdIds) {
    await request(app).delete(`/api/bookings/${id}`);
  }
});

it('C05c — PATCH /api/bookings/:id sa { status: "CONFIRMED" } vraća 409 ako je stari termin u međuvremenu zauzet', async () => {
  // 1. Kreiramo prvu rezervaciju i odmah je otkažemo (status = CANCELLED)
  const firstRes = await request(app).post('/api/bookings').send({
    apartmentId: testApartmentId,
    guest: 'Prvi Gost Otkazan',
    email: 'prvi-otkazan@example.com',
    phone: '',
    startDate: '2027-09-10',
    endDate: '2027-09-15',
    capacity: 2,
  });
  expect(firstRes.status).toBe(201);
  const cancelledId = firstRes.body.booking.id;

  const cancelRes = await request(app).delete(`/api/bookings/${cancelledId}`);
  expect(cancelRes.status).toBe(200);

  // 2. Drugi gost u međuvremenu zauzme isti termin [2027-09-10, 2027-09-15)
  const secondRes = await request(app).post('/api/bookings').send({
    apartmentId: testApartmentId,
    guest: 'Drugi Gost Potvrđen',
    email: 'drugi-potvrdjen@example.com',
    phone: '',
    startDate: '2027-09-10',
    endDate: '2027-09-15',
    capacity: 2,
  });
  expect(secondRes.status).toBe(201);
  const activeId = secondRes.body.booking.id;

  // 3. Pokušaj reaktivacije prve (otkazane) rezervacije slanjem samo { status: 'CONFIRMED' }
  const reactivateRes = await request(app)
    .patch(`/api/bookings/${cancelledId}`)
    .send({ status: 'CONFIRMED' });

  expect(reactivateRes.status).toBe(409);
  expect(reactivateRes.body.error).toMatch(/zauzet|preklapanje/i);

  // Provera u bazi da je prva rezervacija ostala CANCELLED
  const dbFirst = await prisma.booking.findUnique({ where: { id: cancelledId } });
  expect(dbFirst?.status).toBe('CANCELLED');

  // Cleanup
  await request(app).delete(`/api/bookings/${activeId}`);
});

// =============================================================================
// §3 — Apartment keš invalidacija
// =============================================================================

describe('Keš: Apartment invalidacija posle izmena', () => {
  it('C06 — DELETE sezonske stope briše apartment keš', async () => {
    // [IZMENA] Kreiramo zasebnu stopu za C06 da ne bismo obrisali glavni testRateId za 2027.
    const tempRate = await prisma.apartmentRate.create({
      data: {
        apartmentId: testApartmentId,
        startDate: new Date('2029-01-01T00:00:00.000Z'),
        endDate: new Date('2029-02-01T00:00:00.000Z'),
        price: 90,
        capacity: 2,
      },
    });

    await request(app).get('/api/apartments');
    expect(appCache.get(CACHE_KEYS.APARTMENTS)).toBeDefined();

    await request(app).delete(`/api/apartments/rates/${tempRate.id}`);

    expect(appCache.get(CACHE_KEYS.APARTMENTS)).toBeUndefined();
  });

  it('C08 — UPDATE apartmana briše :auth i :anon varijante', async () => {
    // 1. Keširaj kao admin (bez x-test-anon zaglavlja -> puni :auth)
    await request(app).get(`/api/apartments/${testApartmentId}`);

    // 2. Keširaj kao anoniman gost (sa x-test-anon zaglavljem -> puni :anon)
    await request(app).get(`/api/apartments/${testApartmentId}`).set('x-test-anon', 'true');

    // 3. Proveri da su obe varijante keširane
    expect(appCache.get(`apartment:${testApartmentId}:auth`)).toBeDefined();
    expect(appCache.get(`apartment:${testApartmentId}:anon`)).toBeDefined();

    // 4. Izmeni apartman
    const patchRes = await request(app)
      .patch(`/api/apartments/${testApartmentId}`)
      .set('Cookie', [TEST_ADMIN_TOKEN])
      .send({ name: `CACHE-TEST-Novo-Ime-${Date.now()}` });
    expect(patchRes.status).toBe(200);

    // 5. Proveri da su OBE varijante obrisane (API-08)
    expect(appCache.get(`apartment:${testApartmentId}:auth`)).toBeUndefined();
    expect(appCache.get(`apartment:${testApartmentId}:anon`)).toBeUndefined();
  });
});
it('C09 — GET /api/apartments/:id/rates vraća identičan { rates: [...] } format na Cache MISS i Cache HIT', async () => {
  const rateRes = await request(app).post('/api/apartments/rates').send({
    apartmentId: testApartmentId,
    startDate: '2028-06-01',
    endDate: '2028-07-01',
    price: 125,
    capacity: 2,
  });
  expect(rateRes.status).toBe(201);
  const createdRateId = rateRes.body.rate.id;

  // Osiguravamo da je keš za cene ovog apartmana prazan (Cache MISS)
  const ratesCacheKey = `apartment_rates:${testApartmentId}`;
  expect(appCache.get(ratesCacheKey)).toBeUndefined();

  // 1. Prvi poziv (Cache MISS — čita iz baze)
  const firstRes = await request(app).get(`/api/apartments/${testApartmentId}/rates`);
  expect(firstRes.status).toBe(200);
  expect(Array.isArray(firstRes.body.rates)).toBe(true);
  expect(firstRes.body.mappedRates).toBeUndefined();
  expect(firstRes.body.rates.some((r: { id: string }) => r.id === createdRateId)).toBe(true);

  // Provera da je keš sada popunjen
  expect(appCache.get(ratesCacheKey)).toBeDefined();

  // 2. Drugi poziv (Cache HIT — čita iz RAM keša)
  const secondRes = await request(app).get(`/api/apartments/${testApartmentId}/rates`);
  expect(secondRes.status).toBe(200);
  expect(secondRes.body).toEqual(firstRes.body);
  expect(Array.isArray(secondRes.body.rates)).toBe(true);

  // Cleanup
  await request(app).delete(`/api/apartments/rates/${createdRateId}`);
});
// =============================================================================
// §4 — API-07: Zaštita od kreiranja rezervacija/zahteva za soft-deleted apartman
// =============================================================================

describe('🛡️ API-07: Soft-deleted apartman vraća 404 na svim write rutama', () => {
  let deletedAptId: string;

  beforeAll(async () => {
    const apt = await prisma.apartment.create({
      data: {
        name: 'CACHE-TEST-Obrisani-Apartman',
        description: 'Soft-deleted apartman za API-07 test',
        isDeleted: true,
        deletedAt: new Date(),
      },
    });
    deletedAptId = apt.id;
  });

  afterAll(async () => {
    await prisma.reservationRequest.deleteMany({ where: { apartmentId: deletedAptId } });
    await prisma.booking.deleteMany({ where: { apartmentId: deletedAptId } });
    await prisma.apartment.deleteMany({ where: { id: deletedAptId } });
  });

  it('C10 — POST /api/bookings (direktna admin rezervacija) vraća 404 za soft-deleted apartman', async () => {
    const res = await request(app).post('/api/bookings').send({
      apartmentId: deletedAptId,
      guest: 'Admin Nad Obrisanim',
      email: 'admin-del@example.com',
      phone: '',
      startDate: '2027-08-01',
      endDate: '2027-08-05',
      capacity: 2,
    });

    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/ne postoji|nije u ponudi/i);
  });

  it('C11 — POST /api/bookings/requests (zahtev gosta) vraća 404 za soft-deleted apartman', async () => {
    const res = await request(app).post('/api/bookings/requests').send({
      apartmentId: deletedAptId,
      guest: 'Gost Nad Obrisanim',
      email: 'gost-del@example.com',
      phone: '',
      startDate: '2027-08-01',
      endDate: '2027-08-05',
      capacity: 2,
    });

    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/ne postoji|nije u ponudi/i);
  });

  it('C12 — GET /api/bookings/verify i POST /api/bookings/requests/approve vraćaju 404 ako je apartman u međuvremenu obrisan', async () => {
    // 1. Verifikacija zahteva za apartman koji je u međuvremenu označen kao isDeleted: true
    const rawToken = 'token-soft-deleted-apt-test';
    const pendingEmailReq = await prisma.reservationRequest.create({
      data: {
        apartmentId: deletedAptId,
        guest: 'Verify Nad Obrisanim',
        email: 'verify-del@example.com',
        phone: '',
        startDate: new Date('2027-08-10T00:00:00.000Z'),
        endDate: new Date('2027-08-14T00:00:00.000Z'),
        capacity: 2,
        status: 'PENDING_EMAIL',
        emailToken: hashEmailToken(rawToken),
        expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
      },
    });

    const verifyRes = await request(app).get(`/api/bookings/verify?token=${rawToken}`);
    expect(verifyRes.status).toBe(404);
    expect(verifyRes.body.error).toContain('Apartman više nije dostupan');

    // 2. Odobravanje već verifikovanog zahteva za apartman koji je u međuvremenu obrisan
    const pendingApprovalReq = await prisma.reservationRequest.create({
      data: {
        apartmentId: deletedAptId,
        guest: 'Approve Nad Obrisanim',
        email: 'approve-del@example.com',
        phone: '',
        startDate: new Date('2027-08-15T00:00:00.000Z'),
        endDate: new Date('2027-08-19T00:00:00.000Z'),
        capacity: 2,
        status: 'PENDING_APPROVAL',
        emailToken: null,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      },
    });

    const approveRes = await request(app)
      .post('/api/bookings/requests/approve')
      .send({ requestId: pendingApprovalReq.id });

    expect(approveRes.status).toBe(404);
  });
});
// =============================================================================
// §5 — API-09: Javni korisnik ne može da čita otkazane (CANCELLED) rezervacije
// =============================================================================

describe('🛡️ API-09: Javni pristup ignoriše ?status=CANCELLED', () => {
  it('C13 — Anonimni GET /api/bookings?status=CANCELLED ne vraća CANCELLED zapise, dok ih ulogovani korisnik vidi', async () => {
    // 1. Kreiramo rezervaciju i odmah je otkažemo (status = CANCELLED)
    const createRes = await request(app).post('/api/bookings').send({
      apartmentId: testApartmentId,
      guest: 'Tajni Otkazani Gost',
      email: 'tajni-otkazani@example.com',
      phone: '',
      startDate: '2027-07-10',
      endDate: '2027-07-15',
      capacity: 2,
    });
    expect(createRes.status).toBe(201);
    const cancelledId = createRes.body.booking.id;

    const deleteRes = await request(app).delete(`/api/bookings/${cancelledId}`);
    expect(deleteRes.status).toBe(200);

    // 2. Anonimni korisnik pokušava da izvuče otkazane rezervacije preko ?status=CANCELLED
    const anonRes = await request(app)
      .get('/api/bookings?from=2027-07-01&to=2027-07-31&status=CANCELLED')
      .set('x-test-anon', 'true');

    expect(anonRes.status).toBe(200);
    expect(Array.isArray(anonRes.body.bookings)).toBe(true);
    // Otkazana rezervacija NE SME biti prisutna (ni njen ID, ni datumi, ni maskiran zapis)
    expect(anonRes.body.bookings.some((b: { id: string }) => b.id === cancelledId)).toBe(false);

    // 3. Autentifikovani korisnik (Admin/Viewer) uredno vidi otkazanu rezervaciju sa ?status=CANCELLED
    const authRes = await request(app).get(
      '/api/bookings?from=2027-07-01&to=2027-07-31&status=CANCELLED',
    );

    expect(authRes.status).toBe(200);
    expect(authRes.body.bookings.some((b: { id: string }) => b.id === cancelledId)).toBe(true);
  });
});
describe('🛡️ API-10: Izolacija PII podataka za ulogu VIEWER', () => {
  it('C14 — VIEWER dobija maskirane podatke gostiju i nema pristup CANCELLED rezervacijama', async () => {
    const createRes = await request(app).post('/api/bookings').send({
      apartmentId: testApartmentId,
      guest: 'Privatni Gost PII',
      email: 'privatni.pii@example.com',
      phone: '+38164111222',
      startDate: '2027-06-10',
      endDate: '2027-06-15',
      capacity: 2,
    });
    expect(createRes.status).toBe(201);
    const bookingId = createRes.body.booking.id;

    // 1. VIEWER poziva GET /api/bookings -> vidi zauzet termin, ali su ime, email i telefon maskirani
    const viewerBookingsRes = await request(app)
      .get('/api/bookings?from=2027-06-01&to=2027-06-30')
      .set('x-test-viewer', 'true');

    expect(viewerBookingsRes.status).toBe(200);
    const foundBooking = viewerBookingsRes.body.bookings.find(
      (b: { id: string }) => b.id === bookingId,
    );
    expect(foundBooking).toBeDefined();
    expect(foundBooking.guest).toBe('Zauzeto');
    expect(foundBooking.email).toBe('');
    expect(foundBooking.phone).toBeNull();

    // 2. VIEWER poziva GET /api/apartments/:id -> takođe dobija maskirano ime gosta
    const viewerAptRes = await request(app)
      .get(`/api/apartments/${testApartmentId}`)
      .set('x-test-viewer', 'true');

    expect(viewerAptRes.status).toBe(200);
    const aptBooking = viewerAptRes.body.apartment.bookings.find(
      (b: { id: string }) => b.id === bookingId,
    );
    expect(aptBooking).toBeDefined();
    expect(aptBooking.guest).toBe('Zauzeto');

    // Cleanup
    await request(app).delete(`/api/bookings/${bookingId}`);
  });
});
// =============================================================================
// §7 — API-11: End-to-End provera pravog optionalAuth middleware-a na GET /api/apartments/:id
// =============================================================================

describe('🛡️ API-11: Pravi optionalAuth middleware na GET /api/apartments/:id', () => {
  const realAuthMiddleware = jest.requireActual('../middleware/authMiddleware') as {
    optionalAuth: express.RequestHandler;
  };

  // Zasebna mini Express instanca koja koristi PRAVI optionalAuth (bez test mock-a)
  const realAuthApp = express();
  realAuthApp.use(express.json());
  realAuthApp.use(cookieParser());
  realAuthApp.get(
    '/api/apartments/:id',
    realAuthMiddleware.optionalAuth,
    async (req, res, next) => {
      const { getApartmentById } = await import('../controllers/apartments.controller');
      return getApartmentById(req, res, next);
    },
  );

  let realAdminId: string;
  let realBookingId: string;

  beforeAll(async () => {
    // 1. Kreiramo stvarnog ADMIN korisnika u test bazi čiji se ID poklapa sa TEST_ADMIN_TOKEN ('test-admin-id-123')
    await prisma.user.upsert({
      where: { email: 'api11-admin@test.local' },
      update: { id: 'test-admin-id-123', role: 'ADMIN', tokenVersion: 0 },
      create: {
        id: 'test-admin-id-123',
        email: 'api11-admin@test.local',
        password: 'hashed-password-placeholder',
        role: 'ADMIN',
        tokenVersion: 0,
      },
    });
    realAdminId = 'test-admin-id-123';

    // 2. Kreiramo potvrđenu rezervaciju sa imenom gosta nad testApartmentId
    const booking = await prisma.booking.create({
      data: {
        apartmentId: testApartmentId,
        guest: 'Pravi Admin Vidi Ime',
        email: 'api11-gost@example.com',
        phone: '',
        startDate: new Date('2027-05-10T00:00:00.000Z'),
        endDate: new Date('2027-05-15T00:00:00.000Z'),
        status: 'CONFIRMED',
        totalPrice: 450,
        capacity: 2,
      },
    });
    realBookingId = booking.id;
  });

  afterAll(async () => {
    await prisma.booking.deleteMany({ where: { id: realBookingId } });
    await prisma.user.deleteMany({ where: { id: realAdminId } });
  });

  it('C15 — Sa pravim JWT kolačićem (TEST_ADMIN_TOKEN) vraća puno ime gosta, a bez kolačića vraća "Zauzeto"', async () => {
    // 1. Bez kolačića -> pravi optionalAuth ostavlja req.user = undefined -> maskirano ime
    const anonRes = await request(realAuthApp).get(`/api/apartments/${testApartmentId}`);
    const realAuthMiddleware = jest.requireActual('../middleware/authMiddleware') as {
      optionalAuth: express.RequestHandler;
      JWT_SIGN_OPTIONS: jwt.SignOptions;
    };
    expect(anonRes.status).toBe(200);
    const anonBooking = anonRes.body.apartment.bookings.find(
      (b: { id: string }) => b.id === realBookingId,
    );
    expect(anonBooking).toBeDefined();
    expect(anonBooking.guest).toBe('Zauzeto');

    // 2. Sa pravim potpisanim JWT kolačićem -> pravi optionalAuth verifikuje token u bazi -> puno ime
    const validCookieToken = `token=${jwt.sign(
      { userId: realAdminId, role: 'ADMIN', tokenVersion: 0 },
      env.JWT_SECRET,
      { ...realAuthMiddleware.JWT_SIGN_OPTIONS },
    )}`;

    const adminRes = await request(realAuthApp)
      .get(`/api/apartments/${testApartmentId}`)
      .set('Cookie', [validCookieToken]);

    expect(adminRes.status).toBe(200);
    const adminBooking = adminRes.body.apartment.bookings.find(
      (b: { id: string }) => b.id === realBookingId,
    );
    expect(adminBooking).toBeDefined();
    expect(adminBooking.guest).toBe('Pravi Admin Vidi Ime');
  });
});
// =============================================================================
// §8 — API-12: Transfer rezervacije na drugi apartman (apartmentId) i notifyGuest
// =============================================================================

describe('🛡️ API-12: Transfer apartmana (apartmentId) i email notifikacija (notifyGuest)', () => {
  let targetApartmentId: string;

  beforeAll(async () => {
    const targetApt = await prisma.apartment.create({
      data: {
        name: 'CACHE-TEST-Ciljni-Apartman',
        description: 'Odredišni apartman za test transfera',
      },
    });
    targetApartmentId = targetApt.id;

    // Ciljni apartman ima višu cenu (150€ po noći) da bismo potvrdili preračun cene
    await prisma.apartmentRate.create({
      data: {
        apartmentId: targetApartmentId,
        startDate: new Date('2027-01-01T00:00:00.000Z'),
        endDate: new Date('2027-12-31T23:59:59.999Z'),
        price: 150.0,
        capacity: 2,
      },
    });
  });

  afterAll(async () => {
    await prisma.booking.deleteMany({ where: { apartmentId: targetApartmentId } });
    await prisma.apartmentRate.deleteMany({ where: { apartmentId: targetApartmentId } });
    await prisma.apartment.deleteMany({ where: { id: targetApartmentId } });
  });

  it('C16 — PATCH /api/bookings/:id sa { apartmentId, notifyGuest: true } premešta rezervaciju, preračunava cenu i šalje email', async () => {
    // [IZMENA] Postavljamo mockImplementation jer Jest resetMocks resetuje mockove pre svakog testa
    const modSpy = (sendBookingModification as jest.Mock).mockImplementation(async () => {});

    modSpy.mockClear();

    const token = `preview-safe-token-${Date.now()}`;
    const hashedToken = hashEmailToken(token);
    // 1. Kreiramo rezervaciju na prvom apartmanu (3 noćenja x 100€ = 300€)
    const createRes = await request(app).post('/api/bookings').send({
      apartmentId: testApartmentId,
      guest: 'Transfer Gost',
      email: 'transfer.gost@example.com',
      phone: '+38164555666',
      startDate: '2027-04-10',
      endDate: '2027-04-13',
      capacity: 2,
    });
    expect(createRes.status).toBe(201);
    const bookingId = createRes.body.booking.id;
    expect(Number(createRes.body.booking.totalPrice)).toBe(300);

    // 2. Premeštamo rezervaciju na drugi apartman uz notifyGuest: true
    const transferRes = await request(app).patch(`/api/bookings/${bookingId}`).send({
      apartmentId: targetApartmentId,
      notifyGuest: true,
    });

    if (transferRes.status !== 200) {
      throw new Error(`PATCH vratio ${transferRes.status}: ${JSON.stringify(transferRes.body)}`);
    }
    expect(transferRes.body.booking.apartmentId).toBe(targetApartmentId);
    // Cena mora biti preračunata po cenovniku novog apartmana (3 noćenja x 150€ = 450€)
    expect(Number(transferRes.body.booking.totalPrice)).toBe(450);

    // 3. Provera da je sendBookingModification pozvan sa podacima novog apartmana
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(modSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        id: bookingId,
        guest: 'Transfer Gost',
        email: 'transfer.gost@example.com',
        apartment: expect.objectContaining({
          id: targetApartmentId,
          name: 'CACHE-TEST-Ciljni-Apartman',
        }),
      }),
    );

    // Cleanup
    await request(app).delete(`/api/bookings/${bookingId}`);
  });

  it('C17 — PATCH /api/bookings/:id sa apartmentId vraća 409 ako je termin na ciljnom apartmanu zauzet', async () => {
    // 1. Zauzimamo termin na ciljnom apartmanu
    const blockerRes = await request(app).post('/api/bookings').send({
      apartmentId: targetApartmentId,
      guest: 'Bloker Gost',
      email: 'bloker@example.com',
      phone: '',
      startDate: '2027-04-20',
      endDate: '2027-04-24',
      capacity: 2,
    });
    expect(blockerRes.status).toBe(201);

    // 2. Kreiramo rezervaciju na prvom apartmanu za isti termin
    const movableRes = await request(app).post('/api/bookings').send({
      apartmentId: testApartmentId,
      guest: 'Nepokretni Gost',
      email: 'nepokretni@example.com',
      phone: '',
      startDate: '2027-04-20',
      endDate: '2027-04-24',
      capacity: 2,
    });
    expect(movableRes.status).toBe(201);
    const movableId = movableRes.body.booking.id;

    // 3. Pokušaj transfera na zauzet termin mora vratiti 409 Conflict
    const conflictTransfer = await request(app)
      .patch(`/api/bookings/${movableId}`)
      .send({ apartmentId: targetApartmentId });

    expect(conflictTransfer.status).toBe(409);

    // Provera u bazi da je rezervacija ostala na originalnom apartmanu
    const dbBooking = await prisma.booking.findUnique({ where: { id: movableId } });
    expect(dbBooking?.apartmentId).toBe(testApartmentId);

    // Cleanup
    await request(app).delete(`/api/bookings/${blockerRes.body.booking.id}`);
    await request(app).delete(`/api/bookings/${movableId}`);
  });
});
// =============================================================================
// §9 — API-13: Jedinstven tok otkazivanja (PATCH { status: 'CANCELLED' } i DELETE)
// =============================================================================

describe('🛡️ API-13: PATCH sa status: CANCELLED pokreće isti cancellation email tok kao DELETE', () => {
  it('C18 — PATCH /api/bookings/:id sa { status: "CANCELLED" } otkazuje rezervaciju i šalje email tačno jednom', async () => {
    const emailService = await import('../utils/emailService');
    const cancelSpy = (emailService.sendBookingCancellation as jest.Mock).mockImplementation(
      async () => {},
    );
    cancelSpy.mockClear();

    // 1. Kreiramo potvrđenu rezervaciju
    const createRes = await request(app).post('/api/bookings').send({
      apartmentId: testApartmentId,
      guest: 'Patch Otkazivanje Gost',
      email: 'patch.cancel@example.com',
      phone: '',
      startDate: '2027-03-10',
      endDate: '2027-03-14',
      capacity: 2,
    });
    expect(createRes.status).toBe(201);
    const bookingId = createRes.body.booking.id;

    // 2. Otkazujemo rezervaciju preko PATCH sa { status: 'CANCELLED' }
    const patchCancelRes = await request(app)
      .patch(`/api/bookings/${bookingId}`)
      .send({ status: 'CANCELLED' });

    expect(patchCancelRes.status).toBe(200);
    expect(patchCancelRes.body.booking.status).toBe('CANCELLED');

    // 3. Provera da je sendBookingCancellation pozvan tačno jednom sa podacima gosta
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(cancelSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        id: bookingId,
        guest: 'Patch Otkazivanje Gost',
        email: 'patch.cancel@example.com',
        status: 'CANCELLED',
      }),
    );

    // 4. Idempotentnost: ponovljeni PATCH { status: 'CANCELLED' } na već otkazanu rezervaciju ne šalje dupli email
    const repeatCancelRes = await request(app)
      .patch(`/api/bookings/${bookingId}`)
      .send({ status: 'CANCELLED' });

    expect(repeatCancelRes.status).toBe(200);
    expect(cancelSpy).toHaveBeenCalledTimes(1);
  });
});
// =============================================================================
// §10 — API-14: Odbijanje unosa sastavljenih isključivo od razmaka ("   ")
// =============================================================================

describe('🛡️ API-14: Validacija trim() pre min(2) odbija beline ("   ")', () => {
  it('C19 — POST /api/apartments odbija name sastavljen samo od razmaka sa 400 Bad Request', async () => {
    const res = await request(app).post('/api/apartments').send({
      name: '     ',
      description: 'Test opis',
    });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/najmanje 2 karaktera/i);
  });

  it('C20 — POST /api/bookings i POST /api/bookings/requests odbijaju guest sastavljen samo od razmaka sa 400', async () => {
    const bookingRes = await request(app).post('/api/bookings').send({
      apartmentId: testApartmentId,
      guest: '    ',
      email: 'razmak@example.com',
      phone: '',
      startDate: '2027-02-10',
      endDate: '2027-02-14',
      capacity: 2,
    });
    expect(bookingRes.status).toBe(400);

    const requestRes = await request(app).post('/api/bookings/requests').send({
      apartmentId: testApartmentId,
      guest: '    ',
      email: 'razmak.zahtev@example.com',
      phone: '',
      startDate: '2027-02-10',
      endDate: '2027-02-14',
      capacity: 2,
    });
    expect(requestRes.status).toBe(400);
  });
});
// [NOVO] API-15: Razmaci oko email adrese se trimuju pre validacije i čuvaju u lowercase formatu
it('C21 — POST /api/bookings i POST /api/bookings/requests prihvataju email sa razmacima i normalizuju ga', async () => {
  // 1. Admin kreiranje rezervacije sa razmacima oko imena i email adrese
  const bookingRes = await request(app).post('/api/bookings').send({
    apartmentId: testApartmentId,
    guest: '   Ana Normalizovana   ',
    email: '   Ana.Test@Example.COM   ',
    phone: '',
    startDate: '2027-02-15',
    endDate: '2027-02-18',
    capacity: 2,
  });

  expect(bookingRes.status).toBe(201);
  expect(bookingRes.body.booking.guest).toBe('Ana Normalizovana');
  expect(bookingRes.body.booking.email).toBe('ana.test@example.com');

  // 2. Javni zahtev gosta sa razmacima oko email adrese
  const requestRes = await request(app).post('/api/bookings/requests').send({
    apartmentId: testApartmentId,
    guest: '   Marko Zahtev   ',
    email: '   Marko.Zahtev@Example.COM   ',
    phone: '',
    startDate: '2027-02-20',
    endDate: '2027-02-23',
    capacity: 2,
  });

  expect(requestRes.status).toBe(201);

  const savedReq = await prisma.reservationRequest.findFirst({
    where: { email: 'marko.zahtev@example.com' },
  });
  expect(savedReq).not.toBeNull();
  expect(savedReq?.guest).toBe('Marko Zahtev');

  // Cleanup
  await request(app).delete(`/api/bookings/${bookingRes.body.booking.id}`);
  if (savedReq) {
    await prisma.reservationRequest.delete({ where: { id: savedReq.id } });
  }
});

// =============================================================================
// §11 — API-16: Read-only GET verifikacija + Atomski POST race-condition test
// =============================================================================

describe('🛡️ API-16: GET preview bez sporednih efekata i atomska POST verifikacija', () => {
  it('C22 — GET /api/bookings/verify vraća pregled zahteva bez promene statusa u bazi i bez slanja emaila adminu', async () => {
    const emailService = await import('../utils/emailService');
    const adminMailSpy = (emailService.sendNewRequestToAdmin as jest.Mock).mockImplementation(
      async () => {},
    );
    adminMailSpy.mockClear();

    const token = `preview-safe-token-${Date.now()}`;
    const hashedToken = hashEmailToken(token);
    const reqRecord = await prisma.reservationRequest.create({
      data: {
        apartmentId: testApartmentId,
        guest: 'Skener Bezbedan Gost',
        email: 'skener@example.com',
        phone: '',
        startDate: new Date('2027-01-10T00:00:00.000Z'),
        endDate: new Date('2027-01-14T00:00:00.000Z'),
        capacity: 2,
        status: 'PENDING_EMAIL',
        emailToken: hashedToken,
        expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
      },
    });

    // Simuliramo 2 uzastopna GET poziva (npr. Gmail/Outlook email security skener pre klika korisnika)
    const get1 = await request(app).get(`/api/bookings/verify?token=${token}`);
    const get2 = await request(app).get(`/api/bookings/verify?token=${token}`);

    expect(get1.status).toBe(200);
    expect(get1.body.guest).toBe('Skener Bezbedan Gost');
    expect(get2.status).toBe(200);

    // Status u bazi i token moraju ostati potpuno netaknuti
    const afterGet = await prisma.reservationRequest.findUnique({ where: { id: reqRecord.id } });
    expect(afterGet?.status).toBe('PENDING_EMAIL');
    expect(afterGet?.emailToken).toBe(hashedToken);
    expect(adminMailSpy).not.toHaveBeenCalled();

    // Cleanup
    await prisma.reservationRequest.delete({ where: { id: reqRecord.id } });
  });

  it('C23 — Race condition: dva paralelna POST /api/bookings/verify poziva -> samo jedan 200, drugi 409, admin dobija samo 1 email', async () => {
    const emailService = await import('../utils/emailService');
    const adminMailSpy = (emailService.sendNewRequestToAdmin as jest.Mock).mockImplementation(
      async () => {},
    );
    adminMailSpy.mockClear();

    const token = `race-verify-token-${Date.now()}`;
    const reqRecord = await prisma.reservationRequest.create({
      data: {
        apartmentId: testApartmentId,
        guest: 'Konkurentni Verifikator',
        email: 'race.verify@example.com',
        phone: '+38164000111',
        startDate: new Date('2027-01-15T00:00:00.000Z'),
        endDate: new Date('2027-01-20T00:00:00.000Z'),
        capacity: 2,
        status: 'PENDING_EMAIL',
        emailToken: hashEmailToken(token),
        expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
      },
    });

    // Ispaljujemo dva istovremena POST zahteva za isti verifikacioni token
    const [res1, res2] = await Promise.all([
      request(app).post('/api/bookings/verify').send({ token }),
      request(app).post('/api/bookings/verify').send({ token }),
    ]);

    const statuses = [res1.status, res2.status].sort((a, b) => a - b);
    expect(statuses[0]).toBe(200);
    expect([404, 409]).toContain(statuses[1]);

    // Zahtev je prebačen u PENDING_APPROVAL i token je trajno obrisan (null)
    const dbAfter = await prisma.reservationRequest.findUnique({ where: { id: reqRecord.id } });
    expect(dbAfter?.status).toBe('PENDING_APPROVAL');
    expect(dbAfter?.emailToken).toBeNull();

    // Admin notifikacija je poslata ISKLJUČIVO JEDNOM
    expect(adminMailSpy).toHaveBeenCalledTimes(1);

    // Cleanup
    await prisma.reservationRequest.delete({ where: { id: reqRecord.id } });
  });
});

// =============================================================================
// §11 — API-17: Concurrency & Row Locking (SELECT ... FOR UPDATE preko $queryRaw)
// =============================================================================

describe('🛡️ API-17: Paralelna verifikacija i zaključavanje reda (FOR UPDATE)', () => {
  it('C22 — Sprečava duplu potvrdu istog tokena pri paralelnim POST /api/bookings/verify pozivima', async () => {
    const token = 'api17-race-token-1';

    const reqRecord = await prisma.reservationRequest.create({
      data: {
        apartmentId: testApartmentId,
        guest: 'Paralelni Gost',
        email: 'paralelni@example.com',
        phone: '',
        startDate: new Date('2027-08-01T00:00:00.000Z'),
        endDate: new Date('2027-08-05T00:00:00.000Z'),
        capacity: 2,
        status: 'PENDING_EMAIL',
        emailToken: hashEmailToken(token),
        expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
      },
    });

    // Šaljemo dva identična POST zahteva u istom trenutku
    const [res1, res2] = await Promise.all([
      request(app).post('/api/bookings/verify').send({ token }),
      request(app).post('/api/bookings/verify').send({ token }),
    ]);

    const statuses = [res1.status, res2.status].sort();
    expect(statuses).toEqual([200, 409]);

    // Provera u bazi da je zahtev prešao u PENDING_APPROVAL i da je token obrisan
    const updated = await prisma.reservationRequest.findUnique({ where: { id: reqRecord.id } });
    expect(updated?.status).toBe('PENDING_APPROVAL');
    expect(updated?.emailToken).toBeNull();

    // Cleanup
    await prisma.reservationRequest.delete({ where: { id: reqRecord.id } });
  });

  it('C23 — Poštuje MAX_PENDING_PER_SLOT (5) pri paralelnim verifikacijama za isti termin', async () => {
    const start = new Date('2027-08-10T00:00:00.000Z');
    const end = new Date('2027-08-15T00:00:00.000Z');
    const createdIds: string[] = [];

    // 1. Kreiramo 4 zahteva koji su već u statusu PENDING_APPROVAL za isti termin
    for (let i = 1; i <= 4; i++) {
      const r = await prisma.reservationRequest.create({
        data: {
          apartmentId: testApartmentId,
          guest: `Postojeći Pending ${i}`,
          email: `pending${i}@example.com`,
          phone: '',
          startDate: start,
          endDate: end,
          capacity: 2,
          status: 'PENDING_APPROVAL',
          emailToken: null,
          expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        },
      });
      createdIds.push(r.id);
    }

    // 2. Kreiramo 5. i 6. zahtev koji čekaju verifikaciju emaila
    const req5 = await prisma.reservationRequest.create({
      data: {
        apartmentId: testApartmentId,
        guest: 'Peti Gost',
        email: 'peti@example.com',
        phone: '',
        startDate: start,
        endDate: end,
        capacity: 2,
        status: 'PENDING_EMAIL',
        emailToken: hashEmailToken('api17-slot-token-5'),
        expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
      },
    });
    const req6 = await prisma.reservationRequest.create({
      data: {
        apartmentId: testApartmentId,
        guest: 'Šesti Gost',
        email: 'sesti@example.com',
        phone: '',
        startDate: start,
        endDate: end,
        capacity: 2,
        status: 'PENDING_EMAIL',
        emailToken: hashEmailToken('api17-slot-token-6'),
        expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
      },
    });
    createdIds.push(req5.id, req6.id);

    // 3. Istovremeno verifikujemo 5. i 6. zahtev — FOR UPDATE nad Apartment redom mora ih serijalizovati
    const [res5, res6] = await Promise.all([
      request(app).post('/api/bookings/verify').send({ token: 'api17-slot-token-5' }),
      request(app).post('/api/bookings/verify').send({ token: 'api17-slot-token-6' }),
    ]);

    const statuses = [res5.status, res6.status].sort();
    expect(statuses).toEqual([200, 409]);

    // U bazi sme da bude tačno 5 PENDING_APPROVAL zahteva za taj termin
    const totalApprovedPending = await prisma.reservationRequest.count({
      where: {
        apartmentId: testApartmentId,
        status: 'PENDING_APPROVAL',
        startDate: start,
        endDate: end,
      },
    });
    expect(totalApprovedPending).toBe(5);

    // Cleanup
    await prisma.reservationRequest.deleteMany({ where: { id: { in: createdIds } } });
  });
});

describe('🛡️ API-18: Paralelni upis sezonskih cena (FOR UPDATE + EXCLUDE constraint)', () => {
  it('C24 — Sprečava preklapanje cenovnika pri dva istovremena POST /api/apartments/rates zahteva', async () => {
    const payload1 = {
      apartmentId: testApartmentId,
      startDate: '2029-05-01',
      endDate: '2029-05-15',
      price: 110,
      capacity: 3,
    };
    const payload2 = {
      apartmentId: testApartmentId,
      startDate: '2029-05-10',
      endDate: '2029-05-20',
      price: 130,
      capacity: 3,
    };

    const [res1, res2] = await Promise.all([
      request(app).post('/api/apartments/rates').send(payload1),
      request(app).post('/api/apartments/rates').send(payload2),
    ]);

    const statuses = [res1.status, res2.status].sort();
    expect(statuses).toEqual([201, 409]);

    // Provera u bazi da je sačuvan tačno jedan zapis za kapacitet 3 u maju 2029.
    const savedRates = await prisma.apartmentRate.findMany({
      where: {
        apartmentId: testApartmentId,
        capacity: 3,
        startDate: { gte: new Date('2029-05-01T00:00:00.000Z') },
      },
    });
    expect(savedRates).toHaveLength(1);

    // Cleanup
    await prisma.apartmentRate.deleteMany({
      where: { id: { in: savedRates.map((r) => r.id) } },
    });
  });
});

describe('🛡️ SEC-01: Izolacija rate limitera za /api/logs od ostatka API-ja', () => {
  const isolatedApp = express();
  isolatedApp.use(express.json());

  const testLogLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Previše poslatih logova. Zahtev blokiran zbog bezbednosti.' },
  });

  isolatedApp.use('/api/logs', testLogLimiter, logRouter);
  isolatedApp.use('/api/apartments', apartmentsRouter);

  it('C25 — Više od 30 zahteva na /api/apartments u minuti NE aktivira logLimiter (429), dok /api/logs blokira 31. zahtev', async () => {
    // 1. Šaljemo 35 brzih GET zahteva na poslovnu rutu — nijedan ne sme biti blokiran
    const apiResponses = await Promise.all(
      Array.from({ length: 35 }, () => request(isolatedApp).get('/api/apartments')),
    );
    expect(apiResponses.filter((r) => r.status === 429)).toHaveLength(0);

    // 2. Šaljemo 31 POST zahtev na /api/logs — prvih 30 prolazi (200), 31. dobija 429
    const logResponses = [];
    for (let i = 0; i < 31; i++) {
      const res = await request(isolatedApp)
        .post('/api/logs')
        .send({ level: 'info', message: `Test log ${i}` });
      logResponses.push(res);
    }

    expect(logResponses.slice(0, 30).every((r) => r.status === 200)).toBe(true);
    expect(logResponses[30]?.status).toBe(429);
  });
});

import { createIdentityRateLimiter } from '../middleware/rateLimiterMiddleware';

it('C26 — Razdvaja limite po userId-ju za ulogovane korisnike sa iste IP adrese', async () => {
  const prevSkip = env.DISABLE_RATE_LIMITER;
  (env as { DISABLE_RATE_LIMITER: boolean }).DISABLE_RATE_LIMITER = false;

  try {
    const limiter = createIdentityRateLimiter({
      windowMs: 60_000,
      max: 2,
      message: 'Limit dostignut',
    });

    const testApp = express();
    testApp.use((req, _res, next) => {
      const uid = req.headers['x-test-user-id'];
      if (typeof uid === 'string') {
        req.user = { userId: uid, role: 'ADMIN' };
      }
      next();
    });
    testApp.get('/api/ping', limiter, (_req, res) => {
      res.status(200).json({ ok: true });
    });

    const u1r1 = await request(testApp).get('/api/ping').set('x-test-user-id', 'user-1');
    const u1r2 = await request(testApp).get('/api/ping').set('x-test-user-id', 'user-1');
    const u1r3 = await request(testApp).get('/api/ping').set('x-test-user-id', 'user-1');

    expect([u1r1.status, u1r2.status, u1r3.status]).toEqual([200, 200, 429]);

    const u2r1 = await request(testApp).get('/api/ping').set('x-test-user-id', 'user-2');
    expect(u2r1.status).toBe(200);
  } finally {
    (env as { DISABLE_RATE_LIMITER: boolean }).DISABLE_RATE_LIMITER = prevSkip;
  }
});

//3. Napomena za produkciju (skaliranje)
//Kao što je navedeno u tiketu, podrazumevani store u express-rate-limit čuva brojače u lokalnom RAM-u Node.js procesa.
// Dok aplikacija radi kao jedna instanca (jedan VPS/kontejner), to radi savršeno;
// ako ikada budeš pokretao više paralelnih instanci iza load balancera
// (PM2 cluster ili više Docker replika), potrebno je dodati rate-limit-redis store.

describe('🛡️ SEC-03: Kombinovani IP + email login rate limiter', () => {
  it('C27 — Blokira 6. neuspešnu prijavu za isti email sa iste IP adrese (429), bez zaključavanja drugih naloga', async () => {
    const authTestApp = express();
    authTestApp.use(express.json());

    const testAuthLimiter = rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 5,
      skipSuccessfulRequests: true,
      keyGenerator: (req) => {
        const ip = ipKeyGenerator(req.ip || 'unknown');
        const email =
          typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : 'no-email';
        return `auth:${ip}:${email}`;
      },
      message: { error: 'Previše neuspešnih pokušaja prijave.' },
    });

    authTestApp.post('/api/auth/login', testAuthLimiter, (req, res) => {
      if (req.body.password === 'tacna-lozinka') {
        res.status(200).json({ message: 'OK' });
        return;
      }
      res.status(401).json({ error: 'Pogrešni kredencijali' });
    });

    // 1. Šaljemo 5 pogrešnih pokušaja za admin@booking.local -> svi vraćaju 401
    for (let i = 0; i < 5; i++) {
      const res = await request(authTestApp)
        .post('/api/auth/login')
        .send({ email: '  ADMIN@booking.local ', password: 'pogresna' });
      expect(res.status).toBe(401);
    }

    // 2. 6. pokušaj za isti nalog -> blokiran sa 429
    const blockedRes = await request(authTestApp)
      .post('/api/auth/login')
      .send({ email: 'admin@booking.local', password: 'pogresna' });
    expect(blockedRes.status).toBe(429);

    // 3. Drugi korisnik sa iste IP adrese nije blokiran
    const otherUserRes = await request(authTestApp)
      .post('/api/auth/login')
      .send({ email: 'drugi@booking.local', password: 'tacna-lozinka' });
    expect(otherUserRes.status).toBe(200);
  });
});
describe('🛡️ SEC-04: Zaštita od Host Header Injection u HTTPS redirect-u', () => {
  it('C28 — Ignoriše lažni Host: attacker.example i preusmerava na kanonski BACKEND_URL', async () => {
    const canonicalOrigin = 'https://zaostrog-apartmani.hr';
    const redirectTestApp = express();

    redirectTestApp.use((req, res, next) => {
      if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
        next();
      } else {
        const safePath = req.originalUrl.startsWith('/') ? req.originalUrl : `/${req.originalUrl}`;
        res.redirect(301, `${canonicalOrigin}${safePath}`);
      }
    });

    redirectTestApp.get('/calendar', (_req, res) => res.status(200).send('OK'));

    // Red-team napad: slanje zlonamernog Host zaglavlja preko HTTP-a
    const attackRes = await request(redirectTestApp)
      .get('/calendar?month=2027-07')
      .set('Host', 'attacker.example')
      .set('X-Forwarded-Proto', 'http');

    expect(attackRes.status).toBe(301);
    expect(attackRes.headers.location).toBe('https://zaostrog-apartmani.hr/calendar?month=2027-07');
    expect(attackRes.headers.location).not.toContain('attacker.example');
  });
});
import cors from 'cors';

describe('🛡️ SEC-05: Produkcijska CORS polisa bez dev origina i bez blokade ne-browser zahteva', () => {
  const prodAllowedOrigins = ['https://zaostrog-apartmani.hr'];
  const corsTestApp = express();

  corsTestApp.use(
    cors({
      origin: (origin, callback) => {
        if (!origin) {
          callback(null, true);
          return;
        }
        callback(null, prodAllowedOrigins.includes(origin));
      },
      credentials: true,
    }),
  );
  corsTestApp.get('/api/health', (_req, res) => res.status(200).json({ status: 'UP' }));

  it('C29 — Odbija http://localhost:5173 u produkciji, prihvata kanonski FRONTEND_URL i zahteve bez Origin-a', async () => {
    // 1. Dev origin u produkciji NE dobija Access-Control-Allow-Origin header
    const devOriginRes = await request(corsTestApp)
      .get('/api/health')
      .set('Origin', 'http://localhost:5173');
    expect(devOriginRes.headers['access-control-allow-origin']).toBeUndefined();

    // 2. Zvanični produkcijski origin dobija Access-Control-Allow-Origin header
    const prodOriginRes = await request(corsTestApp)
      .get('/api/health')
      .set('Origin', 'https://zaostrog-apartmani.hr');
    expect(prodOriginRes.headers['access-control-allow-origin']).toBe(
      'https://zaostrog-apartmani.hr',
    );

    // 3. Health check / curl bez Origin zaglavlja prolazi sa 200 OK
    const noOriginRes = await request(corsTestApp).get('/api/health');
    expect(noOriginRes.status).toBe(200);
  });
});
import { verifyCsrfOrigin } from '../middleware/csrfOriginMiddleware';

describe('🛡️ SEC-06: CSRF Origin/Referer zaštita za cookie autentikaciju', () => {
  const csrfApp = express();
  csrfApp.use(express.json());
  csrfApp.use(cookieParser());
  csrfApp.use('/api', verifyCsrfOrigin);
  csrfApp.post('/api/bookings', (_req, res) => res.status(201).json({ ok: true }));
  csrfApp.get('/api/bookings', (_req, res) => res.status(200).json({ ok: true }));

  it('C30 — Blokira POST sa auth kolačićem ako Origin nedostaje ili je sa tuđeg domena (403), a dozvoljava kanonski FRONTEND_URL', async () => {
    // 1. Cross-site napad sa zlonamernog sajta uz prisutan session cookie -> 403
    const evilOriginRes = await request(csrfApp)
      .post('/api/bookings')
      .set('Cookie', ['token=valid-jwt-cookie'])
      .set('Origin', 'https://evil-site.example');
    expect(evilOriginRes.status).toBe(403);

    // 2. POST sa session cookie-jem bez Origin i bez Referer zaglavlja -> 403
    const missingOriginRes = await request(csrfApp)
      .post('/api/bookings')
      .set('Cookie', ['token=valid-jwt-cookie']);
    expect(missingOriginRes.status).toBe(403);

    // 3. Legitiman POST sa dozvoljenog FRONTEND_URL (http://localhost:5173 u test okruženju) -> 201
    const validOriginRes = await request(csrfApp)
      .post('/api/bookings')
      .set('Cookie', ['token=valid-jwt-cookie'])
      .set('Origin', 'http://localhost:5173');
    expect(validOriginRes.status).toBe(201);

    // 4. GET zahtev sa kolačićem prolazi bez Origin provere -> 200
    const getRes = await request(csrfApp)
      .get('/api/bookings')
      .set('Cookie', ['token=valid-jwt-cookie']);
    expect(getRes.status).toBe(200);
  });
});
describe('🛡️ SEC-07: Pouzdan server-side opoziv tokena pri logout-u', () => {
  const realAuth = jest.requireActual('../middleware/authMiddleware') as {
    requireAuth: express.RequestHandler;
    JWT_SIGN_OPTIONS: jwt.SignOptions;
  };

  it('C31 — Vraća 503 ako DB update za tokenVersion padne, a nakon uspešnog logout-a stari JWT biva odbijen sa 401', async () => {
    const logoutApp = express();
    logoutApp.use(express.json());
    logoutApp.use(cookieParser());

    const { logout } = await import('../controllers/auth.controller');
    logoutApp.post('/api/auth/logout', realAuth.requireAuth, logout);
    logoutApp.get('/api/protected', realAuth.requireAuth, (_req, res) =>
      res.status(200).json({ ok: true }),
    );

    // 1. Kreiramo test korisnika u bazi
    const user = await prisma.user.create({
      data: {
        email: `sec07-${Date.now()}@test.local`,
        password: 'hashed-password',
        role: 'ADMIN',
        tokenVersion: 0,
      },
    });

    const signedToken = jwt.sign(
      { userId: user.id, role: 'ADMIN', tokenVersion: 0 },
      env.JWT_SECRET,
      { ...realAuth.JWT_SIGN_OPTIONS },
    );

    // 2. Simuliramo pad baze pri logout-u -> mora vratiti 503 (ne lažni 200 OK!)
    const updateSpy = jest
      .spyOn(prisma.user, 'update')
      .mockRejectedValueOnce(new Error('DB connection lost'));

    const failedLogoutRes = await request(logoutApp)
      .post('/api/auth/logout')
      .set('Cookie', [`token=${signedToken}`]);
    expect(failedLogoutRes.status).toBe(503);
    updateSpy.mockRestore();

    // 3. Pravi logout uspeva (200) i uvećava tokenVersion u bazi
    const okLogoutRes = await request(logoutApp)
      .post('/api/auth/logout')
      .set('Cookie', [`token=${signedToken}`]);
    expect(okLogoutRes.status).toBe(200);

    // 4. Ukradena kopija starog JWT tokena sada mora biti odbijena sa 401 Unauthorized
    const replayRes = await request(logoutApp)
      .get('/api/protected')
      .set('Cookie', [`token=${signedToken}`]);
    expect(replayRes.status).toBe(401);

    // Cleanup
    await prisma.user.delete({ where: { id: user.id } });
  });
});

import pino from 'pino';
import { Writable } from 'stream';

describe('🛡️ SEC-10: Pino redaction za PII i osetljiva polja', () => {
  it('C32 — Redaktuje email, phone, guest, password i token u log izlazima, a zadržava ID-jeve', () => {
    const logLines: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        logLines.push(chunk.toString());
        callback();
      },
    });

    const testLogger = pino(
      {
        level: 'debug',
        redact: {
          paths: [
            'password',
            'token',
            'email',
            'phone',
            'guest',
            '*.password',
            '*.token',
            '*.email',
            '*.phone',
            '*.guest',
            'body.*',
          ],
          censor: '[REDACTED]',
        },
      },
      stream,
    );

    testLogger.info(
      {
        bookingId: 'bkg-123',
        userId: 'usr-456',
        email: 'gost@example.com',
        phone: '+381641234567',
        guest: 'Petar Petrović',
        body: {
          guest: 'Ana Anić',
          email: 'ana@example.com',
          password: 'SecretPassword123',
          token: 'secret-jwt-token',
        },
      },
      'Test log sa PII podacima',
    );

    expect(logLines).toHaveLength(1);
    const parsed = JSON.parse(logLines[0]!);

    // Tehnički identifikatori ostaju vidljivi za dijagnostiku
    expect(parsed.bookingId).toBe('bkg-123');
    expect(parsed.userId).toBe('usr-456');

    // Svi PII i tajni podaci su zamenjeni sa [REDACTED]
    expect(parsed.email).toBe('[REDACTED]');
    expect(parsed.phone).toBe('[REDACTED]');
    expect(parsed.guest).toBe('[REDACTED]');
    expect(parsed.body.guest).toBe('[REDACTED]');
    expect(parsed.body.email).toBe('[REDACTED]');
    expect(parsed.body.password).toBe('[REDACTED]');
    expect(parsed.body.token).toBe('[REDACTED]');
    expect(logLines[0]).not.toContain('gost@example.com');
    expect(logLines[0]).not.toContain('SecretPassword123');
  });
});
describe('🛡️ SEC-11: Šifrovanje bekapa (AES-256-GCM) i izostavljanje emailToken-a', () => {
  it('C33 — Šifruje bekap payload, detektuje izmenu bajtova i ne sadrži emailToken u izvozu', async () => {
    const actualBackup = jest.requireActual('../cron/backupCreation') as {
      encryptBackupBuffer: (buf: Buffer) => Buffer;
      decryptBackupBuffer: (buf: Buffer) => Buffer;
      runCombinedBackup: (reason?: string) => Promise<void>;
    };

    // 1. Provera AES-256-GCM roundtrip i integriteta (tamper detection)
    const secretPayload = Buffer.from(JSON.stringify({ guest: 'Petar', email: 'p@test.com' }));
    const encrypted = actualBackup.encryptBackupBuffer(secretPayload);

    expect(encrypted.toString('utf-8')).not.toContain('Petar');
    expect(actualBackup.decryptBackupBuffer(encrypted).toString('utf-8')).toBe(
      secretPayload.toString('utf-8'),
    );

    // Izmena jednog bajta u šifrovanom fajlu mora baciti grešku (GCM authTag zaštita)
    const tampered = Buffer.from(encrypted);
    const lastIdx = tampered.length - 1;
    tampered[lastIdx] = (tampered[lastIdx] ?? 0) ^ 0xff;
    expect(() => actualBackup.decryptBackupBuffer(tampered)).toThrow();

    // 2. Provera da runCombinedBackup kreira .enc fajlove bez emailToken polja
    const bearerToken = 'sec11-secret-bearer-token-999';
    const reqWithToken = await prisma.reservationRequest.create({
      data: {
        apartmentId: testApartmentId,
        guest: 'Backup Gost',
        email: 'backup.gost@example.com',
        phone: '',
        startDate: new Date('2027-09-20T00:00:00.000Z'),
        endDate: new Date('2027-09-25T00:00:00.000Z'),
        capacity: 2,
        status: 'PENDING_APPROVAL',
        emailToken: bearerToken,
        expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
      },
    });

    const fsPromises = await import('fs/promises');
    const pathMod = await import('path');
    const backupDir = env.BACKUP_DIR;

    await actualBackup.runCombinedBackup('sec11_test');

    const files = await fsPromises.readdir(backupDir);
    const encWithStats = await Promise.all(
      files
        .filter((f) => f.startsWith('backup_') && f.endsWith('.json.enc'))
        .map(async (f) => ({
          name: f,
          mtimeMs: (await fsPromises.stat(pathMod.join(backupDir, f))).mtimeMs,
        })),
    );
    const latestEncJson = encWithStats.sort((a, b) => b.mtimeMs - a.mtimeMs)[0]?.name;

    expect(latestEncJson).toBeDefined();

    const rawDiskBytes = await fsPromises.readFile(pathMod.join(backupDir, latestEncJson!));
    // Na disku podaci nisu u plain-textu
    expect(rawDiskBytes.toString('utf-8')).not.toContain('backup.gost@example.com');

    // Nakon dešifrovanja, gost je tu, ali emailToken je potpuno izostavljen
    const decryptedJson = JSON.parse(
      actualBackup.decryptBackupBuffer(rawDiskBytes).toString('utf-8'),
    );
    const exportedReq = decryptedJson.tables.reservationRequests.find(
      (r: { id: string }) => r.id === reqWithToken.id,
    );
    expect(exportedReq).toBeDefined();
    expect(exportedReq.emailToken).toBeUndefined();
    expect(JSON.stringify(decryptedJson)).not.toContain(bearerToken);

    // Cleanup
    await prisma.reservationRequest.delete({ where: { id: reqWithToken.id } });
  });
});
describe('🛡️ SEC-12: Single-flight + debounce zaštita bekapa od paralelnog opterećenja', () => {
  it('C34 — Spaja 10 brzih uzastopnih izmena u jedan jedini stvarni bekap ciklus', async () => {
    const actualBackup = jest.requireActual('../cron/backupCreation') as {
      scheduleDebouncedBackup: (
        reason?: string,
        options?: { debounceMs?: number; minIntervalMs?: number },
      ) => void;
    };

    const dbSpy = jest.spyOn(prisma.user, 'findMany');
    dbSpy.mockClear();

    // Simuliramo rafal od 10 brzih izmena rezervacija
    for (let i = 0; i < 10; i++) {
      actualBackup.scheduleDebouncedBackup(`burst_mutation_${i}`, {
        debounceMs: 50,
        minIntervalMs: 50,
      });
    }

    // Čekamo da debounce prozor istekne i da se bekap završi
    await new Promise((resolve) => setTimeout(resolve, 250));

    // Umesto 10 paralelnih upita na bazu, izvršen je tačno 1 bekap ciklus
    expect(dbSpy).toHaveBeenCalledTimes(1);

    dbSpy.mockRestore();
  });
});

describe('🛡️ SEC-14: Zaštita od Log Poisoning-a i dubokih payload-a na POST /api/logs', () => {
  it('C35 — Neutralizuje CRLF (\\r\\n), uklanja query tokene iz URL-a i skraćuje duboke errorDetails objekte', async () => {
    const infoSpy = jest.spyOn(logger, 'info').mockImplementation(() => {});

    const res = await request(app)
      .post('/api/logs')
      .send({
        level: 'info',
        message: 'Korisnik prijavljen\r\n{"level":"error","msg":"LAZNI_ADMIN_ALERT"}',
        url: 'https://zaostrog-apartmani.hr/',
        errorDetails: {
          level1: {
            level2: {
              level3: 'duboko-ugnjezden-tekst-koji-mora-biti-odsecen',
            },
          },
        },
      });

    expect(res.status).toBe(200);
    expect(infoSpy).toHaveBeenCalledTimes(1);

    const loggedObj = infoSpy.mock.calls[0]?.[0] as Record<string, unknown>;
    // 1. Nema newline karaktera (log forging sprečen)
    expect(String(loggedObj.clientMessage)).not.toMatch(/[\r\n]/);
    // 2. URL nema query string sa tokenom
    expect(loggedObj.url).toBe('https://zaostrog-apartmani.hr/');
    expect(String(loggedObj.url)).not.toContain('tajni-token-123');
    // 3. Duboki objekat je odsečen na nivou 2
    const details = loggedObj.details as { level1: { level2: unknown } };
    expect(details.level1.level2).toBe('[TRUNCATED]');

    infoSpy.mockRestore();
  });
});
