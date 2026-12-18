import { Request, Response, NextFunction } from 'express';
import { Prisma, ReservationRequest as PrismaReservationRequest } from '@prisma/client';
import { fireAndForget, logger } from '../utils/logger';
import { prisma } from '../config/prisma';
import { runCombinedBackup } from '../cron/backupCreation';
import { sendBookingConfirmation } from '../utils/emailService';
import { appCache, invalidateBookingCache, CACHE_KEYS } from '../utils/cache';
import { nightsBetween, YMDString } from '../../../shared/dates';
import { CreateBookingInput } from '../../../shared/validators';
import {
  dateOnlyToPrismaDate,
  prismaDateToDateOnly,
} from '../../../backend/src/config/persistance/dateAdapter';
import { findConflictingBooking, calculateStayPriceDecimal } from '../utils/bookingConflict';

import { toBookingDto } from '../mappers/booking.mapper';

type ApartmentRow = { id: string };

// IZMENJENO: Koristi se generisani Prisma model umesto ručnog nabrajanja polja za SQL FOR UPDATE
type LockedRequestRow = Pick<
  PrismaReservationRequest,
  | 'id'
  | 'apartmentId'
  | 'guest'
  | 'email'
  | 'phone'
  | 'startDate'
  | 'endDate'
  | 'capacity'
  | 'status'
  | 'expiresAt'
  | 'createdAt'
>;

// IZMENJENO: Zadržan originalni NormalizedBookingInput, ali izveden direktno iz CreateBookingInput
// (koristi kanonska imena startDate/endDate i obavezno createdAt: Date umesto Date | undefined)
type NormalizedBookingInput = Omit<CreateBookingInput, 'phone'> & {
  phone: string | null;
  createdAt: Date;
};

// IZMENJENO: Izdvojena čista funkcija za konverziju zaključanog DB reda u NormalizedBookingInput
function mapLockedRequestToBookingInput(
  row: LockedRequestRow,
  overrideCapacity: unknown,
  now: Date,
): NormalizedBookingInput {
  if (row.status !== 'PENDING_APPROVAL') {
    throw new Error('REQUEST_NOT_FOUND_OR_PROCESSED');
  }
  // IZMENJENO: Dodata provera isteka roka važenja zahteva
  if (row.expiresAt <= now) {
    throw new Error('REQUEST_EXPIRED');
  }

  const resolvedCapacity = overrideCapacity !== undefined ? Number(overrideCapacity) : row.capacity;

  if (!Number.isInteger(resolvedCapacity) || resolvedCapacity < 1) {
    throw new Error('INVALID_REQUEST_CAPACITY');
  }

  return {
    apartmentId: row.apartmentId,
    guest: row.guest,
    email: row.email,
    phone: row.phone,
    startDate: prismaDateToDateOnly(row.startDate),
    endDate: prismaDateToDateOnly(row.endDate),
    capacity: resolvedCapacity,
    createdAt: row.createdAt,
  };
}

