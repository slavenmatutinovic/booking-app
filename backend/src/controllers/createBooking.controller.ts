import { Request, Response, NextFunction } from 'express';
import { fireAndForget, logger } from '../utils/logger';
import { prisma, ExtendedTransactionClient } from '../config/prisma';
import { runCombinedBackup } from '../cron/backupCreation';
import { sendBookingConfirmation } from '../utils/emailService';
import { appCache, invalidateBookingCache, CACHE_KEYS } from '../utils/cache';
import { parseStringToUTCDate, normalizeToUTCMidnight, calcNightsUTC } from '../utils/dateUtils';
import { findConflictingBooking, calculateStayPrice } from '../utils/bookingConflict';
import { calculateStayPriceShared } from '../../../shared/pricing';

// ─── [SEC-01]: STRIKTNE DEFINICIJE TIPOVA ZA RAW UPITE ────────────────────────
type ApartmentRow = { id: string };

// ─── POST /api/bookings ────────────────────────────────────────────────────────
export const createBooking = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  logger.debug({ body: req.body, userId: req.user?.userId }, '📝 POST /api/bookings');

  // 🚀 1. PROVERAVAMO DA LI ODOBRAVAMO POSTOJEĆI ZAHTEV GOSTA
  const requestBody = req.body as Record<string, unknown>;
  const { requestId } = req.body;
  const rawCapacity = Number(requestBody.capacity);
  let bookingData = {
    apartmentId: 'unknown',
    guest: '',
    email: '',
    phone: null as string | null,
    startDate: new Date(),
    endDate: new Date(),
    createdAt: undefined as Date | undefined,
    capacity: rawCapacity,
  };
  try {
    // 🛡️ STROGA KONTROLA KAPACITETA SA FRONTENDA (Nema više fallbacks!)

    if (isNaN(rawCapacity) || rawCapacity <= 0 || !Number.isInteger(rawCapacity)) {
      res.status(400).json({
        error: 'Kritična greška u validaciji sistema.',
        details:
          'Izabrani kapacitet (broj osoba) nije validan. Molimo osvežite stranicu i pokušajte ponovo.',
      });
      return;
    }
    if (requestId) {
      // Admin je kliknuo "Odobri" na tabeli zahteva
      const request = await prisma.reservationRequest.findUnique({
        where: { id: String(requestId) },
      });

      if (!request || request.status !== 'PENDING_APPROVAL') {
        res.status(404).json({ error: 'Zahtev ne postoji, istakao je ili je već obrađen.' });
        return;
      }

      // Pakujemo podatke iz zahteva za transakciju
      bookingData = {
        apartmentId: request.apartmentId,
        guest: request.guest,
        email: request.email,
        phone: request.phone,
        startDate: request.startDate,
        endDate: request.endDate,
        createdAt: request.createdAt,
        capacity: rawCapacity, // Čuvamo originalni datum kreiranja zahteva u rezervaciji za evidenciju
      };
    } else {
      // Standardno ručno kreiranje od strane admina — pokrećemo Zod validaciju unosa

      // 🔒 SADA JE OVDE KONAČNA POBEDA: Podaci su već 100% validirani i transformisani u Date objekte
      // od strane našeg pametnog uslovnog middleware-a na ruti! Čitamo ih direktno iz req.body.
      bookingData = {
        apartmentId: String(requestBody.apartmentId || ''),
        guest: String(requestBody.guest || ''),
        email: String(requestBody.email || ''),
        phone: requestBody.phone ? String(requestBody.phone) : null,
        startDate: new Date(requestBody.startDate as string),
        endDate: new Date(requestBody.endDate as string),
        capacity: rawCapacity, // Koristimo strogo proveren kapacitet sa frontenda i ovde
        createdAt: new Date(), // Postavljamo datum kreiranja direktno ovde, ne očekujemo ga od frontenda
      };
    }

    const utcStartDate = normalizeToUTCMidnight(parseStringToUTCDate(bookingData.startDate));
    const utcEndDate = normalizeToUTCMidnight(parseStringToUTCDate(bookingData.endDate));

    // Pokretanje interaktivne transakcije sa izolacijom i zaključavanjem reda
    const booking = await prisma.$transaction(
      async (tx: ExtendedTransactionClient) => {
        // 1. Provera postojanja apartmana uz zaključavanje reda (Pessimistic Read/Write)
        // Koristi se sirov SQL unutar transakcije da bi se sprečili konkurentni upisi na isti apartman
        const apartments = await tx.$queryRaw<ApartmentRow[]>`
        SELECT id FROM "Apartment" WHERE id = ${bookingData.apartmentId} FOR UPDATE
      `;

        if (!apartments || apartments.length === 0) {
          throw new Error('APARTMENT_NOT_FOUND');
        }

        // 🆕  Povlačimo sve sezone za ovaj apartman unutar transakcije
        const rates = await tx.apartmentRate.findMany({
          where: { apartmentId: bookingData.apartmentId },
          orderBy: { startDate: 'asc' },
        });

        if (await findConflictingBooking(tx, bookingData.apartmentId, utcStartDate, utcEndDate)) {
          throw new Error('BOOKING_CONFLICT');
        }
        const totalNights = calcNightsUTC(utcStartDate, utcEndDate);

        // 🎯 Koristimo bezbedno upakovani kapacitet sa frontenda (Garantuje tačan proračun BUG-03)
        const bookingCapacity = bookingData.capacity;

        // 🎯 POZIV ZAJEDNIČKE FUNKCIJE: Računamo cenu munjevito i 100% bezbedno!
        const serverCalculatedTotalPrice = calculateStayPriceShared({
          rates, // Čisti, izravni proslijed s apsolutnom i strogom sigurnošću!
          startDateInput: utcStartDate,
          totalNights,
          bookingCapacity,
        }) as number; // Očekujemo samo broj nazad, breakdown nam nije potreban ovde

        // 3. Kreiranje rezervacije u istoj atomičnoj operaciji
        const newBooking = await tx.booking.create({
          data: {
            apartmentId: bookingData.apartmentId,
            guest: bookingData.guest,
            email: bookingData.email,
            phone: bookingData.phone?.trim() ?? '',
            startDate: utcStartDate,
            endDate: utcEndDate,
            status: 'CONFIRMED',
            totalPrice: serverCalculatedTotalPrice,
            capacity: bookingCapacity,
            createdAt: bookingData.createdAt ?? new Date(),
          },
          include: { apartment: { select: { id: true, name: true } } },
        });
        // Bez ovoga zahtev ostaje PENDING_APPROVAL i pojavljuje se ponovo u listi zahteva
        if (requestId) {
          await tx.reservationRequest.update({
            where: { id: String(requestId) },
            data: { status: 'APPROVED' },
          });
          logger.info({ requestId }, '✅ ReservationRequest označen kao APPROVED');
        }

        return newBooking;
      },
      {
        // Postavljanje kraćeg timeout-a za transakciju radi performansi (opciono)
        timeout: 5000,
      },
    );

    // 🚀 [KESH INVALIDACIJA] — OVDE JE TAČNO MESTO ZA ČIŠĆENJE
    // Pošto je transakcija prošla, uzimamo sve ključeve i čistimo isključivo rezervacije
    invalidateBookingCache();
    appCache.del(CACHE_KEYS.PENDING_REQUESTS);

    logger.info(
      { bookingId: booking.id, totalPrice: booking.totalPrice },
      '✅ Rezervacija kreirana unutar transakcije',
    );
    res.status(201).json({ message: 'Rezervacija je uspešno kreirana', booking });

    fireAndForget(sendBookingConfirmation(booking), {
      action: 'SEND_BOOKING_CONFIRMATION_EMAIL',
      bookingId: booking.id,
    });
    // 📊 Excel i backup — fire & forget, ne blokira odgovor
    fireAndForget(runCombinedBackup('booking_mutation'), {
      action: 'SYNC_COMBINED_BACKUP_AFTER_CREATE',
      bookingId: booking.id,
    });
  } catch (error: unknown) {
    // ═════════════════════════════════════════════════════════════════════════
    // ERROR HANDLING
    // ═════════════════════════════════════════════════════════════════════════

    const failedApartmentId = bookingData?.apartmentId
      ? String(bookingData.apartmentId)
      : 'unknown';

    if (error instanceof Error) {
      // ─────────────────────────────────────────────────────────────────────
      // 1. Apartman ne postoji u bazi
      // ─────────────────────────────────────────────────────────────────────
      // Obrada greške kada odabrani apartman fizički ne postoji u bazi podataka
      if (error.message === 'APARTMENT_NOT_FOUND') {
        logger.warn({ apartmentId: failedApartmentId }, '⚠️ createBooking — apartman ne postoji');
        res.status(404).json({ error: `Apartman sa ID ${failedApartmentId} ne postoji` });
        return;
      }

      // ─────────────────────────────────────────────────────────────────────
      // 2. Konflikt termina (drugi korisnik je zauzeo)
      // ─────────────────────────────────────────────────────────────────────
      // Obrada greške kada je drugi korisnik u milisekundi zauzeo isti termin (Konkurentnost)
      if (error.message === 'BOOKING_CONFLICT') {
        logger.warn(
          { apartmentId: failedApartmentId },
          '⚠️ createBooking — konflikt termina unutar transakcije',
        );
        res.status(409).json({ error: 'Termin nije slobodan — postoji preklapajuća rezervacija' });
        return;
      }

      /// ─────────────────────────────────────────────────────────────────────
      // 3. Nedostaje cenovnik za odabrani period
      // ─────────────────────────────────────────────────────────────────────
      if (error.message && error.message.startsWith('PRICING_FAILED:')) {
        logger.warn(
          { apartmentId: failedApartmentId, errMessage: error.message },
          '⚠️ Pokušaj kreiranja rezervacije bez definisane cene za odabrani period',
        );

        // ZAŠTO 422 (Unprocessable Entity)?
        // - Ovo nije bag — admin nije konfigurisao cene za taj period
        // - Zahtev je sintaksno ispravan, ali semantički nevalidan
        // - 422 je tačan HTTP status za ovaj slučaj
        res.status(422).json({
          error:
            'Za odabrane datume ili kapacitet nije definisana sezonska cena. Molimo admina da postavi cenovnik pre kreiranja rezervacije.',
        });
        return;
      }
    }
    // ─────────────────────────────────────────────────────────────────────
    // 4. Sve ostale greške — globalni error handler
    // ─────────────────────────────────────────────────────────────────────
    logger.error({ err: error }, '❌ createBooking — neočekivana greška na transakciji');
    next(error); // ← Prosleđuje grešku globalnom handleru
  }
};
