// backend/src/controllers/guestRequests.controller.ts

import { Request, Response, NextFunction } from 'express';
import { ExtendedTransactionClient, prisma } from '../config/prisma';
import { fireAndForget, logger } from '../utils/logger';
import { randomUUID } from 'crypto';
import { appCache, CACHE_KEYS, invalidateBookingCache } from '../utils/cache';
import { sendNewRequestToAdmin, sendRequestReceivedToGuest } from '../utils/emailService';
import { env } from '../config/env';
import { findConflictingBooking } from '../utils/bookingConflict';
import { normalizeToUTCMidnight, parseStringToUTCDate } from '../utils/dateUtils';

// ═══════════════════════════════════════════════════════════════════════════════
// ✅ verifyReservationEmail — POPRAVLJENA VERZIJA (bez mutexa, bez 'any')
// ═══════════════════════════════════════════════════════════════════════════════
/**
 * GET /api/bookings/requests/verify
 * Faza 2: Gost je kliknuo na link.
 *
 * 🔒 BEZBEDNOSNI MEHANIZAM:
 * Umesto in-memory mutexa (koji NE RADI u multi-instance deploymentu),
 * koristimo Postgres transakciju sa SELECT ... FOR UPDATE.
 *
 * ZAŠTO JE OVO BOLJE:
 * - Mutex: Radi samo unutar JEDNOG procesa (RAM) — ako imaš 2+ instance,
 *   dva korisnika mogu istovremeno da verifikuju isti zahtev → dupla potvrda
 * - Postgres lock: Radi na nivou BAZE — deljen između svih procesa/instanci
 *
 * TIPSKA BEZBEDNOST:
 * - Koristimo ExtendedTransactionClient (isti tip kao u createBooking.controller.ts)
 * - Nema 'any' tipa nigde — TypeScript proverava sve operacije
 * - findConflictingBooking prima PrismaTransaction | typeof prisma,
 *   pa ExtendedTransactionClient je kompatibilan (obećava iste metode)
 */
