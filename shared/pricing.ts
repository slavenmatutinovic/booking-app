import { ApartmentRateData, parseUTCDate } from './index';

export interface CalculatePriceArgs {
  rates: ApartmentRateData[]; // Koristi se isključivo tvoj postojeći bazni interface
  startDateInput: string | Date;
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
      breakdown: { dateStr: string; price: number }[];
    } {
  let totalPrice = 0;
  const breakdown: { dateStr: string; price: number }[] = [];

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
      start: parseUTCDate(r.startDate).getTime(),
      end: parseUTCDate(r.endDate).getTime(),
    }));

  const baseDate = parseUTCDate(startDateInput);

  // ═════════════════════════════════════════════════════════════════════════
  // ✅ KORAK 2: BRZA ITERACIJA KROZ NOĆI
  // ═════════════════════════════════════════════════════════════════════════

  for (let i = 0; i < totalNights; i++) {
    const currentNightTime = baseDate.getTime() + i * 24 * 60 * 60 * 1000;

    // Brzi lookup: niz je sada mnogo manji (samo matching capacity) i nema parsiranja
    const matchingRate = parsedRates.find(
      (r) => currentNightTime >= r.start && currentNightTime < r.end,
    );

    const currentNight = new Date(currentNightTime);
    const year = currentNight.getUTCFullYear();
    const month = String(currentNight.getUTCMonth() + 1).padStart(2, '0');
    const day = String(currentNight.getUTCDate()).padStart(2, '0');
    const dateString = `${year}-${month}-${day}`;
    if (!matchingRate) {
      throw new Error(
        `PRICING_FAILED: Nedostaje cena za datum [${dateString}] i kapacitet [${bookingCapacity}].`,
      );
    }
    const priceForNight = Number(matchingRate.price);
    totalPrice += Number(matchingRate.price);

    if (returnBreakdown) {
      breakdown.push({
        dateStr: dateString,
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
