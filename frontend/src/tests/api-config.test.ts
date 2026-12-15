import { describe, it, expect, vi } from 'vitest';
import { resolveApiBaseUrl } from '../api/index';

describe('🌐 resolveApiBaseUrl() — Validacija API putanje (DEP-04)', () => {
  describe('Development režim (PROD = false)', () => {
    it('FE-ENV-01 — Vraća http://localhost:4000/api kada VITE_API_URL nije postavljen', () => {
      const url = resolveApiBaseUrl({ PROD: false, VITE_API_URL: undefined });
      expect(url).toBe('http://localhost:4000/api');
    });

    it('FE-ENV-02 — Prihvata prilagođeni lokalni URL i uklanja trailing slash', () => {
      const url = resolveApiBaseUrl({ PROD: false, VITE_API_URL: 'http://127.0.0' });
      expect(url).toBe('http://127.0.0');
    });
  });

  describe('Production režim (PROD = true)', () => {
    it('FE-ENV-03 — Vraća relativni /api fallback kada VITE_API_URL nije definisan', () => {
      const url = resolveApiBaseUrl({ PROD: true, VITE_API_URL: undefined });
      expect(url).toBe('/api');
    });

    it('FE-ENV-04 — Prihvata validan produkcijski HTTPS URL i uklanja trailing slash', () => {
      const url = resolveApiBaseUrl({
        PROD: true,
        VITE_API_URL: 'https://zaostrog-apartmani.hr',
      });
      expect(url).toBe('https://zaostrog-apartmani.hr');
    });

    it('FE-ENV-05 — Baca grešku ako VITE_API_URL u produkciji pokazuje na localhost', () => {
      expect(() =>
        resolveApiBaseUrl({ PROD: true, VITE_API_URL: 'http://localhost:4000/api' }),
      ).toThrow(/KRITIČNA KONFIGURACIJA \(DEP-04\)/);

      expect(() =>
        resolveApiBaseUrl({ PROD: true, VITE_API_URL: 'https://localhost:4000/api' }),
      ).toThrow(/KRITIČNA KONFIGURACIJA \(DEP-04\)/);
    });

    it('FE-ENV-06 — Baca grešku ako VITE_API_URL u produkciji pokazuje na 127.0.0.1', () => {
      expect(() => resolveApiBaseUrl({ PROD: true, VITE_API_URL: 'http://127.0.0.1' })).toThrow(
        /KRITIČNA KONFIGURACIJA \(DEP-04\)/,
      );
    });
  });
});
import { remoteLogger } from '../utils/remoteLogger';

describe('🛡️ SEC-09: Sanitizacija URL-a i PII/token podataka u remoteLogger', () => {
  it('FE-SEC-09 — Uklanja query string/hash iz URL-a i redaktuje tokene, lozinke i emailove iz errorDetails', async () => {
    // Simuliramo URL sa osetljivim tokenom u query parametru
    window.history.pushState({}, '', '/verify?token=tajni-uuid-token-123&email=gost@test.com#hash');

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));

    await remoteLogger({
      level: 'error',
      message: 'Greška za korisnika gost@test.com na ?token=tajni-uuid-token-123',
      errorDetails: {
        email: 'gost@test.com',
        token: 'secret-jwt-123',
        nested: {
          authorization: 'Bearer abc.def.ghi',
          safeCode: 'ERR_409',
        },
      },
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [, options] = fetchSpy.mock.calls[0]!;
    const sentBody = JSON.parse(options?.body as string);

    // 1. Poslat URL ne sme sadržati ?token=... ni #hash
    expect(sentBody.url).toBe('http://localhost:3000/verify');
    expect(sentBody.url).not.toContain('tajni-uuid-token-123');

    // 2. Poruka i errorDetails moraju imati redaktovane osetljive vrednosti
    expect(sentBody.message).not.toContain('gost@test.com');
    expect(sentBody.message).not.toContain('tajni-uuid-token-123');
    expect(sentBody.errorDetails.email).toBe('[REDACTED]');
    expect(sentBody.errorDetails.token).toBe('[REDACTED]');
    expect(sentBody.errorDetails.nested.authorization).toBe('[REDACTED]');
    expect(sentBody.errorDetails.nested.safeCode).toBe('ERR_409');

    fetchSpy.mockRestore();
  });
});
