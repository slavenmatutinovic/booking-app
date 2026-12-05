import { Request, Response, NextFunction } from 'express';
import { fireAndForget, logger } from '../utils/logger';
import { prisma, ExtendedTransactionClient } from '../config/prisma';
import { runCombinedBackup } from '../cron/backupCreation';
import { sendBookingConfirmation } from '../utils/emailService';
import { appCache, invalidateBookingCache, CACHE_KEYS } from '../utils/cache';
import { parseYMDToUTCDate, dateToYMD, nightsBetween } from '../../../shared/dates';
import { findConflictingBooking } from '../utils/bookingConflict';
import { calculateStayPriceShared } from '../../../shared/pricing';
import { toBookingDto } from '../mappers/booking.mapper';

type ApartmentRow = { id: string };

export const createBooking = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const requestBody = req.body as Record<string, unknown>;
  const requestId = typeof requestBody.requestId === 'string' ? requestBody.requestId : undefined;

  let bookingData: {
    apartmentId: string;
    guest: string;
    email: string;
    phone: string | null;
    startYMD: string;
    endYMD: string;
    createdAt: Date | undefined;
    capacity: number;
  } = {
    apartmentId: 'unknown',
    guest: '',
    email: '',
    phone: null,
    startYMD: '',
    endYMD: '',
    createdAt: undefined,
    capacity: 0,
  };

  try {
    if (requestId) {
      const request = await prisma.reservationRequest.findUnique({
        where: { id: requestId },
      });
      if (!request || request.status !== 'PENDING_APPROVAL') {
        res.status(404).json({ error: 'Zahtev ne postoji, istekao je ili je već obrađen.' });
        return;
      }

      // IZMENJENO (PL-06 / FLOW-06): Kapacitet se preuzima iz sačuvanog zahteva gosta
      const resolvedCapacity =
        requestBody.capacity !== undefined ? Number(requestBody.capacity) : request.capacity;

      if (!Number.isInteger(resolvedCapacity) || resolvedCapacity < 1) {
        res.status(400).json({ error: 'Zahtev nema validan broj gostiju (capacity).' });
        return;
      }

      bookingData = {
        apartmentId: request.apartmentId,
        guest: request.guest,
        email: request.email,
        phone: request.phone,
        startYMD: dateToYMD(request.startDate),
        endYMD: dateToYMD(request.endDate),
        createdAt: request.createdAt,
        capacity: resolvedCapacity,
      };
    } else {
      const rawCapacity = Number(requestBody.capacity);
      if (!Number.isInteger(rawCapacity) || rawCapacity < 1) {
        res.status(400).json({ error: 'Izabrani kapacitet (broj osoba) nije validan.' });
        return;
      }

      bookingData = {
        apartmentId: String(requestBody.apartmentId || ''),
        guest: String(requestBody.guest || ''),
        email: String(requestBody.email || ''),
        phone: typeof requestBody.phone === 'string' ? requestBody.phone : null,
        startYMD: String(requestBody.startDate || '').slice(0, 10),
        endYMD: String(requestBody.endDate || '').slice(0, 10),
        capacity: rawCapacity,
        createdAt: new Date(),
      };
    }

    const utcStartDate = parseYMDToUTCDate(bookingData.startYMD);
    const utcEndDate = parseYMDToUTCDate(bookingData.endYMD);

    const booking = await prisma.$transaction(
      async (tx) => {
        const apartments = await tx.$queryRaw<ApartmentRow[]>`
          SELECT id FROM "Apartment" WHERE id = ${bookingData.apartmentId} FOR UPDATE
        `;
        if (!apartments || apartments.length === 0) {
          throw new Error('APARTMENT_NOT_FOUND');
        }

        const rates = await tx.apartmentRate.findMany({
          where: { apartmentId: bookingData.apartmentId },
          orderBy: { startDate: 'asc' },
        });

        if (await findConflictingBooking(tx, bookingData.apartmentId, utcStartDate, utcEndDate)) {
          throw new Error('BOOKING_CONFLICT');
        }

        // IZMENJENO (PL-05): DST-imuno računanje noćenja
        const totalNights = nightsBetween(bookingData.startYMD, bookingData.endYMD);
        const normalizedRates = rates.map((r) => ({
          id: r.id,
          apartmentId: r.apartmentId,
          startDate: dateToYMD(r.startDate),
          endDate: dateToYMD(r.endDate),
          price: Number(r.price),
          capacity: r.capacity,
        }));

        const serverCalculatedTotalPrice = calculateStayPriceShared({
          rates: normalizedRates,
          startDateInput: bookingData.startYMD,
          totalNights,
          bookingCapacity: bookingData.capacity,
        }) as number;

        const newBooking = await tx.booking.create({
          data: {
            apartmentId: bookingData.apartmentId,
            guest: bookingData.guest,
            email: bookingData.email,
            phone: bookingData.phone?.trim() ?? '',
            startDate: utcStartDate,
            endDate: utcEndDate,
            status: 'CONFIRMED',
            totalPrice: serverCalculatedTotalPrice,
            capacity: bookingData.capacity,
            createdAt: bookingData.createdAt ?? new Date(),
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

    // IZMENJENO: Vraća standardizovani DTO sa YYYY-MM-DD stringovima
    res.status(201).json({
      message: 'Rezervacija je uspešno kreirana',
      booking: toBookingDto(booking),
    });

    fireAndForget(sendBookingConfirmation(booking), {
      action: 'SEND_BOOKING_CONFIRMATION_EMAIL',
      bookingId: booking.id,
    });
    fireAndForget(runCombinedBackup('booking_mutation'), {
      action: 'SYNC_COMBINED_BACKUP_AFTER_CREATE',
      bookingId: booking.id,
    });
  } catch (error: unknown) {
    if (error instanceof Error) {
      if (error.message === 'APARTMENT_NOT_FOUND') {
        res.status(404).json({ error: `Apartman sa ID ${bookingData.apartmentId} ne postoji` });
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
    logger.error({ err: error }, '❌ createBooking — neočekivana greška na transakciji');
    next(error);
  }
};
