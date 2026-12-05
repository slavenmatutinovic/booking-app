import { z } from 'zod';
import { isValidYMD, nightsBetween, todayYMD } from './dates';
import { MAX_BOOKING_DAYS } from './index';

export const ymdDateField = (errorMsg: string) =>
  z.preprocess(
    (val) => (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(val) ? val.slice(0, 10) : val),
    z
      .string({ error: errorMsg })
      .regex(/^\d{4}-\d{2}-\d{2}$/, errorMsg)
      .refine(isValidYMD, { message: 'Kalendarski nepostojeći datum.' }),
  );

/**
 * Proverava redosled datuma (odlazak posle dolaska) i maksimalno trajanje (MAX_BOOKING_DAYS).
 */
export const validateBookingDatesRefinement = (
  data: { startDate?: unknown; endDate?: unknown },
  ctx: z.RefinementCtx,
  isRequest = false,
) => {
  const { startDate, endDate } = data;
  if (typeof startDate !== 'string' || typeof endDate !== 'string') return;
  if (!isValidYMD(startDate) || !isValidYMD(endDate)) return;

  const nights = nightsBetween(startDate, endDate);
  if (nights < 1) {
    ctx.addIssue({
      code: 'custom',
      message: 'Datum odlaska mora biti najmanje jedan dan posle datuma dolaska.',
      path: ['endDate'],
    });
    return;
  }

  if (nights > MAX_BOOKING_DAYS) {
    const entityName = isRequest ? 'Zahtev' : 'Rezervacija';
    ctx.addIssue({
      code: 'custom',
      message: `${entityName} ne može trajati duže od ${MAX_BOOKING_DAYS} dana.`,
      path: ['endDate'],
    });
  }
};

// =============================================================================
// 📝 1. createBookingSchema (Admin direktna rezervacija)
// =============================================================================
export const createBookingSchema = z
  .object({
    apartmentId: z
      .string({ message: 'ID apartmana je obavezan.' })
      .min(1, 'ID apartmana ne može biti prazan.'),
    guest: z
      .string({ message: 'Ime gosta mora biti tekst.' })
      .min(2, 'Ime gosta mora imati najmanje 2 karaktera.')
      .max(100, 'Ime gosta je predugačko.')
      .transform((s: string) => s.trim()),
    email: z
      .string({ message: 'Email je obavezan.' })
      .email({ error: 'Neispravan format email adrese.' })
      .max(255, 'Email je predugačak.')
      .transform((s: string) => s.trim().toLowerCase()),
    phone: z
      .string({ message: 'Broj telefona mora biti tekst.' })
      .max(30, 'Broj telefona je predugačak.')
      .optional()
      .nullable(),
    // IZMENJENO (PL-04): Poredi se direktno sa današnjim datumom u zoni objekta (Europe/Belgrade)
    startDate: ymdDateField('startDate mora biti validan datum u formatu YYYY-MM-DD.').refine(
      (ymd: string) => ymd >= todayYMD(),
      { message: 'Početni datum ne može biti u prošlosti.' },
    ),
    endDate: ymdDateField('endDate mora biti validan datum u formatu YYYY-MM-DD.'),
    capacity: z.coerce
      .number({ message: 'Kapacitet mora biti broj.' })
      .int('Kapacitet mora biti ceo broj.')
      .min(1, 'Kapacitet mora biti najmanje 1 osoba.')
      .max(20, 'Kapacitet prelazi maksimalni dozvoljeni limit objekta.'),
  })
  .superRefine((data, ctx) => validateBookingDatesRefinement(data, ctx, false));

// =============================================================================
// 📝 2. updateBookingSchema (Izmena rezervacije / Drag & Drop)
// =============================================================================
export const updateBookingSchema = z
  .object({
    apartmentId: z.string().min(1).optional(),
    guest: z
      .string()
      .min(2)
      .max(100)
      .transform((s) => s.trim())
      .optional(),
    email: z
      .string()
      .email()
      .max(255)
      .transform((s) => s.trim().toLowerCase())
      .optional(),
    phone: z.string().max(30).nullable().optional(),
    // IZMENJENO: Korišćenje ymdDateField umesto isoDatetime
    startDate: ymdDateField('startDate mora biti u formatu YYYY-MM-DD.').optional(),
    endDate: ymdDateField('endDate mora biti u formatu YYYY-MM-DD.').optional(),
    capacity: z.coerce.number().int().min(1).max(20).optional(),
    status: z.enum(['CONFIRMED', 'CANCELLED']).optional(),
    // DODATO (FLOW-11): Kontrola da li se gostu šalje email pri izmeni termina
    notifyGuest: z.boolean().default(false),
  })
  .superRefine((data, ctx) => {
    if (data.startDate && data.endDate) {
      validateBookingDatesRefinement(
        { startDate: data.startDate, endDate: data.endDate },
        ctx,
        false,
      );
    }
  });

// =============================================================================
// 📝 3. createGuestRequestSchema (Javni zahtev gosta)
// =============================================================================
export const createGuestRequestSchema = z
  .object({
    apartmentId: z.string().min(1, 'ID apartmana ne može biti prazan.'),
    guest: z
      .string()
      .min(2)
      .max(100)
      .transform((s: string) => s.trim()),
    email: z
      .string()
      .email('Neispravan format email adrese.')
      .max(255)
      .transform((s: string) => s.trim().toLowerCase()),
    phone: z
      .string()
      .max(30)
      .optional()
      .nullable()
      .transform((s) => s?.trim() || ''),
    startDate: ymdDateField('startDate mora biti u formatu YYYY-MM-DD.').refine(
      (ymd: string) => ymd >= todayYMD(),
      { message: 'Datum početka ne može biti u prošlosti.' },
    ),
    endDate: ymdDateField('endDate mora biti u formatu YYYY-MM-DD.'),
    // DODATO (PL-06 / FLOW-06): Obavezan kapacitet pri slanju zahteva gosta
    capacity: z.coerce
      .number({ message: 'Kapacitet mora biti broj.' })
      .int('Kapacitet mora biti ceo broj.')
      .min(1, 'Kapacitet mora biti najmanje 1 osoba.')
      .max(20, 'Kapacitet prelazi maksimalni dozvoljeni limit objekta.'),
  })
  .superRefine((data, ctx) => validateBookingDatesRefinement(data, ctx, true));

// =============================================================================
// 📝 4. conditionalGuestSchema (Odobravanje zahteva)
// =============================================================================
export const conditionalGuestSchema = z.object({
  guest: createBookingSchema.shape.guest,
  email: createBookingSchema.shape.email,
  phone: createBookingSchema.shape.phone,
});

export type CreateBookingInput = z.infer<typeof createBookingSchema>;
export type UpdateBookingInput = z.infer<typeof updateBookingSchema>;
export type CreateGuestRequestInput = z.infer<typeof createGuestRequestSchema>;
