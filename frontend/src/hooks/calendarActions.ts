import type { Dispatch, SetStateAction } from 'react';
import type { FrontendBooking, SelData } from '../types/ui';
import { PALETTE, UpdateBookingPayload } from '../../../shared/index';
import { dateToYMD, parseYMDToUTCDate, isValidYMD, YMDString } from '../../../shared/dates';
import { logoutUser } from '../api/auth';
import {
  updateBooking as apiUpdate,
  deleteBooking as apiDelete,
  createBookingRequest,
  createBookingApi,
} from '../api/bookings';
import toast from 'react-hot-toast';
// =============================================================================
// 🧮 UTILITY
// =============================================================================

/**
 * Pomoćna funkcija koja osigurava čist YYYY-MM-DD format bez obzira da li je
 * ulaz Date objekat, čist YYYY-MM-DD string ili pun ISO string.
 */
function normalizeToYMD(value: Date | string): YMDString {
  if (value instanceof Date) {
    return dateToYMD(value);
  }
  const datePart = value.slice(0, 10);
  if (!isValidYMD(datePart)) {
    throw new Error(`Neispravan format datuma: ${value}`);
  }
  return datePart as YMDString;
}
/**
 * Provjera vremenskog preklapanja dvije rezervacije (inkluzivno).
 * Poziva se i tokom drag-a (vizuelna provjera) i pri kreiranju (sigurnosna).
 */
export function bookingsConflict(
  a: Pick<FrontendBooking, 'start' | 'end'>,
  b: FrontendBooking,
): boolean {
  const as = parseYMDToUTCDate(a.start),
    ae = parseYMDToUTCDate(a.end);
  const bs = parseYMDToUTCDate(b.start),
    be = parseYMDToUTCDate(b.end);
  return as < be && ae > bs;
}

// =============================================================================
// ✅ KREIRANJE / ZAHTEV
// =============================================================================

interface CreateBookingArgs {
  aptId: string;
  guestName: string;
  email: string;
  phone: string;
  selData: SelData | null;
  totalPrice: number;
  bookings: FrontendBooking[];
  setBookings: Dispatch<SetStateAction<FrontendBooking[]>>;
  setSelection: (v: null) => void;
  isAdmin: boolean;
  capacity: number;
}

export const executeCreateBooking = async ({
  aptId,
  guestName,
  email,
  phone,
  selData,
  totalPrice,
  bookings,
  setBookings,
  setSelection,
  isAdmin,
  capacity,
}: CreateBookingArgs): Promise<void> => {
  if (!guestName.trim() || !selData) return;

  let startYMD: YMDString;
  let endYMD: YMDString;

  try {
    startYMD = normalizeToYMD(selData.startDate);
    endYMD = normalizeToYMD(selData.endDate);
  } catch {
    toast.error('Greška: Neispravan format izabranih datuma.');
    return;
  }

  // Lokalna provjera konflikta (server je pravi čuvar — ovo je UX)
  const hasConflict = bookings.some(
    (b) => b.apartmentId === aptId && bookingsConflict({ start: startYMD, end: endYMD }, b),
  );
  if (hasConflict) {
    toast.error('Izabrani termin je zauzet!');
    return;
  }

  // Optimistički temp booking
  const tempId = `temp-${Date.now()}`;
  const tempBooking: FrontendBooking = {
    id: tempId,
    apartmentId: aptId,
    start: startYMD,
    end: endYMD,
    guest: guestName.trim(),
    email,
    color: PALETTE[bookings.length % PALETTE.length],
    isOptimistic: true,
    totalPrice: 0,
    capacity: 2,
  };

  setBookings((prev) => [...prev, tempBooking]);
  setSelection(null);

  try {
    // 🔒 REŠENJE: Koristimo formatDate da izvučemo čist "YYYY-MM-DD" string
    // i ručno mu lepimo fiksnu UTC ponoć. Vremenska zona više ne može da pomeri datum unazad!
    const finalStartDateStr = `${startYMD}T00:00:00.000Z`;
    const finalEndDateStr = `${endYMD}T00:00:00.000Z`;
    const bookingCapacityNumber = Number(capacity);

    if (isAdmin) {
      const created = await createBookingApi({
        apartmentId: aptId,
        guest: guestName.trim(),
        startDate: finalStartDateStr,
        endDate: finalEndDateStr,
        email: email.trim(),
        phone: phone.trim() || null,
        capacity: bookingCapacityNumber,
        totalPrice: totalPrice, // Backend će izračunati pravu cenu na osnovu datuma i kapaciteta, frontend šalje 0 kao placeholder
      });

      // Tvoj postojeći kod za ažuriranje lokalnog stanja rezervacija
      setBookings((prev) =>
        prev.map((b) => (b.id === tempId ? { ...b, id: created.id, isOptimistic: false } : b)),
      );
    } else {
      // 🌍 GOST / VIEWER: Pošto korisnik nije admin, šaljemo na našu novu javnu rutu!
      await createBookingRequest({
        apartmentId: aptId,
        guest: guestName.trim(),
        startDate: finalStartDateStr,
        endDate: finalEndDateStr,
        email: email.trim(),
        phone: phone.trim() || null,
        capacity: bookingCapacityNumber,
        totalPrice: totalPrice, // Backend će izračunati pravu cenu na osnovu datuma i kapaciteta, frontend šalje 0 kao placeholder
      });

      // 🧹 Pošto je ovo samo zahtev koji čeka odobrenje, sklanjamo privremenu traku sa kalendara
      setBookings((prev) => prev.filter((b) => b.id !== tempId));

      // Obaveštavamo gosta o uspehu
      toast.success('📬 Vaš zahtev je uspešno prosleđen adminu na odobrenje!');
    }

    // Zatvaramo modal resetovanjem selekcije na klijentu
    setSelection(null);
  } catch (err) {
    // Rollback
    setBookings((prev) => prev.filter((b) => b.id !== tempId));
    toast.error(err instanceof Error ? err.message : 'Greška pri kreiranju rezervacije');
    throw err; // Propagiraj grešku naniže (hook je hvata i prikazuje)
  }
};

