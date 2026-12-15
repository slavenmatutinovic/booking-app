import { Apartment } from '../../../shared';
export interface ApartmentsResponse {
    apartments: Apartment[];
}
export interface ApiErrorResponse {
    error: string;
}
export declare const getApartments: () => Promise<Apartment[]>;
