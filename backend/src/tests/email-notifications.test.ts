// =============================================================================
// 🧪 backend/src/tests/email-notifications.test.ts
// =============================================================================

import { describe, it, expect, beforeAll, afterAll, jest } from '@jest/globals';
import request from 'supertest';
import express from 'express';
import { hashEmailToken } from '../utils/email/helpers';

jest.mock('../middleware/authMiddleware', () => ({
  requireAuth: (req: any, _r: any, next: any) => {
    req.user = { userId: 'a', role: 'ADMIN' };
    next();
  },
  requireAdmin: (_r: any, _s: any, next: any) => next(),
  optionalAuth: (req: any, _r: any, next: any) => {
    req.user = { userId: 'a', role: 'ADMIN' };
    next();
  },
}));

jest.mock('../cron/backupCreation', () => ({
  runCombinedBackup: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
  scheduleDebouncedBackup: jest.fn<() => void>(),
}));

jest.mock('../utils/emailService', () => ({
  sendBookingConfirmation: jest.fn(async () => {}),
  sendBookingCancellation: jest.fn(async () => {}),
  sendBookingModification: jest.fn(async () => {}),
  sendNewRequestToAdmin: jest.fn(async () => {}),
  sendRequestReceivedToGuest: jest.fn(async () => {}),
  sendRequestRejectedToGuest: jest.fn(async () => {}),
}));

import bookingsRouter from '../routes/bookingsRoutes';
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

let aptId: string;

beforeAll(async () => {
  await prisma.reservationRequest.deleteMany({});
  await prisma.booking.deleteMany({});
  await prisma.apartmentRate.deleteMany({});
  await prisma.apartment.deleteMany({ where: { name: { startsWith: 'EMAIL-TEST' } } });

  const apt = await prisma.apartment.create({ data: { name: 'EMAIL-TEST-Apt' } });
  aptId = apt.id;

  await prisma.apartmentRate.create({
    data: {
      apartmentId: aptId,
      startDate: new Date('2028-01-01T00:00:00.000Z'),
      endDate: new Date('2028-12-31T23:59:59.999Z'),
      price: 80,
      capacity: 2,
    },
  });
});

afterAll(async () => {
  await prisma.reservationRequest.deleteMany({});
  await prisma.booking.deleteMany({});
  await prisma.apartmentRate.deleteMany({});
  await prisma.apartment.deleteMany({ where: { name: { startsWith: 'EMAIL-TEST' } } });
  await prisma.$disconnect();
});

describe('📧 Email notifikacije', () => {
  it('E01 — sendRequestReceivedToGuest pozvan pri kreiranju zahteva sa linkom ka /verify', async () => {
    const spy = (sendRequestReceivedToGuest as jest.Mock).mockImplementation(async () => {});
    spy.mockClear();

    const res = await request(app).post('/api/bookings/requests').send({
      apartmentId: aptId,
      guest: 'Email Tester',
      email: 'emailtest@example.com',
      startDate: '2028-06-01',
      endDate: '2028-06-05',
      capacity: 2,
    });

    expect(res.status).toBe(201);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'emailtest@example.com',
        guest: 'Email Tester',
        verificationLink: expect.stringContaining('/verify?token='),
      }),
    );
  });

  it('E02 — sendNewRequestToAdmin pozvan pri POST email verifikaciji (API-16)', async () => {
    await prisma.reservationRequest.create({
      data: {
        apartmentId: aptId,
        guest: 'Admin Notif Test',
        email: 'admin-notif@example.com',
        phone: '',
        startDate: new Date('2028-07-01T00:00:00.000Z'),
        endDate: new Date('2028-07-05T00:00:00.000Z'),
        capacity: 2,
        status: 'PENDING_EMAIL',
        emailToken: hashEmailToken('email-notif-test-token'),
        expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
      },
    });

    const spy = (sendNewRequestToAdmin as jest.Mock).mockImplementation(async () => {});
    spy.mockClear();

    const verifyRes = await request(app)
      .post('/api/bookings/verify')
      .send({ token: 'email-notif-test-token' });

    expect(verifyRes.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('E03 — sendBookingConfirmation pozvan pri odobravanju zahteva', async () => {
    const pendingReq = await prisma.reservationRequest.create({
      data: {
        apartmentId: aptId,
        guest: 'Odobren Gost',
        email: 'approved@example.com',
        phone: '',
        startDate: new Date('2028-08-01T00:00:00.000Z'),
        endDate: new Date('2028-08-05T00:00:00.000Z'),
        capacity: 2,
        status: 'PENDING_APPROVAL',
        emailToken: null,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      },
    });

    const spy = (sendBookingConfirmation as jest.Mock).mockImplementation(async () => {});
    spy.mockClear();

    const approveRes = await request(app)
      .post('/api/bookings/requests/approve')
      .send({ requestId: pendingReq.id });

    expect(approveRes.status).toBe(201);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'CONFIRMED', email: 'approved@example.com' }),
    );
  });

  it('E04 — sendBookingCancellation pozvan pri soft-delete', async () => {
    const booking = await prisma.booking.create({
      data: {
        apartmentId: aptId,
        guest: 'Za Otkazivanje',
        email: 'cancel@example.com',
        phone: '',
        startDate: new Date('2028-09-01T00:00:00.000Z'),
        endDate: new Date('2028-09-05T00:00:00.000Z'),
        status: 'CONFIRMED',
        totalPrice: 320,
        capacity: 2,
      },
    });

    const spy = (sendBookingCancellation as jest.Mock).mockImplementation(async () => {});
    spy.mockClear();

    const deleteRes = await request(app).delete(`/api/bookings/${booking.id}`);
    expect(deleteRes.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('E05 — sendRequestRejectedToGuest pozvan pri odbijanju zahteva', async () => {
    const req = await prisma.reservationRequest.create({
      data: {
        apartmentId: aptId,
        guest: 'Odbijen Gost',
        email: 'rejected@example.com',
        phone: '',
        startDate: new Date('2028-10-01T00:00:00.000Z'),
        endDate: new Date('2028-10-05T00:00:00.000Z'),
        capacity: 2,
        status: 'PENDING_APPROVAL',
        emailToken: null,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      },
    });

    const spy = (sendRequestRejectedToGuest as jest.Mock).mockImplementation(async () => {});
    spy.mockClear();

    const rejectRes = await request(app).patch(`/api/bookings/requests/${req.id}/reject`);

    expect(rejectRes.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
