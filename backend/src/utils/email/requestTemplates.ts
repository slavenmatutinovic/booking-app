import { RequestEmailData } from './types';
import { calcNights, escapeHtml, formatDateSr } from './helpers';
import { renderDetailsBox, renderEmailLayout } from './layout';
import { CHECK_IN_TIME, CHECK_OUT_TIME } from '../../../../shared/index';

// Faza 1: Verifikacija email adrese gosta (FLOW-01 ispravka)
export function buildRequestReceivedHtml(data: RequestEmailData): string {
  const nights = calcNights(data.startDate, data.endDate);
  const safeLink = data.verificationLink ? escapeHtml(data.verificationLink) : '#';
  const rows = [
    { label: '🏠 Apartman:', value: data.apartment.name },
    { label: '📅 Prijava:', value: `${formatDateSr(data.startDate)} od ${CHECK_IN_TIME}h` },
    { label: '📅 Odjava:', value: `${formatDateSr(data.endDate)} do ${CHECK_OUT_TIME}h` },
    { label: '🌙 Broj noći:', value: String(nights) },
  ];

  return renderEmailLayout({
    title: 'Potvrdite vaš zahtev za rezervaciju',
    headerBgColor: '#0891b2',
    headerTitle: '✉️ Potvrdite Email Adresu',
    headerSubtitle: 'Još jedan korak do slanja zahteva za rezervaciju',
    subtitleColor: '#a5f3fc',
    bodyContent: `
      <p style="margin:0 0 16px; color:#374151; font-size:16px; line-height:1.6;">
        Poštovani/a <strong>${escapeHtml(data.guest)}</strong>,
      </p>
      <p style="margin:0 0 24px; color:#374151; font-size:16px; line-height:1.6;">
        Primili smo vaš zahtev za rezervaciju. Da bismo ga prosledili administratoru na odobrenje, potvrdite vašu email adresu klikom na dugme ispod:
      </p>
      <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%; margin: 28px 0;">
        <tr>
          <td align="center">
            <a href="${safeLink}"
               target="_blank"
               style="display:inline-block; background-color:#0891b2; color:#ffffff; font-size:16px; font-weight:700; text-decoration:none; padding:14px 32px; border-radius:6px;">
              ✅ Potvrdi zahtev za rezervaciju
            </a>
          </td>
        </tr>
      </table>
      ${renderDetailsBox(rows, '#ecfeff', 'border: 1px solid #a5f3fc;')}
      <p style="margin:0 0 20px; color:#92400e; font-size:14px; line-height:1.6; background:#fffbeb; border:1px solid #fde68a; border-radius:6px; padding:12px 16px;">
        ⏳ <strong>Važno:</strong> Ovaj verifikacioni link važi <strong>2 sata</strong>. Ako ne potvrdite zahtev u tom roku, on će automatski isteći.
      </p>
      <p style="margin:0; color:#6b7280; font-size:12px; line-height:1.5; word-break:break-all; border-top:1px solid #e5e7eb; padding-top:16px;">
        Ukoliko dugme ne radi, kopirajte i nalepite sledeći link u vaš pregledač:<br />
        <a href="${safeLink}" style="color:#0891b2;">${safeLink}</a>
      </p>
    `,
  });
}

// Faza 2: Potvrda gostu NAKON što je verifikovao email
export function buildRequestSubmittedHtml(data: RequestEmailData): string {
  const nights = calcNights(data.startDate, data.endDate);
  const rows = [
    { label: '🏠 Apartman:', value: data.apartment.name },
    { label: '📅 Prijava:', value: `${formatDateSr(data.startDate)} od ${CHECK_IN_TIME}h` },
    { label: '📅 Odjava:', value: `${formatDateSr(data.endDate)} do ${CHECK_OUT_TIME}h` },
    { label: '🌙 Broj noći:', value: String(nights) },
  ];

  return renderEmailLayout({
    title: 'Zahtev prosleđen administratoru',
    headerBgColor: '#10b981',
    headerTitle: '📬 Zahtev Prosleđen na Odobrenje',
    headerSubtitle: `ID Zahteva: <strong>${escapeHtml(data.id)}</strong>`,
    subtitleColor: '#d1fae5',
    bodyContent: `
      <p style="margin:0 0 16px; color:#374151; font-size:16px; line-height:1.6;">
        Poštovani/a <strong>${escapeHtml(data.guest)}</strong>,
      </p>
      <p style="margin:0 0 24px; color:#374151; font-size:16px; line-height:1.6;">
        Vaša email adresa je potvrđena! Vaš zahtev za rezervaciju je sada prosleđen administratoru na pregled. Obaveštićemo vas emailom čim bude obrađen.
      </p>
      ${renderDetailsBox(rows, '#ecfdf5', 'border: 1px solid #a7f3d0;')}
      <p style="margin:0; color:#374151; font-size:14px; line-height:1.6; background:#fffbeb; border:1px solid #fde68a; border-radius:6px; padding:12px 16px;">
        ⏳ <strong>Napomena:</strong> Zahtevi se obrađuju u roku od <strong>24 sata</strong>. Ako u tom periodu ne dobijete odgovor, zahtev automatski ističe.
      </p>
    `,
  });
}

export function buildRequestRejectedHtml(data: RequestEmailData): string {
  const rows = [
    { label: '🏠 Apartman:', value: data.apartment.name },
    { label: '📅 Prijava:', value: `${formatDateSr(data.startDate)} (${CHECK_IN_TIME}h)` },
    { label: '📅 Odjava:', value: `${formatDateSr(data.endDate)} (${CHECK_OUT_TIME}h)` },
  ];

  return renderEmailLayout({
    title: 'Zahtev za rezervaciju odbijen',
    headerBgColor: '#9333ea',
    headerTitle: 'ℹ️ Zahtev Nije Odobren',
    headerSubtitle: 'Nažalost, vaš zahtev nije mogao biti odobren',
    subtitleColor: '#e9d5ff',
    bodyContent: `
      <p style="margin:0 0 16px; color:#374151; font-size:16px; line-height:1.6;">
        Poštovani/a <strong>${escapeHtml(data.guest)}</strong>,
      </p>
      <p style="margin:0 0 24px; color:#374151; font-size:16px; line-height:1.6;">
        Nažalost, vaš zahtev za rezervaciju nije odobren. Razlog može biti zauzet termin ili drugi tehnički razlozi.
      </p>
      ${renderDetailsBox(rows, '#faf5ff', 'border: 1px solid #e9d5ff;')}
      <p style="margin:0; color:#374151; font-size:14px; line-height:1.6;">
        Možete pokušati sa drugim terminom ili kontaktirati nas direktno za više informacija.
      </p>
    `,
  });
}

export function buildAdminNewRequestText(data: RequestEmailData): string {
  const nights = calcNights(data.startDate, data.endDate);
  return `
[NOVI ZAHTEV] Čeka vaše odobrenje

Apartman  : ${data.apartment.name}
Gost      : ${data.guest}
Email     : ${data.email}
Telefon   : ${data.phone || 'Nije uneto'}
Prijava   : ${formatDateSr(data.startDate)} (${CHECK_IN_TIME}h)
Odjava    : ${formatDateSr(data.endDate)} (${CHECK_OUT_TIME}h)
Noći      : ${nights}

Prijavite se i idite na /admin/requests da odobrite ili odbijete zahtev.
  `.trim();
}
