import type { FrontendBooking, DraggingState } from '../types/ui';
interface BookingBarProps {
    b: FrontendBooking;
    styleCache: {
        left: number;
        width: number;
    } | undefined;
    isDrag: boolean;
    dragValid: boolean;
    isHovered: boolean;
    canEdit: boolean;
    showGuestDetails: boolean;
    isDeleting: boolean;
    setDragging: (state: DraggingState | null) => void;
    setHoveredId: (id: string | null) => void;
    deleteBooking: (id: string) => void;
}
export declare const BookingBar: import("react").MemoExoticComponent<({ b, styleCache, isDrag, dragValid, isHovered, canEdit, showGuestDetails, isDeleting, setDragging, setHoveredId, deleteBooking, }: BookingBarProps) => import("react").JSX.Element | null>;
export {};
