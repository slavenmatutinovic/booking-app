// =============================================================================
// 📦 shared/types/index.ts
// =============================================================================
//
// ZAJEDNIČKI TIPOVI — Koriste i frontend i backend.
//
// Ovo je jedina istina (single source of truth) za sve interfejse koji
// opisuju domenske entitete. Importuj odavde umesto da definišeš lokalno.
//
// Frontend:  import { Booking, Apartment, ... } from '../../shared/types'
// Backend:   import { BookingStatus, UserRole, ... } from '../../shared/types'
//
// Pravilo: Ako tip opisuje domenski entitet (Booking, Apartment, User) —
//          ide ovde. Ako je čisto UI state (DraggingState, SelectionState) —
//          ostaje u frontend/src/types/ui.ts
// =============================================================================

// =============================================================================
// §1  🔐 AUTENTIKACIJA I ROLE
// =============================================================================

import type { YMDString } from './dates';

export type UserRole = 'ADMIN' | 'VIEWER';

export type BookingStatus = 'CONFIRMED' | 'CANCELLED';

export type RequestStatus =
  'PENDING_EMAIL' | 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'EXPIRED';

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

// =============================================================================
// §2  🏠 APARTMANI
// =============================================================================

export interface Apartment {
  id: string;
  name: string;
  description?: string;
  rates?: ApartmentRateData[];
}

// =============================================================================
// §3  📅 REZERVACIJE
// =============================================================================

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
  apartment?: { id: string; name: string };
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

// =============================================================================
// §4  📬 ZAHTEVI ZA REZERVACIJU (ReservationRequest)
// =============================================================================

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
  apartment?: { id: string; name: string };
}

export interface CreateRequestPayload {
  apartmentId: string;
  guest: string;
  email: string;
  phone?: string | null;
  startDate: YMDString; /** Format: "YYYY-MM-DD" */
  endDate: YMDString; /** Format: "YYYY-MM-DD" */
}

// =============================================================================
// §5  📊 API ODGOVORI (Response shape)
// =============================================================================

/** Standardni odgovor greškom sa beka */
export interface ApiError {
  error: string;
}

/** Odgovor za GET /api/bookings sa paginacijom */
export interface BookingsResponse {
  bookings: ApiBooking[];
  nextCursor?: string | null;
}

// =============================================================================
// §6  🎨 KONSTANTE
// =============================================================================

/**
 * Paleta boja za booking barove.
 * Dodjeljuje se ciklično: PALETTE[index % PALETTE.length].
 */
export const PALETTE: string[] = [
  '#4f46e5', // Indigo
  '#0f766e', // Teal
  '#9333ea', // Ljubičasta
  '#c2410c', // Narandžasta
  '#0369a1', // Plava
  '#15803d', // Zelena
  '#b45309', // Žuta-smeđa
  '#be185d', // Roza
];

// =============================================================================
// 🏨 POSLOVNA PRAVILA OBJEKTA (Check-in / Check-out)
// =============================================================================

/** Vreme prijave u apartman (14:00h) */
export const CHECK_IN_TIME = '14:00';

/** Vreme odjave iz apartmana (10:00h) */
export const CHECK_OUT_TIME = '10:00';

/** Maksimalan broj dana u jednoj rezervaciji */
export const MAX_BOOKING_DAYS = 90;
