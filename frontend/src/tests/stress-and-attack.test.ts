// frontend/src/tests/stress-and-attack.test.ts
// =============================================================================
// 🔥 FRONTEND STRES I NAPADAČKI TESTOVI
//
// Pokreni: cd frontend && npx vitest run src/tests/stress-and-attack.test.ts
// =============================================================================

import { describe, it, expect, vi, beforeEach, Mock } from 'vitest';
import { SelData, FrontendBooking } from '../types/ui';
import { ApiBooking } from '../../../shared';
import { calculateStayPriceShared } from '../../../shared/pricing';
import { parseYMDString, isValidYMD } from '../../../shared/dates';

import { createBookingApi } from '../api/bookings';

// ── Mock: API ─────────────────────────────────────────────────────────────────
vi.mock('../api/bookings', () => ({
  createBookingApi: vi.fn(),
  createBookingRequest: vi.fn(),
  deleteBooking: vi.fn(),
  updateBooking: vi.fn(),
  getBookings: vi.fn(),
}));

vi.mock('../api/apartments', () => ({
  getApartments: vi.fn(),
}));

vi.mock('react-hot-toast', () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));

// =============================================================================
// §1 PRICING CALCULATOR — edge case datumi
// =============================================================================

describe('STRES-FE-01: pricingCalculator — edge cases', () => {
  it('vraća 0 noći za iste datume', async () => {
    const result = calculateStayPriceShared({
      rates: [],
      startDateInput: parseYMDString('2027-06-01'),
      totalNights: 0,
      bookingCapacity: 2,
      returnBreakdown: true,
    });
    if (typeof result === 'number') throw new Error('Očekivan objekat sa breakdown-om');
    expect(result.breakdown).toHaveLength(0);
    expect(result.totalPrice).toBe(0);
  });

  it('hasUnconfiguredDays je true kada nema cenovnika', async () => {
    expect(() =>
      calculateStayPriceShared({
        rates: [],
        startDateInput: parseYMDString('2027-06-01'),
        totalNights: 3,
        bookingCapacity: 2,
        returnBreakdown: true,
      }),
    ).toThrow('PRICING_FAILED');
  });

  it('pravilno računa cenu za 5 noći', async () => {
    const rates = [
      {
        id: 'rate-1',
        apartmentId: 'apt-1',
        startDate: parseYMDString('2027-01-01'),
        endDate: parseYMDString('2027-12-31'),
        price: 100,
        capacity: 2,
      },
    ];
    const result = calculateStayPriceShared({
      rates: rates,
      startDateInput: parseYMDString('2027-06-01'),
      totalNights: 5,
      bookingCapacity: 2,
      returnBreakdown: true,
    });
    if (typeof result === 'number') throw new Error('Očekivan objekat sa breakdown-om');
    // [IZMENA] Zamenjeno nepostojeće `result.totalNights` dužinom breakdown niza
    expect(result.breakdown).toHaveLength(5);
    expect(result.totalPrice).toBe(500);
    expect(result.averagePricePerNight).toBe(100);
  });

  it('vraća fallback cenu kada kapacitet ne odgovara', async () => {
    const rates = [
      {
        id: 'rate-1',
        apartmentId: 'apt-1',
        startDate: parseYMDString('2027-01-01'),
        endDate: parseYMDString('2027-12-31'),
        price: 100,
        capacity: 4, // ← Traži 2, ima 4
      },
    ];
    expect(() =>
      calculateStayPriceShared({
        rates: rates,
        startDateInput: parseYMDString('2027-06-01'),
        totalNights: 4,
        bookingCapacity: 2,
        returnBreakdown: true,
      }),
    ).toThrow('PRICING_FAILED');
  });
});

// =============================================================================
// §2 DATE UTILS — granični slučajevi i timezone robustnost
// =============================================================================

