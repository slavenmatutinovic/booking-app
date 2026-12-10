// backend/src/controllers/getBookings.controller.ts
import { Request, Response, NextFunction } from 'express';
import { prisma } from '../config/prisma';
import { logger } from '../utils/logger';
import { Prisma } from '@prisma/client';
// [IZMENA] Vraćen nedostajući import za ApiBooking iz shared/index
import { ApiBooking, BookingsResponse } from '../../../shared/index';
import { appCache, CACHE_KEYS } from '../utils/cache';
import { isValidYMD } from '../../../shared/dates';
import { toBookingDto } from '../mappers/booking.mapper';
// [IZMENA] Ispravljena relativna putanja do dateAdapter-a (proveri da li je folder 'persistance' ili 'persistence')
import { dateOnlyToPrismaDate } from '../config/persistance/dateAdapter';

/**
 * GET /api/bookings
 * Svrha: Vraća sve rezervacije, opciono filtrirane po apartmanu, statusu i vremenskom opsegu [from, to).
 */
export const getBookings = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const { apartmentId, status, from, to } = req.query;
  const isAdmin = Boolean(req.user);

  const safeApartmentId = typeof apartmentId === 'string' ? apartmentId : undefined;
  const safeStatus = typeof status === 'string' ? status : undefined;
  const safeFrom = typeof from === 'string' && from.trim() !== '' ? from.trim() : undefined;
  const safeTo = typeof to === 'string' && to.trim() !== '' ? to.trim() : undefined;

  // Stroga provera da li su 'from' i 'to' validni YYYY-MM-DD datumi (odbacuje ISO datetime i nepostojeće datume)
  if (safeFrom !== undefined && !isValidYMD(safeFrom)) {
    res
      .status(400)
      .json({ error: 'Parametar "from" mora biti validan datum u formatu YYYY-MM-DD.' });
    return;
  }

  if (safeTo !== undefined && !isValidYMD(safeTo)) {
    res.status(400).json({ error: 'Parametar "to" mora biti validan datum u formatu YYYY-MM-DD.' });
    return;
  }

  // Provera redosleda poluotvorenog intervala [from, to) čistim string poređenjem
  if (safeFrom !== undefined && safeTo !== undefined && safeTo <= safeFrom) {
    res.status(400).json({ error: 'Parametar "to" mora biti nakon parametra "from".' });
    return;
  }

  const cacheKey = `${CACHE_KEYS.BOOKINGS(safeFrom, safeTo, safeApartmentId)}:${isAdmin ? 'admin' : 'public'}:${safeStatus ?? 'default'}`;

  try {
    const cachedEnvelope = appCache.get<BookingsResponse>(cacheKey);
    if (cachedEnvelope) {
      res.json(cachedEnvelope);
      return;
    }

    const where: Prisma.BookingWhereInput = {};

    if (safeApartmentId) {
      where.apartmentId = safeApartmentId;
    }

    if (safeStatus === 'CONFIRMED' || safeStatus === 'CANCELLED') {
      where.status = safeStatus;
    } else if (!isAdmin) {
      where.status = 'CONFIRMED';
    }

    // Poluotvoreni interval [from, to): rezervacija se preklapa ako startDate < to AND endDate > from
    // Konverzija YMDString -> Prisma Date radi se isključivo na DB granici putem dateOnlyToPrismaDate
    if (safeTo !== undefined) {
      where.startDate = { lt: dateOnlyToPrismaDate(safeTo) };
    }
    if (safeFrom !== undefined) {
      where.endDate = { gt: dateOnlyToPrismaDate(safeFrom) };
    }

    const bookings = await prisma.booking.findMany({
      where,
      orderBy: { startDate: 'asc' },
      include: {
        apartment: {
          select: { id: true, name: true },
        },
      },
    });

    const mappedBookings: ApiBooking[] = bookings.map((b) => toBookingDto(b, !isAdmin));

    const responseEnvelope: BookingsResponse = {
      bookings: mappedBookings,
      nextCursor: null,
    };

    appCache.set(cacheKey, responseEnvelope, 60);

    logger.debug(
      { count: mappedBookings.length, isAdmin, from: safeFrom, to: safeTo },
      '🔍 getBookings — rezervacije uspešno učitane',
    );

    // [IZMENA] Vraćamo direktan niz ApiBooking[] umesto { bookings: mappedBookings }
    res.json(responseEnvelope);
  } catch (error) {
    logger.error({ err: error }, '❌ Greška unutar getBookings kontrolera');
    next(error);
  }
};
