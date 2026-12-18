// =============================================================================
// 🧪 backend/src/tests/full-booking-flow.test.ts
// =============================================================================

import { describe, it, expect, beforeAll, afterAll, jest } from '@jest/globals';
import request from 'supertest';
import express from 'express';
import { cleanAllTestTables } from './test-utils';
import { hashEmailToken } from '../utils/email/helpers';

jest.mock('../middleware/authMiddleware', () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.user = { userId: 'admin-test-id', role: 'ADMIN' };
    next();
  },
  requireAdmin: (_req: any, _res: any, next: any) => next(),
  optionalAuth: (req: any, _res: any, next: any) => {
    if (!req.headers['x-test-anon']) {
      req.user = { userId: 'admin-test-id', role: 'ADMIN' };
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
  runCombinedBackup: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
  scheduleDebouncedBackup: jest.fn<() => void>(),
}));

import bookingsRouter from '../routes/bookingsRoutes';
import apartmentsRouter from '../routes/apartmentsRoutes';
import { prisma } from '../config/prisma';
import {
  sendBookingConfirmation,
  sendBookingCancellation,
  sendNewRequestToAdmin,
  sendRequestReceivedToGuest,
  sendRequestRejectedToGuest,
} from '../utils/emailService';

const app = express();
app.use(express.json());
app.use('/api/bookings', bookingsRouter);
app.use('/api/apartments', apartmentsRouter);

let testApartmentId: string;

const FUTURE_START = '2027-08-10';
const FUTURE_END = '2027-08-15';
const FUTURE_START_2 = '2027-09-01';
const FUTURE_END_2 = '2027-09-07';

beforeAll(async () => {
  await cleanAllTestTables();

  const apt = await prisma.apartment.create({
    data: { name: 'TEST-Apartman-A', description: 'Test apartman' },
  });
  testApartmentId = apt.id;

  await prisma.apartmentRate.create({
    data: {
      apartmentId: testApartmentId,
      startDate: new Date('2027-01-01T00:00:00.000Z'),
      endDate: new Date('2027-12-31T23:59:59.999Z'),
      price: 100.0,
      capacity: 2,
    },
  });
});

afterAll(async () => {
  await cleanAllTestTables();
  await prisma.$disconnect();
});

let rawToken: string | null;

// =============================================================================
// BLOK 1: FAZA 1 — Gost šalje zahtev (PENDING_EMAIL)
// =============================================================================

describe('📬 Faza 1 — Kreiranje zahteva gosta', () => {
  it('T01 — Prihvata validan zahtev i vraća requestId', async () => {
    const guestSpy = (sendRequestReceivedToGuest as jest.Mock).mockImplementation(async () => {});
    guestSpy.mockClear();

    const res = await request(app).post('/api/bookings/requests').send({
      apartmentId: testApartmentId,
      guest: 'Milica Petrović',
      email: 'milica@example.com',
      phone: '+381641234567',
      startDate: FUTURE_START,
      endDate: FUTURE_END,
      capacity: 2,
    });

    const sentMailData = guestSpy.mock.calls[0]?.[0] as { verificationLink?: string };
    rawToken = new URL(sentMailData.verificationLink!).searchParams.get('token');
    if (!rawToken) {
      throw new Error('Verifikacioni token nedostaje u linku poslatom gostu.');
    }

    expect(res.status).toBe(201);
    expect(res.body.requestId).toBeDefined();
    expect(res.body.message).toMatch(/potvrdite/i);

    const dbReq = await prisma.reservationRequest.findUnique({
      where: { id: res.body.requestId },
    });
    expect(dbReq).not.toBeNull();
    expect(dbReq!.status).toBe('PENDING_EMAIL');
    expect(dbReq!.emailToken).toBe(hashEmailToken(rawToken!));
    expect(guestSpy).toHaveBeenCalledTimes(1);
  });

  it('T02 — Odbija zahtev sa nevalidnim emailom', async () => {
    const res = await request(app).post('/api/bookings/requests').send({
      apartmentId: testApartmentId,
      guest: 'Laza Lazić',
      email: 'nije-validan-email',
      startDate: FUTURE_START_2,
      endDate: FUTURE_END_2,
      capacity: 2,
    });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/email/i);
  });

  it('T03 — Odbija zahtev sa datumom u prošlosti', async () => {
    const res = await request(app).post('/api/bookings/requests').send({
      apartmentId: testApartmentId,
      guest: 'Petar Petrović',
      email: 'petar@example.com',
      startDate: '2020-01-01',
      endDate: '2020-01-07',
      capacity: 2,
    });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/prošlosti|past/i);
  });

  it('T04 — Odbija zahtev duži od MAX_BOOKING_DAYS', async () => {
    const res = await request(app).post('/api/bookings/requests').send({
      apartmentId: testApartmentId,
      guest: 'Dugi Boravak',
      email: 'dugi@example.com',
      startDate: '2027-08-01',
      endDate: '2027-11-30',
      capacity: 2,
    });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/90 dana|MAX_BOOKING/i);
  });
});

// =============================================================================
// BLOK 2: FAZA 2 — Verifikacija emaila (GET preview + POST atomska potvrda)
// =============================================================================

