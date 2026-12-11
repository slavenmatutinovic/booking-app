import { Request, Response, NextFunction } from 'express';
import { prisma } from '../config/prisma';
import { fireAndForget, logger } from '../utils/logger';
import { randomUUID } from 'crypto';
import { appCache, CACHE_KEYS, invalidateBookingCache } from '../utils/cache';
import { sendNewRequestToAdmin, sendRequestReceivedToGuest } from '../utils/emailService';
import { env } from '../config/env';
import { findConflictingBooking } from '../utils/bookingConflict';
import {
  dateOnlyToPrismaDate,
  prismaDateToDateOnly,
} from '../../../backend/src/config/persistance/dateAdapter';
import { CreateGuestRequestInput } from '../../../shared/validators';

export const verifyReservationEmail = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const { token } = req.query;
  const MAX_PENDING_PER_SLOT = 5;
  if (!token) {
    res.status(400).send('<h1>Greška: Verifikacioni token nedostaje.</h1>');
    return;
  }
  try {
    const targetRequest = await prisma.reservationRequest.findUnique({
      where: { emailToken: String(token) },
      include: { apartment: { select: { id: true, name: true } } },
    });
    const nowUTC = new Date();
    if (
      !targetRequest ||
      targetRequest.status !== 'PENDING_EMAIL' ||
      targetRequest.expiresAt < nowUTC
    ) {
      res
        .status(404)
        .send('<h1>Verifikacija neuspešna: Link je nevažeći ili je istekao rok od 2 sata.</h1>');
      return;
    }

    const startYMD = prismaDateToDateOnly(targetRequest.startDate);
    const endYMD = prismaDateToDateOnly(targetRequest.endDate);

    const updatedRequest = await prisma.$transaction(
      async (tx) => {
        const lockedApartments = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM "Apartment" 
          WHERE id = ${targetRequest.apartmentId} AND "isDeleted" = false
          FOR UPDATE
        `;
        if (lockedApartments.length === 0) {
          throw new Error('APARTMENT_NOT_FOUND');
        }
        const isConflicting = await findConflictingBooking(
          tx,
          targetRequest.apartmentId,
          startYMD,
          endYMD,
        );
        if (isConflicting) {
          throw new Error('Izabrani termin je u međuvremenu zauzet potvrđenom rezervacijom.');
        }
        const currentPendingCount = await tx.reservationRequest.count({
          where: {
            apartmentId: targetRequest.apartmentId,
            status: 'PENDING_APPROVAL',
            startDate: { lt: targetRequest.endDate },
            endDate: { gt: targetRequest.startDate },
          },
        });
        if (currentPendingCount >= MAX_PENDING_PER_SLOT) {
          throw new Error(
            `Lista čekanja za ovaj termin je puna. Maksimalan broj zahteva na pregledu je ${MAX_PENDING_PER_SLOT}.`,
          );
        }
        const adminApprovalTimeout = new Date(Date.now() + 24 * 60 * 60 * 1000);
        return await tx.reservationRequest.update({
          where: { id: targetRequest.id },
          data: {
            status: 'PENDING_APPROVAL',
            emailToken: null,
            expiresAt: adminApprovalTimeout,
          },
        });
      },
      { timeout: 5000 },
    );
    appCache.del(CACHE_KEYS.PENDING_REQUESTS);
    invalidateBookingCache();
    logger.info(
      { requestId: updatedRequest.id },
      '🚀 Zahtev uspešno potvrđen i prebačen u PENDING_APPROVAL',
    );
    fireAndForget(
      sendNewRequestToAdmin({
        id: targetRequest.id,
        guest: targetRequest.guest,
        email: targetRequest.email,
        phone: targetRequest.phone || '',
        startDate: startYMD,
        endDate: endYMD,
        apartment: targetRequest.apartment,
      }),
      {
        action: 'SEND_ADMIN_NEW_REQUEST_EMAIL',
        requestId: targetRequest.id,
      },
    );
    res.status(200).send(`
      <div style="font-family: sans-serif; text-align: center; padding: 50px; background-color: #f9fafb; min-height: 100vh;">
        <div style="max-width: 500px; margin: 0 auto; background: white; padding: 40px; border-radius: 8px; box-shadow: 0 4px 6px rgba(0,0,0,0.05);">
          <h1 style="color: #10b981; margin-bottom: 10px;">Email uspešno verifikovan! 🎉</h1>
          <p style="color: #4b5563; font-size: 16px; line-height: 1.5;">Vaš zahtev je potvrđen i prosleđen administraciji na pregled.</p>
        </div>
      </div>
    `);
  } catch (error: unknown) {
    logger.error({ err: error }, '❌ verifyReservationEmail exception caught');
    if (error instanceof Error && error.message === 'APARTMENT_NOT_FOUND') {
      res.status(404).send(`
        <div style="font-family: sans-serif; text-align: center; margin-top: 50px;">
          <h1 style="color: #ef4444;">Apartman više nije dostupan</h1>
          <p style="color: #4b5563;">Traženi apartman je uklonjen iz ponude.</p>
          <a href="${env.FRONTEND_URL}" style="color: #2563eb; text-decoration: underline;">Nazad na kalendar</a>
        </div>
      `);
      return;
    }
    const isBookingConflict =
      error instanceof Error &&
      (error.message.includes('zauzet') ||
        error.message.includes('puna') ||
        error.message.includes('Overlap'));
    if (isBookingConflict) {
      res.status(409).send(`
        <div style="font-family: sans-serif; text-align: center; margin-top: 50px;">
          <h1 style="color: #ef4444;">Zahtev odbijen</h1>
          <p style="color: #4b5563;">Izabrani termin je u međuvremenu zauzet. Molimo Vas izaberite drugi datum.</p>
          <a href="${env.FRONTEND_URL}" style="color: #2563eb; text-decoration: underline;">Nazad na kalendar</a>
        </div>
      `);
      return;
    }
    next(error);
  }
};

export const createBookingRequest = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    // IZMENJENO (PL-06): Korišćenje postojećeg CreateGuestRequestInput tipa iz validators.ts
    const { apartmentId, guest, email, phone, startDate, endDate, capacity } =
      req.body as CreateGuestRequestInput;

    const prismaStartDate = dateOnlyToPrismaDate(startDate);
    const prismaEndDate = dateOnlyToPrismaDate(endDate);
    const emailTimeout = new Date(Date.now() + 2 * 60 * 60 * 1000);
    const token = randomUUID();

    const newRequest = await prisma.$transaction(async (tx) => {
      const lockedApartments = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "Apartment" WHERE id = ${apartmentId} AND "isDeleted" = false FOR UPDATE
      `;
      if (lockedApartments.length === 0) {
        throw new Error('APARTMENT_NOT_FOUND');
      }
      const isConflicting = await findConflictingBooking(tx, apartmentId, startDate, endDate);
      if (isConflicting) {
        throw new Error('BOOKING_ALREADY_TAKEN');
      }
      return await tx.reservationRequest.create({
        data: {
          apartmentId: String(apartmentId),
          guest: guest.trim(),
          email: email.trim().toLowerCase(),
          phone: phone?.trim() || '',
          startDate: prismaStartDate,
          endDate: prismaEndDate,
          // DODATO (PL-06): Upis broja osoba u bazu kako bi odobravanje zahteva imalo tačan kapacitet
          capacity: Number(capacity),
          status: 'PENDING_EMAIL',
          emailToken: token,
          expiresAt: emailTimeout,
        },
        include: {
          apartment: { select: { id: true, name: true } },
        },
      });
    });

    const verificationLink = `${env.BACKEND_URL}/api/bookings/verify?token=${token}`;
    fireAndForget(
      sendRequestReceivedToGuest({
        id: newRequest.id,
        guest: newRequest.guest,
        email: newRequest.email,
        phone: newRequest.phone,
        startDate: prismaDateToDateOnly(newRequest.startDate),
        endDate: prismaDateToDateOnly(newRequest.endDate),
        apartment: newRequest.apartment,
        verificationLink,
      }),
      {
        action: 'SEND_GUEST_VERIFICATION_EMAIL',
        requestId: newRequest.id,
      },
    );

    res.status(201).json({
      message: 'Zahtev primljen. Molimo potvrdite vašu rezervaciju preko email-a u roku od 2 sata.',
      requestId: newRequest.id,
    });
  } catch (error: unknown) {
    const errMessage = error instanceof Error ? error.message : '';
    if (errMessage === 'APARTMENT_NOT_FOUND') {
      res.status(404).json({ error: 'Traženi apartman ne postoji ili više nije u ponudi.' });
      return;
    }
    if (errMessage === 'BOOKING_ALREADY_TAKEN') {
      res
        .status(409)
        .json({ error: 'Izabrani termin je u međuvremenu zauzet potvrđenom rezervacijom.' });
      return;
    }
    logger.error({ err: error }, '❌ createBookingRequest — neočekivana greška u transakciji');
    next(error);
  }
};
