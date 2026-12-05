import { parseUTCDate } from '../../../../shared/index';

export const escapeHtml = (unsafeString: unknown): string => {
  if (unsafeString === null || unsafeString === undefined) return '';

  return String(unsafeString)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
};

export function formatDateSr(date: Date | string): string {
  const utcDate = parseUTCDate(date);
  return utcDate.toLocaleDateString('sr-RS', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export function calcNights(start: Date | string, end: Date | string): number {
  const cleanStart = parseUTCDate(start);
  const cleanEnd = parseUTCDate(end);
  const diff = cleanEnd.getTime() - cleanStart.getTime();
  return Math.round(diff / (1000 * 60 * 60 * 24));
}
