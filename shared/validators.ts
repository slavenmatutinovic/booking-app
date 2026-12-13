import { z } from 'zod';
import {
  todayYMD,
  nightsBetween,
  isValidYMD,
  parseYMDString,
  type YMDString,
  type ymdStringBrand,
} from './dates';
import { MAX_BOOKING_DAYS } from './index';
export type { ymdStringBrand } from './dates';

export const ymdDateField = (errorMsg: string) =>
  z
    .string({ error: errorMsg })
    .refine(isValidYMD, { message: errorMsg })
    .transform((val): YMDString => parseYMDString(val));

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
      .trim()
      .min(2, 'Ime gosta mora imati najmanje 2 karaktera.')
      .max(100, 'Ime gosta je predugačko.'),
    email: z
      .string({ message: 'Email je obavezan.' })
      .trim()
      .toLowerCase()
      .email({ error: 'Neispravan format email adrese.' })
      .max(255, 'Email je predugačak.'),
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
    guest: z.string().trim().min(2).max(100).optional(),
    email: z.string().trim().email().max(150).optional(),
    phone: z.string().trim().max(30).nullable().optional(),
    startDate: ymdDateField('startDate mora biti u formatu YYYY-MM-DD.').optional(),
    endDate: ymdDateField('endDate mora biti u formatu YYYY-MM-DD.').optional(),
    status: z.enum(['CONFIRMED', 'CANCELLED']).optional(),
    capacity: z.coerce.number().int().min(1).max(20).optional(),
    notifyGuest: z.boolean().optional(),
  })
  .refine(
    (data) => {
      if (data.startDate && data.endDate) {
        return data.endDate > data.startDate;
      }
      return true;
    },
    {
      message: 'Datum odjave mora biti nakon datuma prijave.',
      path: ['endDate'],
    },
  );

// =============================================================================
// 📝 3. createGuestRequestSchema (Javni zahtev gosta)
// =============================================================================
export const createGuestRequestSchema = z
  .object({
    apartmentId: z.string().min(1, 'ID apartmana ne može biti prazan.'),
    // [IZMENA] .trim() ide PRE .min(2) kako nizovi sastavljeni samo od razmaka ("   ") ne bi prošli validaciju
    guest: z
      .string({ message: 'Ime gosta mora biti tekst.' })
      .trim()
      .min(2, 'Ime gosta mora imati najmanje 2 karaktera.')
      .max(100, 'Ime gosta je predugačko.'),
    // [IZMENA] .trim() i .toLowerCase() idu pre .email() da vodeći/prateći razmaci ne bi izazvali grešku
    email: z
      .string({ message: 'Email je obavezan.' })
      .trim()
      .toLowerCase()
      .email('Neispravan format email adrese.')
      .max(255, 'Email je predugačak.'),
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
    endDate: ymdDateField('endDate mora biti validan datum u formatu YYYY-MM-DD.'),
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

// [NOVO] Zod šema za atomsku POST potvrdu verifikacionog tokena
export const verifyTokenSchema = z.object({
  token: z.string().trim().min(1, 'Verifikacioni token je obavezan.'),
});
