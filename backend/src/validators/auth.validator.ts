// backend/src/validators/auth.validator.ts
import { z } from 'zod';

const MAX_DETAILS_DEPTH = 2;
const MAX_OBJECT_KEYS = 15;
const MAX_ARRAY_ITEMS = 10;
const CONTROL_CHARS_REGEX = /\p{Cc}+/gu;

function sanitizeLogText(value: string, maxLen = 300): string {
  // Uklanja CR/LF i ASCII kontrolne karaktere (sprečava log forging / poisoning)
  return value.replace(CONTROL_CHARS_REGEX, ' ').trim().slice(0, maxLen);
}

function sanitizeDetailsValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'boolean' || typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === 'string') {
    return sanitizeLogText(value, 300);
  }
  if (depth >= MAX_DETAILS_DEPTH) {
    return '[TRUNCATED]';
  }
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_ARRAY_ITEMS)
      .map((item) => sanitizeDetailsValue(item, depth + 1))
      .filter((v) => v !== undefined);
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).slice(0, MAX_OBJECT_KEYS);
    const out: Record<string, unknown> = {};
    for (const [rawKey, rawVal] of entries) {
      const cleanKey = sanitizeLogText(rawKey, 64);
      if (!cleanKey) continue;
      const cleanVal = sanitizeDetailsValue(rawVal, depth + 1);
      if (cleanVal !== undefined) {
        out[cleanKey] = cleanVal;
      }
    }
    return out;
  }
  return undefined;
}

export const loginSchema = z.object({
  // ✅ ISPRAVNO ZA ZOD v4: Koristi se top-level z.email() i ključ 'message'
  email: z
    .email({ message: 'Neispravan format emaila' })
    .max(255, { message: 'Email ne može biti duži od 255 karaktera.' }),

  password: z
    .string()
    .min(1, { message: 'Lozinka je obavezna' })
    .max(128, { message: 'Lozinka ne može biti duža od 128 karaktera.' }),
});

export type LoginInput = z.infer<typeof loginSchema>;

// 🛡️ Stroga Zod šema za validaciju logova sa frontenda
export const frontendLogSchema = z.object({
  level: z.enum(['info', 'warn', 'error'], {
    message: 'Nivo loga mora biti info, warn ili error.',
  }),

  message: z
    .string()
    .min(1, { message: 'Poruka loga ne može biti prazna.' })
    .max(255, { message: 'Poruka loga je predugačka.' })
    .transform((val) => sanitizeLogText(val, 255)),

  errorDetails: z
    .unknown()
    .optional()
    .transform((val) => sanitizeDetailsValue(val, 0)),

  url: z
    .url({ message: 'URL mora biti u ispravnom formatu.' })
    .max(500, { message: 'URL ne može biti duži od 500 karaktera.' })
    .transform((rawUrl) => {
      const parsed = new URL(rawUrl);
      // Odbacuje query string (?token=...) i hash (#...)
      return sanitizeLogText(`${parsed.origin}${parsed.pathname}`, 250);
    })
    .optional(),
});
