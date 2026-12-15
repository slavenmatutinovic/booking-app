// frontend/src/hooks/useDragDrop.ts
import { useState, useCallback, useEffect, useRef } from 'react';
import type { DraggingState, FrontendBooking } from '../types/ui';
import { remoteLogger } from '../utils/remoteLogger';

import { Apartment } from '../../../shared';
import { calculateStayPriceShared } from '../../../shared/pricing';
import { addDaysYMD, intervalsOverlap, nightsBetween, YMDString } from '../../../shared/dates';

interface UseDragDropProps {
  canEdit: boolean;
  dayW: number;
  days: YMDString[];
  bookings: FrontendBooking[];
  apartments: Apartment[];
  onBookingUpdate: (
    bookingId: string,
    payload: { startDate: YMDString; endDate: YMDString },
  ) => Promise<void>;
}

// ═══════════════════════════════════════════════════════════════════════════════
// ✅ GLAVNI HOOK - sa eksplicitnom tipizacijom
// ═══════════════════════════════════════════════════════════════════════════════
export const useDragDrop = ({
  canEdit,
  dayW,
  bookings,
  onBookingUpdate,
  apartments,
}: UseDragDropProps) => {
  // ═════════════════════════════════════════════════════════════════════════
  // ✅ STATE - sa eksplicitnim tipovima
  // ═════════════════════════════════════════════════════════════════════════
  const [dragging, setDragging] = useState<DraggingState | null>(null);
  const [dragValid, setDragValid] = useState<boolean>(true);
  const [dragStatus, setDragStatus] = useState<{ valid: boolean; shift: number }>({
    valid: true,
    shift: 0,
  });

  // ═════════════════════════════════════════════════════════════════════════
  // ✅ REF za state (izbegava stale closure u event listenerima)
  // ═════════════════════════════════════════════════════════════════════════
  const stateRef = useRef({ dragging, dragValid, dragStatus, bookings, apartments });

  useEffect(() => {
    stateRef.current = { dragging, dragValid, dragStatus, bookings, apartments };
  }, [dragging, dragValid, dragStatus, bookings, apartments]);
  // ═════════════════════════════════════════════════════════════════════════
  // ✅ startDrag funkcija
  // ═════════════════════════════════════════════════════════════════════════
  const startDrag = useCallback(
    (
      // 🛡️ REŠENJE: Govorimo kompajleru da nam live preview tekstovi i cena ne trebaju na samom startu
      initialState: Omit<DraggingState, 'currentStartStr' | 'currentEndStr' | 'currentLivePrice'>,
    ) => {
      if (!canEdit) return;

      // ═════════════════════════════════════════════════════════════════════════
      // ✅ INICIJALIZACIJA: Postavljamo i state i ref
      // ═════════════════════════════════════════════════════════════════════════
      setDragging({
        ...initialState,
        currentStart: initialState.originalStart,
        currentEnd: initialState.originalEnd,
        currentLivePrice: 0, // Početna cena pre pomeranja miša
      });

      setDragValid(true);
    },
    [canEdit],
  );
  // ═════════════════════════════════════════════════════════════════════════
  // ✅ GLAVNI useEffect za mouse evente
  // ═════════════════════════════════════════════════════════════════════════
  useEffect(() => {
    const handleGlobalMouseMove = (e: MouseEvent) => {
      const {
        dragging: curDrag,
        dragStatus: curStatus,
        bookings: curBookings,
        apartments: curApartments,
      } = stateRef.current;

      if (!curDrag) return;

      const deltaX = e.clientX - curDrag.startX;
      const daysShifted = Math.round(deltaX / dayW);

      document.documentElement.style.setProperty('--drag-offset-x', `${deltaX}px`);

      // 2. Add the shift offset using safe string math
      const newStartStr = addDaysYMD(curDrag.originalStart, daysShifted);
      const newEndStr = addDaysYMD(curDrag.originalEnd, daysShifted);

      let isValid = true;

      // 3. Scan active booking items for overlaps
      for (const b of curBookings) {
        if (b.apartmentId !== curDrag.apartmentId) continue;
        if (b.id === curDrag.bookingId) continue;

        if (
          intervalsOverlap(
            { startDate: newStartStr, endDate: newEndStr },
            { startDate: b.start, endDate: b.end },
          )
        ) {
          isValid = false;
          break;
        }
      }

      if (import.meta.env.DEV) {
        console.log('[DRAG DIAGNOSTICS - OVERLAP CHECK]', {
          daysShifted,
          calculatedValid: isValid,
          targetStart: newStartStr,
          targetEnd: newEndStr,
        });
      }

      // ═════════════════════════════════════════════════════════════════════
      // ✅ KALKULACIJA CENE (izvan uslova - uvek se računa)
      // ═════════════════════════════════════════════════════════════════════
      let dynamicPrice = 0;
      const currentApartment = curApartments.find((a: Apartment) => a.id === curDrag.apartmentId);

      if (currentApartment) {
        try {
          const calculatedDiffDays = nightsBetween(newStartStr, newEndStr);

          // 3. Prosleđujemo u shared kalkulator koristeći ispravan 'curDrag' objekt
          dynamicPrice = calculateStayPriceShared({
            rates: currentApartment.rates ?? [],
            startDateInput: newStartStr,
            totalNights: calculatedDiffDays,
            // Koristimo curDrag umesto draggingState jer tvoj hook tako naziva ovo stanje
            bookingCapacity: Number(curDrag.capacity),
            returnBreakdown: false,
          }) as number;
        } catch {
          // Ako se prevuče van sezone, cena pada na 0 i sprečava crash interfejsa
          dynamicPrice = 0;
        }
      }

      // ═════════════════════════════════════════════════════════════════════════
      // ✅ STATE SE MENJA SAMO KADA SE daysShifted PROMENI
      // ═════════════════════════════════════════════════════════════════════════

      if (daysShifted !== curStatus.shift || isValid !== curStatus.valid) {
        setDragStatus({
          shift: daysShifted,
          valid: isValid,
        });

        // ═════════════════════════════════════════════════════════════════════
        // ✅ STATE UPDATE: Samo kada se shift promeni
        // ═════════════════════════════════════════════════════════════════════
        setDragging({
          ...curDrag,
          currentStart: newStartStr,
          currentEnd: newEndStr,
          currentLivePrice: dynamicPrice, // Assigned and safely consumed here
        });
        setDragValid(isValid);
      }
    };

    const handleGlobalMouseUp = async (e: MouseEvent) => {
      const {
        dragging: curDrag,
        bookings: curBookings,
        apartments: curApartments,
      } = stateRef.current;
      if (!curDrag) return;

      const daysShifted = Math.round((e.clientX - curDrag.startX) / dayW);
      const startDate = addDaysYMD(curDrag.originalStart, daysShifted);
      const endDate = addDaysYMD(curDrag.originalEnd, daysShifted);

      document.documentElement.style.removeProperty('--drag-offset-x');
      setDragging(null);
      setDragStatus({ valid: true, shift: 0 });

      if (daysShifted === 0) return;

      // IZMENA: ne čitamo dragValid iz ref-a. Računamo sudar ovde, na datumima u trenutku puštanja.
      let overlaps = false;
      for (const b of curBookings) {
        if (b.apartmentId !== curDrag.apartmentId) continue;
        if (b.id === curDrag.bookingId) continue;
        if (
          intervalsOverlap(
            { startDate: startDate, endDate: endDate },
            { startDate: b.start, endDate: b.end },
          )
        ) {
          overlaps = true;
          break;
        }
      }

      // IZMENA: quoted je samo lokalna cena, ne nova funkcija.
      // null = apartman nema rates, pomeranje ide dalje kao i do sada.
      // 0 = rates postoje, ali calculateStayPriceShared baci grešku (nema sezone) i pomeranje se ne šalje.
      let quoted: number | null = null;
      const currentApartment = curApartments.find((a) => a.id === curDrag.apartmentId);
      if (currentApartment?.rates?.length) {
        try {
          quoted = calculateStayPriceShared({
            rates: currentApartment.rates,
            startDateInput: startDate,
            totalNights: nightsBetween(startDate, endDate),
            bookingCapacity: Number(curDrag.capacity),
            returnBreakdown: false,
          }) as number;
        } catch {
          quoted = 0;
        }
      }

      if (!overlaps && daysShifted !== 0 && quoted !== 0) {
        try {
          await onBookingUpdate(curDrag.bookingId, {
            startDate: startDate,
            endDate: endDate,
          });
        } catch (err) {
          remoteLogger({
            level: 'error',
            message: '❌ updateBooking — greška pri upisu',
            errorDetails: { err },
          });
        }
      }
    };

    if (dragging) {
      window.addEventListener('mousemove', handleGlobalMouseMove);
      window.addEventListener('mouseup', handleGlobalMouseUp);
    }

    return () => {
      window.removeEventListener('mousemove', handleGlobalMouseMove);
      window.removeEventListener('mouseup', handleGlobalMouseUp);
    };
  }, [dragging, dayW, onBookingUpdate]);

  return {
    dragging,
    dragValid: dragging ? dragValid : true,
    startDrag,
  };
};
