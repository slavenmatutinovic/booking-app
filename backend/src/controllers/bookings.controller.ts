/**
 * bookings.controller.ts — CRUD za rezervacije sa email notifikacijama.
 *
 * Sve mutacije (POST, PATCH, DELETE) koriste Prisma interaktivne transakcije
 * sa PostgreSQL FOR UPDATE zaključavanjem reda. Ovo je namerno dizajnirano
 * da spreči race condition kada dva korisnika istovremeno pokušaju da rezervišu
 * isti termin — baza garantuje da samo jedan upis može proći.
 *
 * Tok jedne transakcije:
 *   1. Zaključaj red (FOR UPDATE) — niko drugi ne može čitati/pisati dok ne završimo
 *   2. Provjeri konflikt unutar iste transakcije
 *   3. Izvrši mutaciju
 *   4. Commit (automatski ako nema greške) ili Rollback (ako throw Error)
 *
 * Email notifikacije:
 *   Slanje emaila je "fire and forget" — poziva se bez await posle odgovora klijentu.
 *   Greška u slanju emaila se loguje ali NE blokira HTTP odgovor.
 *   Ovo je namerno: klijent ne treba čekati SMTP round-trip (može biti 1-3 sekunde).
 */

import { Request, Response, NextFunction } from 'express';
import { prisma } from '../config/prisma';
import { logger, fireAndForget } from '../utils/logger';
import { Prisma } from '@prisma/client';
import { ApiError, MAX_BOOKING_DAYS } from '../../../shared/index';
import { runCombinedBackup } from '../cron/backupCreation';
import { sendBookingCancellation } from '../utils/emailService';
import { invalidateBookingCache } from '../utils/cache';
import { findConflictingBooking, calculateStayPrice } from '../utils/bookingConflict';
import {
  dateOnlyToPrismaDate,
  prismaDateToDateOnly,
} from '../../../backend/src/config/persistance/dateAdapter';
import { toBookingDto } from '../mappers/booking.mapper';
import { UpdateBookingInput } from '@shared/validators';
import { nightsBetween, YMDString } from '../../../shared/dates';

type LockedBookingRow = {
  id: string;
  apartmentId: string;
  startDate: Date;
  endDate: Date;
  capacity: number;
  status: 'CONFIRMED' | 'CANCELLED';
};

// ─── PATCH /api/bookings/:id ───────────────────────────────────────────────────

export const updateBooking = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const rawId = req.params.id;
  logger.debug(
    { bookingId: rawId, body: req.body, userId: req.user?.userId },
    '✏️ PATCH /api/bookings/:id',
  );

  if (!rawId) {
    const errorResponse: ApiError = { error: 'ID rezervacije je obavezan.' };
    res.status(400).json(errorResponse);
    return;
  }
  const id: string = Array.isArray(rawId) ? String(rawId[0]) : String(rawId);

  const { guest, email, phone, startDate, endDate, status, capacity } =
    req.body as UpdateBookingInput;

  try {
    const updatedBooking = await prisma.$transaction(
      async (tx) => {
        const bookingsForUpdate = await tx.$queryRaw<LockedBookingRow[]>`
          SELECT id, "apartmentId", "startDate", "endDate", capacity, status
          FROM "Booking"
          WHERE id = ${id}
          FOR UPDATE
        `;
        const existing =
          bookingsForUpdate && bookingsForUpdate.length > 0 ? bookingsForUpdate[0] : null;

        if (!existing) {
          throw new Error('BOOKING_NOT_FOUND');
        }

        const existingStartYMD = prismaDateToDateOnly(existing.startDate);
        const existingEndYMD = prismaDateToDateOnly(existing.endDate);

        const finalStartYMD = startDate ?? existingStartYMD;
        const finalEndYMD = endDate ?? existingEndYMD;
        const totalNights = nightsBetween(finalStartYMD, finalEndYMD);
        const finalApartmentId = existing.apartmentId;

        if (totalNights < 1) {
          throw new Error('INVALID_DATE_RANGE');
        }

        if (startDate !== undefined || endDate !== undefined) {
          await tx.$queryRaw`SELECT id FROM "Apartment" WHERE id = ${existing.apartmentId} FOR UPDATE`;

          if (await findConflictingBooking(tx, finalApartmentId, finalStartYMD, finalEndYMD, id)) {
            throw new Error('BOOKING_CONFLICT');
          }
          if (totalNights > MAX_BOOKING_DAYS) {
            throw new Error('BOOKING_TOO_LONG');
          }
        }

        const updateData: Prisma.BookingUpdateInput = {};
        if (guest !== undefined) updateData.guest = guest;
        if (email !== undefined) updateData.email = email;
        if (phone !== undefined) updateData.phone = phone ?? '';
        if (startDate !== undefined) updateData.startDate = dateOnlyToPrismaDate(startDate);
        if (endDate !== undefined) updateData.endDate = dateOnlyToPrismaDate(endDate);
        if (status !== undefined) updateData.status = status;
        if (capacity !== undefined) updateData.capacity = capacity;

        // 🎯 4. FINANSIJSKI REKALKULATOR:
        if (startDate !== undefined || endDate !== undefined || capacity !== undefined) {
          const rates = await tx.apartmentRate.findMany({
            where: { apartmentId: finalApartmentId },
            orderBy: { startDate: 'asc' },
          });
          const rawCapacity = capacity !== undefined ? capacity : existing.capacity;
          const bookingCapacity = Number(rawCapacity);
          if (
            isNaN(bookingCapacity) ||
            bookingCapacity <= 0 ||
            !Number.isInteger(bookingCapacity)
          ) {
            throw new Error('CRITICAL_INVALID_BOOKING_CAPACITY');
          }

          updateData.totalPrice = calculateStayPrice(
            rates,
            finalStartYMD,
            totalNights,
            bookingCapacity,
          );
        }

        return tx.booking.update({
          where: { id },
          data: updateData,
          include: { apartment: { select: { id: true, name: true } } },
        });
      },
      { timeout: 5000 },
    );

    invalidateBookingCache();

    logger.info(
      { bookingId: updatedBooking.id },
      '✅ Rezervacija uspešno ažurirana unutar transakcije',
    );

    res.json({
      message: 'Rezervacija je uspešno ažurirana',
      booking: toBookingDto(updatedBooking),
    });

    // 📊 Excel backup — fire & forget
    fireAndForget(runCombinedBackup(`Izmenjena rezervacija: ${id}`), {
      action: 'SYNC_COMBINED_BACKUP_AFTER_UPDATE',
      bookingId: updatedBooking.id,
    });
  } catch (error: unknown) {
    // Obrada specifičnih transakcionih grešaka
    if (error instanceof Error) {
      if (error.message === 'BOOKING_NOT_FOUND') {
        res.status(404).json({ error: 'Rezervacija ne postoji' });
        return;
      }
      if (error.message === 'INVALID_DATE_RANGE') {
        res.status(400).json({ error: 'Krajnji datum mora biti nakon početnog datuma.' });
        return;
      }
      if (error.message === 'BOOKING_CONFLICT') {
        res
          .status(409)
          .json({ error: 'Novi termin je zauzet, preklapanje sa drugom rezervacijom!' });
        return;
      }
      if (error.message === 'BOOKING_TOO_LONG') {
        res.status(400).json({
          error: `Rezervacija ne može trajati duže od ${MAX_BOOKING_DAYS} dana.`,
        });
        return;
      }
      if (error.message.startsWith('PRICING_FAILED:')) {
        res.status(422).json({
          error: 'Za odabrane datume ili kapacitet nije definisana sezonska cena.',
        });
        return;
      }
    }

    logger.error({ err: error }, '❌ updateBooking — neočekivana greška na transakciji');
    next(error); // ← Prosleđuje grešku globalnom handleru
  }
};

