// backend/src/persistence/dateAdapter.ts
import { parseYMDString, YMDString } from '../../../../shared/dates';

/**
 * DB granica (upis / filter): YMDString -> UTC ponoć Date za Prisma @db.Date.
 */
export function dateOnlyToPrismaDate(ymd: YMDString): Date {
  const [year, month, day] = ymd.split('-').map(Number);
  return new Date(Date.UTC(year!, month! - 1, day!, 0, 0, 0, 0));
}

/**
 * DB granica (čitanje): Prisma @db.Date -> validirani domenski YMDString.
 */
export function prismaDateToDateOnly(date: Date): YMDString {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new Error('Nevalidan Prisma Date objekat iz baze podataka.');
  }
  return parseYMDString(date.toISOString().slice(0, 10));
}
