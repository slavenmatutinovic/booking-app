// backend/src/utils/bookingConflict.ts

import { prisma } from '../config/prisma';
import { ApartmentRate } from '@prisma/client'; // Direktni uvoz iz Prisme, bez custom tipova
import { calculateStayPriceShared } from '../../../shared/pricing';
import { parseStringToUTCDate, formatDateToString } from './dateUtils';
import { ApartmentRateData } from '../../../shared/index';

type BookingQueryClient = Pick<typeof prisma, 'booking'>;

export async function findConflictingBooking(
  tx: BookingQueryClient,
  apartmentId: string,
  startDate: Date,
  endDate: Date,
  excludeBookingId?: string,
) {
  return tx.booking.findFirst({
    where: {
      apartmentId,
      status: 'CONFIRMED',
      ...(excludeBookingId ? { id: { not: excludeBookingId } } : {}),
      startDate: { lt: endDate },
      endDate: { gt: startDate },
    },
  });
}
// ═══════════════════════════════════════════════════════════════════════════════
// ✅ UNION TIP: Prihvata i Prisma i shared format
// ═══════════════════════════════════════════════════════════════════════════════
type RateLike = ApartmentRate | ApartmentRateData;

/**
 * 🔒 ATOMIČNI FINANSIJSKI REKALKULATOR (BUG-03 & BUG-12 Fix)
 * Računa ukupnu cenu boravka dan po dan na osnovu sezonskih tarifa i izabranog kapaciteta.
 * 100% Bez 'any' tipa, bez fallback-ova i DST-safe (UTC ponoć).
 */

export const calculateStayPrice = (
  rates: readonly RateLike[], // Koristi originalni Prisma tip izgenerisan iz tvoje sheme
  startDate: Date,
  totalNights: number,
  bookingCapacity: number,
): number => {
  // ═════════════════════════════════════════════════════════════════════════
  // ✅ NORMALIZACIJA: Konvertuj sve rate-ove u shared format
  // ═════════════════════════════════════════════════════════════════════════

  // - typeof rate.price === 'number' → već je number (production ili mock)
  // - rate.price je Decimal → Number(rate.price) konvertuje u number
  // - rate.startDate instanceof Date → sirovi Prisma tip
  // - rate.startDate je string → već je string (production)
  const normalizedRates: ApartmentRateData[] = rates.map((rate) => ({
    id: rate.id,
    apartmentId: rate.apartmentId,

    // Date → "YYYY-MM-DD" string
    // U produkciji: rate.startDate je već string (extension transformacija)
    // U testovima: rate.startDate je Date → konvertujemo u string
    startDate:
      rate.startDate instanceof Date ? formatDateToString(rate.startDate) : String(rate.startDate),

    endDate: rate.endDate instanceof Date ? formatDateToString(rate.endDate) : String(rate.endDate),

    // Decimal → number
    // U produkciji: rate.price je već number (extension transformacija)
    // U testovima: rate.price je Decimal → konvertujemo u number
    price: typeof rate.price === 'number' ? rate.price : Number(rate.price),

    capacity: rate.capacity,
  }));

  // ═════════════════════════════════════════════════════════════════════════
  // ✅ POZIV SHARED FUNKCIJE: Sada je tip 100% ispravan
  // ═════════════════════════════════════════════════════════════════════════
  //
  // ZAŠTO 'as number'?
  // - calculateStayPriceShared vraća number | { totalPrice, breakdown, ... }
  // - Ovde uvek tražimo samo number (bez breakdown-a)
  // - 'as number' je bezbedan cast jer returnBreakdown nije prosleđen
  return calculateStayPriceShared({
    rates: normalizedRates, // ← Sada je tip 100% ispravan
    startDateInput: parseStringToUTCDate(startDate),
    totalNights,
    bookingCapacity,
  }) as number;
};
