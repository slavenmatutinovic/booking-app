import type { Dispatch, SetStateAction } from 'react';
import type { FrontendBooking, SelData } from '../types/ui';
import { YMDString } from '../../../shared/dates';
/**
 * Provjera vremenskog preklapanja dvije rezervacije (inkluzivno).
 * Poziva se i tokom drag-a (vizuelna provjera) i pri kreiranju (sigurnosna).
 */
export declare function bookingsConflict(a: Pick<FrontendBooking, 'start' | 'end'>, b: FrontendBooking): boolean;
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
export declare const executeCreateBooking: ({ aptId, guestName, email, phone, selData, totalPrice, bookings, setBookings, setSelection, isAdmin, capacity, }: CreateBookingArgs) => Promise<void>;
export declare const executeMoveBooking: (bookingId: string, newStart: YMDString, newEnd: YMDString, setBookings: Dispatch<SetStateAction<FrontendBooking[]>>, fallback: {
    originalStart: YMDString;
    originalEnd: YMDString;
}) => Promise<void>;
export declare const executeDeleteBooking: (id: string, setBookings: Dispatch<SetStateAction<FrontendBooking[]>>) => Promise<void>;
export declare const executeLogout: () => Promise<boolean>;
export {};
