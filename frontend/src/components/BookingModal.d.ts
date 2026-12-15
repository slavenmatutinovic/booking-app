import React from 'react';
import type { AuthUser, ApartmentRateData } from '../../../shared/index';
import type { SelData } from '../types/ui';
interface BookingModalProps {
    showModal: boolean;
    selData: SelData | null;
    setSelection: (val: null) => void;
    createBooking: (formData: {
        guestName: string;
        email: string;
        phone: string;
        capacity: number;
    }, selData: SelData | null, totalPrice: number) => void | Promise<void>;
    apartmentsCount: number;
    aptIdx: number;
    dayW: number;
    modalW: number;
    isCreating: boolean;
    isAdmin: boolean;
    currentUser: AuthUser | null;
    bookingError: string | null;
    activeRates: ApartmentRateData[];
}
export declare const BookingModal: React.FC<BookingModalProps>;
export {};