export const createBooking = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const requestBody = req.body as Record<string, unknown>;
  const requestId = typeof requestBody.requestId === 'string' ? requestBody.requestId : undefined;
  let targetApartmentId: string | undefined;

  try {
    // IZMENJENO: Pred-validacija direktnog unosa pre otvaranja DB transakcije
    let directBookingData: NormalizedBookingInput | undefined;

    if (!requestId) {
      const body = req.body as CreateBookingInput;
      const rawCapacity = Number(requestBody.capacity);
      if (!Number.isInteger(rawCapacity) || rawCapacity < 1) {
        res.status(400).json({ error: 'Izabrani kapacitet (broj osoba) nije validan.' });
        return;
      }

      directBookingData = {
        apartmentId: body.apartmentId,
        guest: body.guest,
        email: body.email,
        phone: body.phone ?? null,
        startDate: body.startDate,
        endDate: body.endDate,
        capacity: rawCapacity,
        createdAt: new Date(),
      };
      targetApartmentId = directBookingData.apartmentId;
    }

    const booking = await prisma.$transaction(
      async (tx) => {
        const now = new Date();
        let bookingData: NormalizedBookingInput;

        if (requestId) {
          // IZMENJENO (P0-01): Čitanje i zaključavanje zahteva premešteno UNUTAR transakcije (FOR UPDATE)
          // Redosled zaključavanja: 1. ReservationRequest -> 2. Apartment (sprečava deadlock i dupli approval)
          const lockedRequests = await tx.$queryRaw<LockedRequestRow[]>`
            SELECT id, "apartmentId", guest, email, phone, "startDate", "endDate",
                   capacity, status, "expiresAt", "createdAt"
            FROM "ReservationRequest"
            WHERE id = ${requestId}
            FOR UPDATE
          `;

          const lockedRequest = lockedRequests[0];
          if (!lockedRequest) {
            throw new Error('REQUEST_NOT_FOUND_OR_PROCESSED');
          }

          bookingData = mapLockedRequestToBookingInput(lockedRequest, requestBody.capacity, now);
        } else {
          bookingData = directBookingData!;
        }

        targetApartmentId = bookingData.apartmentId;
        const prismaStartDate = dateOnlyToPrismaDate(bookingData.startDate);
        const prismaEndDate = dateOnlyToPrismaDate(bookingData.endDate);

        // Zaključavanje apartmana (uvek drugi po redu nakon ReservationRequest)
        const apartments = await tx.$queryRaw<ApartmentRow[]>`
           SELECT id FROM "Apartment" WHERE id = ${bookingData.apartmentId} AND "isDeleted" = false FOR UPDATE
        `;
        if (!apartments || apartments.length === 0) {
          throw new Error('APARTMENT_NOT_FOUND');
        }

        const rates = await tx.apartmentRate.findMany({
          where: { apartmentId: bookingData.apartmentId },
          orderBy: { startDate: 'asc' },
        });

        if (
          await findConflictingBooking(
            tx,
            bookingData.apartmentId,
            bookingData.startDate,
            bookingData.endDate,
          )
        ) {
          throw new Error('BOOKING_CONFLICT');
        }

        // IZMENJENO (PL-05): DST-imuno računanje noćenja
        const totalNights = nightsBetween(bookingData.startDate, bookingData.endDate);

        const serverCalculatedTotalPrice = calculateStayPriceDecimal(
          rates,
          bookingData.startDate,
          totalNights,
          bookingData.capacity,
        );

        const newBooking = await tx.booking.create({
          data: {
            apartmentId: bookingData.apartmentId,
            // IZMENJENO: Upis jedinstvene veze ka izvornom zahtevu radi DB zaštite od duplikata
            ...(requestId ? { sourceRequestId: requestId } : {}),
            guest: bookingData.guest,
            email: bookingData.email,
            phone: bookingData.phone?.trim() ?? '',
            startDate: prismaStartDate,
            endDate: prismaEndDate,
            status: 'CONFIRMED',
            totalPrice: serverCalculatedTotalPrice,
            capacity: bookingData.capacity,
            createdAt: bookingData.createdAt,
          },
          include: { apartment: { select: { id: true, name: true } } },
        });

        if (requestId) {
          await tx.reservationRequest.update({
            where: { id: requestId },
            data: { status: 'APPROVED' },
          });
        }

        return newBooking;
      },
      { timeout: 5000 },
    );

    invalidateBookingCache();
    appCache.del(CACHE_KEYS.PENDING_REQUESTS);

    const bookingDto = toBookingDto(booking);

    // IZMENJENO: Vraća standardizovani DTO sa YYYY-MM-DD stringovima
    res.status(201).json({
      message: 'Rezervacija je uspešno kreirana',
      booking: bookingDto,
    });

    fireAndForget(
      sendBookingConfirmation({
        ...bookingDto,
        apartment: booking.apartment,
      }),
      {
        action: 'SEND_BOOKING_CONFIRMATION_EMAIL',
        bookingId: booking.id,
      },
    );
    fireAndForget(runCombinedBackup('booking_mutation'), {
      action: 'SYNC_COMBINED_BACKUP_AFTER_CREATE',
      bookingId: booking.id,
    });
  } catch (error: unknown) {
    if (error instanceof Error) {
      // IZMENJENO: Rukovanje greškama bačenim unutar transakcije za status/istek/kapacitet zahteva
      if (error.message === 'REQUEST_NOT_FOUND_OR_PROCESSED') {
        res.status(404).json({ error: 'Zahtev ne postoji, istekao je ili je već obrađen.' });
        return;
      }
      if (error.message === 'REQUEST_EXPIRED') {
        res.status(410).json({ error: 'Zahtev za rezervaciju je istekao (rok od 24h je prošao).' });
        return;
      }
      if (error.message === 'INVALID_REQUEST_CAPACITY') {
        res.status(400).json({ error: 'Zahtev nema validan broj gostiju (capacity).' });
        return;
      }
      if (error.message === 'APARTMENT_NOT_FOUND') {
        res
          .status(404)
          .json({ error: `Apartman sa ID ${targetApartmentId ?? 'unknown'} ne postoji` });
        return;
      }
      if (error.message === 'BOOKING_CONFLICT') {
        res.status(409).json({ error: 'Termin nije slobodan — postoji preklapajuća rezervacija' });
        return;
      }
      if (error.message.startsWith('PRICING_FAILED:')) {
        res.status(422).json({
          error: 'Za odabrane datume ili kapacitet nije definisana sezonska cena.',
        });
        return;
      }
    }
    // IZMENJENO: Hvatanje Prisma P2002 greške ako sourceRequestId već postoji u bazi
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      res.status(409).json({ error: 'Zahtev je već odobren i pretvoren u rezervaciju.' });
      return;
    }
    logger.error({ err: error }, '❌ createBooking — neočekivana greška na transakciji');
    next(error);
  }
};
