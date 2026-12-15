import type { SelectionState, SelData } from '../types/ui';
import type { Apartment } from '../../../shared/index';
import { YMDString } from '../../../shared/dates';
interface UseSelectionDataProps {
    selection: SelectionState | null;
    days: YMDString[];
    dayW: number;
    apartments: Apartment[];
}
export declare function useSelectionData({ selection, days, dayW, apartments, }: UseSelectionDataProps): SelData | null;
export {};
