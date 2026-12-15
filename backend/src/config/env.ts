/**
 * env.ts — Validacija environment varijabli pri pokretanju aplikacije.
 *
 * Parsiranje se dešava pri importu modula. Ako obavezna varijabla nedostaje,
 * aplikacija odmah pada sa jasnom porukom greške — "fail fast" princip.
 * Ovo je bolje od tihe greške koja bi se pojavila mnogo kasnije u runtime-u.
 *
 * z.coerce.number() za PORT konvertuje string "4000" (sve env varijable su
 * strings) u broj — bez toga bi Express slušao na `NaN` portu.
 *
 * DATABASE_URL koristi .min(1) umesto .url() jer Zod-ov .url() validator
 * odbacuje validne PostgreSQL URL šeme poput postgresql:// ili postgres://.
 *
 * SMTP varijable su opcionalne — aplikacija radi bez email konfiguracije,
 * ali će logujući upozorenje pri pokretanju (emailovi se neće slati).
 
## Deployment Architecture Constraints (SEC-08)
- **Single-Instance Only:** Aplikacija mora raditi kao jedna Node.js instanca (`instances: 1` u PM2 / 1 replika u Docker-u).
- **Razlozi:**
  1. `appCache` (`node-cache`) i `express-rate-limit` koriste lokalni RAM jednog procesa.
  2. `initBackupCron` i `initCleanupCron` se pokreću unutar procesa i upisuju lokalne fajlove na disk (`booking_app_secure_backups`).
- **Putanja za horizontalno skaliranje:** Pre pokretanja više instanci iza load balancera, potrebno je uvesti `REDIS_URL` sa `ioredis` + `rate-limit-redis` i izdvojiti cron poslove u poseban worker proces.
*/

import { z } from 'zod';
import 'dotenv/config'; // Osigurava da su .env varijable učitane pre provere
import path from 'path';

const isLocalhostUrl = (urlStr: string): boolean => {
  try {
    const { hostname } = new URL(urlStr);
    return (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '::1' ||
      hostname === '[::1]'
    );
  } catch {
    return false;
  }
};

