import cron from 'node-cron';
import fs from 'node:fs/promises';
import path from 'path';
import { Workbook } from 'exceljs';
import { prisma } from '../config/prisma';
import { logger } from '../utils/logger';
import { Prisma } from '@prisma/client';
import { prismaDateToDateOnly } from '../config/persistance/dateAdapter';

// 🛡️ Pomeramo folder POTPUNO van projekta (izvan web root-a)
const getBackupDir = (): string => env.BACKUP_DIR;

/**
 * Inicijalizuje i kreira bezbedan folder za bekap ukoliko ne postoji.
 * 🔒 OSIGURANO: Greška ENOENT se uspešno presreće i rešava kreiranjem foldera,
 * sprečavajući rušenje Node.js procesa pri startup-u!
 */
export const initializeBackupDirectory = async (): Promise<void> => {
  const backupDir = getBackupDir();
  try {
    // 1. Proveravamo postojanje foldera asinhrono
    await fs.stat(getBackupDir());
    console.log('📂 Bezbedan bekap direktorijum već postoji na putanji:', getBackupDir);
  } catch (error) {
    const errObj = error as Record<string, unknown>;

    // 2. Ako je greška ENOENT (Folder ne postoji), to je potpuno očekivano!
    if (errObj?.code === 'ENOENT') {
      try {
        // Kreiramo folder sa restriktivnim permisijama (samo vlasnik sistema može da čita i piše)
        await fs.mkdir(backupDir, { recursive: true, mode: 0o700 });
        console.log('✨ Uspešno kreiran novi bezbedan bekap direktorijum na disku:', backupDir);
        return; // Uspešno završavamo funkciju, nema propagacije greške!
      } catch (mkdirError) {
        const mkdirErrObj = mkdirError as Record<string, unknown>;
        console.error(
          '❌ Kritična greška: Operativni sistem je zabranio kreiranje foldera:',
          mkdirErrObj?.message || mkdirError,
        );
        throw mkdirError; // Bacamo dalje samo ako sistem fizički brani kreiranje foldera
      }
    }

    // Ako se desi bilo koja druga sistemska greška (npr. EACCES - nemamo prava pristupa), bacamo je dalje
    throw error;
  }
};

// =============================================================================
// ⚙️ POMOĆNI SERVISI ZA GENERISANJE PODATAKA
// =============================================================================

/**
 * 📝 Priprema JSON strukturu sa svim tabelama iz baze podataka.
 */
async function generateJsonData(): Promise<string> {
  const [users, apartments, bookings, requests] = await Promise.all([
    prisma.user.findMany({
      select: {
        id: true,
        email: true,
        role: true,
        createdAt: true,
      },
    }),
    prisma.apartment.findMany(),
    prisma.booking.findMany(),
    prisma.reservationRequest.findMany({
      select: {
        id: true,
        apartmentId: true,
        guest: true,
        email: true,
        phone: true,
        startDate: true,
        endDate: true,
        capacity: true,
        status: true,
        expiresAt: true,
        createdAt: true,
      },
    }),
  ]);

  const normalizedBookings = bookings.map((b) => ({
    ...b,
    startDate: prismaDateToDateOnly(b.startDate),
    endDate: prismaDateToDateOnly(b.endDate),
  }));

  const normalizedRequests = requests.map((req) => ({
    ...req,
    startDate: prismaDateToDateOnly(req.startDate),
    endDate: prismaDateToDateOnly(req.endDate),
  }));

  const backupObj = {
    exportedAt: new Date().toISOString(),
    version: '1.1',
    tables: {
      users,
      apartments,
      bookings: normalizedBookings,
      reservationRequests: normalizedRequests,
    },
  };

  return JSON.stringify(backupObj, null, 2);
}

/**
 * 📊 Priprema Excel radnu svesku (Workbook) koristeći cursor-based paginaciju.
 */
