// backend/src/controllers/adminRequests.controller.ts

import { Request, Response, NextFunction } from 'express';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/prisma';
import { fireAndForget, logger } from '../utils/logger';
import { ApiError, ReservationRequest } from '../../../shared/index';
import { appCache, CACHE_KEYS } from '../utils/cache';
import { sendRequestRejectedToGuest } from '../utils/emailService';
import { prismaDateToDateOnly } from '../../../backend/src/config/persistance/dateAdapter';

type PendingRequestWithApartment = Prisma.ReservationRequestGetPayload<{
  include: { apartment: { select: { id: true; name: true } } };
}>;
/**
 * GET /api/bookings/requests/pending
 * 🔑 ADMIN-ONLY: Vraća listu svih aktivnih zahteva gostiju na čekanju
 */
export const getPendingRequests = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  logger.debug(
    { adminId: req.user?.userId },
    '📋 GET /api/bookings/requests/pending — Admin panel',
  );
  try {
    const cachedRequests = appCache.get<ReservationRequest[]>(CACHE_KEYS.PENDING_REQUESTS);
    if (cachedRequests) {
      res.json(cachedRequests);
      return;
    }
    const requests = await prisma.reservationRequest.findMany({
      where: { status: 'PENDING_APPROVAL' },
      include: { apartment: { select: { id: true, name: true } } },
      orderBy: { createdAt: 'desc' },
    });

    const mappedRequests: ReservationRequest[] = requests.map((r) => ({
      id: r.id,
      apartmentId: r.apartmentId,
      guest: r.guest,
      email: r.email,
      phone: r.phone,
      startDate: prismaDateToDateOnly(r.startDate),
      endDate: prismaDateToDateOnly(r.endDate),
      status: r.status,
      expiresAt: r.expiresAt.toISOString(),
      createdAt: r.createdAt.toISOString(),
      apartment: r.apartment,
    }));

    appCache.set(CACHE_KEYS.PENDING_REQUESTS, mappedRequests, 300);
    res.json(mappedRequests);
  } catch (error) {
    logger.error({ err: error }, '❌ getPendingRequests — greška pri listanju zahteva');
    next(error);
  }
};

/**
 * PATCH /api/bookings/requests/:id/reject
 * 🔑 ADMIN-ONLY: Odbija zahtev gosta (menja status u REJECTED)
 */
export const rejectRequest = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const { id } = req.params;
  logger.info({ requestId: id, adminId: req.user?.userId }, '❌ Odbijanje zahteva pokrenuto');
  if (!id || typeof id !== 'string') {
    const errorResponse: ApiError = { error: 'ID zahteva je obavezan parametar.' };
    res.status(400).json(errorResponse);
    return;
  }
  try {
    const existingRequest = await prisma.reservationRequest.findUnique({
      where: { id },
      include: { apartment: { select: { id: true, name: true } } },
    });
    if (!existingRequest || existingRequest.status !== 'PENDING_APPROVAL') {
      res.status(404).json({ error: 'Zahtev ne postoji ili je već obrađen.' });
      return;
    }
    await prisma.reservationRequest.update({
      where: { id, status: 'PENDING_APPROVAL' },
      data: { status: 'REJECTED' },
    });
    appCache.del(CACHE_KEYS.PENDING_REQUESTS);
    res.json({ message: 'Zahtev za rezervaciju je uspešno odbijen.' });

    const safePhone = existingRequest.phone ?? '';
    fireAndForget(
      sendRequestRejectedToGuest({
        id: existingRequest.id,
        guest: existingRequest.guest,
        email: existingRequest.email,
        phone: safePhone,
        startDate: prismaDateToDateOnly(existingRequest.startDate),
        endDate: prismaDateToDateOnly(existingRequest.endDate),
        apartment: existingRequest.apartment,
      }),
      {
        action: 'SEND_REQUEST_REJECTED_EMAIL',
        requestId: existingRequest.id,
      },
    );
  } catch (error: unknown) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2025') {
      const errorResponse: ApiError = { error: 'Zahtev ne postoji ili je već obrađen/odbijen.' };
      res.status(404).json(errorResponse);
      return;
    }
    logger.error({ err: error }, '❌ rejectRequest — neočekivana greška');
    next(error);
  }
};

// =============================================================================
// 📊 GET /api/bookings/requests/count — [NOVO] Broj pending zahteva za badge
// =============================================================================

export const getPendingRequestsCount = async (
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    // IZMENJENO: Zamenjeno "any[]" sa tipom "PendingRequestWithApartment[]"
    const cachedRequests = appCache.get<PendingRequestWithApartment[]>(CACHE_KEYS.PENDING_REQUESTS);
    if (cachedRequests) {
      res.json({ count: cachedRequests.length });
      return;
    }
    const count = await prisma.reservationRequest.count({
      where: { status: 'PENDING_APPROVAL' },
    });
    res.json({ count });
  } catch (error) {
    logger.error({ err: error }, '❌ getPendingRequestsCount — greška');
    next(error);
  }
};
/**
 * POST /api//bookings/requests/approve
 * 🔑 ADMIN-ONLY: Atomska transakcija za odobrenje i kreiranje rezervacije
 */
// obavlja se u bookings.controler.ts jer uključuje kreiranje rezervacije i provjeru konflikta u transakciji
