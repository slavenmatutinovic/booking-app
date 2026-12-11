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
  await prisma.reservationRequest.deleteMany({});
  await prisma.booking.deleteMany({});
  await prisma.apartmentRate.deleteMany({ where: { id: testRateId } });
  await prisma.apartment.deleteMany({ where: { name: { startsWith: 'CACHE-TEST-' } } });
  await prisma.$disconnect();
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
        emailToken: 'token-soft-deleted-apt-test',
        expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
      },
    });

    const verifyRes = await request(app).get(
      `/api/bookings/verify?token=${pendingEmailReq.emailToken}`,
    );
    expect(verifyRes.status).toBe(404);
    expect(verifyRes.text).toContain('Apartman više nije dostupan');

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
      { expiresIn: '1h' },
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
    const emailService = await import('../utils/emailService');
    // [IZMENA] Postavljamo mockImplementation jer Jest resetMocks resetuje mockove pre svakog testa
    const modSpy = (sendBookingModification as jest.Mock).mockImplementation(async () => {});

    modSpy.mockClear();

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
