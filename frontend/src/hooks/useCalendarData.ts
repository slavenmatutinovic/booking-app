import { useEffect, useState, useCallback, useMemo } from 'react';
import { differenceInCalendarDays } from 'date-fns';
import type { Apartment, ApiBooking } from '../../../shared/index';
import { PALETTE } from '../../../shared/index';

import type { FrontendBooking, SelData, BookingStylesMap, Stats } from '../types/ui';
import { getApartments } from '../api/apartments';
import { getBookings, createBookingApi } from '../api/bookings';
import { executeDeleteBooking, executeLogout, executeMoveBooking } from './calendarActions';
import { remoteLogger } from '../utils/remoteLogger';
import { parseYMDToUTCDate, dateToYMD, addDaysYMD } from '../utils/dates';

function calcBookingStyle(
  b: FrontendBooking,
  days: Date[],
  dayW: number,
): { left: number; width: number } | null {
  const s = parseYMDToUTCDate(b.start);
  const e = parseYMDToUTCDate(b.end);
  const rawFirst = days[0];
  const rawLast = days[days.length - 1];
  if (!rawFirst || !rawLast) return null;

  const first = parseYMDToUTCDate(dateToYMD(rawFirst));
  const last = parseYMDToUTCDate(dateToYMD(rawLast));

  const cs = s < first ? first : s;
  const ce = e > last ? last : e;
  if (cs > last || ce < first) return null;

  const startIdx = differenceInCalendarDays(cs, first);
  const span = differenceInCalendarDays(ce, cs) + 1;
  const halfCell = dayW / 2;
  const leftPosition = startIdx * dayW + halfCell;
  const visualWidth = span * dayW - dayW;
  return { left: leftPosition, width: visualWidth };
}

// Postojeći interface zadržan bez dodavanja novih
interface UseCalendarDataProps {
  days: Date[];
  dayW: number;
  startDate: Date;
  canEdit: boolean;
  onLogout: () => void;
}

