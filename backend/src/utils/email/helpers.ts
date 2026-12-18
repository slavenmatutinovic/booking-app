// backend/src/utils/email/helpers.ts
import { createHash } from 'crypto';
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

/**
 * Deterministički SHA-256 hash verifikacionog tokena.
 * Sirovi token se šalje isključivo gostu emailom, dok se u bazi čuva njegov hash.
 */
export function hashEmailToken(rawToken: string): string {
  return createHash('sha256').update(rawToken.trim(), 'utf8').digest('hex');
}
