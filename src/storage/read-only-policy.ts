// policy.json icin salt okunur politikaya uygun depolama yoneticisi.
// Girdi: politika dosya yolu ve BanditPolicyState turunde politika durumu.
// Cikti: loadPolicy mevcut politikayi okur; savePolicy yalnizca egitim kipinde
//        ve politika dondurulmamissa atomik olarak yazar.
// Rol: test ve cikarim kipinin policy.json dosyasini degistirmesini engeller.

import { readJsonFile, writeAtomicJson } from './atomic-json.js';

// Hafiza bandit politikasinin kalici durumunu temsil eden salt okunur alanlar.
export interface BanditPolicyState {
  readonly schema_version: '1.0';
  readonly policy_version: string;
  readonly algorithm: string;
  readonly selection: string;
  readonly random_seed: number;
  readonly trained: boolean;
  readonly frozen: boolean;
  readonly trained_at: string | null;
  readonly training_examples: number;
  readonly development_examples: number;
  readonly reward_table_version: string;
  readonly contexts: Record<string, unknown>;
}

// Politika erisim kurallari ihlal edildiginde firlatilan ozel hata sinifi.
export class PolicyAccessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PolicyAccessError';
  }
}

// Politikaya erisim kipi: egitim yazabilir; cikarim ve test salt okunur.
export type PolicyAccessMode = 'training' | 'inference' | 'test';

// policy.json dosyasini kurallara gore okuyan ve yazan depolama yoneticisi.
export class PolicyStorageManager {
  constructor(private readonly policyFilePath: string) {}

  // Politikayi diskten okur; dosya yoksa okuma hatasi firlar.
  async loadPolicy(): Promise<BanditPolicyState> {
    return readJsonFile<BanditPolicyState>(this.policyFilePath);
  }

  async savePolicy(policy: BanditPolicyState, mode: PolicyAccessMode): Promise<void> {
    // Egitim kipi disindaki yazma denemeleri reddedilir.
    if (mode !== 'training') {
      throw new PolicyAccessError(
        `policy.json salt okunurdur. Çıkarım ("${mode}") kipinde politika güncellenemez. Yalnızca eğitim komutu yazabilir.`,
      );
    }

    // Dondurulmuş politika eğitim kipinde dahi değiştirilemez
    const current = await this.loadPolicy().catch(() => null);
    // Yeni veya mevcut durum dondurulmussa yazma engellenir.
    if (current?.frozen || policy.frozen) {
      throw new PolicyAccessError(
        'Dondurulmuş politika (frozen: true) test veya eğitim sırasında değiştirilemez.',
      );
    }

    // Kurallara uyan yazma atomik bicimde yapilir.
    await writeAtomicJson(this.policyFilePath, policy);
  }
}
