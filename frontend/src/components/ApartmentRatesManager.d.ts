import React from 'react';
import { ApartmentRateData } from '../../../shared/index';
interface ApartmentRatesManagerProps {
    apartmentId: string;
    apartmentName: string;
    existingRates: ApartmentRateData[];
    onRateAdded: () => void;
}
export default function ApartmentRatesManager({ apartmentId, apartmentName, existingRates, onRateAdded, }: ApartmentRatesManagerProps): React.JSX.Element;
export {};
