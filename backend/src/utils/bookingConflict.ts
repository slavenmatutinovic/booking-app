// backend/src/utils/bookingConflict.ts
import { prisma } from '../config/prisma';
import { ApartmentRate, Prisma } from '@prisma/client';
import { calculateStayPriceShared, centsToEuros } from '../../../shared/pricing';
import { ApartmentRateData } from '../../../shared/index';
import { YMDString } from '../../../shared/dates';
import {
  dateOnlyToPrismaDate,
  prismaDateToDateOnly,
} from '../../../backend/src/config/persistance/dateAdapter';

type BookingQueryClient = Pick<typeof prisma, 'booking'>;

export async function findConflictingBooking(
  tx: BookingQueryClient,
  apartmentId: string,
  startDate: YMDString,
  endDate: YMDString,
  excludeBookingId?: string,
) {
  return tx.booking.findFirst({
    where: {
      apartmentId,
      status: 'CONFIRMED',
      ...(excludeBookingId ? { id: { not: excludeBookingId } } : {}),
      startDate: { lt: dateOnlyToPrismaDate(endDate) },
      endDate: { gt: dateOnlyToPrismaDate(startDate) },
    },
  });
}

export const calculateStayPrice = (
  rates: readonly ApartmentRate[],
  startDate: YMDString,
  totalNights: number,
  bookingCapacity: number,
): number => {
  const normalizedRates: ApartmentRateData[] = rates.map((rate) => ({
    id: rate.id,
    apartmentId: rate.apartmentId,
    startDate: prismaDateToDateOnly(rate.startDate),
    endDate: prismaDateToDateOnly(rate.endDate),
    price: Number(rate.price),
    capacity: rate.capacity,
  }));

  return calculateStayPriceShared({
    rates: normalizedRates,
    startDateInput: startDate,
    totalNights,
    bookingCapacity,
  }) as number;
};

/**
 * Vraća egzaktan Prisma.Decimal(10, 2) spreman za upis u bazu (API-20).
 */
export const calculateStayPriceDecimal = (
  rates: readonly ApartmentRate[],
  startDate: YMDString,
  totalNights: number,
  bookingCapacity: number,
): Prisma.Decimal => {
  const exactEuros = calculateStayPrice(rates, startDate, totalNights, bookingCapacity);
  return new Prisma.Decimal(centsToEuros(Math.round(exactEuros * 100)).toFixed(2));
};
