// Atomik JSON yazma ve guvenli JSON okuma yardimcilari.
// Girdi: dosya yolu (filePath) ve serilestirilecek veri (data).
// Cikti: writeAtomicJson veriyi atomik bicimde yazar; readJsonFile veriyi okur
//        ve dosya yoksa istege bagli varsayilan degeri dondurur.
// Rol: entities.json ve relations.json gibi dogrulanmis guncel gorunumlerin
//      yarim yazilmadan bozulmasini onler.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/**
 * Atomik JSON yazımı: Önce geçici bir .tmp dosyasına yazar,
 * ardından işletim sistemi düzeyinde atomik `rename` ile hedef dosyanın üzerine taşır.
 */
export async function writeAtomicJson<T>(filePath: string, data: T): Promise<void> {
  // Hedef dizin yoksa once olustur.
  await mkdir(dirname(filePath), { recursive: true });
  // Ayni anda calisan surecler icin benzersiz bir gecici dosya adi uret.
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  // Veriyi okunabilir bicimde (2 bosluk girintisiyle) serilestir.
  const content = JSON.stringify(data, null, 2) + '\n';
  await writeFile(tempPath, content, 'utf-8');
  // Gecici dosyayi hedefin uzerine atomik olarak tasi.
  await rename(tempPath, filePath);
}

/**
 * JSON dosyasını güvenli şekilde okur; dosya yoksa varsayılan değeri döner.
 */
export async function readJsonFile<T>(filePath: string, defaultValue?: T): Promise<T> {
  try {
    // Dosyayi oku ve JSON olarak ayristir.
    const raw = await readFile(filePath, 'utf-8');
    return JSON.parse(raw) as T;
  } catch (err: unknown) {
    // Dosya bulunamadiysa ve varsayilan deger verildiyse onu dondur.
    if (typeof err === 'object' && err !== null && 'code' in err && (err as { code: string }).code === 'ENOENT') {
      if (defaultValue !== undefined) {
        return defaultValue;
      }
    }
    // Varsayilan deger yoksa ya da baska bir hataysa yukari firlat.
    throw err;
  }
}
