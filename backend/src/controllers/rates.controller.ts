import { Request, Response, NextFunction } from 'express';
import { prisma } from '../config/prisma';
import { CreateApartmentRateInput } from '../validators/apartment.validator';
import { logger } from '../utils/logger';
import { appCache, invalidateApartmentCache } from '../utils/cache';
import { Prisma } from '@prisma/client';
import {
  dateOnlyToPrismaDate,
  prismaDateToDateOnly,
} from '../../../backend/src/config/persistance/dateAdapter';
import { ApartmentRateData } from '../../../shared';
import { eurosToCents, centsToEuros } from '../../../shared/pricing';

function toExactPriceDecimal(rawPrice: number | string): Prisma.Decimal {
  const cents = eurosToCents(rawPrice);
  return new Prisma.Decimal(centsToEuros(cents).toFixed(2));
}

function toRateDto(rate: {
  id: string;
  apartmentId: string;
  startDate: Date;
  endDate: Date;
  price: Prisma.Decimal | number;
  capacity: number;
}): ApartmentRateData {
  return {
    id: rate.id,
    apartmentId: rate.apartmentId,
    startDate: prismaDateToDateOnly(rate.startDate),
    endDate: prismaDateToDateOnly(rate.endDate),
    price: Number(rate.price),
    capacity: rate.capacity,
  };
}

/**
 * 💰 POST /api/apartments/rates
 * Svrha: Definiše novi sezonski cenovnik za apartman unutar transakcije sa FOR UPDATE zaključavanjem (API-18).
 */
