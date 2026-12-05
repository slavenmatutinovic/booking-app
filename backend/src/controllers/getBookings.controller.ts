import { Request, Response, NextFunction } from 'express';
import { prisma } from '../config/prisma';
import { logger } from '../utils/logger';
import { Prisma } from '@prisma/client';
import { appCache, CACHE_KEYS } from '../utils/cache';
import { isValidYMD, nightsBetween, parseYMDToUTCDate } from '../../../shared/dates';
import { toBookingDto } from '../mappers/booking.mapper';

export const getBookings = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const { from, to, startMonth, endMonth, limit = '200', cursor } = req.query;
  const apartmentId = typeof req.query.apartmentId === 'string' ? req.query.apartmentId : undefined;

  const where: Prisma.BookingWhereInput = {
    status: 'CONFIRMED',
    apartment: { isDeleted: false },
  };

  if (apartmentId) {
    where.apartmentId = apartmentId;
  }

  let startRange: Date;
  let endRange: Date;
  let rangeToken: string;

  // IZMENJENO (PL-03 / DATE-03): Primarni režim koristi poluotvoreni interval [from, to)
  if (typeof from === 'string' && typeof to === 'string') {
    if (!isValidYMD(from) || !isValidYMD(to) || nightsBetween(from, to) < 1) {
      res.status(400).json({ error: 'Neispravni parametri opsega (from/to).' });
      return;
    }
    startRange = parseYMDToUTCDate(from);
    endRange = parseYMDToUTCDate(to); // Ekskluzivna gornja granica
    rangeToken = `${from}_${to}`;
  } else if (
    typeof startMonth === 'string' &&
    typeof endMonth === 'string' &&
    startMonth &&
    endMonth
  ) {
    // Kompatibilnost unazad: pretvara YYYY-MM u [YYYY-MM-01, sledeći-mesec-01)
    const parts = endMonth.split('-').map(Number);
    const eYear = parts[0];
    const eMon = parts[1];
    if (!eYear || !eMon) {
      res.status(400).json({ error: 'Neispravan format meseca.' });
      return;
    }
    startRange = parseYMDToUTCDate(`${startMonth}-01`);
    endRange = new Date(Date.UTC(eYear, eMon, 1));
    rangeToken = `${startMonth}_${endMonth}`;
  } else {
    const now = new Date();
    const y = now.getUTCFullYear();
    const m = now.getUTCMonth();
    startRange = new Date(Date.UTC(y, m, 1));
    endRange = new Date(Date.UTC(y, m + 1, 1));
    rangeToken = 'current';
  }

  where.startDate = { lt: endRange };
  where.endDate = { gt: startRange };

  try {
    const parsedLimit = Math.min(Number(limit), 500);
    const isAuthenticated = Boolean(req.user);
    const cacheKey = `${CACHE_KEYS.BOOKINGS(rangeToken, undefined, apartmentId)}:${isAuthenticated ? 'auth' : 'anon'}`;

    if (!cursor) {
      const cached = appCache.get<Record<string, unknown>>(cacheKey);
      if (cached) {
        res.json(cached);
        return;
      }
    }

    const bookings = await prisma.booking.findMany({
      where,
      take: parsedLimit + 1,
      ...(typeof cursor === 'string' && cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      orderBy: { id: 'asc' },
      include: { apartment: { select: { id: true, name: true } } },
    });

    let nextCursor: string | undefined;
    if (bookings.length > parsedLimit) {
      nextCursor = bookings.pop()?.id;
    }

    // IZMENJENO (PL-08 / GDPR): Eksplicitni DTO mapper bez "any" tipa
    const mappedBookings = bookings.map((b) => toBookingDto(b, !isAuthenticated));
    const responsePayload = { bookings: mappedBookings, nextCursor };

    if (!cursor) {
      appCache.set(cacheKey, responsePayload, 1800);
    }

    res.json(responsePayload);
  } catch (error) {
    logger.error({ err: error }, '❌ getBookings — greška u bazi');
    next(error);
  }
};
