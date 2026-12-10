import { describe, it, expect } from 'vitest';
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
