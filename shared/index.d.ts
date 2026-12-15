import type { YMDString } from './dates';
export type UserRole = 'ADMIN' | 'VIEWER';
export type BookingStatus = 'CONFIRMED' | 'CANCELLED';
export type RequestStatus = 'PENDING_EMAIL' | 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'EXPIRED';
/**
 * Minimalni podaci o prijavljenom korisniku.
 * Ne sadrži lozinku niti tokenVersion — ti podaci ostaju na beku.
 */
export interface AuthUser {
    id: string;
    email: string;
    role: UserRole;
}
export interface ApartmentRateData {
    id: string;
    apartmentId: string;
    startDate: YMDString;
    endDate: YMDString;
    price: number;
    capacity: number;
}
export interface Apartment {
    id: string;
    name: string;
    description?: string;
    rates?: ApartmentRateData[];
}
/**
 * Rezervacija kako je vraća API.
 * startDate/endDate su ISO 8601 stringovi.
 *
 * Frontend konvertuje u FrontendBooking (yyyy-MM-dd) pre prikaza.
 */
export interface ApiBooking {
    id: string;
    apartmentId: string;
    guest: string;
    email: string;
    phone?: string | null;
    startDate: YMDString; /** Format: "YYYY-MM-DD" (ulaz od 14:00h) */
    endDate: YMDString; /** Format: "YYYY-MM-DD" (izlaz do 10:00h) */
    status: BookingStatus;
    totalPrice: number;
    apartment?: {
        id: string;
        name: string;
    };
    capacity: number;
}
/**
 * Payload za kreiranje rezervacije (POST /api/bookings).
 * Koriste i frontend (pri slanju) i backend (pri validaciji tipova).
 */
export interface CreateBookingPayload {
    apartmentId: string;
    guest: string;
    email: string;
    phone?: string | null;
    startDate: YMDString; /** Format: "YYYY-MM-DD" */
    endDate: YMDString; /** Format: "YYYY-MM-DD" */
    totalPrice?: number;
    capacity: number;
}
/**
 * Payload za izmenu rezervacije (PATCH /api/bookings/:id).
 */
export interface UpdateBookingPayload {
    guest?: string;
    email?: string;
    phone?: string | null;
    startDate?: YMDString; /** Format: "YYYY-MM-DD" */
    endDate?: YMDString; /** Format: "YYYY-MM-DD" */
    status?: BookingStatus;
    totalPrice?: number;
}
/**
 * Zahtev gosta/viewera koji čeka admin odobrenje.
 * Razlikuje se od Booking-a — ne kreira se direktno u Booking tabeli.
 */
export interface ReservationRequest {
    id: string;
    apartmentId: string;
    guest: string;
    email: string;
    phone?: string | null;
    startDate: YMDString; /** Format: "YYYY-MM-DD" */
    endDate: YMDString; /** Format: "YYYY-MM-DD" */
    status: RequestStatus;
    expiresAt: string;
    createdAt: string;
    apartment?: {
        id: string;
        name: string;
    };
}
export interface CreateRequestPayload {
    apartmentId: string;
    guest: string;
    email: string;
    phone?: string | null;
    startDate: YMDString; /** Format: "YYYY-MM-DD" */
    endDate: YMDString; /** Format: "YYYY-MM-DD" */
}
/** Standardni odgovor greškom sa beka */
export interface ApiError {
    error: string;
}
/** Odgovor za GET /api/bookings sa paginacijom */
export interface BookingsResponse {
    bookings: ApiBooking[];
    nextCursor?: string | null;
}
/**
 * Paleta boja za booking barove.
 * Dodjeljuje se ciklično: PALETTE[index % PALETTE.length].
 */
export declare const PALETTE: string[];
/** Vreme prijave u apartman (14:00h) */
export declare const CHECK_IN_TIME = "14:00";
/** Vreme odjave iz apartmana (10:00h) */
export declare const CHECK_OUT_TIME = "10:00";
/** Maksimalan broj dana u jednoj rezervaciji */
export declare const MAX_BOOKING_DAYS = 90;
