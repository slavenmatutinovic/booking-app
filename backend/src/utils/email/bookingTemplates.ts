import { BookingEmailData } from './types';
import { calcNights, escapeHtml, formatDateSr } from './helpers';
import { renderDetailsBox, renderEmailLayout } from './layout';
import { CHECK_IN_TIME, CHECK_OUT_TIME } from '../../../../shared/index';

export function buildConfirmationEmailHtml(data: BookingEmailData): string {
  const nights = calcNights(data.startDate, data.endDate);
  const rows = [
    { label: '🏠 Apartman:', value: data.apartment.name },
    {
      label: '📅 Prijava (Check-in):',
      value: `${formatDateSr(data.startDate)} od ${CHECK_IN_TIME}h`,
    },
    {
      label: '📅 Odjava (Check-out):',
      value: `${formatDateSr(data.endDate)} do ${CHECK_OUT_TIME}h`,
    },
    { label: '🌙 Broj noći:', value: String(nights) },
  ];

  if (data.phone) {
    rows.push({ label: '📞 Telefon:', value: data.phone });
  }

  return renderEmailLayout({
    title: 'Potvrda rezervacije',
    headerBgColor: '#4f46e5',
    headerTitle: '✅ Rezervacija Potvrđena',
    headerSubtitle: `Booking ID: <strong>${escapeHtml(data.id)}</strong>`,
    subtitleColor: '#c7d2fe',
    bodyContent: `
      <p style="margin:0 0 24px; color:#374151; font-size:16px; line-height:1.6;">
        Poštovani/a <strong>${escapeHtml(data.guest)}</strong>,
      </p>
      <p style="margin:0 0 24px; color:#374151; font-size:16px; line-height:1.6;">
        Vaša rezervacija je uspešno potvrđena. U nastavku se nalaze detalji:
      </p>
      ${renderDetailsBox(rows)}
      <p style="margin:0; color:#374151; font-size:14px; line-height:1.6;">
        Ako imate pitanja ili trebate da izmenite rezervaciju, kontaktirajte nas odgovorom na ovaj email.
      </p>
    `,
  });
}

export function buildCancellationEmailHtml(data: BookingEmailData): string {
  const rows = [
    { label: '🏠 Apartman:', value: data.apartment.name },
    { label: '📅 Prijava:', value: `${formatDateSr(data.startDate)} (${CHECK_IN_TIME}h)` },
    { label: '📅 Odjava:', value: `${formatDateSr(data.endDate)} (${CHECK_OUT_TIME}h)` },
  ];

  return renderEmailLayout({
    title: 'Otkazivanje rezervacije',
    headerBgColor: '#dc2626',
    headerTitle: '❌ Rezervacija Otkazana',
    headerSubtitle: `Booking ID: <strong>${escapeHtml(data.id)}</strong>`,
    subtitleColor: '#fca5a5',
    bodyContent: `
      <p style="margin:0 0 24px; color:#374151; font-size:16px; line-height:1.6;">
        Poštovani/a <strong>${escapeHtml(data.guest)}</strong>,
      </p>
      <p style="margin:0 0 24px; color:#374151; font-size:16px; line-height:1.6;">
        Vaša rezervacija je otkazana. Detalji:
      </p>
      ${renderDetailsBox(rows, '#fef2f2', 'border: 1px solid #fecaca;')}
      <p style="margin:0; color:#374151; font-size:14px; line-height:1.6;">
        Ako smatrate da je ovo greška ili imate pitanja, kontaktirajte nas odgovorom na ovaj email.
      </p>
    `,
  });
}

export function buildModificationEmailHtml(data: BookingEmailData): string {
  const nights = calcNights(data.startDate, data.endDate);
  const rows = [
    { label: '🏠 Apartman:', value: data.apartment.name },
    { label: '📅 Nova prijava:', value: `${formatDateSr(data.startDate)} od ${CHECK_IN_TIME}h` },
    { label: '📅 Nova odjava:', value: `${formatDateSr(data.endDate)} do ${CHECK_OUT_TIME}h` },
    { label: '🌙 Broj noći:', value: String(nights) },
  ];

  return renderEmailLayout({
    title: 'Izmena rezervacije',
    headerBgColor: '#0f766e',
    headerTitle: '✏️ Rezervacija Izmenjena',
    headerSubtitle: `Booking ID: <strong>${escapeHtml(data.id)}</strong>`,
    subtitleColor: '#99f6e4',
    bodyContent: `
      <p style="margin:0 0 24px; color:#374151; font-size:16px; line-height:1.6;">
        Poštovani/a <strong>${escapeHtml(data.guest)}</strong>,
      </p>
      <p style="margin:0 0 24px; color:#374151; font-size:16px; line-height:1.6;">
        Vaša rezervacija je izmenjena. Novi detalji:
      </p>
      ${renderDetailsBox(rows, '#f0fdfa', 'border: 1px solid #99f6e4;')}
    `,
  });
}

export function buildAdminNotificationText(
  data: BookingEmailData,
  eventType: 'NOVA' | 'OTKAZANA' | 'IZMENJENA',
): string {
  const nights = calcNights(data.startDate, data.endDate);
  return `
[${eventType} REZERVACIJA] ID: ${data.id}

Apartman  : ${data.apartment.name}
Gost      : ${data.guest}
Email     : ${data.email}
Telefon   : ${data.phone || 'Nije uneto'}
Prijava   : ${formatDateSr(data.startDate)} (${CHECK_IN_TIME}h)
Odjava    : ${formatDateSr(data.endDate)} (${CHECK_OUT_TIME}h)
Noći      : ${nights}
Status    : ${data.status}
  `.trim();
}
