import { z } from 'zod';
import { ymdDateField } from '../../../shared/validators';
import { isValidYMD, nightsBetween } from '../../../shared/dates';

export const createApartmentSchema = z.object({
  name: z
    .string({ error: 'Naziv apartmana je obavezan i mora biti tekst' })
    .min(2, { error: 'Naziv apartmana mora imati najmanje 2 karaktera' })
    .max(100, { error: 'Naziv apartmana je predugačak' }),
  description: z
    .string({ error: 'Opis mora biti tekst' })
    .max(1000, { error: 'Opis je predugačak' })
    .optional()
    .nullable()
    .default(null),
});

export const createApartmentRateSchema = z
  .object({
    body: z.object({
      apartmentId: z.string().min(1, 'ID apartmana je obavezan.'),
      // IZMENJENO: Korišćenje ymdDateField sa strogom kalendarskom proverom
      startDate: ymdDateField('Neispravan format početnog datuma (YYYY-MM-DD).'),
      endDate: ymdDateField('Neispravan format krajnjeg datuma (YYYY-MM-DD).'),
      price: z.number().positive('Cena mora biti veća od nule.'),
      capacity: z
        .number()
        .int()
        .min(1, 'Kapacitet mora biti najmanje 1 osoba.')
        .max(20, 'Kapacitet ne može biti veći od 20 osoba.'),
    }),
  })
  .refine(
    (schemaData) => {
      const { startDate, endDate } = schemaData.body;
      if (!isValidYMD(startDate) || !isValidYMD(endDate)) return true;
      return nightsBetween(startDate, endDate) >= 1;
    },
    {
      message:
        'Završni datum sezone mora biti striktno nakon početnog datuma (sezona ne može trajati 0 dana).',
      path: ['body', 'endDate'],
    },
  );

// IZMENJENO (FLOW-07): Uklonjen "params" objekat jer validateMiddleware validira isključivo req.body
export const updateApartmentRateSchema = z.object({
  body: z.object({
    price: z
      .number({ message: 'Cena je obavezna i mora biti broj.' })
      .positive('Cena mora biti veća od 0.'),
  }),
});

export const updateApartmentSchema = createApartmentSchema.partial();
export type CreateApartmentInput = z.infer<typeof createApartmentSchema>;
export type UpdateApartmentInput = z.infer<typeof updateApartmentSchema>;
export type UpdateApartmentRateInput = z.infer<typeof updateApartmentRateSchema>;
export type CreateApartmentRateInput = z.infer<typeof createApartmentRateSchema>;