export const createApartmentRate = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  logger.info({ adminId: req.user?.userId }, '💰 Pokušaj unosa novog sezonskog cenovnika');

  try {
    const { apartmentId, startDate, endDate, price, capacity } =
      req.body as CreateApartmentRateInput['body'];

    const prismaStart = dateOnlyToPrismaDate(startDate);
    const prismaEnd = dateOnlyToPrismaDate(endDate);

    const newRate = await prisma.$transaction(
      async (tx) => {
        // 1. Zaključavanje reda apartmana (sprečava race condition kod istovremenih upisa)
        const lockedApartments = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM "Apartment"
          WHERE id = ${apartmentId} AND "isDeleted" = false
          FOR UPDATE
        `;

        if (lockedApartments.length === 0) {
          throw new Error('APARTMENT_NOT_FOUND');
        }

        // 2. Provera preklapanja unutar iste transakcije pod zaključavanjem
        const overlappingRate = await tx.apartmentRate.findFirst({
          where: {
            apartmentId,
            capacity,
            startDate: { lt: prismaEnd },
            endDate: { gt: prismaStart },
          },
        });

        if (overlappingRate) {
          const existingStart = prismaDateToDateOnly(overlappingRate.startDate);
          const existingEnd = prismaDateToDateOnly(overlappingRate.endDate);
          throw new Error(
            `RATE_CONFLICT:Izabrani period se preklapa sa već postojećim cenovnikom [${existingStart} do ${existingEnd}] koji iznosi ${overlappingRate.price}€.`,
          );
        }

        // 3. Bezbedan upis u PostgreSQL
        return tx.apartmentRate.create({
          data: {
            apartmentId,
            startDate: prismaStart,
            endDate: prismaEnd,
            price: toExactPriceDecimal(price),
            capacity,
          },
        });
      },
      { timeout: 5000 },
    );

    invalidateApartmentCache(apartmentId);
    logger.info({ rateId: newRate.id, apartmentId }, '✅ Sezonski cenovnik uspešno sačuvan');

    res.status(201).json({
      message: 'Sezonski cenovnik uspešno kreiran.',
      rate: toRateDto(newRate),
    });
  } catch (error: unknown) {
    if (error instanceof Error) {
      if (error.message === 'APARTMENT_NOT_FOUND') {
        res.status(404).json({ error: 'Apartman nije pronađen ili je obrisan.' });
        return;
      }
      if (error.message.startsWith('RATE_CONFLICT:')) {
        res.status(409).json({ error: error.message.replace('RATE_CONFLICT:', '') });
        return;
      }
    }

    // Poslednja linija odbrane: PostgreSQL EXCLUDE constraint (kod 23P01)
    const serialized = JSON.stringify(
      error,
      Object.getOwnPropertyNames(typeof error === 'object' && error !== null ? error : {}),
    );
    if (serialized.includes('23P01') || serialized.includes('ApartmentRate_no_overlapping')) {
      res.status(409).json({
        error: 'Izabrani period se preklapa sa već postojećim cenovnikom za ovaj kapacitet.',
      });
      return;
    }

    logger.error({ err: error }, '❌ Greška unutar createApartmentRate kontrolera');
    next(error);
  }
};

export const deleteApartmentRate = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const id = String(req.params.id);

  if (!id || id === 'undefined') {
    res.status(400).json({ error: 'Nije prosleđen validan ID sezonske cene.' });
    return;
  }

  try {
    const rate = await prisma.apartmentRate.findUnique({
      where: { id },
      select: { apartmentId: true },
    });

    if (!rate) {
      res.status(404).json({ error: 'Sezonska cena nije pronađena.' });
      return;
    }

    await prisma.apartmentRate.delete({
      where: { id },
    });

    invalidateApartmentCache(rate.apartmentId);

    logger.info({ rateId: id, apartmentId: rate.apartmentId }, '🗑️ Sezonska cena uspešno obrisana');
    res.json({ message: 'Sezonska cena je uspešno obrisana.' });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
      res.status(404).json({ error: 'Sezonska cena nije pronađena.' });
      return;
    }
    logger.error({ err: error, rateId: id }, '❌ Greška unutar deleteApartmentRate kontrolera');
    next(error);
  }
};

export const updateApartmentRate = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const id = String(req.params.id);
  const { price } = req.body;

  try {
    const updatedRate = await prisma.apartmentRate.update({
      where: {
        id,
        apartment: { isDeleted: false },
      },
      data: { price: toExactPriceDecimal(price) },
      select: {
        id: true,
        apartmentId: true,
        startDate: true,
        endDate: true,
        price: true,
        capacity: true,
      },
    });

    invalidateApartmentCache(updatedRate.apartmentId);

    logger.info(
      { rateId: id, apartmentId: updatedRate.apartmentId, newPrice: updatedRate.price },
      '✏️ Sezonska cena uspešno izmenjena',
    );

    res.json({
      message: 'Sezonska cena uspešno izmenjena.',
      rate: toRateDto(updatedRate),
    });
  } catch (error) {
    logger.error({ err: error, rateId: id }, '❌ Greška unutar updateApartmentRate kontrolera');

    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
      res.status(404).json({ error: 'Sezonska cena nije pronađena.' });
      return;
    }

    next(error);
  }
};

export const getApartmentRates = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const apartmentId = String(req.params.id);

  if (!apartmentId || apartmentId === 'undefined') {
    res.status(400).json({ error: 'Nije prosleđen validan ID apartmana.' });
    return;
  }

  try {
    const cacheKey = `apartment_rates:${apartmentId}`;
    const cachedRates = appCache.get(cacheKey);
    if (cachedRates) {
      res.json({ rates: cachedRates });
      return;
    }

    const apartmentExists = await prisma.apartment.findFirst({
      where: { id: apartmentId, isDeleted: false },
    });

    if (!apartmentExists) {
      res.status(404).json({ error: 'Apartman nije pronađen ili je obrisan.' });
      return;
    }

    const rates = await prisma.apartmentRate.findMany({
      where: { apartmentId },
      orderBy: { startDate: 'asc' },
      select: {
        id: true,
        apartmentId: true,
        startDate: true,
        endDate: true,
        price: true,
        capacity: true,
      },
    });

    const mappedRates = rates.map(toRateDto);
    appCache.set(cacheKey, mappedRates, 3600);

    logger.info(
      { apartmentId, count: rates.length },
      '🔍 getApartmentRates – cene uspešno učitane',
    );
    res.json({ rates: mappedRates });
  } catch (error) {
    logger.error({ err: error, apartmentId }, '❌ Greška unutar getApartmentRates kontrolera');
    next(error);
  }
};