const envSchema = z
  .object({
    // ─── Baza podataka ───────────────────────────────────────────────────────
    DATABASE_URL: z.string().min(1, 'DATABASE_URL je obavezna varijabla'),
    // Koristi se .min(1) jer .url() zna da odbaci postgresql:// protokole

    // ─── JWT autentikacija ───────────────────────────────────────────────────
    // min(32) zahteva bar 256-bit ključ — ispod toga JWT nije bezbedan
    JWT_SECRET: z.string().min(32, 'JWT_SECRET mora imati najmanje 32 karaktera za bezbednost'),

    // ─── Server ──────────────────────────────────────────────────────────────
    PORT: z.coerce.number().default(4000),
    // z.coerce.number() uspešno pretvara string "4000" iz .env-a u pravi broj

    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),

    BACKEND_URL: z
      .string()
      .url({ message: 'BACKEND_URL mora biti validan URL format (npr. https://mojsajt.com)' })
      .optional(),

    // [IZMENA] Uklonjen bezuslovni .default('http://localhost:5173') — sada je .optional() dok se ne proveri NODE_ENV
    FRONTEND_URL: z
      .string()
      .url({ message: 'FRONTEND_URL mora biti validan URL format (npr. https://mojsajt.com)' })
      .optional(),
    // ─── Seed lozinka (za db:seed komandu) ───────────────────────────────────
    ADMIN_SEED_PASSWORD: z.string().min(4).optional(),

    // ─── Email (SMTP) ─────────────────────────────────────────────────────────
    //
    // Sve SMTP varijable su opcionalne. Ako SMTP_HOST, SMTP_USER ili SMTP_PASS
    // nedostaju, emailService.ts će logujući upozorenje i preskočiti slanje.
    //
    // Gmail primer:
    //   SMTP_HOST=smtp.gmail.com
    //   SMTP_PORT=587
    //   SMTP_SECURE=false        # true za port 465 (SSL), false za 587 (STARTTLS)
    //   SMTP_USER=vaš.email@gmail.com
    //   SMTP_PASS=abcd efgh ijkl mnop   # Gmail App Password (ne prava lozinka!)
    //   SMTP_FROM="Booking System <vaš.email@gmail.com>"
    //
    // Mailtrap (development sandbox):
    //   SMTP_HOST=sandbox.smtp.mailtrap.io
    //   SMTP_PORT=2525
    //   SMTP_USER=<iz Mailtrap dashboard-a>
    //   SMTP_PASS=<iz Mailtrap dashboard-a>
    //
    SMTP_HOST: z.string().optional(),
    SMTP_PORT: z.coerce.number().default(587),

    // SMTP_SECURE: "true" za SSL port 465, "false" za STARTTLS port 587
    // z.string().transform() konvertuje env string u boolean
    SMTP_SECURE: z
      .string()
      .default('false')
      .transform((v) => v === 'true'),

    SMTP_USER: z.string().optional(),
    SMTP_PASS: z.string().optional(),

    // Display name i email adresa pošiljaoca
    SMTP_FROM: z.string().default('Booking System <noreply@booking.local>'),

    // Admin email prima kopiju svake rezervacije i otkazivanja
    // Opcionalan — ako nije postavljen, samo gost dobija email
    ADMIN_EMAIL: z
      .string()
      .refine((val) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val), {
        message: 'ADMIN_EMAIL mora biti validna email adresa',
      })
      .optional(),
    DISABLE_RATE_LIMITER: z
      .string()
      .default('false')
      .transform((v) => v === 'true'),
    BACKUP_DIR: z.string().trim().min(1).optional(),
    TRUST_PROXY: z
      .string()
      .optional()
      .transform((val) => {
        if (!val || val === 'false') return false;
        if (val === 'true') return 1;
        const num = Number(val);
        return Number.isInteger(num) && num >= 0 ? num : 1;
      }),
    INSTANCE_MODE: z.enum(['single', 'multi']).default('single'),
    REDIS_URL: z.string().url().optional(),
    BACKUP_ENCRYPTION_KEY: z.preprocess(
      (val) =>
        typeof val === 'string' && val.trim() === ''
          ? undefined
          : typeof val === 'string'
            ? val.trim()
            : val,
      z
        .string()
        .regex(/^[0-9a-fA-F]{64}$/, {
          message:
            'BACKUP_ENCRYPTION_KEY mora biti 64-karakterni hex string (32 bajta za AES-256).',
        })
        .optional(),
    ),
  })
  // [NOVO] Stroga validacija produkcijskih URL-ova (obaveznost, HTTPS protokol i zabrana localhost-a)
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === 'production') {
      if (!data.BACKEND_URL) {
        ctx.addIssue({
          code: 'custom',
          path: ['BACKEND_URL'],
          message: 'BACKEND_URL je obavezan kada je NODE_ENV=production.',
        });
      } else {
        if (!data.BACKEND_URL.startsWith('https://')) {
          ctx.addIssue({
            code: 'custom',
            path: ['BACKEND_URL'],
            message: 'BACKEND_URL u produkciji mora koristiti HTTPS protokol.',
          });
        }
        if (isLocalhostUrl(data.BACKEND_URL)) {
          ctx.addIssue({
            code: 'custom',
            path: ['BACKEND_URL'],
            message: 'BACKEND_URL u produkciji ne sme pokazivati na localhost ili 127.0.0.1.',
          });
        }
      }
      const pm2InstanceId = process.env.NODE_APP_INSTANCE;
      const isClusterWorker = pm2InstanceId !== undefined && pm2InstanceId !== '0';

      if (data.INSTANCE_MODE === 'multi' || isClusterWorker) {
        if (!data.REDIS_URL) {
          ctx.addIssue({
            code: 'custom',
            path: ['REDIS_URL'],
            message:
              'SEC-08: Multi-instance / cluster režim zahteva REDIS_URL za deljeni session cache i rate limiting. Trenutna konfiguracija podržava isključivo single-instance deployment.',
          });
        }
      }
      if (data.NODE_ENV === 'production' && !data.BACKUP_ENCRYPTION_KEY) {
        ctx.addIssue({
          code: 'custom',
          path: ['BACKUP_ENCRYPTION_KEY'],
          message: 'SEC-11: BACKUP_ENCRYPTION_KEY je obavezan u produkciji za šifrovanje bekapa.',
        });
      }
      if (data.NODE_ENV === 'production' && !data.BACKUP_DIR) {
        ctx.addIssue({
          code: 'custom',
          path: ['BACKUP_DIR'],
          message: 'SEC-13: BACKUP_DIR je obavezan u produkciji (npr. /var/backups/booking-app).',
        });
      }

      if (data.BACKUP_DIR) {
        if (!path.isAbsolute(data.BACKUP_DIR)) {
          ctx.addIssue({
            code: 'custom',
            path: ['BACKUP_DIR'],
            message: 'SEC-13: BACKUP_DIR mora biti apsolutna putanja.',
          });
        }

        // Provera da bekap direktorijum nije unutar samog projekta (web-root / deploy paket)
        const projectRoot = path.resolve(__dirname, '../../../..');
        const resolvedBackup = path.resolve(data.BACKUP_DIR);
        if (
          resolvedBackup === projectRoot ||
          resolvedBackup.startsWith(`${projectRoot}${path.sep}`)
        ) {
          ctx.addIssue({
            code: 'custom',
            path: ['BACKUP_DIR'],
            message:
              'SEC-13: BACKUP_DIR ne sme biti unutar direktorijuma aplikacije (web-root / deploy paket).',
          });
        }
      }

      if (!data.FRONTEND_URL) {
        ctx.addIssue({
          code: 'custom',
          path: ['FRONTEND_URL'],
          message: 'FRONTEND_URL je obavezan kada je NODE_ENV=production.',
        });
      } else {
        if (!data.FRONTEND_URL.startsWith('https://')) {
          ctx.addIssue({
            code: 'custom',
            path: ['FRONTEND_URL'],
            message: 'FRONTEND_URL u produkciji mora koristiti HTTPS protokol.',
          });
        }
        if (isLocalhostUrl(data.FRONTEND_URL)) {
          ctx.addIssue({
            code: 'custom',
            path: ['FRONTEND_URL'],
            message: 'FRONTEND_URL u produkciji ne sme pokazivati na localhost ili 127.0.0.1.',
          });
        }
      }
    }
  })
  // [NOVO] Razvojni fallback isključivo za development/test režim, zadržava string tip u celoj aplikaciji
  .transform((data) => ({
    ...data,
    BACKEND_URL: (data.BACKEND_URL ?? `http://localhost:${data.PORT}`).replace(/\/+$/, ''),
    FRONTEND_URL: (data.FRONTEND_URL ?? 'http://localhost:5173').replace(/\/+$/, ''),
    BACKUP_DIR: path.resolve(
      data.BACKUP_DIR ?? path.resolve(__dirname, '../../../../booking_app_secure_backups'),
    ),
  }));

export const parseEnv = (rawEnv: NodeJS.ProcessEnv = process.env): EnvType => {
  return envSchema.parse(rawEnv);
};

export const env = parseEnv();

export type EnvType = z.output<typeof envSchema>;
