// shared/dates.ts
export declare const ymdStringBrand: unique symbol;

export type YMDString = string & {
  readonly [ymdStringBrand]: true;
};

const YMD_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

export const DEFAULT_PROPERTY_TIMEZONE = 'Europe/Belgrade';
export const DEFAULT_CHECK_IN_TIME = '14:00';
export const DEFAULT_CHECK_OUT_TIME = '10:00';

/**
 * Jedini konstruktor za brendirani YMDString:
 * 1. Proverava tačan regex ^\d{4}-\d{2}-\d{2}$
 * 2. Proverava stvarni kalendarski datum (odbija 2027-02-29, 2027-02-31, 2027-13-01)
 * 3. Vraća brendirani YMDString
 */
export function parseYMDString(input: unknown): YMDString {
  if (typeof input !== 'string') {
    throw new Error('Datum mora biti tekst u formatu YYYY-MM-DD.');
  }
  const match = YMD_REGEX.exec(input);
  if (!match) {
    throw new Error(`Neispravan format datuma (očekivano YYYY-MM-DD): ${input}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw new Error(`Kalendarski nepostojeći datum: ${input}`);
  }
  return input as YMDString;
}

export function isValidYMD(input: unknown): input is YMDString {
  try {
    parseYMDString(input);
    return true;
  } catch {
    return false;
  }
}

export function nightsBetween(startYMD: YMDString, endYMD: YMDString): number {
  const [sy, sm, sd] = startYMD.split('-').map(Number);
  const [ey, em, ed] = endYMD.split('-').map(Number);
  return Math.round((Date.UTC(ey!, em! - 1, ed!) - Date.UTC(sy!, sm! - 1, sd!)) / MS_PER_DAY);
}

export function addDaysYMD(ymd: YMDString, days: number): YMDString {
  const [y, m, d] = ymd.split('-').map(Number);
  const shifted = new Date(Date.UTC(y!, m! - 1, d! + days));
  return parseYMDString(shifted.toISOString().slice(0, 10));
}

export function intervalsOverlap(
  a: { startDate: YMDString; endDate: YMDString },
  b: { startDate: YMDString; endDate: YMDString },
): boolean {
  return a.startDate < b.endDate && a.endDate > b.startDate;
}

export function todayYMD(
  timeZone: string = DEFAULT_PROPERTY_TIMEZONE,
  now: Date = new Date(),
): YMDString {
  const formatted = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  return parseYMDString(formatted);
}

export function formatDisplayDate(
  ymd: YMDString,
  options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long', year: 'numeric' },
): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const utc = new Date(Date.UTC(y!, m! - 1, d!));
  return new Intl.DateTimeFormat('sr-Latn-RS', { timeZone: 'UTC', ...options }).format(utc);
}
