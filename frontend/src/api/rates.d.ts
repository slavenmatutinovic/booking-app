import { ApartmentRateData } from '../../../shared/index';
export interface CreateRatePayload {
    apartmentId: string;
    startDate: string;
    endDate: string;
    price: number;
    capacity: number;
}
/**
 * Sends a structured seasonal pricing block directly to the backend matrix.
 */
export declare const createApartmentRate: (payload: CreateRatePayload) => Promise<{
    message: string;
    rate: ApartmentRateData;
}>;
export declare const deleteApartmentRate: (id: string) => Promise<{
    message: string;
}>;
export interface UpdateRateServerResponse {
    message: string;
    rate: ApartmentRateData;
}
/**
 * Šalje zahtev za izmenu cene postojećeg sezonskog bloka bez upotrebe 'any' tipa.
 */
export declare const updateApartmentRate: (id: string, price: number) => Promise<UpdateRateServerResponse>;
export interface GetRatesServerResponse {
    rates: ApartmentRateData[];
}
export declare const getApartmentRates: (apartmentId: string) => Promise<GetRatesServerResponse>;
