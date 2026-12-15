import React from 'react';
import type { Apartment } from '../../../../shared/index';
import type { FrontendBooking, DraggingState, SelectionState, BookingStylesMap } from '../../types/ui';
import { YMDString } from '../../../../shared/dates';
interface CalendarTimelineProps {
    days: YMDString[];
    startDate: YMDString;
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
    deleteBooking: (id: string) => void | Promise<void>;
    isDeleting: boolean;
    setScrollLeft: (v: number) => void;
}
export declare const CalendarTimeline: React.ForwardRefExoticComponent<CalendarTimelineProps & React.RefAttributes<HTMLDivElement>>;
export {};