// =============================================================================
// 🖱️  POMERANJE (DRAG & DROP)
// =============================================================================

interface MoveBookingFallback {
  originalStart: string;
  originalEnd: string;
}

export const executeMoveBooking = async (
  bookingId: string,
  newStart: string,
  newEnd: string,
  setBookings: Dispatch<SetStateAction<FrontendBooking[]>>,
  fallback: MoveBookingFallback,
): Promise<void> => {
  let cleanStart: string;
  let cleanEnd: string;

  try {
    cleanStart = normalizeToYMD(newStart);
    cleanEnd = normalizeToYMD(newEnd);
  } catch {
    toast.error('Greška: Kalendar je vratio nevalidan format datuma.');
    return;
  }

  // Sklapamo čiste ISO stringove sa tvojim ispravnim hotelskim ponoćnim sufiksom
  const isoStartString = `${cleanStart}T00:00:00.000Z`;
  const isoEndString = `${cleanEnd}T00:00:00.000Z`;

  try {
    const payload: UpdateBookingPayload = {
      startDate: isoStartString,
      endDate: isoEndString,
    };
    // Šaljemo ISO stringove direktno u API — bez Date objekata, bez timezone problema
    await apiUpdate(bookingId, payload);
  } catch (err) {
    setBookings((prev) =>
      prev.map((b) =>
        b.id !== bookingId ? b : { ...b, start: fallback.originalStart, end: fallback.originalEnd },
      ),
    );
    toast.error(err instanceof Error ? err.message : 'Greška pri pomeranju rezervacije');
    throw err;
  }
};

// =============================================================================
// 🗑️  BRISANJE (SOFT DELETE)
// =============================================================================

export const executeDeleteBooking = async (
  id: string,
  setBookings: Dispatch<SetStateAction<FrontendBooking[]>>,
): Promise<void> => {
  let backup: FrontendBooking | undefined;

  setBookings((prev) => {
    backup = prev.find((b) => b.id === id);
    return prev.filter((b) => b.id !== id);
  });

  try {
    await apiDelete(id);
  } catch (err) {
    if (backup) setBookings((prev) => [...prev, backup!]);
    throw err;
  }
};

// =============================================================================
// 🚪 ODJAVA
// =============================================================================

export const executeLogout = async (): Promise<boolean> => logoutUser();
