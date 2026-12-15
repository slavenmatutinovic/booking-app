import { ApartmentRateData } from './index';
import { YMDString } from './dates';
export interface CalculatePriceArgs {
    rates: ApartmentRateData[];
    startDateInput: YMDString;
    totalNights: number;
    bookingCapacity: number;
    returnBreakdown?: boolean;
}
/**
 * Pretvara decimalni iznos u evrima (npr. 19.99) u celobrojne cente (1999)
 * bez IEEE-754 floating-point grešaka.
 */
export declare function eurosToCents(amount: number | string): number;
export declare function centsToEuros(cents: number): number;
/**
 * Jedinstveni algoritam za kalkulaciju cene smeštaja u celobrojnim centima (API-20).
 */
export declare function calculateStayPriceShared({ rates, startDateInput, totalNights, bookingCapacity, returnBreakdown, }: CalculatePriceArgs): number | {
    totalPrice: number;
    totalPriceCents: number;
    averagePricePerNight: number;
    breakdown: {
        dateStr: YMDString;
        price: number;
        priceCents: number;
    }[];
};
