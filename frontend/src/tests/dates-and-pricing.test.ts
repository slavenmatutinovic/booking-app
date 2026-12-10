import { describe, it, expect } from 'vitest';
import { renderHook } from '@testing-library/react';
// [IZMENA] Uvezeni stvarni moduli iz shared/dates i shared/pricing umesto nepostojećih ../utils/dates i ../utils/pricingCalculator
import {
  parseYMDString,
  isValidYMD,
  nightsBetween,
  addDaysYMD,
  intervalsOverlap,
} from '../../../shared/dates';
import { calculateStayPriceShared } from '../../../shared/pricing';
import type { ApartmentRateData } from '../../../shared/index';
import { useSelectionData } from '../hooks/useSelectionData';

describe('Frontend Date-Only Standard (shared/dates.ts)', () => {
  it('validira ispravne YYYY-MM-DD datume i odbija ISO datetime / nepostojeće datume', () => {
    expect(isValidYMD('2028-02-29')).toBe(true);
    expect(parseYMDString('2027-04-22')).toBe('2027-04-22');

    expect(isValidYMD('2027-02-29')).toBe(false);
    expect(isValidYMD('2027-02-31')).toBe(false);
    expect(isValidYMD('2027-04-22T00:00:00.000Z')).toBe(false);
    expect(() => parseYMDString('2027-04-22T00:00:00.000Z')).toThrow();
  });

  it('računa tačan broj noćenja za poluotvoreni interval [start, end) bez +1 greške', () => {
    const start = parseYMDString('2027-04-22');
    const end = parseYMDString('2027-04-25');
    expect(nightsBetween(start, end)).toBe(3);
  });

  it('proverava preklapanje intervala [22, 25) i [25, 28) bez konflikta', () => {
    const a = { startDate: parseYMDString('2027-04-22'), endDate: parseYMDString('2027-04-25') };
    const b = { startDate: parseYMDString('2027-04-25'), endDate: parseYMDString('2027-04-28') };
    const c = { startDate: parseYMDString('2027-04-24'), endDate: parseYMDString('2027-04-28') };

    expect(intervalsOverlap(a, b)).toBe(false);
    expect(intervalsOverlap(a, c)).toBe(true);
  });
});

describe('Frontend Kalkulator cena (shared/pricing.ts)', () => {
  const sampleRates: ApartmentRateData[] = [
    {
      id: 'rate-june',
      apartmentId: 'apt-1',
      startDate: parseYMDString('2027-06-01'),
      endDate: parseYMDString('2027-07-01'),
      price: 100,
      capacity: 2,
    },
    {
      id: 'rate-july',
      apartmentId: 'apt-1',
      startDate: parseYMDString('2027-07-01'),
      endDate: parseYMDString('2027-08-01'),
      price: 150,
      capacity: 2,
    },
  ];

  it('računa cenu boravka preko prelaza sezona (jun -> jul)', () => {
    // 29. jun i 30. jun (2 × 100€) + 1. jul i 2. jul (2 × 150€) = 500€
    const total = calculateStayPriceShared({
      rates: sampleRates,
      startDateInput: parseYMDString('2027-06-29'),
      totalNights: 4,
      bookingCapacity: 2,
      returnBreakdown: false,
    });
    expect(total).toBe(500);
  });

  it('baca PRICING_FAILED ako nedostaje cena za izabrani datum ili kapacitet', () => {
    expect(() =>
      calculateStayPriceShared({
        rates: sampleRates,
        startDateInput: parseYMDString('2027-08-05'),
        totalNights: 2,
        bookingCapacity: 2,
      }),
    ).toThrow('PRICING_FAILED');
  });
});

describe('Kalendar selekcija — poslednji vidljivi dan u viewport-u (Tačka 3.6)', () => {
  it('dozvoljava selekciju na poslednjem vidljivom danu sa checkout-om izvan trenutnog viewport-a', () => {
    const firstDay = parseYMDString('2027-06-01');
    const days = Array.from({ length: 30 }, (_, i) => addDaysYMD(firstDay, i)); // 2027-06-01 .. 2027-06-30

    const { result } = renderHook(() =>
      useSelectionData({
        selection: { apartmentId: 'apt-1', startIndex: 29, endIndex: 29 },
        days,
        dayW: 46,
        apartments: [{ id: 'apt-1', name: 'Apartman 1' }],
      }),
    );

    expect(result.current).not.toBeNull();
    expect(result.current?.startDate).toBe('2027-06-30');
    expect(result.current?.endDate).toBe('2027-07-01'); // Dan izvan trenutnog viewport-a
    expect(result.current?.totalDays).toBe(1);
  });
});
