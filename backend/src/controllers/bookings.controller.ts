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
import { sendBookingCancellation, sendBookingModification } from '../utils/emailService';
import { invalidateBookingCache } from '../utils/cache';
import { findConflictingBooking, calculateStayPriceDecimal } from '../utils/bookingConflict';
import {
  dateOnlyToPrismaDate,
  prismaDateToDateOnly,
} from '../../../backend/src/config/persistance/dateAdapter';
import { toBookingDto } from '../mappers/booking.mapper';
import { UpdateBookingInput } from '@shared/validators';
import { nightsBetween } from '../../../shared/dates';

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
    { bookingId: rawId, updatedFields: Object.keys(req.body ?? {}), userId: req.user?.userId },
    '✏️ PATCH /api/bookings/:id',
  );

  if (!rawId) {
    const errorResponse: ApiError = { error: 'ID rezervacije je obavezan.' };
    res.status(400).json(errorResponse);
    return;
  }
  const id: string = Array.isArray(rawId) ? String(rawId[0]) : String(rawId);

  const { guest, email, phone, startDate, endDate, status, capacity, apartmentId, notifyGuest } =
    req.body as UpdateBookingInput;

  try {
    if (status === 'CANCELLED') {
      const cancelledBooking = await cancelBookingById(id);
      const dto = toBookingDto(cancelledBooking, false);
      res.json({ message: 'Rezervacija je uspešno otkazana.', booking: dto });
      return;
    }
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
        const finalStatus = status ?? existing.status;
        const totalNights = nightsBetween(finalStartYMD, finalEndYMD);
        const finalApartmentId = apartmentId ?? existing.apartmentId;
        const apartmentChanged = apartmentId !== undefined && apartmentId !== existing.apartmentId;

        if (totalNights < 1) {
          throw new Error('INVALID_DATE_RANGE');
        }

        const isReactivatingToConfirmed =
          existing.status !== 'CONFIRMED' && finalStatus === 'CONFIRMED';
        const datesChanged = startDate !== undefined || endDate !== undefined;

        if (
          finalStatus === 'CONFIRMED' &&
          (datesChanged || apartmentChanged || isReactivatingToConfirmed)
        ) {
          // Determinističko sortiranje ID-jeva sprečava deadlock kod istovremenih A->B i B->A transfera
          const apartmentIdsToLock = Array.from(
            new Set([existing.apartmentId, finalApartmentId]),
          ).sort();

          for (const lockAptId of apartmentIdsToLock) {
            const lockedRows = await tx.$queryRaw<{ id: string }[]>`
              SELECT id FROM "Apartment" WHERE id = ${lockAptId} AND "isDeleted" = false FOR UPDATE
            `;
            // Odredišni apartman mora postojati i ne sme biti soft-deleted
            if (lockAptId === finalApartmentId && lockedRows.length === 0) {
              throw new Error('APARTMENT_NOT_FOUND');
            }
          }

          if (await findConflictingBooking(tx, finalApartmentId, finalStartYMD, finalEndYMD, id)) {
            throw new Error('BOOKING_CONFLICT');
          }
          if (totalNights > MAX_BOOKING_DAYS) {
            throw new Error('BOOKING_TOO_LONG');
          }
        } else if (apartmentChanged) {
          // Čak i ako je rezervacija CANCELLED, ciljni apartman mora postojati i ne biti obrisan
          const targetApt = await tx.apartment.findFirst({
            where: { id: finalApartmentId, isDeleted: false },
            select: { id: true },
          });
          if (!targetApt) {
            throw new Error('APARTMENT_NOT_FOUND');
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
        if (apartmentChanged) {
          updateData.apartment = { connect: { id: finalApartmentId } };
        }

        // 🎯 4. FINANSIJSKI REKALKULATOR:
        if (
          datesChanged ||
          apartmentChanged ||
          capacity !== undefined ||
          isReactivatingToConfirmed
        ) {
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

          updateData.totalPrice = calculateStayPriceDecimal(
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

    // 📊 Excel backup — fire & forget
    fireAndForget(runCombinedBackup(`Izmenjena rezervacija: ${id}`), {
      action: 'SYNC_COMBINED_BACKUP_AFTER_UPDATE',
      bookingId: updatedBooking.id,
    });
    if (notifyGuest === true && updatedBooking.status === 'CONFIRMED') {
      void Promise.resolve(
        sendBookingModification({
          id: updatedBooking.id,
          guest: updatedBooking.guest,
          email: updatedBooking.email,
          phone: updatedBooking.phone,
          startDate: prismaDateToDateOnly(updatedBooking.startDate),
          endDate: prismaDateToDateOnly(updatedBooking.endDate),
          status: updatedBooking.status,
          apartment: {
            id: updatedBooking.apartment.id,
            name: updatedBooking.apartment.name,
          },
        }),
      ).catch((err: unknown) => {
        logger.error(
          { err, bookingId: updatedBooking.id },
          '❌ Greška pri slanju emaila o izmeni rezervacije',
        );
      });
    }

    logger.info(
      { bookingId: updatedBooking.id },
      '✅ Rezervacija uspešno ažurirana unutar transakcije',
    );

    res.json({
      message: 'Rezervacija je uspešno ažurirana',
      booking: toBookingDto(updatedBooking),
    });
  } catch (error: unknown) {
    if (error instanceof Error && error.message === 'APARTMENT_NOT_FOUND') {
      res.status(404).json({ error: 'Odabrani apartman ne postoji ili više nije u ponudi.' });
      return;
    }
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
  const safeId = Array.isArray(id) ? id[0] : id;

  if (!safeId) {
    res.status(400).json({ error: 'ID rezervacije je obavezan.' });
    return;
  }

  try {
    // [IZMENA] API-13: Koristi istu domensku komandu cancelBookingById kao i PATCH
    const booking = await cancelBookingById(safeId);
    const dto = toBookingDto(booking, false);

    logger.info(
      { bookingId: safeId, adminId: req.user?.userId },
      '🗑️ Rezervacija otkazana (DELETE)',
    );
    res.json({ message: 'Rezervacija je uspešno otkazana.', booking: dto });
  } catch (error) {
    if (error instanceof Error && error.message === 'BOOKING_NOT_FOUND') {
      res.status(404).json({ error: 'Rezervacija nije pronađena.' });
      return;
    }
    logger.error({ err: error }, '❌ Greška pri otkazivanju rezervacije');
    next(error);
  }
};

// [NOVO] API-13: Jedinstvena domenska komanda za otkazivanje rezervacije (koriste je i DELETE i PATCH)
async function cancelBookingById(id: string) {
  const result = await prisma.$transaction(
    async (tx) => {
      const rows = await tx.$queryRaw<
        Array<{ id: string; status: string }>
      >`SELECT id, status FROM "Booking" WHERE id = ${id} FOR UPDATE`;

      const existing = rows[0] ?? null;
      if (!existing) {
        throw new Error('BOOKING_NOT_FOUND');
      }

      const wasAlreadyCancelled = existing.status === 'CANCELLED';

      const booking = await tx.booking.update({
        where: { id },
        data: { status: 'CANCELLED' },
        include: { apartment: { select: { id: true, name: true } } },
      });

      return { booking, wasAlreadyCancelled };
    },
    { timeout: 5000 },
  );

  invalidateBookingCache();

  // Šaljemo email o otkazivanju samo pri stvarnom prelazu u CANCELLED (izbegavamo dupli email)
  if (!result.wasAlreadyCancelled) {
    fireAndForget(
      sendBookingCancellation({
        id: result.booking.id,
        guest: result.booking.guest,
        email: result.booking.email,
        phone: result.booking.phone,
        startDate: prismaDateToDateOnly(result.booking.startDate),
        endDate: prismaDateToDateOnly(result.booking.endDate),
        status: result.booking.status,
        apartment: {
          id: result.booking.apartment.id,
          name: result.booking.apartment.name,
        },
      }),
      { action: 'sendBookingCancellation', bookingId: result.booking.id },
    );
  }

  return result.booking;
}
