import { Request, Response, NextFunction } from 'express';
import { prisma } from '../config/prisma'; // Koristiti singleton, ne new PrismaClient()
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import { loginSchema } from '../validators/auth.validator';
import { appCache, getCookieOptions } from '../utils/cache';
import { JWT_SIGN_OPTIONS } from '../middleware/authMiddleware';

// ─── POST /api/auth/login ──────────────────────────────────────────────────────
// ─── POST /api/auth/login ──────────────────────────────────────────────────────
export const login = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  logger.debug('🔐 Login pokušaj');

  try {
    const parseResult = loginSchema.safeParse(req.body);
    if (!parseResult.success) {
      const firstError = parseResult.error.issues[0]?.message ?? 'Neispravan unos';
      logger.warn(
        { fields: parseResult.error.issues.map((i) => i.path.join('.')) },
        '⚠️ Login validacija neuspešna',
      );
      res.status(400).json({ error: firstError });
      return;
    }

    const { email, password } = parseResult.data;

    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) {
      logger.warn({ reason: 'USER_NOT_FOUND' }, '⚠️ Login neuspešan — pogrešni kredencijali');
      res.status(401).json({ error: 'Pogrešni kredencijali' });
      return;
    }

    const isPasswordValid = await bcrypt.compare(password, user.password);
    if (!isPasswordValid) {
      logger.warn(
        { userId: user.id, reason: 'INVALID_PASSWORD' },
        '⚠️ Login neuspešan — pogrešni kredencijali',
      );
      res.status(401).json({ error: 'Pogrešni kredencijali' });
      return;
    }

    // expiresIn kao broj sekundi (jsonwebtoken v9+ preporučuje broj)
    const jwtToken = jwt.sign(
      { userId: user.id, role: user.role, tokenVersion: user.tokenVersion },
      env.JWT_SECRET,
      { ...JWT_SIGN_OPTIONS },
    );

    res.cookie('token', jwtToken, {
      httpOnly: true,
      secure: env.NODE_ENV === 'production',
      sameSite: env.NODE_ENV === 'production' ? 'strict' : 'lax',
      path: '/',
      maxAge: 2 * 60 * 60 * 1000, // 2 sata u milisekundama
    });

    logger.info({ userId: user.id, role: user.role }, '✅ Uspešna prijava');
    res.json({
      message: 'Uspešna prijava',
      user: { id: user.id, email: user.email, role: user.role },
    });
  } catch (error) {
    logger.error({ err: error }, '❌ login — neočekivana greška');
    next(error); // ← Prosleđuje grešku globalnom handleru
  }
};

// ─── POST /api/auth/logout ─────────────────────────────────────────────────────
export const logout = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
  const userId = req.user?.userId;

  if (!userId) {
    res.clearCookie('token', getCookieOptions());
    res.status(401).json({ error: 'Sesija nije pronađena.' });
    return;
  }
  logger.info({ userId }, '🚪 Korisnik se odjavio — pokrećem server-side opoziv tokena');

  // Uvek brišemo lokalni keš i browser cookie kako ovaj pregledač ne bi ostao prijavljen
  appCache.del(`user:session:${userId}`);
  res.clearCookie('token', getCookieOptions());

  try {
    await prisma.user.update({
      where: { id: userId },
      data: { tokenVersion: { increment: 1 } },
    });

    logger.info({ userId }, '✅ Server-side opoziv tokena uspešno završen (tokenVersion uvećan)');
    res.status(200).json({ message: 'Odjavljeni ste i sesija je opozvana.' });
  } catch (dbError) {
    // SEC-07: Nikada ne vraćamo 200 OK ako revokacija u bazi nije uspela!
    logger.error(
      { err: dbError, userId },
      '🚨 SEC-07 CRITICAL: Server-side opoziv JWT tokena NIJE uspeo zbog greške u bazi!',
    );
    res.status(503).json({
      error:
        'Odjava u pregledaču je izvršena, ali server-side opoziv sesije nije uspeo zbog greške u bazi. Pokušajte ponovo.',
    });
  }
};

// ─── GET /api/auth/me ──────────────────────────────────────────────────────────
// Svrha: Obnavljanje sesije posle F5, provera role, prikaz email-a u headeru
export const getMe = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  logger.debug({ userId: req.user?.userId }, '👤 GET /api/auth/me');

  try {
    // ⚡ KORAK 1: Koristimo brzi sesijski keš koji je requireAuth već napunio.
    // Time potpuno izbegavamo još jedan težak DB round-trip pri svakom F5 osvežavanju!
    const cacheKey = `user:session:${req.user!.userId}`;
    let cachedSession = appCache.get<{
      tokenVersion: number;
      role: 'ADMIN' | 'VIEWER';
      email?: string;
    }>(cacheKey);

    // Ako iz nekog razloga nema imejla u kešu, uradićemo lagan upit samo za email
    if (!cachedSession || !cachedSession.email) {
      const user = await prisma.user.findUnique({
        where: { id: req.user!.userId },
        select: { id: true, email: true, role: true, tokenVersion: true },
      });

      if (!user) {
        logger.warn({ userId: req.user?.userId }, '⚠️ /me — Korisnik više ne postoji u bazi');
        appCache.del(cacheKey);
        res.clearCookie('token', getCookieOptions());
        res.status(401).json({ error: 'Korisnik više ne postoji.' });
        return;
      }

      cachedSession = {
        tokenVersion: user.tokenVersion,
        role: user.role as 'ADMIN' | 'VIEWER',
        email: user.email,
      };

      // Osvežavamo keš sa imejlom
      appCache.set(cacheKey, cachedSession, 300);
    }

    logger.debug({ userId: req.user!.userId, role: req.user!.role }, '✅ /me — sesija validna');

    // ✅ KORAK 2: Vraćamo čiste podatke. Greška 'Property tokenVersion does not exist' je trajno uklonjena
    res.json({
      user: {
        id: req.user!.userId,
        email: cachedSession.email,
        role: req.user!.role,
      },
    });
  } catch (error) {
    logger.error({ err: error }, '❌ getMe — neočekivana greška');
    next(error);
  }
};