async function generateExcelWorkbook(): Promise<Workbook> {
  try {
    const workbook = new Workbook();
    const worksheet = workbook.addWorksheet('Izveštaj Rezervacija');

    worksheet.columns = [
      { header: 'ID Rezervacije', key: 'id', width: 36 },
      { header: 'Apartman', key: 'apartmentName', width: 20 },
      { header: 'Gost (Ime)', key: 'guest', width: 25 },
      { header: 'Email Adresa', key: 'email', width: 25 },
      { header: 'Broj Telefona', key: 'phone', width: 18 },
      { header: 'Datum Dolaska', key: 'startDate', width: 15 },
      { header: 'Datum Odlaska', key: 'endDate', width: 15 },
      { header: 'Status', key: 'status', width: 15 },
      { header: 'Kreirano', key: 'createdAt', width: 20 },
    ];

    worksheet.getRow(1).font = { bold: true };

    // 🔄 2. Podešavanje parametara za stabilnu paginaciju u blokovima
    let hasMore = true;
    let currentCursor: string | undefined = undefined;
    const BATCH_SIZE = 1000;
    let totalProcessed = 0;

    // 🚀 3. Strimovanje podataka kroz petlju (Batch Processing)
    while (hasMore) {
      // Izgradnja osnovne konfiguracije objekta
      const queryArgs: Prisma.BookingFindManyArgs = {
        take: BATCH_SIZE,
        orderBy: { id: 'asc' }, // Unikatno polje garantuje stabilan kursor
        include: {
          apartment: {
            select: { name: true },
          },
        },
      };

      // ✅ REŠENJE ZA SLOMIDLO (exactOptionalPropertyTypes):
      // Umesto da dodelimo 'undefined' ključ, mi polja 'cursor' i 'skip'
      // dodajemo u objekat SAMO ako kursor stvarno postoji iz prethodne iteracije.
      if (currentCursor) {
        queryArgs.cursor = { id: currentCursor };
        queryArgs.skip = 1;
      }

      const rawBookings = await prisma.booking.findMany(queryArgs);

      // Bezbedno izvršavanje upita sa čistim Prisma tipovima
      const batchBookings = rawBookings as Prisma.BookingGetPayload<{
        include: { apartment: { select: { name: true } } };
      }>[];

      // Ako je baza prazna ili smo obradili sve zapise, prekidamo petlju
      if (batchBookings.length === 0) {
        hasMore = false;
        break;
      }

      batchBookings.forEach((b) => {
        worksheet.addRow({
          id: b.id,
          apartmentName: b.apartment?.name || 'Nije dodeljen',
          guest: b.guest,
          email: b.email,
          phone: b.phone || '/',
          startDate: prismaDateToDateOnly(b.startDate),
          endDate: prismaDateToDateOnly(b.endDate),
          status: b.status,
          createdAt: b.createdAt.toISOString().replace('T', ' ').substring(0, 19),
        });
      });

      totalProcessed += batchBookings.length;

      // Pomeramo kursor pokazivača na poslednji element iz ovog uspešnog bloka
      const lastItem = batchBookings[batchBookings.length - 1];
      currentCursor = lastItem?.id;

      // Ako je Prisma vratila manje zapisa od traženog limita, stigli smo do kraja tabele
      if (batchBookings.length < BATCH_SIZE) {
        hasMore = false;
      }
    }
    logger.info(
      { totalProcessed },
      '✅ Excel tabela uspešno generisana, započinjem prenos ka klijentu...',
    );

    return workbook;
  } catch (error) {
    logger.error({ err: error }, '❌ Kritična greška tokom generisanja Excel izveštaja');
    throw error;
  }
}

// =============================================================================
// 🧹 AUTOMATSKO ČIŠĆENJE STAROG SADRŽAJA
// =============================================================================

/**
 * Uklanja sve bekap fajlove (JSON i XLSX) starije od 7 dana.
 */
async function cleanupOldBackups(): Promise<void> {
  const backupDir = getBackupDir();
  try {
    const files = await fs.readdir(backupDir);
    const now = Date.now();
    const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
    let deletedCount = 0;

    for (const file of files) {
      if (file.startsWith('backup_') && (file.endsWith('.json') || file.endsWith('.xlsx'))) {
        const filePath = path.join(backupDir, file);
        const stat = await fs.stat(filePath);

        if (now - stat.mtimeMs > SEVEN_DAYS_MS) {
          await fs.unlink(filePath);
          deletedCount++;
        }
      }
    }

    if (deletedCount > 0) {
      logger.info(`🧹 Automatska higijena: Obrisano ${deletedCount} starih fajlova sa servera.`);
    }
  } catch (error) {
    logger.error({ err: error }, '⚠️ Greška tokom čišćenja stare arhive.');
  }
}

