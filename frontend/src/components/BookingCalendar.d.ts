import './BookingCalendar.css';
import type { AuthUser } from '../../../shared/index';
import React from 'react';
export declare const ROW_H = 52;
export declare const MODAL_W = 296;
export declare const MIN_DAY_W = 40;
interface BookingCalendarProps {
    currentUser: AuthUser | null;
    onLogout: () => void;
}
export default function BookingCalendar({ currentUser, onLogout }: BookingCalendarProps): React.JSX.Element;
export {};
