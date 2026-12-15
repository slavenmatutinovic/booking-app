// backend/src/tests/env.unit.test.ts
import { describe, it, expect } from '@jest/globals';
import { parseEnv } from '../config/env';
import os from 'os';
import path from 'path';
import { assertSafeTestDatabase } from './test-utils';

const insideProjectDir = path.resolve(__dirname, '../../../backend/backups');

const SAFE_PROD_BACKUP_DIR = path.join(os.tmpdir(), 'booking-app-prod-backups');

const VALID_BASE_ENV: NodeJS.ProcessEnv = {
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/booking_test',
  JWT_SECRET: 'super_tajni_kljuc_sa_najmanje_32_karaktera_12345',
};

const VALID_PROD_ENV: NodeJS.ProcessEnv = {
  ...VALID_BASE_ENV,
  NODE_ENV: 'production',
  BACKEND_URL: 'https://zaostrog-apartmani.hr',
  FRONTEND_URL: 'https://zaostrog-apartmani.hr',
  BACKUP_DIR: SAFE_PROD_BACKUP_DIR,
  BACKUP_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
};

describe('⚙️ env.ts — Validacija environment varijabli (DEP-05)', () => {
  describe('Development i Test režim (fallback vrednosti)', () => {
    it('ENV-01 — Postavlja localhost fallback vrednosti u development režimu kada URL-ovi nisu definisani', () => {
      const parsed = parseEnv({
        ...VALID_BASE_ENV,
        NODE_ENV: 'development',
      });

      expect(parsed.BACKEND_URL).toBe('http://localhost:4000');
      expect(parsed.FRONTEND_URL).toBe('http://localhost:5173');
    });

    it('ENV-02 — Prilagođava fallback BACKEND_URL ako je zadat custom PORT', () => {
      const parsed = parseEnv({
        ...VALID_BASE_ENV,
        NODE_ENV: 'test',
        PORT: '4500',
      });

      expect(parsed.BACKEND_URL).toBe('http://localhost:4500');
    });

    it('ENV-03 — Uklanja trailing slash sa URL-ova', () => {
      const parsed = parseEnv({
        ...VALID_BASE_ENV,
        NODE_ENV: 'development',
        BACKEND_URL: 'http://localhost:4000///',
        FRONTEND_URL: 'http://localhost:5173/',
      });

      expect(parsed.BACKEND_URL).toBe('http://localhost:4000');
      expect(parsed.FRONTEND_URL).toBe('http://localhost:5173');
    });
  });

  describe('Production režim (stroga bezbednosna pravila)', () => {
    it('ENV-04 — Prihvata validne HTTPS produkcijske URL-ove', () => {
      const parsed = parseEnv(VALID_PROD_ENV);
      expect(parsed.BACKEND_URL).toBe('https://zaostrog-apartmani.hr');
      expect(parsed.FRONTEND_URL).toBe('https://zaostrog-apartmani.hr');
    });

    it('ENV-05 — Pada ako u produkciji nedostaju BACKEND_URL ili FRONTEND_URL', () => {
      expect(() =>
        parseEnv({
          ...VALID_BASE_ENV,
          NODE_ENV: 'production',
          BACKUP_ENCRYPTION_KEY: 'a'.repeat(64),
          BACKUP_DIR: insideProjectDir,
        }),
      ).toThrow(/BACKEND_URL je obavezan|FRONTEND_URL je obavezan/);
    });

    it('ENV-06 — Pada ako BACKEND_URL u produkciji koristi HTTP umesto HTTPS', () => {
      expect(() =>
        parseEnv({
          ...VALID_BASE_ENV,
          NODE_ENV: 'production',
          BACKEND_URL: 'http://zaostrog-apartmani.hr',
          FRONTEND_URL: 'https://zaostrog-apartmani.hr',
          BACKUP_ENCRYPTION_KEY: 'a'.repeat(64),
          BACKUP_DIR: insideProjectDir,
        }),
      ).toThrow(/BACKEND_URL u produkciji mora koristiti HTTPS protokol/);
    });

    it('ENV-07 — Pada ako FRONTEND_URL u produkciji koristi HTTP umesto HTTPS', () => {
      expect(() =>
        parseEnv({
          ...VALID_BASE_ENV,
          NODE_ENV: 'production',
          BACKEND_URL: 'https://zaostrog-apartmani.hr',
          FRONTEND_URL: 'http://zaostrog-apartmani.hr',
          BACKUP_ENCRYPTION_KEY: 'a'.repeat(64),
          BACKUP_DIR: insideProjectDir,
        }),
      ).toThrow(/FRONTEND_URL u produkciji mora koristiti HTTPS protokol/);
    });

    it('ENV-08 — Pada ako u produkciji URL pokazuje na localhost ili 127.0.0.1 (čak i preko HTTPS)', () => {
      expect(() =>
        parseEnv({
          ...VALID_BASE_ENV,
          NODE_ENV: 'production',
          BACKEND_URL: 'https://localhost:4000',
          FRONTEND_URL: 'https://zaostrog-apartmani.hr',
        }),
      ).toThrow(/ne sme pokazivati na localhost ili 127\.0\.0\.1/);

      expect(() =>
        parseEnv({
          ...VALID_BASE_ENV,
          NODE_ENV: 'production',
          BACKEND_URL: 'https://zaostrog-apartmani.hr',
          FRONTEND_URL: 'https://127.0.0.1:5173',
          BACKUP_ENCRYPTION_KEY: 'a'.repeat(64),
          BACKUP_DIR: insideProjectDir,
        }),
      ).toThrow(/ne sme pokazivati na localhost ili 127\.0\.0\.1/);
    });
  });
});
it('ENV-09 (SEC-08) — Pada ako je zadat INSTANCE_MODE=multi bez REDIS_URL', () => {
  expect(() =>
    parseEnv({
      ...VALID_BASE_ENV,
      NODE_ENV: 'production',
      BACKEND_URL: 'https://zaostrog-apartmani.hr',
      FRONTEND_URL: 'https://zaostrog-apartmani.hr',
      INSTANCE_MODE: 'multi',
      BACKUP_ENCRYPTION_KEY: 'a'.repeat(64),
      BACKUP_DIR: insideProjectDir,
    }),
  ).toThrow(/SEC-08: Multi-instance/);
});