// =============================================================================
// ⏰ KROVNA FUNKCIJA I CRON RASPODELJIVAČ
// =============================================================================

/**
 * Pokreće ujedinjeni proces kreiranja foldera, generisanja i paralelnog upisa.
 */
export const runCombinedBackup = async (
  ifupdate?: string,
  coalesceOptions?: { debounceMs?: number; minIntervalMs?: number },
): Promise<void> => {
  // 1. Single-flight lock: ako je bekap već u toku (bilo iz cron-a ili mutacije),
  //    označi pending zahtev i odmah izađi bez duplog opterećenja baze i diska.
  if (isBackupRunning) {
    hasPendingBackupRequest = true;
    pendingTriggerReason = ifupdate ?? pendingTriggerReason ?? 'coalesced_backup';
    logger.warn(
      { trigger: ifupdate ?? 'scheduled_cron' },
      '⚠️ SEC-12: Preskačem paralelni bekap jer je jedan proces već u toku (spojeno u sledeći ciklus).',
    );
    return;
  }

  isBackupRunning = true;
  hasPendingBackupRequest = false;

  logger.info(
    { trigger: ifupdate ?? 'scheduled_cron' },
    '⏰ Pokrećem šifrovani bekap sistem (JSON + Excel)...',
  );
  const backupDir = getBackupDir();
  try {
    await initializeBackupDirectory();

    const [jsonString, excelWorkbook] = await Promise.all([
      generateJsonData(),
      generateExcelWorkbook(),
    ]);

    const rawExcelBuffer = Buffer.from(await excelWorkbook.xlsx.writeBuffer());
    const encryptedJson = encryptBackupBuffer(Buffer.from(jsonString, 'utf-8'));
    const encryptedExcel = encryptBackupBuffer(rawExcelBuffer);

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const jsonPath = path.join(backupDir, `backup_${timestamp}.json.enc`);
    const excelPath = path.join(backupDir, `backup_${timestamp}.xlsx.enc`);

    await Promise.all([
      fs.writeFile(jsonPath, encryptedJson, { mode: 0o600 }),
      fs.writeFile(excelPath, encryptedExcel, { mode: 0o600 }),
    ]);

    logger.info({ jsonPath, excelPath }, '✅ Šifrovani bekap fajlovi uspešno upisani na disk');

    await cleanupOldBackups();
  } catch (err) {
    logger.error({ err }, '❌ Bekap sistem prekinut zbog greške.');
    throw err;
  } finally {
    isBackupRunning = false;
    lastBackupCompletedAt = Date.now();

    // Ako je tokom trajanja bekapa stigao nov zahtev (npr. cron ili nova rezervacija),
    // zakaži tačno jedan naredni ciklus
    if (hasPendingBackupRequest) {
      hasPendingBackupRequest = false;
      scheduleDebouncedBackup(pendingTriggerReason ?? 'coalesced_backup', coalesceOptions);
    }
  }
};

/**
 * Inicijalizuje cron planer za noćni bekap i izvršava jedno "bootstrap" okidanje.
 */
export const initBackupCron = () => {
  const schedulePattern = '0 2 * * *'; // Svake noći u 02:00h

  if (!cron.validate(schedulePattern)) {
    logger.error('❌ Neispravan cron izraz za bekap sistem!');
    return;
  }

  // Registracija noćnog zadatka
  cron.schedule(schedulePattern, async () => {
    await runCombinedBackup().catch(() => {});
  });

  // 🚀 BOOTSTRAP OKIDANJE: Testiramo i osiguravamo disk odmah pri pokretanju servera
  runCombinedBackup().catch((err) =>
    logger.error({ err }, '❌ Inicijalno bootstrap kreiranje bekapa nije uspelo'),
  );

  logger.info(
    '⏰ Cron zadatak registrovan: Sinhronizovani JSON + Excel bekap (svake noći u 02:00h)',
  );
};
import crypto from 'crypto';
import { env } from '../config/env';

