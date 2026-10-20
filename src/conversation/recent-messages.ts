/**
 * Yakin konusma mesajlarini sinirli bir listeyle tutan modul.
 *
 * Oyuncu ve bot mesajlarini zamansal sirada saklar; en fazla maxCount kadar
 * giris tutar ve prompt icin bicimlendirilmis metin uretir. M0 yontemi icin
 * "son mesajlar" kaynagini saglar.
 *
 * Giris: mesaj metni veya ConversationEntry; yapilandirmadan gelen ust sinir.
 * Cikis: son mesaj metinleri, girisler ve kimlikler.
 * Rol: M0 hafizasinin konusma baglamini olusturur.
 */
import { randomUUID } from 'node:crypto';
import type { AppConfig, ExperimentConfig } from '../config/schema.js';
import type { EventId, Position } from '../domain/types.js';

// Tek bir konusma mesajinin kaydi.
export interface ConversationEntry {
  readonly event_id: EventId;
  readonly sender: 'player' | 'bot';
  readonly text: string;
  readonly timestamp: string; // ISO 8601 with timezone
  readonly position?: Position | undefined;
}

// Son konusma mesajlarini sinirli kapasiteyle tutan sinif.
export class RecentMessages {
  private readonly entries: ConversationEntry[] = [];
  private readonly maxCount: number;

  // Ust siniri sayi, AppConfig veya ExperimentConfig uzerinden cozer; varsayilan 6.
  constructor(config?: AppConfig | ExperimentConfig | number) {
    if (typeof config === 'number') {
      this.maxCount = config;
    } else if (config && 'memory_comparison' in config) {
      this.maxCount = config.memory_comparison.recent_messages;
    } else {
      this.maxCount = 6;
    }
  }

  // Yeni bir mesaj ekler; sinir asilirsa en eski giris cikar.
  addMessage(
    textOrEntry: string | { sender: 'player' | 'bot'; text: string; timestamp?: string | undefined; position?: Position | undefined },
    sender: 'player' | 'bot' = 'player',
  ): ConversationEntry {
    // Varsayilan zaman damgasi.
    const nowIso = new Date().toISOString();
    let entry: ConversationEntry;

    // Duzen metin mi yoksa hazir giris mi oldugunu ayirt eder.
    if (typeof textOrEntry === 'string') {
      entry = {
        event_id: `evt_${randomUUID()}`,
        sender,
        text: textOrEntry.trim(),
        timestamp: nowIso,
      };
    } else {
      entry = {
        event_id: `evt_${randomUUID()}`,
        sender: textOrEntry.sender,
        text: textOrEntry.text.trim(),
        timestamp: textOrEntry.timestamp ?? nowIso,
        ...(textOrEntry.position ? { position: textOrEntry.position } : {}),
      };
    }

    // Kapasite dolunca en eski mesaji listeden cikarir.
    if (this.entries.length >= this.maxCount) {
      this.entries.shift();
    }
    this.entries.push(entry);
    return entry;
  }

  // Sadece metinleri sirasiyla doner.
  getRecentMessages(): readonly string[] {
    return this.entries.map(e => e.text);
  }

  // Girdilerin bir kopyasini doner (dis degisikligi engeller).
  getEntries(): readonly ConversationEntry[] {
    return [...this.entries];
  }

  // Girdilerin olay kimliklerini doner.
  getMessageIds(): readonly EventId[] {
    return this.entries.map(e => e.event_id);
  }

  // Son girdiyi doner; liste bossa undefined.
  getLastMessage(): ConversationEntry | undefined {
    return this.entries[this.entries.length - 1];
  }

  // Tutulan mesaj sayisi.
  count(): number {
    return this.entries.length;
  }

  // Tum girdileri temizler.
  clear(): void {
    this.entries.length = 0;
  }

  // Girdileri prompt icin "GONDEREN: metin" satirlarina cevirir.
  formatForPrompt(): string {
    if (this.entries.length === 0) {
      return 'Yakın konuşma geçmişi bulunmuyor.';
    }
    return this.entries
      .map(e => `[${e.sender.toUpperCase()}]: ${e.text}`)
      .join('\n');
  }
}