describe('✅ Faza 2 — Email verifikacija (API-16)', () => {
  let emailToken: string;
  let requestId: string;
  const rawToken = 'test-token-verify-123';

  beforeAll(async () => {
    const newReq = await prisma.reservationRequest.create({
      data: {
        apartmentId: testApartmentId,
        guest: 'Ana Anić',
        email: 'ana@example.com',
        phone: '',
        startDate: new Date('2027-08-10T00:00:00.000Z'),
        endDate: new Date('2027-08-15T00:00:00.000Z'),
        capacity: 2,
        status: 'PENDING_EMAIL',
        emailToken: hashEmailToken(rawToken),
        expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
      },
    });
    emailToken = rawToken;
    requestId = newReq.id;
  });

  it('T05 — GET /verify vraća preview bez promene stanja, a POST /verify prebacuje zahtev u PENDING_APPROVAL', async () => {
    const adminSpy = (sendNewRequestToAdmin as jest.Mock).mockImplementation(async () => {});
    adminSpy.mockClear();

    // 1. Read-only GET preview ne menja status
    const previewRes = await request(app).get(`/api/bookings/verify?token=${emailToken}`);
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.guest).toBe('Ana Anić');

    const beforePost = await prisma.reservationRequest.findUnique({ where: { id: requestId } });
    expect(beforePost!.status).toBe('PENDING_EMAIL');

    // 2. Atomski POST potvrđuje zahtev i šalje email adminu
    const confirmRes = await request(app).post('/api/bookings/verify').send({ token: emailToken });
    expect(confirmRes.status).toBe(200);
    expect(confirmRes.body.message).toMatch(/potvrđena|prosleđen/i);

    const dbReq = await prisma.reservationRequest.findUnique({ where: { id: requestId } });
    expect(dbReq!.status).toBe('PENDING_APPROVAL');
    expect(dbReq!.emailToken).toBeNull();
    expect(adminSpy).toHaveBeenCalledTimes(1);
  });

  it('T06 — Iskorišćeni token vraća 404 grešku', async () => {
    const res = await request(app).post('/api/bookings/verify').send({ token: emailToken });
    expect(res.status).toBe(404);
  });

  it('T07 — Istekli token vraća 410 grešku', async () => {
    const expiredReq = await prisma.reservationRequest.create({
      data: {
        apartmentId: testApartmentId,
        guest: 'Expired User',
        email: 'expired@example.com',
        phone: '',
        startDate: new Date('2027-09-01T00:00:00.000Z'),
        endDate: new Date('2027-09-07T00:00:00.000Z'),
        capacity: 2,
        status: 'PENDING_EMAIL',
        emailToken: hashEmailToken('expired-token-xyz'),
        expiresAt: new Date(Date.now() - 1000),
      },
    });

    const res = await request(app)
      .post('/api/bookings/verify')
      .send({ token: 'expired-token-xyz' });
    expect(res.status).toBe(410);

    await prisma.reservationRequest.delete({ where: { id: expiredReq.id } });
  });

  it('T08 — Nedostajući token vraća 400', async () => {
    const getRes = await request(app).get('/api/bookings/verify');
    expect(getRes.status).toBe(400);

    const postRes = await request(app).post('/api/bookings/verify').send({});
    expect(postRes.status).toBe(400);
  });
});

// =============================================================================
// BLOK 3: FAZA 3 — Admin odobrava zahtev
// =============================================================================

describe('✅ Faza 3 — Admin odobrava zahtev', () => {
  let pendingRequestId: string;

  beforeAll(async () => {
    const req = await prisma.reservationRequest.create({
      data: {
        apartmentId: testApartmentId,
        guest: 'Bojan Bojić',
        email: 'bojan@example.com',
        phone: '+381601234567',
        startDate: new Date('2027-08-10T00:00:00.000Z'),
        endDate: new Date('2027-08-15T00:00:00.000Z'),
        capacity: 2,
        status: 'PENDING_APPROVAL',
        emailToken: null,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      },
    });
    pendingRequestId = req.id;
  });

  it('T09 — Admin odobrava i kreira rezervaciju', async () => {
    const confirmSpy = (sendBookingConfirmation as jest.Mock).mockImplementation(async () => {});
    confirmSpy.mockClear();

    const res = await request(app)
      .post('/api/bookings/requests/approve')
      .send({ requestId: pendingRequestId });

    expect(res.status).toBe(201);
    expect(res.body.booking).toBeDefined();
    expect(res.body.booking.status).toBe('CONFIRMED');

    const dbReq = await prisma.reservationRequest.findUnique({
      where: { id: pendingRequestId },
    });
    expect(dbReq!.status).toBe('APPROVED');
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(Number(res.body.booking.totalPrice)).toBe(500);
  });

  it('T10 — Dvostruko odobravanje istog zahteva vraća 404', async () => {
    const res = await request(app)
      .post('/api/bookings/requests/approve')
      .send({ requestId: pendingRequestId });

    expect(res.status).toBe(404);
  });
});

// =============================================================================
// BLOK 4: FAZA 4 — Admin odbija zahtev
// =============================================================================

