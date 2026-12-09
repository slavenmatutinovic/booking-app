import { ApartmentRateData } from './index';
import { addDaysYMD, parseYMDString, YMDString } from './dates';

export interface CalculatePriceArgs {
  rates: ApartmentRateData[]; // Koristi se isključivo tvoj postojeći bazni interface
  startDateInput: YMDString;
  totalNights: number;
  bookingCapacity: number;
  returnBreakdown?: boolean;
}

/**
 * Jedinstveni algoritam za kalkulaciju cene smeštaja bez ikakvih dodatnih interface-a.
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
      averagePricePerNight: number;
      breakdown: { dateStr: YMDString; price: number }[];
    } {
  let totalPrice = 0;
  const breakdown: { dateStr: YMDString; price: number }[] = [];

  // ═════════════════════════════════════════════════════════════════════════
  // ✅ KORAK 1: PRE-FILTER & PRE-PARSE (Izvršava se SAMO JEDNOM)
  // ═════════════════════════════════════════════════════════════════════════
  // 1. Filtriramo samo one stope koje odgovaraju traženom kapacitetu.
  // 2. Parsiramo datume u timestamp (broj milisekundi) unapred.
  // Ovo eliminiše hiljade ponovljenih poziva parseUTCDate unutar petlje.
  const parsedRates = rates
    .filter((r) => Number(r.capacity) === Number(bookingCapacity))
    .map((r) => ({
      price: Number(r.price),
      start: parseYMDString(r.startDate),
      end: parseYMDString(r.endDate),
    }));

  const baseStartYMD = parseYMDString(startDateInput);

  // ═════════════════════════════════════════════════════════════════════════
  // ✅ KORAK 2: BRZA ITERACIJA KROZ NOĆI
  // ═════════════════════════════════════════════════════════════════════════

  for (let i = 0; i < totalNights; i++) {
    const currentNightYMD = addDaysYMD(baseStartYMD, i);

    const matchingRate = parsedRates.find(
      (r) => currentNightYMD >= r.start && currentNightYMD < r.end,
    );

    if (!matchingRate) {
      throw new Error(
        `PRICING_FAILED: Nedostaje cena za datum [${currentNightYMD}] i kapacitet [${bookingCapacity}].`,
      );
    }
    const priceForNight = Number(matchingRate.price);
    totalPrice += Number(matchingRate.price);

    if (returnBreakdown) {
      breakdown.push({
        dateStr: currentNightYMD,
        price: priceForNight,
      });
    }
  }

  // ═════════════════════════════════════════════════════════════════════════
  // ✅ KORAK 3: POVRATAK REZULTATA
  // ═════════════════════════════════════════════════════════════════════════

  // 🎯 USLOVNI POVRAT: Ako front traži breakdown, vraćamo puni objekat, inače samo broj za bazu
  if (returnBreakdown) {
    return {
      totalPrice,
      averagePricePerNight: totalNights > 0 ? totalPrice / totalNights : 0,
      breakdown,
    };
  }

  return totalPrice;
}