export function useCalendarData({
  days,
  dayW,
  startDate,
  canEdit,
  onLogout,
}: UseCalendarDataProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [apartments, setApartments] = useState<Apartment[]>([]);
  const [bookings, setBookings] = useState<FrontendBooking[]>([]);
  const [bookingError, setBookingError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isCreating, setIsCreating] = useState(false);

  // IZMENJENO (PL-03 / DATE-03): Računanje vidljivog prozora [fromYMD, toYMD) na osnovu prikazanih dana u kalendaru,
  // umesto fiksnog jednog meseca (rešava nestajanje rezervacija na prelazu meseci i pri drag & drop-u)
  const firstVisibleDay = days[0] ?? startDate;
  const lastVisibleDay = days[days.length - 1] ?? startDate;
  const fromYMD = dateToYMD(firstVisibleDay);
  const toYMD = addDaysYMD(dateToYMD(lastVisibleDay), 1);

  const refreshCalendarData = useCallback(
    async (cancelledRef: { current: boolean }): Promise<void> => {
      try {
        setLoading(true);
        setError(null);
        // IZMENJENO: Šalje from i to (poluotvoreni interval) umesto startMonth i endMonth
        const [aptData, firstPageEnvelope] = await Promise.all([
          getApartments(),
          getBookings({
            from: fromYMD,
            to: toYMD,
            limit: 500,
          }),
        ]);
        if (cancelledRef.current) return;

        let rawBookings: ApiBooking[] = firstPageEnvelope?.bookings || [];
        let nextCursor = firstPageEnvelope?.nextCursor;

        while (nextCursor && !cancelledRef.current) {
          const nextPageEnvelope = await getBookings({
            from: fromYMD,
            to: toYMD,
            cursor: nextCursor,
            limit: 500,
          });
          if (nextPageEnvelope?.bookings) {
            rawBookings = [...rawBookings, ...nextPageEnvelope.bookings];
          }
          nextCursor = nextPageEnvelope?.nextCursor;
        }
        if (cancelledRef.current) return;

        // IZMENJENO: Sortiranje po YYYY-MM-DD stringovima umesto parsiranja Date objekata
        const sortedRawBookings = [...rawBookings].sort((a, b) =>
          a.startDate.localeCompare(b.startDate),
        );

        const apartmentColorCounters = new Map<string, number>();
        const formattedBookings: FrontendBooking[] = sortedRawBookings.map((b) => {
          const currentColorIdx = apartmentColorCounters.get(b.apartmentId) ?? 0;
          apartmentColorCounters.set(b.apartmentId, currentColorIdx + 1);
          const color = PALETTE[currentColorIdx % PALETTE.length] ?? '#4f46e5';

          return {
            id: b.id,
            apartmentId: b.apartmentId,
            // IZMENJENO: Server sada uvek vraća čist YYYY-MM-DD format
            start: b.startDate.slice(0, 10),
            end: b.endDate.slice(0, 10),
            guest: b.guest || 'Gost',
            email: b.email,
            phone: b.phone ?? null,
            color,
            totalPrice: Number(b.totalPrice),
            capacity: b.capacity,
          };
        });

        setApartments(aptData ?? []);
        setBookings(formattedBookings);
      } catch (err) {
        if (!cancelledRef.current) {
          setError(err instanceof Error ? err.message : 'Greška pri učitavanju');
        }
      } finally {
        if (!cancelledRef.current) setLoading(false);
      }
    },
    [fromYMD, toYMD],
  );

  useEffect(() => {
    const status = { current: false };
    Promise.resolve().then(() => {
      if (!status.current) {
        void refreshCalendarData(status);
      }
    });
    return () => {
      status.current = true;
    };
  }, [refreshCalendarData]);

  const bookingStyles = useMemo<BookingStylesMap>(() => {
    const map: BookingStylesMap = {};
    bookings.forEach((b) => {
      const style = calcBookingStyle(b, days, dayW);
      if (style) map[b.id] = style;
    });
    return map;
  }, [bookings, days, dayW]);

  const stats = useMemo<Stats>(() => {
    const referenceDate = new Date(startDate);
    const ms = new Date(
      Date.UTC(referenceDate.getUTCFullYear(), referenceDate.getUTCMonth(), 1, 0, 0, 0, 0),
    );
    const me = new Date(
      Date.UTC(referenceDate.getUTCFullYear(), referenceDate.getUTCMonth() + 1, 0, 23, 59, 59, 999),
    );
    const monthBookings = bookings.filter((b) => {
      const s = parseYMDToUTCDate(b.start);
      const e = parseYMDToUTCDate(b.end);
      return s <= me && e >= ms;
    });
    const totalDays = monthBookings.reduce((sum, b) => {
      const s = parseYMDToUTCDate(b.start);
      const e = parseYMDToUTCDate(b.end);
      const cs = s < ms ? ms : s;
      const ce = e > me ? me : e;
      const diffTime = Math.abs(ce.getTime() - cs.getTime());
      const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
      return sum + diffDays;
    }, 0);
    const daysInMonth = me.getUTCDate();
    const safeApartmentsCount = apartments?.length || 0;
    const totalSlots = daysInMonth * safeApartmentsCount;
    return {
      count: monthBookings.length,
      occupancy: totalSlots > 0 ? Math.round((totalDays / totalSlots) * 100) : 0,
    };
  }, [bookings, startDate, apartments]);

  const createBooking = useCallback(
    async (
      formData: { guestName: string; email: string; phone: string; capacity: number },
      selData: SelData | null,
      totalPrice: number,
    ): Promise<void> => {
      if (!selData) throw new Error('Nije odabran period na kalendaru.');
      try {
        // IZMENJENO (DATE-08): Korišćenje formatDate umesto toISOString().split('T')[0] (sprečava UTC pomeraj za 1 dan unazad)
        const stringStartDate =
          selData.startDate instanceof Date
            ? dateToYMD(selData.startDate)
            : String(selData.startDate).slice(0, 10);
        const stringEndDate =
          selData.endDate instanceof Date
            ? dateToYMD(selData.endDate)
            : String(selData.endDate).slice(0, 10);
        setIsCreating(true);

        const newBookingFromServer = await createBookingApi({
          apartmentId: selData.aptId,
          guest: formData.guestName,
          email: formData.email,
          phone: formData.phone || null,
          capacity: formData.capacity,
          startDate: stringStartDate,
          endDate: stringEndDate,
          totalPrice,
        });

        // IZMENJENO: Strogo tipizirano mapiranje bez "as unknown as FrontendBooking"
        const synchronizedBooking: FrontendBooking = {
          id: newBookingFromServer.id,
          apartmentId: newBookingFromServer.apartmentId,
          guest: newBookingFromServer.guest,
          email: newBookingFromServer.email,
          phone: newBookingFromServer.phone ?? null,
          totalPrice: Number(newBookingFromServer.totalPrice),
          capacity: newBookingFromServer.capacity,
          start: newBookingFromServer.startDate.slice(0, 10),
          end: newBookingFromServer.endDate.slice(0, 10),
          color: '#3b82f6',
          isOptimistic: false,
        };
        setBookings((prev) => [...prev, synchronizedBooking]);
      } finally {
        setIsCreating(false);
      }
    },
    [],
  );

  const updateBooking = useCallback(
    async (bookingId: string, payload: { startDate: string; endDate: string }) => {
      const currentBooking = bookings.find((b) => b.id === bookingId);
      if (!currentBooking) return;
      setBookingError(null);
      const newStartDay = payload.startDate.slice(0, 10);
      const newEndDay = payload.endDate.slice(0, 10);

      setBookings((prev) =>
        prev.map((b) => (b.id === bookingId ? { ...b, start: newStartDay, end: newEndDay } : b)),
      );

      try {
        await executeMoveBooking(bookingId, newStartDay, newEndDay, setBookings, {
          originalStart: currentBooking.start,
          originalEnd: currentBooking.end,
        });
        remoteLogger({
          level: 'info',
          message: 'Rezervacija uspešno pomerena i sinhronizovana.',
          errorDetails: { bookingId },
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Greška pri pomeranju rezervacije';
        setBookingError(msg);
        remoteLogger({
          level: 'error',
          message: 'Neuspešna mrežna sinhronizacija pomeranja',
          errorDetails: { bookingId, msg },
        });
        throw err;
      }
    },
    [bookings],
  );

  const deleteBooking = useCallback(
    async (id: string) => {
      if (!canEdit || isDeleting) return;
      setBookingError(null);
      setIsDeleting(true);
      try {
        await executeDeleteBooking(id, setBookings);
        remoteLogger({ level: 'info', message: 'Rezervacija obrisana', errorDetails: { id } });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Greška pri brisanju';
        setBookingError(msg);
        remoteLogger({ level: 'error', message: 'Neuspešno brisanje', errorDetails: { id, msg } });
      } finally {
        setIsDeleting(false);
      }
    },
    [canEdit, isDeleting],
  );

  const handleLogoutClick = async () => {
    try {
      await executeLogout();
    } catch (err) {
      remoteLogger({ level: 'error', message: 'Neuspešno odjavljivanje', errorDetails: { err } });
    } finally {
      onLogout();
    }
  };

  return {
    apartments,
    bookings,
    loading,
    error,
    setBookings,
    createBooking,
    deleteBooking,
    updateBooking,
    handleLogoutClick,
    bookingError,
    isDeleting,
    isCreating,
    bookingStyles,
    stats,
  };
}
