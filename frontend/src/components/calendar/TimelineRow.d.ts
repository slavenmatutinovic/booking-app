import React from 'react';
import type { Apartment } from '../../../../shared/index';
import type { FrontendBooking, DraggingState, SelectionState, BookingStylesMap } from '../../types/ui';
import { YMDString } from '../../../../shared/dates';
interface TimelineRowProps {
    apt: Apartment;
    days: YMDString[];
    dayW: number;
    bookings: readonly FrontendBooking[];
    bookingStyles: BookingStylesMap;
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
}
declare function TimelineRowComponent({ apt, days, dayW, bookings, bookingStyles, selection, setSelection, isSelecting, setIsSelecting, dragging, setDragging, dragValid, hoveredId, setHoveredId, canEdit, isGuest, deleteBooking, isDeleting, }: TimelineRowProps): React.JSX.Element;
export declare const TimelineRow: React.MemoExoticComponent<typeof TimelineRowComponent>;
export {};
