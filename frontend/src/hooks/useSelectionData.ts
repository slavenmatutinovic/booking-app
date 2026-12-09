import { useMemo } from 'react';

import type { SelectionState, SelData } from '../types/ui';
import type { Apartment } from '../../../shared/index';
import { addDaysYMD, nightsBetween, YMDString } from '../../../shared/dates';

// Postojeći interface zadržan bez dodavanja novih
interface UseSelectionDataProps {
  selection: SelectionState | null;
  days: YMDString[];
  dayW: number;
  apartments: Apartment[];
}

export function useSelectionData({
  selection,
  days,
  dayW,
  apartments,
}: UseSelectionDataProps): SelData | null {
  return useMemo<SelData | null>(() => {
    if (!selection) return null;
    const lo = Math.min(selection.startIndex, selection.endIndex);
    const hi = Math.max(selection.startIndex, selection.endIndex);

    // IZMENJENO (PL-13, PL-14): Selekcija od dana lo do dana hi predstavlja (hi - lo) noćenja.
    // Ako korisnik klikne samo na jedan dan (lo === hi), podrazumeva se minimum 1 noćenje (do sutradan).
    const effectiveEndIdx = hi === lo ? lo + 1 : hi;
    const sd = days[lo];
    if (!sd) return null;

    const ed = days[effectiveEndIdx] ?? addDaysYMD(sd, 1);
    const aptIdx = apartments.findIndex((a) => a.id === selection.apartmentId);

    return {
      startDate: sd,
      endDate: ed,
      // IZMENJENO: Tačan broj noćenja bez "+ 1" greške
      totalDays: nightsBetween(sd, ed),
      left: lo * dayW,
      width: (effectiveEndIdx - lo) * dayW,
      aptId: selection.apartmentId,
      aptIdx,
    };
  }, [selection, days, dayW, apartments]);
}