describe('❌ Faza 4 — Admin odbija zahtev', () => {
  let rejectableRequestId: string;

  beforeAll(async () => {
    const req = await prisma.reservationRequest.create({
      data: {
        apartmentId: testApartmentId,
        guest: 'Tanja Tanić',
        email: 'tanja@example.com',
        phone: '',
        startDate: new Date('2027-09-01T00:00:00.000Z'),
        endDate: new Date('2027-09-07T00:00:00.000Z'),
        capacity: 2,
        status: 'PENDING_APPROVAL',
        emailToken: null,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      },
    });
    rejectableRequestId = req.id;
  });

  it('T11 — Admin odbija zahtev, gost dobija email', async () => {
    const rejectSpy = (sendRequestRejectedToGuest as jest.Mock).mockImplementation(async () => {});
    rejectSpy.mockClear();

    const res = await request(app).patch(`/api/bookings/requests/${rejectableRequestId}/reject`);

    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/odbijen/i);

    const dbReq = await prisma.reservationRequest.findUnique({
      where: { id: rejectableRequestId },
    });
    expect(dbReq!.status).toBe('REJECTED');
    expect(rejectSpy).toHaveBeenCalledTimes(1);
  });

  it('T12 — Odbijanje već odbijenog zahteva vraća 404', async () => {
    const res = await request(app).patch(`/api/bookings/requests/${rejectableRequestId}/reject`);
    expect(res.status).toBe(404);
  });
});

// =============================================================================
// BLOK 5: Direktna admin rezervacija
// =============================================================================

describe('📅 Direktna admin rezervacija', () => {
  it('T13 — Admin kreira direktnu rezervaciju', async () => {
    const res = await request(app).post('/api/bookings').send({
      apartmentId: testApartmentId,
      guest: 'Direktni Gost',
      email: 'direktni@example.com',
      phone: null,
      startDate: FUTURE_START_2,
      endDate: FUTURE_END_2,
      capacity: 2,
    });

    expect(res.status).toBe(201);
    expect(res.body.booking.guest).toBe('Direktni Gost');
    expect(Number(res.body.booking.totalPrice)).toBe(600);
  });

  it('T14 — Konflikt termina vraća 409', async () => {
    const res = await request(app).post('/api/bookings').send({
      apartmentId: testApartmentId,
      guest: 'Konfliktni Gost',
      email: 'konflikt@example.com',
      startDate: FUTURE_START_2,
      endDate: FUTURE_END_2,
      capacity: 2,
    });

    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/slobodan|zauzet|rezervacija/i);
  });

  it('T15 — Soft delete menja status u CANCELLED', async () => {
    const cancelSpy = (sendBookingCancellation as jest.Mock).mockImplementation(async () => {});
    cancelSpy.mockClear();

    const createRes = await request(app).post('/api/bookings').send({
      apartmentId: testApartmentId,
      guest: 'Za Brisanje',
      email: 'brisanje@example.com',
      startDate: '2027-10-01',
      endDate: '2027-10-05',
      capacity: 2,
    });
    expect(createRes.status).toBe(201);

    const bookingId = createRes.body.booking.id;
    const deleteRes = await request(app).delete(`/api/bookings/${bookingId}`);
    expect(deleteRes.status).toBe(200);

    const dbBooking = await prisma.booking.findUnique({ where: { id: bookingId } });
    expect(dbBooking!.status).toBe('CANCELLED');
    expect(cancelSpy).toHaveBeenCalledTimes(1);
  });
});

// =============================================================================
// BLOK 6: Pristup bez autentikacije (GDPR filter)
// =============================================================================

describe('🔒 GDPR — Javni pristup bez auth', () => {
  it('T16 — GET /api/bookings bez auth sakrije PII podatke gosta', async () => {
    const res = await request(app)
      .get('/api/bookings?from=2027-08-01&to=2027-10-01')
      .set('x-test-anon', 'true');

    expect(res.status).toBe(200);
    expect(res.body.bookings.length).toBeGreaterThan(0);
    const booking = res.body.bookings[0];
    expect(booking.guest).toBe('Zauzeto');
    expect(booking.email).toBe('');
    expect(booking.phone).toBeNull();
  });
});

// =============================================================================
// BLOK 7: Datum validacija
// =============================================================================

describe('📅 Datum validacija', () => {
  it('T17 — Odbija rezervaciju sa end <= start', async () => {
    const res = await request(app).post('/api/bookings').send({
      apartmentId: testApartmentId,
      guest: 'Ludi Datum',
      email: 'ludi@example.com',
      startDate: '2027-09-10',
      endDate: '2027-09-10',
      capacity: 2,
    });
    expect(res.status).toBe(400);
  });

  it('T18 — Odbija rezervaciju sa nevalidnim YYYY-MM-DD formatom', async () => {
    const res = await request(app).post('/api/bookings').send({
      apartmentId: testApartmentId,
      guest: 'Format Greška',
      email: 'format@example.com',
      startDate: '15.07.2027',
      endDate: '20.07.2027',
      capacity: 2,
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/YYYY-MM-DD/i);
  });
});
