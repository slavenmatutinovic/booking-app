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
 * Svrha: Definiše novi sezonski cenovnik za apartman sa proverom preklapanja opsega.
 */
export const createApartmentRate = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  logger.info({ adminId: req.user?.userId }, '💰 Pokušaj unosa novog sezonskog cenovnika');

  try {
    // 🛡️ Prolazimo ceo req objekat kroz šemu

    const { apartmentId, startDate, endDate, price, capacity } =
      req.body as CreateApartmentRateInput['body'];

    const prismaStart = dateOnlyToPrismaDate(startDate);
    const prismaEnd = dateOnlyToPrismaDate(endDate);

    // 2. 🛡️ COLLISION INSPECTION LOOKUP:
    // Check if another configured rate block already maps over any slice of the chosen window
    const overlappingRate = await prisma.apartmentRate.findFirst({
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

      res.status(409).json({
        error: `Izabrani period se preklapa sa već postojećim cenovnikom [${existingStart} do ${existingEnd}] koji iznosi ${overlappingRate.price}€.`,
      });
      return;
    }

    // 3. Persist the clean new rate interval matrix directly into PostgreSQL
    const newRate = await prisma.apartmentRate.create({
      data: {
        apartmentId,
        startDate: prismaStart,
        endDate: prismaEnd,
        price,
        capacity,
      },
    });

    invalidateApartmentCache(apartmentId);
    logger.info({ rateId: newRate.id, apartmentId }, '✅ Sezonski cenovnik uspešno sačuvan');

    res.status(201).json({
      message: 'Sezonski cenovnik uspešno kreiran.',
      rate: toRateDto(newRate),
    });
  } catch (error) {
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
    // 1. Pronađi zapis da uzmemo apartmentId pre nego što ga obrišemo
    const rate = await prisma.apartmentRate.findUnique({
      where: { id },
      select: { apartmentId: true },
    });

    if (!rate) {
      res.status(404).json({ error: 'Sezonska cena nije pronađena.' });
      return;
    }

    // 2. Trajno brisanje iz PostgreSQL baze
    await prisma.apartmentRate.delete({
      where: { id },
    });

    // 3. 🛡️ SELEKTIVNA INVALIDACIJA KEŠA: Izbacujemo snapshot tog apartmana iz RAM-a
    invalidateApartmentCache(rate.apartmentId);
    // Takođe invalidiramo opštu listu apartmana za kalendar kako bi povukao sveže cene

    logger.info({ rateId: id, apartmentId: rate.apartmentId }, '🗑️ Sezonska cena uspešno obrisana');
    res.json({ message: 'Sezonska cena je uspešno obrisana.' });
  } catch (error) {
    logger.error({ err: error, rateId: id }, '❌ Greška unutar deleteApartmentRate kontrolera');
    next(error);
  }
};

export const updateApartmentRate = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  // Sigurno kastujemo ID iz parametara i cenu iz body-ja nakon Zod validacije
  const id = String(req.params.id);
  const { price } = req.body;

  try {
    // 1. Ažuriramo cenu u bazi i odmah izvlačimo apartmentId za keš
    const updatedRate = await prisma.apartmentRate.update({
      where: { id },
      data: { price },
      select: {
        id: true,
        apartmentId: true,
        startDate: true,
        endDate: true,
        price: true,
        capacity: true,
      },
    });

    // 2. 🛡️ INVALIDACIJA KEŠA: Čistimo memoriju za taj apartman i globalnu listu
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

    // Ako zapis ne postoji u bazi (Prisma kod P2025)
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
    // 1. Provera memorijskog keša za ovaj specifičan apartman
    const cacheKey = `apartment_rates:${apartmentId}`;
    const cachedRates = appCache.get(cacheKey);
    if (cachedRates) {
      res.json({ rates: cachedRates });
      return;
    }

    // 2. Provera da li apartman uopšte postoji i da nije soft-deleted
    const apartmentExists = await prisma.apartment.findFirst({
      where: { id: apartmentId, isDeleted: false },
    });

    if (!apartmentExists) {
      res.status(404).json({ error: 'Apartman nije pronađen ili je obrisan.' });
      return;
    }

    // 3. Povlačenje svih cena sortiranih hronološki po datumu početka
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

    // 4. Upis u keš na 1 sat (3600 sekundi)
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
