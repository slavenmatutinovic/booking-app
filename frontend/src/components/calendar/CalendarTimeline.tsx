// =============================================================================
// 📆 frontend/src/components/calendar/CalendarTimeline.tsx
// =============================================================================
//
// Timeline: header sa datumima + redovi po apartmanu.
//
// Odgovornosti:
//   - Prikazuje header (datumi)
//   - Renderuje "danas" liniju
//   - Iterira apartmane → TimelineRow po apartmanu
//   - Prosleđuje scroll event gore u roditeljsku komponentu
// =============================================================================

import React, { forwardRef, useMemo } from 'react';
import { isSameMonth } from 'date-fns';
import type { Apartment } from '../../../../shared/index';
import type {
  FrontendBooking,
  DraggingState,
  SelectionState,
  BookingStylesMap,
} from '../../types/ui';
import { TimelineRow } from './TimelineRow';
import { dateToYMD, todayYMD, formatDisplayDate } from '../../utils/dates';

// =============================================================================
// 🔒 STABILNA PRAZNA LISTA (module-level singleton)
// =============================================================================
//
// ZAŠTO OVO POSTOJI?
//
// Apartman bez rezervacija mora da dobije PRAZAN NIZ kao prop.
// Ako bismo pisali `map.get(apt.id) ?? []`, taj `[]` bi bio NOVA referenca
// pri svakom renderu → React bi mislio da se prop promenio → red se
// nepotrebno re-renderuje (i memo() bi bio beskoristan).
//
// Object.freeze je zaštitni pojas: niz je deljen između svih praznih redova,
// pa svaka slučajna mutacija (.push/.splice) mora da pukne odmah, a ne da
// tiho pokvari ostale redove.
//
// NAPOMENA: `readonly` u tipu je namerni signal TypeScript-u da se niz
// sme samo čitati. TimelineRow ionako samo iterira (map/some), ne mutira.
const EMPTY_BOOKINGS: readonly FrontendBooking[] = Object.freeze([]);

interface CalendarTimelineProps {
  days: Date[];
  startDate: Date;
  apartments: Apartment[];
  bookings: FrontendBooking[];
  bookingStyles: BookingStylesMap;
  dayW: number;
  selection: SelectionState | null;
  setSelection: React.Dispatch<React.SetStateAction<SelectionState | null>>;
  isSelecting: boolean;
  setIsSelecting: (v: boolean) => void;
  dragging: DraggingState | null;
  setDragging: (s: DraggingState | null) => void;
  dragValid: boolean;
  hoveredId: string | null;
  setHoveredId: (id: string | null) => void;
  canEdit: boolean;
  isGuest: boolean;
  deleteBooking: (id: string) => void | Promise<void>; // ✅ Zadržano za brisanje traka
  isDeleting: boolean; // ✅ Zadržano za brisanje traka

  setScrollLeft: (v: number) => void;
}

export const CalendarTimeline = forwardRef<HTMLDivElement, CalendarTimelineProps>(
  function CalendarTimeline(props, ref) {
    const {
      days,
      startDate,
      apartments,
      bookings,
      bookingStyles,
      dayW,
      selection,
      setSelection,
      isSelecting,
      setIsSelecting,
      dragging,
      setDragging,
      dragValid,
      hoveredId,
      setHoveredId,
      canEdit,
      isGuest,
      deleteBooking, // ✅ Pokupljeno iz props
      isDeleting, // ✅ Pokupljeno iz props
      setScrollLeft,
    } = props;

    const bookingsByApartment = useMemo(() => {
      const map = new Map<string, FrontendBooking[]>();

      for (const b of bookings) {
        const existing = map.get(b.apartmentId);
        if (existing) {
          // Grupa već postoji → samo dodaj (bez alokacije novog niza)
          existing.push(b);
        } else {
          // Prva rezervacija za ovaj apartman → kreiraj grupu
          map.set(b.apartmentId, [b]);
        }
      }

      return map;
    }, [bookings]);

    // Indeks "danas" kolone za vertikalnu liniju
    const todayStr = todayYMD();
    const todayIdx = useMemo(
      () => days.findIndex((d) => dateToYMD(d) === todayStr),
      [days, todayStr],
    );

    if (import.meta.env.DEV) {
      const grouped = [...bookingsByApartment.values()].reduce((s, a) => s + a.length, 0);
      console.assert(
        grouped === bookings.length,
        `[FIX-10] Izgubljene rezervacije! ${grouped} !== ${bookings.length}`,
      );
    }

    return (
      <div
        ref={ref}
        className="timeline"
        onScroll={(e) => setScrollLeft(e.currentTarget.scrollLeft)}
      >
        {/* ── Header: datumi ──────────────────────────────────────────── */}
        <div className="timeline-header">
          {days.map((day, i) => {
            const dayYMD = dateToYMD(day);
            const isT = dayYMD === todayStr;
            const inMonth = isSameMonth(day, startDate);
            return (
              <div key={i} className={`day-header${isT ? ' today' : ''}`}>
                <span className={`day-number${isT ? ' today' : ''}${!inMonth ? ' outside' : ''}`}>
                  {formatDisplayDate(dayYMD, { day: 'numeric' })}
                </span>
                <span className={`day-name${isT ? ' today' : ''}${!inMonth ? ' outside' : ''}`}>
                  {formatDisplayDate(dayYMD, { weekday: 'short' })}
                </span>
              </div>
            );
          })}
        </div>

        {/* ── Redovi ──────────────────────────────────────────────────── */}
        <div className="rows">
          {/* Linija "danas" */}
          {todayIdx >= 0 && (
            <div className="today-line" style={{ left: todayIdx * dayW + dayW / 2 }} />
          )}

          {apartments.map((apt) => {
            // Samo ID hoverovane trake AKO pripada ovom redu, inače null
            const rowHoveredId =
              hoveredId && bookingsByApartment.get(apt.id)?.some((b) => b.id === hoveredId)
                ? hoveredId
                : null;

            // Selekcija je relevantna samo za jedan apartman
            const rowSelection = selection?.apartmentId === apt.id ? selection : null;

            // Drag je relevantan samo za jedan apartman
            const rowDragging = dragging?.apartmentId === apt.id ? dragging : null;

            return (
              <TimelineRow
                key={apt.id}
                apt={apt}
                days={days}
                dayW={dayW}
                bookings={bookingsByApartment.get(apt.id) ?? EMPTY_BOOKINGS}
                bookingStyles={bookingStyles}
                selection={rowSelection}
                setSelection={setSelection}
                isSelecting={isSelecting}
                setIsSelecting={setIsSelecting}
                dragging={rowDragging}
                setDragging={setDragging}
                dragValid={rowDragging ? dragValid : true}
                hoveredId={rowHoveredId}
                setHoveredId={setHoveredId}
                canEdit={canEdit}
                isGuest={isGuest}
                deleteBooking={deleteBooking} // ✅ Prosleđeno u TimelineRow
                isDeleting={isDeleting} // ✅ Prosleđeno u TimelineRow
              />
            );
          })}
        </div>
      </div>
    );
  },
);
