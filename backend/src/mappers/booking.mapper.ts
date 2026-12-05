import { Booking, Apartment } from '@prisma/client';
import { dateToYMD } from '../../../shared/dates';
import { ApiBooking } from '../../../shared/index';

// DODATO (PL-08, PL-09, PL-17): Eksplicitni mapper zamenjuje globalni Prisma $extends,
// osiguravajući da se svi datumi šalju kao YYYY-MM-DD, a cene kao čisti JS brojevi.
export function toBookingDto(
  row: Booking & { apartment?: Pick<Apartment, 'id' | 'name'> | null },
  maskForPublic = false,
): ApiBooking {
  const base: ApiBooking = {
    id: row.id,
    apartmentId: row.apartmentId,
    startDate: dateToYMD(row.startDate),
    endDate: dateToYMD(row.endDate),
    guest: maskForPublic ? 'Zauzeto' : row.guest,
    email: maskForPublic ? '' : row.email,
    phone: maskForPublic ? null : (row.phone ?? null),
    capacity: maskForPublic ? 0 : row.capacity,
    totalPrice: maskForPublic ? 0 : Number(row.totalPrice),
    status: row.status,
  };

  if (row.apartment !== undefined && row.apartment !== null) {
    base.apartment = row.apartment;
  }

  return base;
}
