import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs/promises';
import { decryptBackupBuffer } from '../cron/backupCreation';
import { env } from '../config/env';

dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });

const DEFAULT_BACKUP_DIR = env.BACKUP_DIR;

async function main(): Promise<void> {
  const inputArg = process.argv[2];

  if (!inputArg) {
    // Ako nije prosleđena putanja, izlistaj dostupne .enc fajlove radi lakšeg izbora
    try {
      const files = await fs.readdir(DEFAULT_BACKUP_DIR);
      const encFiles = files.filter((f) => f.endsWith('.enc')).sort();
      console.log('📂 Dostupni šifrovani bekap fajlovi u:', DEFAULT_BACKUP_DIR);
      if (encFiles.length === 0) {
        console.log('   (Nema pronađenih .enc fajlova)');
      } else {
        encFiles.forEach((f) => console.log(`   • ${f}`));
        console.log(
          `\n💡 Upotreba: npm run backup:decrypt -- "${path.join(DEFAULT_BACKUP_DIR, encFiles[encFiles.length - 1]!)}"`,
        );
      }
    } catch {
      console.error('❌ Upotreba: npm run backup:decrypt -- <putanja-do-fajla.enc>');
    }
    process.exit(1);
  }

  const resolvedInput = path.resolve(inputArg);
  const outputPath = resolvedInput.endsWith('.enc')
    ? resolvedInput.slice(0, -4)
    : `${resolvedInput}.decrypted`;

  const encryptedBytes = await fs.readFile(resolvedInput);
  const decryptedBytes = decryptBackupBuffer(encryptedBytes);

  await fs.writeFile(outputPath, decryptedBytes, { mode: 0o600 });
  console.log('✅ Bekap uspešno dešifrovan:', outputPath);
  console.log('⚠️  Napomena: Obrišite dešifrovani fajl nakon pregleda/oporavka podataka.');
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error('❌ Greška prilikom dešifrovanja bekapa:', msg);
  process.exit(1);
});
