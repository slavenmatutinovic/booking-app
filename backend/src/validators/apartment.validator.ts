import { z } from 'zod';
import { ymdDateField, type ymdStringBrand } from '../../../shared/validators';

export const createApartmentSchema = z.object({
  name: z
    .string({ error: 'Naziv apartmana je obavezan i mora biti tekst' })
    .trim()
    .min(2, { error: 'Naziv apartmana mora imati najmanje 2 karaktera' })
    .max(100, { error: 'Naziv apartmana je predugačak' }),
  description: z
    .string({ error: 'Opis mora biti tekst' })
    .trim()
    .max(1000, { error: 'Opis je predugačak' })
    .optional()
    .nullable()
    .default(null),
});

export const createApartmentRateSchema = z.object({
  body: z
    .object({
      apartmentId: z.string().min(1, 'ID apartmana je obavezan.'),
      // [IZMENA] Zamenjeno običan z.string() strogim ymdDateField validatorom —
      // odbija nepostojeće datume (2027-02-31) i ISO timestamp-ove, i vraća brendirani YMDString
      startDate: ymdDateField('Početni datum mora biti validan datum u formatu YYYY-MM-DD.'),
      endDate: ymdDateField('Krajnji datum mora biti validan datum u formatu YYYY-MM-DD.'),
      price: z
        .number({ error: 'Cena mora biti validan broj.' })
        .positive('Cena po noći mora biti strogo veća od 0.')
        .max(100000, 'Cena je nerealno visoka.'),
      capacity: z
        .number({ error: 'Kapacitet (broj osoba) mora biti validan broj.' })
        .int('Kapacitet mora biti ceo broj.')
        .min(1, 'Kapacitet mora biti najmanje 1 osoba.')
        .max(20, 'Kapacitet ne može biti veći od 20 osoba.')
        .default(2),
    })
    .refine(
      (data) => {
        // [IZMENA] Čisto leksikografsko poređenje YMDString vrednosti za poluotvoreni interval [startDate, endDate)
        return data.endDate > data.startDate;
      },
      {
        message: 'Krajnji datum sezone mora biti strogo nakon početnog datuma.',
        path: ['endDate'],
      },
    ),
});

// IZMENJENO (FLOW-07): Uklonjen "params" objekat jer validateMiddleware validira isključivo req.body
export const updateApartmentRateSchema = z.object({
  params: z.object({
    id: z.string().min(1, 'ID sezonske cene je obavezan.'),
  }),
  body: z.object({
    price: z
      .number({ error: 'Cena mora biti validan broj.' })
      .positive('Cena po noći mora biti strogo veća od 0.')
      .max(100000, 'Cena je nerealno visoka.'),
  }),
});

export const updateApartmentSchema = createApartmentSchema.partial();
export type CreateApartmentInput = z.infer<typeof createApartmentSchema>;
export type UpdateApartmentInput = z.infer<typeof updateApartmentSchema>;
export type UpdateApartmentRateInput = z.infer<typeof updateApartmentRateSchema>;
export type CreateApartmentRateInput = z.infer<typeof createApartmentRateSchema>;
