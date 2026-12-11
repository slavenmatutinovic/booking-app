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

// [NOVO] Granice za paginaciju radi zaštite memorije i baze (API-02)
const DEFAULT_PAGE_LIMIT = 500;
const MAX_PAGE_LIMIT = 1000;

/**
 * GET /api/bookings
 * Svrha: Vraća sve rezervacije, opciono filtrirane po apartmanu, statusu i vremenskom opsegu [from, to).
 */
export const getBookings = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const { apartmentId, status, from, to, cursor, limit } = req.query;
  const isAdmin = req.user?.role === 'ADMIN';

  const safeApartmentId = typeof apartmentId === 'string' ? apartmentId : undefined;
  const safeStatus = typeof status === 'string' ? status : undefined;
  const safeFrom = typeof from === 'string' && from.trim() !== '' ? from.trim() : undefined;
  const safeTo = typeof to === 'string' && to.trim() !== '' ? to.trim() : undefined;
  const safeCursor = typeof cursor === 'string' && cursor.trim() !== '' ? cursor.trim() : undefined;

  //[NOVO] Validacija i ograničavanje limit parametra
  let parsedLimit = DEFAULT_PAGE_LIMIT;
  if (limit !== undefined) {
    const numLimit = Number(limit);
    if (!Number.isInteger(numLimit) || numLimit < 1 || numLimit > MAX_PAGE_LIMIT) {
      res.status(400).json({
        error: `Parametar "limit" mora biti ceo broj između 1 i ${MAX_PAGE_LIMIT}.`,
      });
      return;
    }
    parsedLimit = numLimit;
  }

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

  // [IZMENA] API-09: Anonimni korisnici uvek dobijaju isključivo CONFIRMED status (ignoriše se query ?status=...)
  const effectiveStatus = !isAdmin
    ? 'CONFIRMED'
    : safeStatus === 'CONFIRMED' || safeStatus === 'CANCELLED'
      ? safeStatus
      : 'all';

  const cacheKey = `${CACHE_KEYS.BOOKINGS(safeFrom, safeTo, safeApartmentId)}:${isAdmin ? 'admin' : 'public'}:${effectiveStatus}:c_${safeCursor ?? 'first'}:l_${parsedLimit}`;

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

    if (!isAdmin) {
      where.status = 'CONFIRMED';
    } else if (safeStatus === 'CONFIRMED' || safeStatus === 'CANCELLED') {
      where.status = safeStatus;
    }

    // Poluotvoreni interval [from, to): rezervacija se preklapa ako startDate < to AND endDate > from
    // Konverzija YMDString -> Prisma Date radi se isključivo na DB granici putem dateOnlyToPrismaDate
    if (safeTo !== undefined) {
      where.startDate = { lt: dateOnlyToPrismaDate(safeTo) };
    }
    if (safeFrom !== undefined) {
      where.endDate = { gt: dateOnlyToPrismaDate(safeFrom) };
    }

    // [IZMENA] Stabilno sortiranje po (startDate, id) + cursor paginacija (take: parsedLimit + 1)
    const queryArgs: Prisma.BookingFindManyArgs = {
      where,
      take: parsedLimit + 1,
      orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
      include: {
        apartment: {
          select: { id: true, name: true },
        },
      },
    };

    if (safeCursor !== undefined) {
      const cursorExists = await prisma.booking.findUnique({
        where: { id: safeCursor },
        select: { id: true },
      });

      if (!cursorExists) {
        res.status(400).json({ error: 'Nevažeći cursor parametar za paginaciju.' });
        return;
      }

      queryArgs.cursor = { id: safeCursor };
      queryArgs.skip = 1;
    }

    const rawBookings = (await prisma.booking.findMany(queryArgs)) as Prisma.BookingGetPayload<{
      include: { apartment: { select: { id: true; name: true } } };
    }>[];

    const hasMore = rawBookings.length > parsedLimit;
    const pageItems = hasMore ? rawBookings.slice(0, parsedLimit) : rawBookings;
    const nextCursor = hasMore ? (pageItems[pageItems.length - 1]?.id ?? null) : null;

    const mappedBookings: ApiBooking[] = pageItems.map((b) => toBookingDto(b, !isAdmin));

    const responseEnvelope: BookingsResponse = {
      bookings: mappedBookings,
      nextCursor,
    };

    appCache.set(cacheKey, responseEnvelope, 60);

    logger.debug(
      {
        count: mappedBookings.length,
        hasMore,
        nextCursor,
        isAdmin,
        from: safeFrom,
        to: safeTo,
      },
      '🔍 getBookings — rezervacije uspešno učitane',
    );

    // [IZMENA] Vraćamo direktan niz ApiBooking[] umesto { bookings: mappedBookings }
    res.json(responseEnvelope);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
      res.status(400).json({ error: 'Nevažeći cursor parametar za paginaciju.' });
      return;
    }
    logger.error({ err: error }, '❌ Greška unutar getBookings kontrolera');
    next(error);
  }
};
