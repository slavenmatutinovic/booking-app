import { env } from '../config/env';
import { logger } from './logger';
import { BookingEmailData, RequestEmailData } from './email/types';
import { formatDateSr } from './email/helpers';
import { transporter, sendMailWithRetry, verifySmtpConnection } from './email/transporter';
import {
  buildConfirmationEmailHtml,
  buildCancellationEmailHtml,
  buildModificationEmailHtml,
  buildAdminNotificationText,
} from './email/bookingTemplates';
import {
  buildRequestReceivedHtml,
  buildRequestSubmittedHtml,
  buildRequestRejectedHtml,
  buildAdminNewRequestText,
} from './email/requestTemplates';

export type { BookingEmailData, RequestEmailData };
export { verifySmtpConnection };

export async function sendBookingConfirmation(data: BookingEmailData): Promise<void> {
  if (!transporter) return;

  const subject = `✅ Potvrda rezervacije — ${data.apartment.name} | ${formatDateSr(data.startDate)}`;
  const tasks: Promise<unknown>[] = [
    sendMailWithRetry({
      from: env.SMTP_FROM,
      to: data.email,
      subject,
      html: buildConfirmationEmailHtml(data),
      text: `Rezervacija potvrđena za ${data.apartment.name} od ${formatDateSr(data.startDate)} do ${formatDateSr(data.endDate)}.`,
    }),
  ];

  if (env.ADMIN_EMAIL) {
    tasks.push(
      sendMailWithRetry({
        from: env.SMTP_FROM,
        to: env.ADMIN_EMAIL,
        subject: `[NOVA] ${data.apartment.name} — ${data.guest} | ${formatDateSr(data.startDate)}`,
        text: buildAdminNotificationText(data, 'NOVA'),
      }),
    );
  }

  await Promise.all(tasks);
  logger.info({ bookingId: data.id }, '✉️ Email potvrde rezervacije uspešno poslat');
}

export async function sendBookingCancellation(data: BookingEmailData): Promise<void> {
  if (!transporter) return;

  const subject = `❌ Rezervacija otkazana — ${data.apartment.name} | ${formatDateSr(data.startDate)}`;
  const tasks: Promise<unknown>[] = [
    sendMailWithRetry({
      from: env.SMTP_FROM,
      to: data.email,
      subject,
      html: buildCancellationEmailHtml(data),
      text: `Vaša rezervacija za ${data.apartment.name} od ${formatDateSr(data.startDate)} do ${formatDateSr(data.endDate)} je otkazana.`,
    }),
  ];

  if (env.ADMIN_EMAIL) {
    tasks.push(
      sendMailWithRetry({
        from: env.SMTP_FROM,
        to: env.ADMIN_EMAIL,
        subject: `[OTKAZANA] ${data.apartment.name} — ${data.guest} | ${formatDateSr(data.startDate)}`,
        text: buildAdminNotificationText(data, 'OTKAZANA'),
      }),
    );
  }

  await Promise.all(tasks);
  logger.info({ bookingId: data.id }, '✉️ Email otkazivanja rezervacije uspešno poslat');
}

export async function sendBookingModification(data: BookingEmailData): Promise<void> {
  if (!transporter) return;

  const subject = `✏️ Rezervacija izmenjena — ${data.apartment.name} | ${formatDateSr(data.startDate)}`;
  const tasks: Promise<unknown>[] = [
    sendMailWithRetry({
      from: env.SMTP_FROM,
      to: data.email,
      subject,
      html: buildModificationEmailHtml(data),
      text: `Vaša rezervacija za ${data.apartment.name} je izmenjena. Novi termini: ${formatDateSr(data.startDate)} — ${formatDateSr(data.endDate)}.`,
    }),
  ];

  if (env.ADMIN_EMAIL) {
    tasks.push(
      sendMailWithRetry({
        from: env.SMTP_FROM,
        to: env.ADMIN_EMAIL,
        subject: `[IZMENJENA] ${data.apartment.name} — ${data.guest} | ${formatDateSr(data.startDate)}`,
        text: buildAdminNotificationText(data, 'IZMENJENA'),
      }),
    );
  }

  await Promise.all(tasks);
  logger.info({ bookingId: data.id }, '✉️ Email izmene rezervacije uspešno poslat');
}

export async function sendNewRequestToAdmin(data: RequestEmailData): Promise<void> {
  if (!transporter || !env.ADMIN_EMAIL) return;

  await sendMailWithRetry({
    from: env.SMTP_FROM,
    to: env.ADMIN_EMAIL,
    subject: `📬 [NOVI ZAHTEV] ${data.apartment.name} — ${data.guest} | ${formatDateSr(data.startDate)}`,
    text: buildAdminNewRequestText(data),
  });

  logger.info({ requestId: data.id }, '✉️ Admin obavešten o novom zahtevu za rezervaciju');
}

export async function sendRequestReceivedToGuest(data: RequestEmailData): Promise<void> {
  if (!transporter) return;
  if (!data.verificationLink) {
    logger.error({ requestId: data.id }, '❌ verificationLink nedostaje');
    return;
  }

  await sendMailWithRetry({
    from: env.SMTP_FROM,
    to: data.email,
    subject: `✉️ Potvrdite zahtev za rezervaciju — ${data.apartment.name} | ${formatDateSr(data.startDate)}`,
    html: buildRequestReceivedHtml(data),
    text: `Poštovani/a ${data.guest}, potvrdite vaš zahtev za rezervaciju apartmana ${data.apartment.name} (${formatDateSr(data.startDate)} — ${formatDateSr(data.endDate)}) klikom na link u roku od 2 sata: ${data.verificationLink}`,
  });

  logger.info({ requestId: data.id }, '✉️ Verifikacioni email poslat gostu');
}

export async function sendRequestSubmittedToGuest(data: RequestEmailData): Promise<void> {
  if (!transporter) return;

  await sendMailWithRetry({
    from: env.SMTP_FROM,
    to: data.email,
    subject: `📬 Zahtev prosleđen na odobrenje — ${data.apartment.name} | ${formatDateSr(data.startDate)}`,
    html: buildRequestSubmittedHtml(data),
    text: `Vaš email je potvrđen! Zahtev za apartman ${data.apartment.name} (${formatDateSr(data.startDate)} — ${formatDateSr(data.endDate)}) je prosleđen adminu na odobrenje (rok obrade 24h).`,
  });

  logger.info({ requestId: data.id }, '✉️ Potvrda o prosleđivanju zahteva poslata gostu');
}

export async function sendRequestRejectedToGuest(data: RequestEmailData): Promise<void> {
  if (!transporter) return;

  await sendMailWithRetry({
    from: env.SMTP_FROM,
    to: data.email,
    subject: `ℹ️ Zahtev za rezervaciju — ${data.apartment.name} | ${formatDateSr(data.startDate)}`,
    html: buildRequestRejectedHtml(data),
    text: `Nažalost, vaš zahtev za rezervaciju apartmana ${data.apartment.name} u terminu ${formatDateSr(data.startDate)} — ${formatDateSr(data.endDate)} nije odobren.`,
  });

  logger.info({ requestId: data.id }, '✉️ Email odbijanja zahteva poslat gostu');
}
