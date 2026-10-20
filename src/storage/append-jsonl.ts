// JSONL ekleme ve okuma yardimcilari.
// Eklemeli JSONL dosyalarina satir basina tek ve gecerli bir JSON nesnesi ekler;
// mevcut satirlari silmez ve sessizce degistirmez.
// Girdi: dosya yolu (filePath) ve yazilacak JSON nesnesi (record).
// Cikti: appendJsonlRecord bir satir ekler; readJsonlRecords satirlari ayristirip
//        T dizisi olarak dondurur.
// Rol: events.jsonl, candidates.jsonl ve feedback.jsonl gibi eklemeli gunluklerin
//      guvenli saklanmasini saglar.

import { appendFile, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { mkdir } from 'node:fs/promises';

/**
 * Eklemeli JSONL dosyalarına satır başına tek ve geçerli bir JSON nesnesi ekler.
 * Mevcut satırları kesinlikle silmez veya sessizce değiştirmez.
 */
export async function appendJsonlRecord<T extends object>(filePath: string, record: T): Promise<void> {
  // Hedef dizin yoksa once olustur; recursive bayragi ara dizinleri de acar.
  await mkdir(dirname(filePath), { recursive: true });
  // Kayit tek satirlik JSON olur ve satir sonu karakteriyle sonlanir.
  const line = JSON.stringify(record) + '\n';
  // Dosyanin sonuna ekle; mevcut satirlara dokunulmaz.
  await appendFile(filePath, line, 'utf-8');
}

/**
 * JSONL dosyasındaki tüm satırları sırayla okur ve ayrıştırır.
 */
export async function readJsonlRecords<T>(filePath: string): Promise<T[]> {
  try {
    const content = await readFile(filePath, 'utf-8');
    // Bos satirlari atla ve kalan satirlari ayristir.
    const lines = content.split('\n').filter((l) => l.trim().length > 0);
    return lines.map((l) => JSON.parse(l) as T);
  } catch (err: unknown) {
    // Dosya bulunamadiysa (ENOENT) kayit yok kabul edilir; bos dizi doner.
    if (typeof err === 'object' && err !== null && 'code' in err && (err as { code: string }).code === 'ENOENT') {
      return [];
    }
    // Diger hatalar yukari firlatilir.
    throw err;
  }
}