export const verifyReservationEmail = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const { token } = req.query;
  const MAX_PENDING_PER_SLOT = 5;

  if (!token) {
    res.status(400).send('<h1>Greška: Verifikacioni token nedostaje.</h1>');
    return;
  }

  try {
    // ═════════════════════════════════════════════════════════════════════════
    // KORAK 1: Čitamo zahtev VAN transakcije (samo SELECT, nije kritično)
    // ═════════════════════════════════════════════════════════════════════════
    //
    // ZAŠTO VAN TRANSAKCIJE?
    // - Ovo je samo "read" operacija — nema rizika od race condition-a
    // - Ako zahtev ne postoji ili je istekao, odmah vraćamo 404
    // - Ne opterećujemo connection pool nepotrebnim zaključavanjem
    const targetRequest = await prisma.reservationRequest.findUnique({
      where: { emailToken: String(token) },
      include: { apartment: { select: { id: true, name: true } } },
    });

    const nowUTC = new Date();
    if (
      !targetRequest ||
      targetRequest.status !== 'PENDING_EMAIL' ||
      targetRequest.expiresAt < nowUTC
    ) {
      res
        .status(404)
        .send('<h1>Verifikacija neuspešna: Link je nevažeći ili je istekao rok od 2 sata.</h1>');
      return;
    }

    // ═════════════════════════════════════════════════════════════════════════
    // KORAK 2: Kritična sekcija UNUTAR transakcije
    // ═════════════════════════════════════════════════════════════════════════
    //
    // 🔒 ZAŠTO JE OVO ATOMSKI?
    // - SELECT ... FOR UPDATE zaključava red u bazi
    // - Ako dva procesa istovremeno pokušaju da verifikuju,
    //   drugi ČEKA dok prvi ne završi (commit/rollback)
    // - Ovo radi čak i ako imaš 100 instanci backenda
    //
    // 📝 TIPSKA ANOTACIJA:
    // - `tx` je tipa ExtendedTransactionClient (iz prisma.ts)
    // - Ovo je Omit<Prisma.TransactionClient, 'apartmentRate'> & { ... }
    // - TypeScript zna tačno koje metode su dostupne — nema 'any'

    const updatedRequest = await prisma.$transaction(
      async (tx: ExtendedTransactionClient) => {
        // 2. Zaključavamo apartman da sprečimo konkurentne modifikacije
        await tx.$executeRaw`
        SELECT id FROM "Apartment" 
        WHERE id = ${targetRequest.apartmentId} 
        FOR UPDATE
      `;

        // 3. Proveravamo konflikt unutar transakcije (atomski)
        const isConflicting = await findConflictingBooking(
          tx, // ← Prosleđujemo transakciju, ne globalni prisma
          targetRequest.apartmentId,
          targetRequest.startDate,
          targetRequest.endDate,
        );

        if (isConflicting) {
          throw new Error('Izabrani termin je u međuvremenu zauzet potvrđenom rezervacijom.');
        }

        // 4. Brojimo trenutne pending zahteve za ovaj termin
        const currentPendingCount = await tx.reservationRequest.count({
          where: {
            apartmentId: targetRequest.apartmentId,
            status: 'PENDING_APPROVAL',
            startDate: { lt: targetRequest.endDate },
            endDate: { gt: targetRequest.startDate },
          },
        });

        if (currentPendingCount >= MAX_PENDING_PER_SLOT) {
          throw new Error(
            `Lista čekanja za ovaj termin je puna. Maksimalan broj zahteva na pregledu je ${MAX_PENDING_PER_SLOT}.`,
          );
        }

        // 5. Ažuriramo status u PENDING_APPROVAL
        const adminApprovalTimeout = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24h

        return await tx.reservationRequest.update({
          where: { id: targetRequest.id },
          data: {
            status: 'PENDING_APPROVAL',
            emailToken: null, // Jednokratna upotreba linka
            expiresAt: adminApprovalTimeout,
          },
        });
      },
      {
        timeout: 5000, // 5 sekundi max trajanje transakcije
      },
    );

    // 6. Invalidacija keša
    appCache.del(CACHE_KEYS.PENDING_REQUESTS);
    invalidateBookingCache();

    logger.info(
      { requestId: updatedRequest.id },
      '🚀 Zahtev uspešno potvrđen i prebačen u PENDING_APPROVAL',
    );

    // 7. Obaveštavamo admina
    fireAndForget(
      sendNewRequestToAdmin({
        id: targetRequest.id,
        guest: targetRequest.guest,
        email: targetRequest.email,
        phone: targetRequest.phone || '',
        startDate: targetRequest.startDate,
        endDate: targetRequest.endDate,
        apartment: targetRequest.apartment,
      }),
      {
        action: 'SEND_ADMIN_NEW_REQUEST_EMAIL',
        requestId: targetRequest.id,
      },
    );

    res.status(200).send(`
      <div style="font-family: sans-serif; text-align: center; padding: 50px; background-color: #f9fafb; min-height: 100vh;">
        <div style="max-width: 500px; margin: 0 auto; background: white; padding: 40px; border-radius: 8px; box-shadow: 0 4px 6px rgba(0,0,0,0.05);">
          <h1 style="color: #10b981; margin-bottom: 10px;">Email uspešno verifikovan! 🎉</h1>
          <p style="color: #4b5563; font-size: 16px; line-height: 1.5;">Vaš zahtev je potvrđen i prosleđen administraciji na pregled.</p>
        </div>
      </div>
    `);
  } catch (error: unknown) {
    logger.error({ err: error }, '❌ verifyReservationEmail exception caught');

    const isBookingConflict =
      error instanceof Error &&
      (error.message.includes('zauzet') ||
        error.message.includes('puna') ||
        error.message.includes('Overlap'));

    if (isBookingConflict) {
      res.status(409).send(`
        <div style="font-family: sans-serif; text-align: center; margin-top: 50px;">
          <h1 style="color: #ef4444;">Zahtev odbijen</h1>
          <p style="color: #4b5563;">Izabrani termin je u međuvremenu zauzet. Molimo Vas izaberite drugi datum.</p>
          <a href="${env.FRONTEND_URL}" style="color: #2563eb; text-decoration: underline;">Nazad na kalendar</a>
        </div>
      `);
      return;
    }

    next(error);
  }
};

