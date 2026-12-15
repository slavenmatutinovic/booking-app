import { CalculatePriceArgs } from '../../../shared/pricing';
import { YMDString } from '../../../shared/dates';
type BookingPricePreviewProps = Omit<CalculatePriceArgs, 'totalNights'> & {
    endDate: YMDString;
    onPriceCalculated?: (totalPrice: number | null) => void;
};
export declare const BookingPricePreview: React.FC<BookingPricePreviewProps>;
export {};
