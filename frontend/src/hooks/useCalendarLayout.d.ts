interface CalendarLayoutResult {
    timelineRef: React.RefObject<HTMLDivElement | null>;
    containerWidth: number;
    numDays: number;
    dayW: number;
}
export declare function useCalendarLayout(minDayW: number): CalendarLayoutResult;
export {};
