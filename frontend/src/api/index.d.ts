export declare function resolveApiBaseUrl(env: {
    PROD?: boolean;
    VITE_API_URL?: string;
}): string;
export declare const API_BASE_URL: string;
/**
 * Wrapper oko nativnog `fetch` koji dodaje:
 *   - Automatski base URL (VITE_API_URL iz .env)
 *   - `credentials: 'include'` za HttpOnly kolačiće (autentikacija)
 *   - `Content-Type: application/json` kao default zaglavlje
 *
 * @param endpoint - Relativna putanja BEZ početne kose crte (npr. `'bookings/123'`)
 * @param options  - Standardne fetch RequestInit opcije (method, body, headers...)
 * @returns        - Nativni Response objekat — provjeri `.ok` u pozivaocu
 *
 * @example
 * // Čitanje
 * const res = await apiFetch('apartments');
 * const data = await res.json(); // { apartments: [...] }
 *
 * @example
 * // Kreiranje sa custom body
 * const res = await apiFetch('bookings', {
 *   method: 'POST',
 *   body: JSON.stringify({ guest: 'Marko', startDate: '...' }),
 * });
 * if (!res.ok) throw new Error((await res.json()).error);
 *
 * @example
 * // Pregaženje Content-Type za FormData upload (multipart)
 * const res = await apiFetch('upload', {
 *   method: 'POST',
 *   body: formData,
 *   headers: {}, // Prazan objekat — browser postavlja boundary automatski
 * });
 */
declare const apiFetch: (endpoint: string, options?: RequestInit) => Promise<Response>;
export default apiFetch;
