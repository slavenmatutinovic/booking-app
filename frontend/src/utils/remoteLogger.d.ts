interface RemoteLogPayload {
    /** Ozbiljnost loga — određuje Pino metodu na backendu */
    level: 'info' | 'warn' | 'error';
    /** Kratka poruka — vidljiva u log fajlu, max 500 karaktera (backend truncuje) */
    message: string;
    /**
     * Opcioni kontekst — može biti string, Error, ili objekat sa detaljima.
     *
     * Primeri:
     *   errorDetails: { bookingId: '123', conflictWith: '456' }
     *   errorDetails: new Error('Timeout')
     *   errorDetails: 'Korisnički unos nije validan'
     *
     * ⚠️  Ne stavljati lozinke, tokene ili PII (Personally Identifiable Information).
     */
    errorDetails?: unknown;
}
interface RemoteLogPayload {
    level: 'info' | 'warn' | 'error';
    message: string;
    errorDetails?: unknown;
}
/**
 * Uklanja ?token=..., Bearer tokene i email adrese iz slobodnog teksta (npr. stack trace ili poruka).
 */
export declare function sanitizeLogString(input: string): string;
/**
 * Rekurzivno čisti osetljiva polja iz errorDetails objekta pre slanja na server (SEC-09).
 */
export declare function scrubSensitiveData(value: unknown, depth?: number): unknown;
export declare function getSafeCurrentUrl(): string;
/**
 * Šalje log poruku na backend (POST /api/logs) i opciono u browser konzolu.
 *
 * Nikad ne baca grešku — ako backend nije dostupan, greška se loguje
 * samo u browser konzolu. Ne smemo srušiti aplikaciju zbog propuštenog loga.
 */
export declare const remoteLogger: ({ level, message, errorDetails, }: RemoteLogPayload) => Promise<void>;
export {};
