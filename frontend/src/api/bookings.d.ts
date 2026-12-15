import { ReservationRequest, ApiBooking, UpdateBookingPayload, BookingsResponse } from '../../../shared/index';
import type { YMDString } from '../../../shared/dates';
export type CreateBookingPayload = Omit<ApiBooking, 'id' | 'status' | 'startDate' | 'endDate'> & {
    startDate: YMDString;
    endDate: YMDString;
};
export declare const getBookings: (params?: {
    from?: string;
    to?: string;
    month?: string;
    startMonth?: string;
    endMonth?: string;
    apartmentId?: string;
    cursor?: string;
    limit?: number;
}) => Promise<BookingsResponse>;
export declare const createBookingApi: (payload: CreateBookingPayload) => Promise<ApiBooking>;
export declare const createBookingRequest: (payload: CreateBookingPayload) => Promise<{
    message: string;
}>;
export declare const deleteBooking: (id: string) => Promise<void>;
export declare const updateBooking: (id: string, payload: UpdateBookingPayload & {
    notifyGuest?: boolean;
}) => Promise<ApiBooking>;
export declare const getPendingRequests: () => Promise<ReservationRequest[]>;
export declare const getPendingRequestsCount: () => Promise<number>;
export declare const approveBookingRequest: (requestId: string) => Promise<{
    message: string;
    booking: ApiBooking;
}>;
export declare const rejectBookingRequest: (requestId: string) => Promise<{
    message: string;
}>;
