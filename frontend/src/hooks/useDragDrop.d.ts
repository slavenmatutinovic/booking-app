import type { DraggingState, FrontendBooking } from '../types/ui';
import { Apartment } from '../../../shared';
import { YMDString } from '../../../shared/dates';
interface UseDragDropProps {
    canEdit: boolean;
    dayW: number;
    days: YMDString[];
    bookings: FrontendBooking[];
    apartments: Apartment[];
    onBookingUpdate: (bookingId: string, payload: {
        startDate: YMDString;
        endDate: YMDString;
    }) => Promise<void>;
}
export declare const useDragDrop: ({ canEdit, dayW, bookings, onBookingUpdate, apartments, }: UseDragDropProps) => {
    dragging: DraggingState | null;
    dragValid: boolean;
    startDrag: (initialState: Omit<DraggingState, "currentStartStr" | "currentEndStr" | "currentLivePrice">) => void;
};
export {};
