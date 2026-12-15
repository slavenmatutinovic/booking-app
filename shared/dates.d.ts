export declare const ymdStringBrand: unique symbol;
export type YMDString = string & {
    readonly [ymdStringBrand]: true;
};
export declare const DEFAULT_PROPERTY_TIMEZONE = "Europe/Belgrade";
export declare const DEFAULT_CHECK_IN_TIME = "14:00";
export declare const DEFAULT_CHECK_OUT_TIME = "10:00";
/**
 * Jedini konstruktor za brendirani YMDString:
 * 1. Proverava tačan regex ^\d{4}-\d{2}-\d{2}$
 * 2. Proverava stvarni kalendarski datum (odbija 2027-02-29, 2027-02-31, 2027-13-01)
 * 3. Vraća brendirani YMDString
 */
export declare function parseYMDString(input: unknown): YMDString;
export declare function isValidYMD(input: unknown): input is YMDString;
export declare function nightsBetween(startYMD: YMDString, endYMD: YMDString): number;
export declare function addDaysYMD(ymd: YMDString, days: number): YMDString;
export declare function intervalsOverlap(a: {
    startDate: YMDString;
    endDate: YMDString;
}, b: {
    startDate: YMDString;
    endDate: YMDString;
}): boolean;
export declare function todayYMD(timeZone?: string, now?: Date): YMDString;
export declare function formatDisplayDate(ymd: YMDString, options?: Intl.DateTimeFormatOptions): string;
