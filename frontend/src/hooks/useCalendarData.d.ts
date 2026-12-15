import type { Apartment } from '../../../shared/index';
import type { FrontendBooking, SelData, BookingStylesMap, Stats } from '../types/ui';
import { YMDString } from '../../../shared/dates';
interface UseCalendarDataProps {
    days: YMDString[];
    dayW: number;
    startDate: YMDString;
    canEdit: boolean;
    onLogout: () => void;
}
export declare function useCalendarData({ days, dayW, startDate, canEdit, onLogout, }: UseCalendarDataProps): {
    apartments: Apartment[];
    bookings: FrontendBooking[];
    loading: boolean;
    error: string | null;
    setBookings: import("react").Dispatch<import("react").SetStateAction<FrontendBooking[]>>;
    createBooking: (formData: {
        guestName: string;
        email: string;
        phone: string;
        capacity: number;
    }, selData: SelData | null, totalPrice: number) => Promise<void>;
    deleteBooking: (id: string) => Promise<void>;
    updateBooking: (bookingId: string, payload: {
        startDate: YMDString;
        endDate: YMDString;
    }) => Promise<void>;
    handleLogoutClick: () => Promise<void>;
    bookingError: string | null;
    isDeleting: boolean;
    isCreating: boolean;
    bookingStyles: BookingStylesMap;
    stats: Stats;
};
export {};