/**
 * POST /api/bookings/requests
 * Faza 1: Prima formu od gosta, generiše token i zaključava u PENDING_EMAIL statusu na 2 sata.
 */
export const createBookingRequest = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  logger.debug(
    { body: { ...req.body, email: '[REDACTED]' } },
    '📬 POST /api/bookings/requests (Faza 1 - PENDING_EMAIL)',
  );

  try {
    const { apartmentId, guest, email, phone, startDate, endDate } = req.body as {
      apartmentId: string;
      guest: string;
      email: string;
      phone: string;
      startDate: string | Date;
      endDate: string | Date;
    };
    // 🔒 100% STRIKTAN UTC: Normalizujemo dolazne datume pre ulaska u bazu

    const utcStartDate = normalizeToUTCMidnight(parseStringToUTCDate(startDate));

    const utcEndDate = normalizeToUTCMidnight(parseStringToUTCDate(endDate));

    const emailTimeout = new Date(Date.now() + 2 * 60 * 60 * 1000); // 2 sata u ms
    const token = randomUUID();

    // 🛡️ POKRETANJE TRANSAKCIJE: Zaključavamo proces upisa zahteva radi apsolutne sigurnosti podataka
    const newRequest = await prisma.$transaction(async (tx: ExtendedTransactionClient) => {
      // 1. Izvršavamo sirovi PostgreSQL row-level lock nad apartmanom da zaustavimo paralelne niti
      await tx.$executeRaw`SELECT id FROM "Apartment" WHERE id = ${apartmentId} FOR UPDATE`;

      // 2. Proveravamo konflikt unutar tekuće izolovane transakcije (tx) [N-01]
      const isConflicting = await findConflictingBooking(tx, apartmentId, utcStartDate, utcEndDate);
      if (isConflicting) {
        throw new Error('BOOKING_ALREADY_TAKEN');
      }

      // 3. Ako je termin slobodan, kreiramo privremeni zahtev gosta unutar iste transakcije
      return await tx.reservationRequest.create({
        data: {
          apartmentId: String(apartmentId),
          guest: guest.trim(),
          email: email.trim().toLowerCase(),
          phone: phone?.trim() || '',
          startDate: utcStartDate,
          endDate: utcEndDate,
          status: 'PENDING_EMAIL',
          emailToken: token,
          expiresAt: emailTimeout,
        },
        include: {
          apartment: { select: { id: true, name: true } },
        },
      });
    });

    const verificationLink = `${env.BACKEND_URL}/api/bookings/verify?token=${token}`;

    // Fire & Forget email slanje sa obaveznim osiguranjem Promise-a od nepostojećih mockova
    fireAndForget(
      sendRequestReceivedToGuest({
        id: newRequest.id,
        guest: newRequest.guest,
        email: newRequest.email,
        phone: newRequest.phone,
        startDate: newRequest.startDate,
        endDate: newRequest.endDate,
        apartment: newRequest.apartment,
        verificationLink,
      }),
      {
        action: 'SEND_GUEST_VERIFICATION_EMAIL',
        requestId: newRequest.id,
      },
    );
    logger.info(
      { requestId: newRequest.id },
      '✅ Zahtev upisan pod transakcijskom zaštitom PENDING_EMAIL',
    );

    res.status(201).json({
      message: 'Zahtev primljen. Molimo potvrdite vašu rezervaciju preko email-a u roku od 2 sata.',
      requestId: newRequest.id,
    });
  } catch (error: unknown) {
    const errMessage = error instanceof Error ? error.message : '';

    if (errMessage === 'BOOKING_ALREADY_TAKEN') {
      res
        .status(409)
        .json({ error: 'Izabrani termin je u međuvremenu zauzet potvrđenom rezervacijom.' });
      return;
    }

    logger.error({ err: error }, '❌ createBookingRequest — neočekivana greška u transakciji');
    next(error);
  }
};
