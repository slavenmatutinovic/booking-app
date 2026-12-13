import { Request, Response, NextFunction } from 'express';
import { env } from '../config/env';
import { logger } from '../utils/logger';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function getAllowedOrigins(): Set<string> {
  const origins =
    env.NODE_ENV === 'production'
      ? [env.FRONTEND_URL]
      : ['http://localhost:5173', 'http://127.0.0.1:5173', env.FRONTEND_URL];

  const normalized = new Set<string>();
  for (const raw of origins) {
    if (!raw) continue;
    try {
      normalized.add(new URL(raw).origin);
    } catch {
      // Ignoriši nevalidne URL-ove
    }
  }
  return normalized;
}

/**
 * 🛡️ SEC-06: Eksplicitna Origin/Referer zaštita od CSRF napada za cookie autentikaciju.
 *
 * Pravila za state-changing zahteve (POST, PUT, PATCH, DELETE):
 * 1. Bezbedne metode (GET, HEAD, OPTIONS) uvek prolaze.
 * 2. Ako zahtev ne nosi auth kolačić (`req.cookies?.token`), CSRF preko kolačića nije moguć -> prolazi.
 * 3. Ako zahtev nosi auth kolačić, mora imati validan `Origin` (ili `Referer`) koji se tačno
 *    poklapa sa kanonskim `FRONTEND_URL` origin-om (u suprotnom vraća 403 Forbidden).
 */
export const verifyCsrfOrigin = (req: Request, res: Response, next: NextFunction): void => {
  if (SAFE_METHODS.has(req.method.toUpperCase())) {
    next();
    return;
  }

  // Ako se autentikacija ne oslanja na kolačić (npr. javni zahtev gosta bez login-a ili Bearer header),
  // nema rizika od ambient-credential CSRF napada.
  const hasSessionCookie = Boolean(req.cookies?.token);
  if (!hasSessionCookie) {
    next();
    return;
  }

  const allowedOrigins = getAllowedOrigins();
  const originHeader = req.get('origin');
  const refererHeader = req.get('referer');

  let requestOrigin: string | null = null;

  if (originHeader) {
    try {
      requestOrigin = new URL(originHeader).origin;
    } catch {
      requestOrigin = null;
    }
  } else if (refererHeader) {
    try {
      requestOrigin = new URL(refererHeader).origin;
    } catch {
      requestOrigin = null;
    }
  }

  if (!requestOrigin || !allowedOrigins.has(requestOrigin)) {
    logger.warn(
      {
        method: req.method,
        path: req.originalUrl,
        origin: originHeader ?? null,
        referer: refererHeader ?? null,
        ip: req.ip,
      },
      '🚨 SEC-06 CSRF GUARD: Blokirana mutacija sa neovlašćenog ili nedostajućeg Origin/Referer zaglavlja!',
    );
    res.status(403).json({
      error: 'CSRF zaštita: Neovlašćen izvor zahteva (Origin/Referer ne odgovara).',
    });
    return;
  }

  next();
};
