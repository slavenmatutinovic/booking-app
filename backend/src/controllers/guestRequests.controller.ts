import { Request, Response, NextFunction } from 'express';

import { prisma } from '../config/prisma';
import { fireAndForget, logger } from '../utils/logger';
import { createHash, randomUUID } from 'crypto';
import { appCache, CACHE_KEYS, invalidateBookingCache } from '../utils/cache';
import { sendNewRequestToAdmin, sendRequestReceivedToGuest } from '../utils/emailService';
import { env } from '../config/env';
import { findConflictingBooking } from '../utils/bookingConflict';
import {
  dateOnlyToPrismaDate,
  prismaDateToDateOnly,
} from '../../../backend/src/config/persistance/dateAdapter';
import { CreateGuestRequestInput } from '../../../shared/validators';

const MAX_PENDING_PER_SLOT = 5;

function hashEmailToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

//Tipizovana greška za tok verifikacije — nosi tačan HTTP status kod (404, 409, 410)
class VerificationError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}
/**
 * [NOVO] Jedinstveni izvor istine za proveru validnosti verifikacionog tokena.
 * Prihvata i standardni `prisma` klijent (za GET preview) i `Prisma.TransactionClient`
 * (za atomsku POST potvrdu unutar transakcije), čime se eliminiše dupliranje koda i TOCTOU procep.
 */

async function resolveValidPendingRequest(
  db: Pick<typeof prisma, 'reservationRequest'>,
  token: string,
  now: Date = new Date(),
) {
  const tokenHash = hashEmailToken(token);
  const target = await db.reservationRequest.findFirst({
    where: { emailToken: tokenHash },
    include: { apartment: { select: { id: true, name: true, isDeleted: true } } },
  });

  if (!target) {
    throw new VerificationError(404, 'Link nije pronađen ili je već iskorišćen.');
  }
  if (target.apartment.isDeleted) {
    throw new VerificationError(404, 'Apartman više nije dostupan.');
  }
  if (target.status !== 'PENDING_EMAIL') {
    throw new VerificationError(409, 'Zahtev je već potvrđen ili obrađen.');
  }
  if (target.expiresAt <= now) {
    throw new VerificationError(410, 'Link za potvrdu je istekao (rok je 2 sata).');
  }

  return target;
}

/**
 * GET /api/bookings/verify?token=...
 * API-16: Read-only pregled zahteva pre potvrde — BEZ sporednih efekata.
 * Ne menja stanje u bazi, ne troši token i ne šalje notifikacije (zaštita od email security skenera).
 */
export const getVerificationPreview = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const token = typeof req.query.token === 'string' ? req.query.token.trim() : '';

  if (!token) {
    res.status(400).json({ error: 'Verifikacioni token nedostaje.' });
    return;
  }

  try {
    const target = await resolveValidPendingRequest(prisma, token);

    res.status(200).json({
      apartmentName: target.apartment.name,
      startDate: prismaDateToDateOnly(target.startDate),
      endDate: prismaDateToDateOnly(target.endDate),
      guest: target.guest,
    });
  } catch (error: unknown) {
    if (error instanceof VerificationError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }
    logger.error({ err: error }, '❌ getVerificationPreview exception caught');
    next(error);
  }
};

/**
 * POST /api/bookings/verify
 * API-16: Atomska verifikacija email tokena unutar jedne transakcije.
 * Uslovni updateMany garantuje da samo jedan konkurentni zahtev dobija count === 1
 * i pokreće slanje emaila administratoru.
 */
export const confirmReservationEmail = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const { token } = req.body as { token: string };
  const now = new Date();
  const adminApprovalTimeout = new Date(now.getTime() + 24 * 60 * 60 * 1000);

  try {
    const verified = await prisma.$transaction(
      async (tx) => {
        // 1. Čitanje i validacija zahteva unutar transakcije (sprečava TOCTOU procep)
        const target = await resolveValidPendingRequest(tx, token, now);

        // 2. Zaključavanje apartmana uz obaveznu proveru da nije soft-deleted (API-07)
        const lockedApartments = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM "Apartment"
          WHERE id = ${target.apartmentId} AND "isDeleted" = false
          FOR UPDATE
        `;
        if (lockedApartments.length === 0) {
          throw new VerificationError(404, 'Apartman više nije dostupan.');
        }

        const startYMD = prismaDateToDateOnly(target.startDate);
        const endYMD = prismaDateToDateOnly(target.endDate);

        // 3. Provera zauzetosti termina pod zaključavanjem
        const isConflicting = await findConflictingBooking(
          tx,
          target.apartmentId,
          startYMD,
          endYMD,
        );
        if (isConflicting) {
          throw new VerificationError(
            409,
            'Izabrani termin je u međuvremenu zauzet potvrđenom rezervacijom.',
          );
        }

        // 4. Provera limita liste čekanja za isti termin
        const currentPendingCount = await tx.reservationRequest.count({
          where: {
            apartmentId: target.apartmentId,
            status: 'PENDING_APPROVAL',
            startDate: { lt: target.endDate },
            endDate: { gt: target.startDate },
          },
        });
        if (currentPendingCount >= MAX_PENDING_PER_SLOT) {
          throw new VerificationError(
            409,
            `Lista čekanja za ovaj termin je puna. Maksimalan broj zahteva na pregledu je ${MAX_PENDING_PER_SLOT}.`,
          );
        }

        // 5. Atomski uslovni updateMany — prolazi isključivo ako je token i dalje isti,
        //    status PENDING_EMAIL i rok važenja nije istekao (sprečava race condition)
        const tokenHash = hashEmailToken(token);
        const updated = await tx.reservationRequest.updateMany({
          where: {
            id: target.id,
            emailToken: tokenHash,
            status: 'PENDING_EMAIL',
            expiresAt: { gt: now },
          },
          data: {
            status: 'PENDING_APPROVAL',
            emailToken: null,
            expiresAt: adminApprovalTimeout,
          },
        });

        if (updated.count !== 1) {
          throw new VerificationError(409, 'Link je već iskorišćen ili je istekao.');
        }

        return {
          id: target.id,
          guest: target.guest,
          email: target.email,
          phone: target.phone ?? '',
          startYMD,
          endYMD,
          apartment: {
            id: target.apartment.id,
            name: target.apartment.name,
          },
        };
      },
      { timeout: 5000 },
    );

    // 6. Invalidacija keša i notifikacija adminu — izvršava se ISKLJUČIVO jednom (za count === 1)
    appCache.del(CACHE_KEYS.PENDING_REQUESTS);
    invalidateBookingCache();

    logger.info(
      { requestId: verified.id },
      '🚀 Zahtev uspešno potvrđen (POST) i prebačen u PENDING_APPROVAL',
    );

    fireAndForget(
      sendNewRequestToAdmin({
        id: verified.id,
        guest: verified.guest,
        email: verified.email,
        phone: verified.phone,
        startDate: verified.startYMD,
        endDate: verified.endYMD,
        apartment: verified.apartment,
      }),
      {
        action: 'SEND_ADMIN_NEW_REQUEST_EMAIL',
        requestId: verified.id,
      },
    );

    res.status(200).json({
      message: 'Vaša email adresa je potvrđena i zahtev je prosleđen administraciji na pregled.',
      request: {
        id: verified.id,
        apartmentName: verified.apartment.name,
        startDate: verified.startYMD,
        endDate: verified.endYMD,
      },
    });
  } catch (error: unknown) {
    if (error instanceof VerificationError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }
    logger.error({ err: error }, '❌ confirmReservationEmail exception caught');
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
    const tokenHash = hashEmailToken(token);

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
          emailToken: tokenHash,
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