describe('STRES-FE-02: parseYMDString — strogi date-only ugovor', () => {
  it('odbija ISO datetime sa UTC zonom i prihvata isključivo čist YYYY-MM-DD', () => {
    expect(() => parseYMDString('2027-06-15T00:00:00.000Z')).toThrow();
    expect(parseYMDString('2027-06-15')).toBe('2027-06-15');
  });

  it('roundtrip za 1. januar (problematičan timezone datum)', async () => {
    expect(parseYMDString('2027-01-01')).toBe('2027-01-01');
  });

  it('roundtrip za 31. decembar', async () => {
    expect(parseYMDString('2027-12-31')).toBe('2027-12-31');
  });

  it('roundtrip za prestupnu godinu 29. februar', async () => {
    expect(parseYMDString('2028-02-29')).toBe('2028-02-29');
  });
});

// =============================================================================
// §3 bookingsConflict — svi boundary slučajevi
// =============================================================================

describe('STRES-FE-03: bookingsConflict — kompletni boundary testovi', () => {
  let bookingsConflict: typeof import('../hooks/calendarActions').bookingsConflict;

  beforeEach(async () => {
    const m = await import('../hooks/calendarActions');
    bookingsConflict = m.bookingsConflict;
  });

  const makeBooking = (start: string, end: string) => ({
    id: 'b1',
    apartmentId: 'apt-1',
    start: parseYMDString(start),
    end: parseYMDString(end),
    guest: 'Test',
    email: 't@t.com',
    color: '#000',
    totalPrice: 0,
    capacity: 2,
  });

  it('otkriva direktno preklapanje', () => {
    expect(
      bookingsConflict(
        { start: parseYMDString('2027-06-01'), end: parseYMDString('2027-06-10') },
        makeBooking(parseYMDString('2027-06-05'), parseYMDString('2027-06-15')),
      ),
    ).toBe(true);
  });

  it('nema konflikta kad se rezervacije nadovezuju (checkout = checkin)', () => {
    // Hotel logika: Jun 1-5 i Jun 5-10 su isti dan (checkout = checkin)
    expect(
      bookingsConflict(
        { start: parseYMDString('2027-06-01'), end: parseYMDString('2027-06-05') },
        makeBooking(parseYMDString('2027-06-05'), parseYMDString('2027-06-10')),
      ),
    ).toBe(false);
  });

  it('nema konflikta za potpuno odvojene periode', () => {
    expect(
      bookingsConflict(
        { start: parseYMDString('2027-06-01'), end: parseYMDString('2027-06-05') },
        makeBooking(parseYMDString('2027-07-01'), parseYMDString('2027-07-10')),
      ),
    ).toBe(false);
  });

  it('otkriva potpuno sadržanu rezervaciju', () => {
    expect(
      bookingsConflict(
        { start: parseYMDString('2027-06-01'), end: parseYMDString('2027-06-30') },
        makeBooking('2027-06-05', '2027-06-10'),
      ),
    ).toBe(true);
  });

  it('otkriva obrnuto sadržanu rezervaciju', () => {
    expect(
      bookingsConflict(
        { start: parseYMDString('2027-06-05'), end: parseYMDString('2027-06-07') },
        makeBooking('2027-06-01', '2027-06-30'),
      ),
    ).toBe(true);
  });

  it('nema konflikta za jednonoćno boravak odmah posle drugog', () => {
    expect(
      bookingsConflict(
        { start: parseYMDString('2027-06-10'), end: parseYMDString('2027-06-11') },
        makeBooking('2027-06-09', '2027-06-10'),
      ),
    ).toBe(false);
  });
});

// =============================================================================
// §4 executeCreateBooking — frontend lokalna provjera konflikta
// =============================================================================

