import nodemailer, { Transporter } from 'nodemailer';
import { env } from '../../config/env';
import { logger } from '../logger';
import { MailPayload } from './types';

function createTransporter(): Transporter | null {
  if (!env.SMTP_HOST || !env.SMTP_USER || !env.SMTP_PASS) {
    logger.warn(
      '⚠️ SMTP nije konfigurisan (SMTP_HOST/SMTP_USER/SMTP_PASS nedostaju) — emailovi se neće slati.',
    );
    return null;
  }

  return nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    auth: {
      user: env.SMTP_USER,
      pass: env.SMTP_PASS,
    },
    connectionTimeout: 5000,
    greetingTimeout: 3000,
  });
}

export const transporter = createTransporter();

export async function sendMailWithRetry(mailOptions: MailPayload, attempt = 1): Promise<void> {
  const MAX_ATTEMPTS = 3;
  const BASE_DELAY_MS = 1000;

  if (!transporter) {
    logger.warn({ to: mailOptions.to }, '⚠ Slanje otkazano — SMTP nije konfigurisan');
    return;
  }

  try {
    await transporter.sendMail(mailOptions);
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : 'SMTP Timeout/Socket Error';

    if (attempt < MAX_ATTEMPTS) {
      const nextDelay = BASE_DELAY_MS * Math.pow(2, attempt - 1);
      logger.warn(
        { attempt, nextDelayMs: nextDelay, target: mailOptions.to, errorMsg },
        `⚠️ [MAIL ENGINE] Slanje email-a neuspešno. Pokrećem ponovni pokušaj za ${nextDelay / 1000}s...`,
      );

      await new Promise((resolve) => setTimeout(resolve, nextDelay));
      return sendMailWithRetry(mailOptions, attempt + 1);
    }

    logger.error(
      { attemptsExhausted: attempt, target: mailOptions.to, err },
      '❌ [MAIL ENGINE CRITICAL] Slanje email obaveštenja definitivno neuspešno nakon 3 uzastopna pokušaja!',
    );
    throw new Error(`Email dostava prekinuta nakon maksimalnog broja pokušaja: ${errorMsg}`, {
      cause: err,
    });
  }
}

export async function verifySmtpConnection(): Promise<boolean> {
  if (!transporter) return false;

  try {
    await transporter.verify();
    logger.info('✅ SMTP konekcija uspešno verifikovana');
    return true;
  } catch (err) {
    logger.error({ err }, '❌ SMTP konekcija nije uspela — provjeri SMTP_ env varijable');
    return false;
  }
}