it('ENV-10 (SEC-08) — Prihvata INSTANCE_MODE=multi kada je zadat validan REDIS_URL', () => {
  const parsed = parseEnv({
    ...VALID_PROD_ENV,
    INSTANCE_MODE: 'multi',
    REDIS_URL: 'redis://localhost:6379',
  });

  expect(parsed.INSTANCE_MODE).toBe('multi');
});

it('ENV-11 (SEC-13) — Pada u produkciji ako nedostaje BACKUP_DIR ili ako je putanja relativna', () => {
  expect(() =>
    parseEnv({
      ...VALID_BASE_ENV,
      NODE_ENV: 'production',
      BACKEND_URL: 'https://zaostrog-apartmani.hr',
      FRONTEND_URL: 'https://zaostrog-apartmani.hr',
      BACKUP_ENCRYPTION_KEY: 'a'.repeat(64),
    }),
  ).toThrow(/SEC-13: BACKUP_DIR je obavezan/);

  expect(() =>
    parseEnv({
      ...VALID_BASE_ENV,
      NODE_ENV: 'production',
      BACKEND_URL: 'https://zaostrog-apartmani.hr',
      FRONTEND_URL: 'https://zaostrog-apartmani.hr',
      BACKUP_ENCRYPTION_KEY: 'a'.repeat(64),
      BACKUP_DIR: './relative-backups',
    }),
  ).toThrow(/SEC-13: BACKUP_DIR mora biti apsolutna putanja/);
});

it('ENV-12 (SEC-13) — Odbija BACKUP_DIR ako se nalazi unutar direktorijuma aplikacije (web-root)', () => {
  const insideProjectDir = path.resolve(__dirname, '../../../backend/backups');

  expect(() =>
    parseEnv({
      ...VALID_BASE_ENV,
      NODE_ENV: 'production',
      BACKEND_URL: 'https://zaostrog-apartmani.hr',
      FRONTEND_URL: 'https://zaostrog-apartmani.hr',
      BACKUP_ENCRYPTION_KEY: 'a'.repeat(64),
      BACKUP_DIR: insideProjectDir,
    }),
  ).toThrow(/ne sme biti unutar direktorijuma aplikacije/);
});

describe('🛡️ SEC-15 — Zaštita od destruktivnog cleanup-a nad pogrešnom bazom', () => {
  it('SEC15-01 — Dozvoljava lokalnu bazu sa _test sufiksom', () => {
    expect(() =>
      assertSafeTestDatabase('postgresql://testuser:pass@localhost:5432/booking_test'),
    ).not.toThrow();
  });

  it('SEC15-02 — Blokira bazu bez _test sufiksa (npr. produkcijska baza)', () => {
    expect(() =>
      assertSafeTestDatabase('postgresql://user:pass@localhost:5432/booking_prod'),
    ).toThrow(/SEC-15 BLOCKED/);
  });

  it('SEC15-03 — Blokira udaljeni (remote) host čak i ako baza ima _test sufiks', () => {
    expect(() =>
      assertSafeTestDatabase('postgresql://user:pass@db.render.com:5432/booking_test'),
    ).toThrow(/SEC-15 BLOCKED/);
  });
});
