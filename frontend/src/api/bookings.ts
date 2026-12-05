import apiFetch from './index';
import { remoteLogger } from '../utils/remoteLogger';
import {
  ReservationRequest,
  ApiBooking,
  UpdateBookingPayload,
  BookingsResponse,
} from '../../../shared/index';

export type CreateBookingPayload = Omit<ApiBooking, 'id' | 'status' | 'startDate' | 'endDate'> & {
  startDate: string;
  endDate: string;
};

export const getBookings = async (params?: {
  from?: string;
  to?: string;
  month?: string;
  startMonth?: string;
  endMonth?: string;
  apartmentId?: string;
  cursor?: string;
  limit?: number;
}): Promise<BookingsResponse> => {
  const query = new URLSearchParams();
  // DODATO (PL-03 / DATE-03): Podrška za poluotvoreni opseg [from, to)
  if (params?.from) query.set('from', params.from);
  if (params?.to) query.set('to', params.to);
  if (params?.month) query.set('month', params.month);
  if (params?.startMonth) query.set('startMonth', params.startMonth);
  if (params?.endMonth) query.set('endMonth', params.endMonth);
  if (params?.apartmentId) query.set('apartmentId', params.apartmentId);
  if (params?.cursor) query.set('cursor', params.cursor);
  if (params?.limit) query.set('limit', String(params.limit));

  const endpoint = `bookings${query.toString() ? '?' + query.toString() : ''}`;
  const response = await apiFetch(endpoint);
  const data = (await response.json()) as BookingsResponse & { error?: string };

  if (!response.ok) {
    remoteLogger({
      level: 'error',
      message: 'Greška pri učitavanju rezervacija',
      errorDetails: data,
    });
    throw new Error(data.error || 'Greška pri učitavanju rezervacija');
  }

  return {
    bookings: data.bookings || [],
    ...(data.nextCursor ? { nextCursor: data.nextCursor } : {}),
  };
};

export const createBookingApi = async (payload: CreateBookingPayload): Promise<ApiBooking> => {
  const response = await apiFetch('bookings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...payload,
      // IZMENJENO (DATE-08): Slanje čistog YYYY-MM-DD stringa
      startDate: String(payload.startDate).slice(0, 10),
      endDate: String(payload.endDate).slice(0, 10),
    }),
  });

  // IZMENJENO: Telo odgovora se čita samo JEDNOM (sprečava TypeError: Body is already used)
  const data = (await response.json()) as { booking: ApiBooking; error?: string };

  if (!response.ok) {
    remoteLogger({
      level: 'error',
      message: 'Greška pri kreiranju rezervacije',
      errorDetails: data,
    });
    throw new Error(data.error || 'Greška prilikom kreiranja rezervacije.');
  }

  return data.booking;
};

export const createBookingRequest = async (
  payload: CreateBookingPayload,
): Promise<{ message: string }> => {
  const response = await apiFetch('bookings/requests', {
    method: 'POST',
    body: JSON.stringify({
      ...payload,
      // IZMENJENO (DATE-08): Slanje čistog YYYY-MM-DD formata
      startDate: String(payload.startDate).slice(0, 10),
      endDate: String(payload.endDate).slice(0, 10),
      // DODATO (PL-06): Prosleđivanje kapaciteta serveru
      capacity: Number(payload.capacity),
    }),
  });

  const data = (await response.json()) as { message: string; error?: string };
  if (!response.ok) {
    throw new Error(data.error || 'Greška pri slanju zahteva');
  }

  return data;
};

export const deleteBooking = async (id: string): Promise<void> => {
  const response = await apiFetch(`bookings/${id}`, { method: 'DELETE' });
  const data = (await response.json()) as { error?: string };
  if (!response.ok) {
    throw new Error(data.error || 'Greška pri brisanju rezervacije');
  }
};

function toYMDSafe(val: Date | string | undefined | null): string | undefined {
  if (val === undefined || val === null) return undefined;
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  return String(val).slice(0, 10);
}

export const updateBooking = async (
  id: string,
  payload: UpdateBookingPayload & { notifyGuest?: boolean },
): Promise<ApiBooking> => {
  const cleanBody: Record<string, unknown> = {};
  if (payload.guest !== undefined) cleanBody.guest = payload.guest;
  if (payload.email !== undefined) cleanBody.email = payload.email;
  if (payload.phone !== undefined) cleanBody.phone = payload.phone;
  if (payload.status !== undefined) cleanBody.status = payload.status;
  if (payload.notifyGuest !== undefined) cleanBody.notifyGuest = payload.notifyGuest;
  // IZMENJENO: Šalje YYYY-MM-DD string umesto ISO timestamp-a
  if (payload.startDate !== undefined) cleanBody.startDate = toYMDSafe(payload.startDate);
  if (payload.endDate !== undefined) cleanBody.endDate = toYMDSafe(payload.endDate);

  const response = await apiFetch(`bookings/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(cleanBody),
  });
  const data = (await response.json()) as { booking: ApiBooking; error?: string };
  if (!response.ok) throw new Error(data.error || 'Greška pri ažuriranju rezervacije');
  return data.booking;
};

export const getPendingRequests = async (): Promise<ReservationRequest[]> => {
  const response = await apiFetch('bookings/requests/pending');
  const data = (await response.json()) as ReservationRequest[] & { error?: string };
  if (!response.ok) {
    throw new Error(data.error || 'Greška pri čitanju zahteva.');
  }
  return data;
};

export const getPendingRequestsCount = async (): Promise<number> => {
  const response = await apiFetch('bookings/requests/count');
  if (!response.ok) return 0;
  const data = (await response.json()) as { count?: number };
  return data.count ?? 0;
};

export const approveBookingRequest = async (
  requestId: string,
): Promise<{ message: string; booking: ApiBooking }> => {
  const response = await apiFetch('bookings/requests/approve', {
    method: 'POST',
    body: JSON.stringify({ requestId }),
  });
  const data = (await response.json()) as { message: string; booking: ApiBooking; error?: string };
  if (!response.ok) {
    throw new Error(data.error || 'Greška pri odobravanju zahteva.');
  }
  return data;
};

export const rejectBookingRequest = async (requestId: string): Promise<{ message: string }> => {
  const response = await apiFetch(`bookings/requests/${requestId}/reject`, {
    method: 'PATCH',
  });
  const data = (await response.json()) as { message: string; error?: string };
  if (!response.ok) {
    throw new Error(data.error || 'Greška pri odbijanju zahteva.');
  }
  return data;
};
