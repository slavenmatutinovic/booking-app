// backend/src/utils/email/helpers.ts
import { formatDisplayDate, nightsBetween, YMDString } from '../../../../shared/dates';

export function formatDateSr(ymd: YMDString): string {
  return formatDisplayDate(ymd, { day: 'numeric', month: 'long', year: 'numeric' });
}

export function calcNights(startYMD: YMDString, endYMD: YMDString): number {
  return nightsBetween(startYMD, endYMD);
}

export function escapeHtml(unsafe: string): string {
  return String(unsafe)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