describe('STRES-FE-04: executeCreateBooking — lokalna konflikt provjera', () => {
  it('prikazuje toast error umesto API poziva pri lokalnom konfliktu', async () => {
    const toast = await import('react-hot-toast');

    const { executeCreateBooking } = await import('../hooks/calendarActions');

    const existingBookings = [
      {
        id: 'b1',
        apartmentId: 'apt-1',
        start: parseYMDString('2027-06-01'),
        end: parseYMDString('2027-06-10'),
        guest: 'Postojeći',
        email: 'p@p.com',
        color: '#000',
        totalPrice: 0,
        capacity: 2,
      },
    ];

    await executeCreateBooking({
      aptId: 'apt-1',
      guestName: 'Novi Gost',
      email: 'novi@test.com',
      phone: '',
      selData: {
        startDate: parseYMDString('2027-06-05'),
        endDate: parseYMDString('2027-06-08'),
        aptId: 'apt-1',
      } as SelData,
      totalPrice: 300,
      bookings: existingBookings,
      setBookings: vi.fn(),
      setSelection: vi.fn(),
      isAdmin: true,
      capacity: 2,
    });

    // [IZMENA] Provera da se API klijent (createBookingApi) nije pozvao kada postoji konflikt
    expect(createBookingApi).not.toHaveBeenCalled();
    // Toast error mora biti prikazan
    expect(toast.default.error).toHaveBeenCalledWith('Izabrani termin je zauzet!');
  });
});

// =============================================================================
// §5 XSS SANITIZACIJA — opasan input u guest polju
// =============================================================================

describe('STRES-FE-05: XSS i opasni input u date poljima', () => {
  it('parseYMDString i calculateStayPriceShared strogo odbijaju XSS payload u startDate stringu', () => {
    expect(isValidYMD('<script>alert(1)</script>')).toBe(false);
    expect(() => parseYMDString('<script>alert(1)</script>')).toThrow();
    expect(() =>
      calculateStayPriceShared({
        rates: [],
        startDateInput: '<script>alert(1)</script>' as ReturnType<typeof parseYMDString>,
        totalNights: 3,
        bookingCapacity: 2,
      }),
    ).toThrow();
  });

  it('isValidYMD vraća false za prazan string, a parseYMDString baca grešku', () => {
    expect(isValidYMD('')).toBe(false);
    expect(() => parseYMDString('')).toThrow();
  });
});

// =============================================================================
// §6 RAPID STATE UPDATES — optimistic UI bez memorijskog curenja
// =============================================================================

describe('STRES-FE-06: Brzo kreiranje i brisanje (optimistic update stabilnost)', () => {
  it('setBookings se poziva sa ispravnim niz transformacijama', async () => {
    const bookingsApiModule = (await import('../api/bookings')) as unknown as {
      createBookingApi: Mock & { mockResolvedValue: (value: ApiBooking) => void };
    };

    bookingsApiModule.createBookingApi.mockResolvedValue({
      id: 'created-1',
      apartmentId: 'apt-1',
      startDate: parseYMDString('2027-07-01'),
      endDate: parseYMDString('2027-07-05'),
      guest: 'Test',
      email: 't@t.com',
      totalPrice: 400,
      status: 'CONFIRMED',
      capacity: 2,
    });

    type SetBookingsUpdater = (prev: FrontendBooking[]) => FrontendBooking[];

    const bookingsRef: FrontendBooking[] = [];
    const setBookings = vi.fn((updater: SetBookingsUpdater | FrontendBooking[]) => {
      const next = typeof updater === 'function' ? updater(bookingsRef) : updater;
      bookingsRef.splice(0, bookingsRef.length, ...next);
    });

    const { executeCreateBooking } = await import('../hooks/calendarActions');

    await executeCreateBooking({
      aptId: 'apt-1',
      guestName: 'Brzi Gost',
      email: 'brzi@test.com',
      phone: '',
      selData: {
        startDate: parseYMDString('2027-07-01'),
        endDate: parseYMDString('2027-07-05'),
        aptId: 'apt-1',
      } as SelData,
      totalPrice: 400,
      bookings: [],
      setBookings,
      setSelection: vi.fn(),
      isAdmin: true,
      capacity: 2,
    });

    // setBookings je pozvan bar jednom
    expect(setBookings).toHaveBeenCalled();
    // Nema temp booking-a u finalnom stanju
    const tempBookings = bookingsRef.filter((b) => b.id?.startsWith('temp-'));
    expect(tempBookings.length).toBe(0);
  });
});
