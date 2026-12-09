import type { YMDString } from '../../../../shared/dates';

export interface BookingEmailData {
  id: string;
  guest: string;
  email: string;
  phone?: string | null;
  startDate: YMDString;
  endDate: YMDString;
  status: string;
  apartment: {
    id: string;
    name: string;
  };
}

export interface RequestEmailData {
  id: string;
  guest: string;
  email: string;
  phone?: string | null;
  startDate: YMDString;
  endDate: YMDString;
  apartment: {
    id: string;
    name: string;
  };
  verificationLink?: string;
}

export interface MailPayload {
  from: string;
  to: string;
  subject: string;
  html?: string;
  text: string;
}