function getBackupEncryptionKey(): Buffer {
  if (env.BACKUP_ENCRYPTION_KEY) {
    return Buffer.from(env.BACKUP_ENCRYPTION_KEY, 'hex');
  }
  return crypto.createHash('sha256').update(`backup-dev:${env.JWT_SECRET}`).digest();
}

export function encryptBackupBuffer(plainBuffer: Buffer): Buffer {
  const key = getBackupEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainBuffer), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([iv, authTag, encrypted]);
}

export function decryptBackupBuffer(encryptedBuffer: Buffer): Buffer {
  if (encryptedBuffer.length < 28) {
    throw new Error('Neispravan ili oštećen šifrovani bekap fajl.');
  }
  const key = getBackupEncryptionKey();
  const iv = encryptedBuffer.subarray(0, 12);
  const authTag = encryptedBuffer.subarray(12, 28);
  const ciphertext = encryptedBuffer.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

// =============================================================================
// 🛡️ SEC-12: SINGLE-FLIGHT + DEBOUNCE SCHEDULER ZA BEKAP
// =============================================================================

let isBackupRunning = false;
let hasPendingBackupRequest = false;
let pendingTriggerReason: string | undefined;
let debounceTimer: NodeJS.Timeout | null = null;
let lastBackupCompletedAt = 0;

const BACKUP_DEBOUNCE_MS = 5_000; // Grupiše brze uzastopne izmene u 5s prozor
const BACKUP_MIN_INTERVAL_MS = 60_000; // Najviše jedan event-driven bekap u 60s

/**
 * Zakazuje bekap sa debounce-om i single-flight zaključavanjem (SEC-12).
 * Garantuje da se nikada ne izvršavaju dva bekapa paralelno i sprečava
 * zatrpavanje baze/diska kod serije brzih admin mutacija.
 */
// =============================================================================
// 🛡️ SEC-12: SINGLE-FLIGHT + DEBOUNCE SCHEDULER ZA BEKAP
// =============================================================================

export function scheduleDebouncedBackup(
  reason?: string,
  options?: { debounceMs?: number; minIntervalMs?: number },
): void {
  const debounceMs = options?.debounceMs ?? BACKUP_DEBOUNCE_MS;
  const minIntervalMs = options?.minIntervalMs ?? BACKUP_MIN_INTERVAL_MS;

  pendingTriggerReason = reason ?? pendingTriggerReason ?? 'booking_mutation';

  if (isBackupRunning) {
    hasPendingBackupRequest = true;
    logger.debug(
      { reason: pendingTriggerReason },
      '⏳ SEC-12: Bekap je već u toku — spajam zahtev u sledeći ciklus.',
    );
    return;
  }

  if (debounceTimer) {
    clearTimeout(debounceTimer);
  }

  const elapsedSinceLast = Date.now() - lastBackupCompletedAt;
  const cooldownRemaining = Math.max(0, minIntervalMs - elapsedSinceLast);
  const effectiveDelay = Math.max(debounceMs, cooldownRemaining);

  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    const trigger = pendingTriggerReason;
    pendingTriggerReason = undefined;
    void runCombinedBackup(trigger, options).catch(() => {});
  }, effectiveDelay);
  debounceTimer.unref();
}

async function executeSingleFlightBackup(options?: {
  debounceMs?: number;
  minIntervalMs?: number;
}): Promise<void> {
  if (isBackupRunning) {
    hasPendingBackupRequest = true;
    return;
  }

  isBackupRunning = true;
  hasPendingBackupRequest = false;
  const trigger = pendingTriggerReason;
  pendingTriggerReason = undefined;

  try {
    await runCombinedBackup(trigger);
  } catch (err) {
    logger.error({ err, trigger }, '❌ SEC-12: Zakazani bekap nije uspeo');
  } finally {
    isBackupRunning = false;
    lastBackupCompletedAt = Date.now();

    // Ako su stigle nove izmene dok je prethodni bekap trajao, zakaži tačno jedan naredni
    if (hasPendingBackupRequest) {
      hasPendingBackupRequest = false;
      scheduleDebouncedBackup(pendingTriggerReason ?? 'coalesced_mutations', options);
    }
  }
}
