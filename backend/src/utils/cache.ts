// backend/src/utils/cache.ts — JEDINI FAJL ZA KEŠ
//
// Centralizovana konfiguracija keša za celu aplikaciju.
// Svi kontroleri uvoze odavde — ne kreirati nove NodeCache instance.
//
// TTL vrednosti:
//   - apartmani: 3600s (1h) — lista se retko menja
//   - rezervacije: 1800s (30min) — menja se pri svakoj mutaciji (invalidacija!)
//
// Invalidacija keša:
//   Svaka mutacija (CREATE/UPDATE/DELETE) mora pozvati:
//     const keys = appCache.keys();
//     keys.filter(k => k.startsWith('bookings:')).forEach(k => appCache.del(k));
//   Ovo je već implementirano u bookings.controller.ts.
//
import NodeCache from 'node-cache';
import { logger } from './logger';

// =============================================================================
// 📦 NODE CACHE INSTANCA
// =============================================================================

export const appCache = new NodeCache({
  stdTTL: 1800, // 30 minuta — podrazumevano za rezervacije
  checkperiod: 120, // Provera isteklih ključeva svakih 2 minuta
});

export const CACHE_KEYS = {
  // Ključ za listu svih apartmana
  APARTMENTS: 'apartments:all',
  // Dinamički ključ za rezervacije po mesecu/apartmanu
  BOOKINGS: (startMonth?: string, endMonth?: string, apartmentId?: string) => {
    const range = startMonth && endMonth ? `${startMonth}_${endMonth}` : startMonth || 'all';
    const apt = apartmentId || 'all';
    return `bookings:${range}:${apt}`;
  },
  // 📬  Statički ključ za listu i broj zahteva na čekanju
  PENDING_REQUESTS: 'requests:pending:all',
} as const;

// =============================================================================
// 🟢 INVALIDACIJA KEŠA REZERVACIJA
// =============================================================================

/**
 * 🧹 CENTRALIZOVANA EVIKCIJA KEŠA ZA REZERVACIJE
 *
 * Skanira sve ključeve u RAM-u i briše one koji počinju sa "bookings:"
 *
 * ZAŠTO OVO RADI:
 * - Sve rezervacije su keširane sa prefiksom "bookings:"
 * - Bilo da je "bookings:2026-07:all" ili "bookings:2026-07:apt-123"
 * - Filtriramo po prefiksu i brišemo sve varijante
 *
 * KADA SE POZIVA:
 * - Nakon CREATE booking (createBooking.controller.ts)
 * - Nakon UPDATE booking (bookings.controller.ts)
 * - Nakon DELETE booking (bookings.controller.ts)
 * - Nakon EXPIRE request (cleanupCron.ts)
 */
export function invalidateBookingCache(): void {
  // Extract all keys currently stored inside memory buffer layers
  const activeKeys = appCache.keys();
  try {
    // Filter for structural variants (matches bookings:all:all, bookings:2026-05:all, etc.)
    const targetedBookingKeys = activeKeys.filter((key) => key.startsWith('bookings:'));

    // Evict matched keys atomically out of RAM storage arrays
    targetedBookingKeys.forEach((key) => appCache.del(key));
    logger.debug(
      `[CACHE ENGINE] Evicted ${targetedBookingKeys.length} stale booking keys from RAM.`,
    );
  } catch (cacheErr) {
    // Greška u kešu ne sme da sruši kreiranje rezervacije, samo je logujemo
    logger.error({ err: cacheErr }, '⚠️ Greška prilikom brisanja keša rezervacija');
  }
}

// =============================================================================
// 🍪 COOKIE OPTIONS — Helper za autentikaciju
// =============================================================================

/**
 * 🍪 Konfiguracija bezbednih opcija kolačića
 *
 * ZAŠTO JE OVO VAŽNO:
 * - httpOnly: true → JavaScript ne može da čita kolačić (zaštita od XSS)
 * - secure: true (production) → Kolačić se šalje samo preko HTTPS
 * - sameSite: 'strict' (production) → Kolačić se ne šalje na cross-site zahteve
 *
 * RAZLIKA IZMEĐU DEV I PROD:
 * - Development: secure=false, sameSite='lax' → Radi na http://localhost
 * - Production: secure=true, sameSite='strict' → Zahteva HTTPS i strogu politiku
 */

export const getCookieOptions = () => {
  const isProduction = process.env.NODE_ENV === 'production';
  return {
    httpOnly: true,
    secure: isProduction, // true samo u produkciji (zahteva HTTPS)
    sameSite: isProduction ? ('strict' as const) : ('lax' as const),
  };
};

/**
 * 🧹 CENTRALIZOVANA EVIKCIJA KEŠA ZA APARTMANE
 * ✅ USKLAĐENO: Briše makro-liste i selektivne pojedinačne apartmane hronološki.
 * Osigurava da se klijentske i admin izmene trenutno odraze na svim endpointima.
 */
export function invalidateApartmentCache(apartmentId?: string): void {
  // 1. Ako je prosleđen ID, čistimo specifične instance i pripadajuće stope
  if (apartmentId && typeof apartmentId === 'string') {
    appCache.del(`apartment:${apartmentId}`); // Base ključ (legacy)
    appCache.del(`apartment:${apartmentId}:auth`); // Admin/Viewer varijanta
    appCache.del(`apartment:${apartmentId}:anon`); // Anonimni varijanta
    appCache.del(`apartment_rates:${apartmentId}`); // Sezonske cene
  }

  // Debug log — pomaže pri debugging-u keš problema
  logger.debug(
    { apartmentId },
    '🧹 Obrisani svi keš ključevi za apartman (base, auth, anon, rates)',
  );

  // 2. Trajno čistimo krovnu listu svih apartmana da nateramo re-fetch iz baze
  appCache.del(CACHE_KEYS.APARTMENTS);

  logger.debug('🧹 Obrisana globalna lista apartmana iz keša');
}