// ─── DELETE /api/bookings/:id ──────────────────────────────────────────────────
// Soft delete -> Menja status rezervacije u 'CANCELLED' unutar bezbedne transakcije
export const deleteBooking = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const { id } = req.params;
  logger.debug(
    { bookingId: id, userId: req.user?.userId },
    '🗑️ DELETE /api/bookings/:id (Soft Delete)',
  );

  const safeId = Array.isArray(id) ? id[0] : id;

  if (!safeId) {
    res.status(400).json({ error: 'ID rezervacije je obavezan.' });
    return;
  }

  try {
    // Pokrećemo transakciju i zaključavamo red kako bismo sprečili race condition tokom otkazivanja
    const cancelledBooking = await prisma.$transaction(
      async (tx) => {
        // 1. Provera postojanja i zaključavanje reda rezervacije
        const bookingsForUpdate = await tx.$queryRaw<Pick<LockedBookingRow, 'id' | 'status'>[]>`
          SELECT id, status FROM "Booking" WHERE id = ${safeId} FOR UPDATE
        `;

        // Izvlačimo prvi element direktno iz niza
        const existing = bookingsForUpdate[0];

        // Ako element ne postoji (odnosno ako je niz prazan ili null), bacamo grešku
        if (!existing) {
          throw new Error('BOOKING_NOT_FOUND');
        }

        // Ako je rezervacija već otkazana, nema potrebe za ponovnim upisom
        if (existing.status === 'CANCELLED') {
          throw new Error('BOOKING_ALREADY_CANCELLED');
        }

        // 2. Izvršavanje soft-delete operacije (prebacivanje u CANCELLED)
        return await tx.booking.update({
          where: { id: safeId },
          data: { status: 'CANCELLED' },
          include: { apartment: { select: { id: true, name: true } } },
        });
      },
      { timeout: 5000 },
    );

    invalidateBookingCache();

    const bookingDto = toBookingDto(cancelledBooking);

    logger.info(
      { bookingId: cancelledBooking.id },
      '✅ Rezervacija uspešno otkazana (Soft Delete)',
    );
    res.json({ message: 'Rezervacija je uspešno otkazana', booking: bookingDto });

    // [IZMENA] sendBookingCancellation dobija DTO sa YYYY-MM-DD stringovima umesto Prisma Date objekata
    fireAndForget(
      sendBookingCancellation({
        ...bookingDto,
        apartment: cancelledBooking.apartment,
      }),
      {
        action: 'SEND_CANCELLATION_EMAIL',
        bookingId: cancelledBooking.id,
      },
    );

    // 📊 Excel backup — fire & forget
    fireAndForget(runCombinedBackup(`Otkazana rezervacija: ${safeId}`), {
      action: 'SYNC_COMBINED_BACKUP_AFTER_CANCEL',
      bookingId: cancelledBooking.id,
    });
  } catch (error: unknown) {
    if (error instanceof Error) {
      if (error.message === 'BOOKING_NOT_FOUND') {
        res.status(404).json({ error: 'Rezervacija ne postoji' });
        return;
      }
      if (error.message === 'BOOKING_ALREADY_CANCELLED') {
        res.status(400).json({ error: 'Rezervacija je već ranije otkazana.' });
        return;
      }
    }

    logger.error({ err: error }, '❌ deleteBooking — unutrašnja greška na transakciji');
    next(error);
  }
};
