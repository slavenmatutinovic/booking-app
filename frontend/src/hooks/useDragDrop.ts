// frontend/src/hooks/useDragDrop.ts
import { useState, useCallback, useEffect, useRef } from 'react';
import type { DraggingState, FrontendBooking } from '../types/ui';
import { remoteLogger } from '../utils/remoteLogger';

import { Apartment } from '../../../shared';
import { calculateStayPriceShared } from '../../../shared/pricing';

interface UseDragDropProps {
  canEdit: boolean;
  dayW: number;
  days: Date[];
  bookings: FrontendBooking[];
  apartments: Apartment[];
  onBookingUpdate: (
    bookingId: string,
    payload: { startDate: string; endDate: string },
  ) => Promise<void>;
}

// ═══════════════════════════════════════════════════════════════════════════════
// ✅ Helper funkcije
// ═══════════════════════════════════════════════════════════════════════════════

// 🟢 Helper: Safely converts any input into a clean "YYYY-MM-DD" text segment without timezone shifts
function toDashString(dateInput: string | Date): string {
  if (typeof dateInput === 'string') {
    // If it's already an ISO string format, slice out the date part directly
    if (dateInput.includes('T')) {
      return dateInput.split('T')[0];
    }
    return dateInput;
  }

  const year = dateInput.getFullYear();
  const month = String(dateInput.getMonth() + 1).padStart(2, '0');
  const day = String(dateInput.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

// 🟢 Helper: Shifts a clean "YYYY-MM-DD" text string up or down using strict UTC boundaries
function shiftDateString(dateStr: string, daysToShift: number): string {
  const [year, month, day] = dateStr.split('-').map(Number);
  // Instantiate using UTC values to isolate the object from browser clock variations
  const utcDate = new Date(Date.UTC(year, month - 1, day));
  utcDate.setUTCDate(utcDate.getUTCDate() + daysToShift);

  const rYear = utcDate.getUTCFullYear();
  const rMonth = String(utcDate.getUTCMonth() + 1).padStart(2, '0');
  const rDay = String(utcDate.getUTCDate()).padStart(2, '0');
  return `${rYear}-${rMonth}-${rDay}`;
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

      const startStr = toDashString(initialState.originalStart);
      const endStr = toDashString(initialState.originalEnd);

      // ═════════════════════════════════════════════════════════════════════════
      // ✅ INICIJALIZACIJA: Postavljamo i state i ref
      // ═════════════════════════════════════════════════════════════════════════
      setDragging({
        ...initialState,
        currentStartStr: startStr,
        currentEndStr: endStr,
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

      // 1. Get clean base strings from the current dragged object
      const originalStartStr = toDashString(curDrag.originalStart);
      const originalEndStr = toDashString(curDrag.originalEnd);

      // 2. Add the shift offset using safe string math
      const newStartStr = shiftDateString(originalStartStr, daysShifted);
      const newEndStr = shiftDateString(originalEndStr, daysShifted);

      let isValid = true;

      // 3. Scan active booking items for overlaps
      for (const b of curBookings) {
        if (b.apartmentId !== curDrag.apartmentId) continue;
        if (b.id === curDrag.bookingId) continue;

        const bStartStr = toDashString(b.start);
        const bEndStr = toDashString(b.end);

        // Standard range check formula using clean string comparisons
        const hasOverlap = newStartStr < bEndStr && newEndStr > bStartStr;

        if (hasOverlap) {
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
          // 1. Pretvaramo tvoja dva stringa u Date objekte
          const startObj = new Date(newStartStr);
          const endObj = new Date(newEndStr);

          // 2. Računamo razliku u danima (broj noćenja)
          const calculatedDiffDays = Math.ceil(
            (endObj.getTime() - startObj.getTime()) / (1000 * 60 * 60 * 24),
          );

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
          currentStartStr: newStartStr,
          currentEndStr: newEndStr,
          currentLivePrice: dynamicPrice, // Assigned and safely consumed here
        });
        setDragValid(isValid);
      }
    };

    const handleGlobalMouseUp = async (e: MouseEvent) => {
      const { dragging: curDrag, dragValid: currentDragValid } = stateRef.current;
      if (!curDrag) return;

      const deltaX = e.clientX - curDrag.startX;
      const daysShifted = Math.round(deltaX / dayW);

      document.documentElement.style.removeProperty('--drag-offset-x');

      setDragging(null);
      setDragStatus({ valid: true, shift: 0 });

      // Save changes to the database only if the placement is valid and has shifted
      if (currentDragValid && daysShifted !== 0) {
        const originalStartStr = toDashString(curDrag.originalStart);
        const originalEndStr = toDashString(curDrag.originalEnd);

        const finalStartStr = shiftDateString(originalStartStr, daysShifted);
        const finalEndStr = shiftDateString(originalEndStr, daysShifted);

        // Build clean ISO string payloads with the time forced to midnight UTC
        const payload = {
          startDate: `${finalStartStr}T00:00:00.000Z`,
          endDate: `${finalEndStr}T00:00:00.000Z`,
        };

        try {
          await onBookingUpdate(curDrag.bookingId, payload);
        } catch (err) {
          remoteLogger({
            level: 'error',
            message: '❌ updateApartment — greška pri upisu',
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
