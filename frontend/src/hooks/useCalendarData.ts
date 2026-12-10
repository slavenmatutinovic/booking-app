import { useEffect, useState, useCallback, useMemo } from 'react';

import type { Apartment, ApiBooking } from '../../../shared/index';
import { PALETTE } from '../../../shared/index';

import type { FrontendBooking, SelData, BookingStylesMap, Stats } from '../types/ui';
import { getApartments } from '../api/apartments';
import { getBookings, createBookingApi, createBookingRequest } from '../api/bookings';
import { executeDeleteBooking, executeLogout, executeMoveBooking } from './calendarActions';
import { remoteLogger } from '../utils/remoteLogger';

import { addDaysYMD, nightsBetween, parseYMDString, YMDString } from '../../../shared/dates';
import { toast } from 'react-hot-toast/headless';

function calcBookingStyle(
  b: FrontendBooking,
  days: YMDString[],
  dayW: number,
): { left: number; width: number } | null {
  const first = days[0];
  const last = days[days.length - 1];
  if (!first || !last) return null;

  const cs = b.start < first ? first : b.start;
  const ce = b.end > last ? last : b.end;
  if (cs > last || ce < first) return null;

  const startIdx = nightsBetween(first, cs);
  const span = nightsBetween(cs, ce) + 1;
  const halfCell = dayW / 2;
  const leftPosition = startIdx * dayW + halfCell;
  const visualWidth = span * dayW - dayW;
  return { left: leftPosition, width: visualWidth };
}

// Postojeći interface zadržan bez dodavanja novih
interface UseCalendarDataProps {
  days: YMDString[];
  dayW: number;
  startDate: YMDString;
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

  const fromYMD = days[0] ?? startDate;
  const lastVisibleDay = days[days.length - 1] ?? startDate;
  const toYMD = addDaysYMD(lastVisibleDay, 1);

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
            start: b.startDate,
            end: b.endDate,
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
    const [yearStr, monthStr] = startDate.split('-');
    const year = Number(yearStr);
    const month = Number(monthStr);
    const nextYear = month === 12 ? year + 1 : year;
    const nextMonth = month === 12 ? 1 : month + 1;

    const monthStartYMD = parseYMDString(
      `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`,
    );
    const nextMonthStartYMD = parseYMDString(
      `${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}-01`,
    );

    // Rezervacija koja se završava 1. u mesecu (b.end === monthStartYMD) nije uključena u taj mesec
    const monthBookings = bookings.filter(
      (b) => b.start < nextMonthStartYMD && b.end > monthStartYMD,
    );

    const totalDays = monthBookings.reduce((sum, b) => {
      const cs = b.start < monthStartYMD ? monthStartYMD : b.start;
      const ce = b.end > nextMonthStartYMD ? nextMonthStartYMD : b.end;
      return sum + Math.max(0, nightsBetween(cs, ce));
    }, 0);

    const daysInMonth = nightsBetween(monthStartYMD, nextMonthStartYMD);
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
      setBookingError(null);
      try {
        setIsCreating(true);

        // [NOVO] Ako korisnik nije admin, šalje se javni zahtev za rezervaciju umesto direktne rezervacije
        if (!canEdit) {
          await createBookingRequest({
            apartmentId: selData.aptId,
            guest: formData.guestName,
            email: formData.email,
            phone: formData.phone || null,
            capacity: formData.capacity,
            startDate: selData.startDate,
            endDate: selData.endDate,
            totalPrice,
          });
          toast.success('📬 Zahtev je poslat! Proverite vaš email da biste ga potvrdili.');
          return;
        }

        const newBookingFromServer = await createBookingApi({
          apartmentId: selData.aptId,
          guest: formData.guestName,
          email: formData.email,
          phone: formData.phone || null,
          capacity: formData.capacity,
          startDate: selData.startDate,
          endDate: selData.endDate,
          totalPrice,
        });

        const synchronizedBooking: FrontendBooking = {
          id: newBookingFromServer.id,
          apartmentId: newBookingFromServer.apartmentId,
          guest: newBookingFromServer.guest,
          email: newBookingFromServer.email,
          phone: newBookingFromServer.phone ?? null,
          totalPrice: Number(newBookingFromServer.totalPrice),
          capacity: newBookingFromServer.capacity,
          start: newBookingFromServer.startDate,
          end: newBookingFromServer.endDate,
          color: '#3b82f6',
          isOptimistic: false,
        };
        setBookings((prev) => [...prev, synchronizedBooking]);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Greška pri slanju zahteva';
        setBookingError(msg);
        throw err;
      } finally {
        setIsCreating(false);
      }
    },
    [canEdit],
  );

  const updateBooking = useCallback(
    async (bookingId: string, payload: { startDate: YMDString; endDate: YMDString }) => {
      const currentBooking = bookings.find((b) => b.id === bookingId);
      if (!currentBooking) return;
      setBookingError(null);

      setBookings((prev) =>
        prev.map((b) =>
          b.id === bookingId ? { ...b, start: payload.startDate, end: payload.endDate } : b,
        ),
      );
      try {
        await executeMoveBooking(bookingId, payload.startDate, payload.endDate, setBookings, {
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
