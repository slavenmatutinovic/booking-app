import type { AuthUser } from '../../../../shared/index';
import type { Stats } from '../../types/ui';
import { YMDString } from '../../../../shared/dates';
interface CalendarToolbarProps {
    startDate: YMDString;
    setStartDate: React.Dispatch<React.SetStateAction<YMDString>>;
    stats: Stats;
    currentUser: AuthUser | null;
    isAdmin: boolean;
    isViewer: boolean;
    canEdit: boolean;
    onLogout: () => void;
}
export declare function CalendarToolbar({ startDate, setStartDate, stats, currentUser, isAdmin, isViewer, canEdit, onLogout, }: CalendarToolbarProps): import("react").JSX.Element;
export {};
