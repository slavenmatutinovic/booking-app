// DODATO (PL-04, PL-05, PL-12): Brendirani tip garantuje da funkcije primaju validiran YYYY-MM-DD format
export type YMDString = string & { readonly __brand: 'YMDString' };

const YMD_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

// DODATO (PL-04, PL-18): Centralna konfiguracija vremenske zone objekta i vremena smene gostiju
export const DEFAULT_PROPERTY_TIMEZONE = 'Europe/Belgrade';
export const DEFAULT_CHECK_IN_TIME = '14:00';
export const DEFAULT_CHECK_OUT_TIME = '10:00';

/**
 * DODATO: Strogo parsira YYYY-MM-DD u UTC ponoć i odbija kalendarski nepostojeće datume (npr. 2027-02-31).
 */
export function parseYMDToUTCDate(ymd: string): Date {
  const match = YMD_REGEX.exec(ymd);
  if (!match) {
    throw new Error(`Neispravan format datuma: ${ymd}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  const date = new Date(Date.UTC(year, month - 1, day));
  // Provera da JS Date nije automatski prelio nepostojeći datum u sledeći mesec (npr. 31. feb -> 3. mar)
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new Error(`Kalendarski nepostojeći datum: ${ymd}`);
  }
  return date;
}

/**
 * DODATO: Bezbedna boolean provera validnosti YYYY-MM-DD stringa bez bacanja izuzetaka.
 */
export function isValidYMD(ymd: string): boolean {
  try {
    parseYMDToUTCDate(ymd);
    return true;
  } catch {
    return false;
  }
}

/**
 * DODATO: Konvertuje Date objekat (npr. iz Prisma @db.Date kolone) u YYYY-MM-DD string.
 */
export function dateToYMD(date: Date): YMDString {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new Error('Nevalidan Date objekat za konverziju u YMD.');
  }
  return date.toISOString().slice(0, 10) as YMDString;
}

/**
 * DODATO (PL-05): Računa broj noćenja između dva YYYY-MM-DD stringa.
 * Koristi UTC milisekunde pa je 100% imuno na promene letnjeg/zimskog računanja vremena (DST).
 */
export function nightsBetween(startYMD: string, endYMD: string): number {
  const startMs = parseYMDToUTCDate(startYMD).getTime();
  const endMs = parseYMDToUTCDate(endYMD).getTime();
  return Math.round((endMs - startMs) / MS_PER_DAY);
}

/**
 * DODATO (PL-04): Vraća današnji kalendarski datum (YYYY-MM-DD) u vremenskoj zoni objekta,
 * nezavisno od vremenske zone servera ili pregledača gosta.
 */
export function todayYMD(
  timeZone: string = DEFAULT_PROPERTY_TIMEZONE,
  now: Date = new Date(),
): YMDString {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now) as YMDString;
}

/**
 * DODATO: Dodaje ili oduzima N kalendarskih dana na YYYY-MM-DD string bez lokalnih timezone grešaka.
 */
export function addDaysYMD(ymd: string, days: number): YMDString {
  const d = parseYMDToUTCDate(ymd);
  d.setUTCDate(d.getUTCDate() + days);
  return dateToYMD(d);
}

/**
 * DODATO (PL-16): Formatira YYYY-MM-DD za prikaz korisniku i u mejlovima isključivo na srpskoj latinici.
 */
export function formatDisplayDate(
  ymd: string,
  options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long', year: 'numeric' },
): string {
  const date = parseYMDToUTCDate(ymd);
  return new Intl.DateTimeFormat('sr-Latn-RS', {
    timeZone: 'UTC',
    ...options,
  }).format(date);
}
