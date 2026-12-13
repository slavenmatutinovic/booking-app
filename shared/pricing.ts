import { ApartmentRateData } from './index';
import { addDaysYMD, YMDString } from './dates';

export interface CalculatePriceArgs {
  rates: ApartmentRateData[];
  startDateInput: YMDString;
  totalNights: number;
  bookingCapacity: number;
  returnBreakdown?: boolean;
}

/**
 * Pretvara decimalni iznos u evrima (npr. 19.99) u celobrojne cente (1999)
 * bez IEEE-754 floating-point grešaka.
 */
export function eurosToCents(amount: number | string): number {
  const parsed = typeof amount === 'string' ? Number(amount) : amount;
  if (!Number.isFinite(parsed)) {
    throw new Error(`Nevalidan novčani iznos: ${String(amount)}`);
  }
  return Math.round(parsed * 100);
}

export function centsToEuros(cents: number): number {
  return Math.round(cents) / 100;
}

/**
 * Jedinstveni algoritam za kalkulaciju cene smeštaja u celobrojnim centima (API-20).
 */
export function calculateStayPriceShared({
  rates,
  startDateInput,
  totalNights,
  bookingCapacity,
  returnBreakdown = false,
}: CalculatePriceArgs):
  | number
  | {
      totalPrice: number;
      totalPriceCents: number;
      averagePricePerNight: number;
      breakdown: { dateStr: YMDString; price: number; priceCents: number }[];
    } {
  let totalCents = 0;
  const breakdown: { dateStr: YMDString; price: number; priceCents: number }[] = [];

  const parsedRates = rates
    .filter((r) => Number(r.capacity) === Number(bookingCapacity))
    .map((r) => ({
      priceCents: eurosToCents(r.price),
      start: r.startDate,
      end: r.endDate,
    }));

  for (let i = 0; i < totalNights; i++) {
    const currentNightYMD = addDaysYMD(startDateInput, i);

    const matchingRate = parsedRates.find(
      (r) => currentNightYMD >= r.start && currentNightYMD < r.end,
    );

    if (!matchingRate) {
      throw new Error(
        `PRICING_FAILED: Nedostaje cena za datum [${currentNightYMD}] i kapacitet [${bookingCapacity}].`,
      );
    }

    totalCents += matchingRate.priceCents;

    if (returnBreakdown) {
      breakdown.push({
        dateStr: currentNightYMD,
        price: centsToEuros(matchingRate.priceCents),
        priceCents: matchingRate.priceCents,
      });
    }
  }

  const totalPrice = centsToEuros(totalCents);

  if (returnBreakdown) {
    return {
      totalPrice,
      totalPriceCents: totalCents,
      averagePricePerNight: totalNights > 0 ? Math.round(totalCents / totalNights) / 100 : 0,
      breakdown,
    };
  }

  return totalPrice;
}
