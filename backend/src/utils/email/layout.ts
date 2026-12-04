import { escapeHtml } from './helpers';

interface EmailLayoutOptions {
  title: string;
  headerBgColor: string;
  headerTitle: string;
  headerSubtitle: string;
  subtitleColor?: string;
  bodyContent: string;
}

export function renderEmailLayout(opts: EmailLayoutOptions): string {
  const subtitleColor = opts.subtitleColor || '#e5e7eb';

  return `
<!DOCTYPE html>
<html lang="sr">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(opts.title)}</title>
</head>
<body style="margin:0; padding:0; background-color:#f3f4f6; font-family: Arial, Helvetica, sans-serif;">
  <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%; background-color:#f3f4f6;">
    <tr>
      <td style="padding: 40px 20px;">
        <table role="presentation" cellpadding="0" cellspacing="0" style="max-width:600px; margin:0 auto; background-color:#ffffff; border-radius:8px; overflow:hidden; box-shadow: 0 1px 3px rgba(0,0,0,0.1);">
          <tr>
            <td style="background-color:${opts.headerBgColor}; padding: 32px 40px; text-align:center;">
              <h1 style="margin:0; color:#ffffff; font-size:24px; font-weight:700;">
                ${opts.headerTitle}
              </h1>
              <p style="margin:8px 0 0; color:${subtitleColor}; font-size:14px;">
                ${opts.headerSubtitle}
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding: 40px;">
              ${opts.bodyContent}
            </td>
          </tr>
          <tr>
            <td style="background-color:#f9fafb; padding: 20px 40px; border-top: 1px solid #e5e7eb; text-align:center;">
              <p style="margin:0; color:#9ca3af; font-size:12px;">
                Ova poruka je automatski generisana — molimo ne odgovarajte direktno.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
  `.trim();
}

interface DetailsRow {
  label: string;
  value: string;
}

export function renderDetailsBox(
  rows: DetailsRow[],
  bgColor = '#f9fafb',
  borderStyle = '',
): string {
  const rowsHtml = rows
    .map(
      (r) => `
      <tr>
        <td style="padding:8px 0; color:#6b7280; font-size:14px; width:40%;">${r.label}</td>
        <td style="padding:8px 0; color:#111827; font-size:14px; font-weight:600;">${escapeHtml(r.value)}</td>
      </tr>`,
    )
    .join('');

  return `
  <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%; background-color:${bgColor}; border-radius:6px; margin-bottom:24px; ${borderStyle}">
    <tr>
      <td style="padding:20px;">
        <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;">
          ${rowsHtml}
        </table>
      </td>
    </tr>
  </table>`;
}
