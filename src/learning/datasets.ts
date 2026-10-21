// =============================================================================
// datasets.ts
// -----------------------------------------------------------------------------
// Bu modul, hafiza politikalarinin egitimi ve degerlendirmesi icin etiketli
// aday veri kumelerini (train / development / test) uretir ve diske yazar/okur.
// Girisler: diske yazma/okuma icin baseDir yolu ve bolum adi.
// Ciktilar: LabeledCandidate dizileri ve diske yazilan candidates.jsonl dosyalari.
// Projedeki rolu: deney adaletini saglamak icin sabit ve sizintisiz veri
// bolumleri uretmek; test verisi egitimden ayri tutulur.
// =============================================================================

import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type {
  CandidateId,
  DatasetSplit,
  EventId,
  MemoryCandidate,
} from '../domain/types.js';
import { appendJsonlRecord, readJsonlRecords } from '../storage/append-jsonl.js';

// Etiketli bir hafiza adayini, onem etiketini ve ait oldugu veri bolumunu tutar.
export interface LabeledCandidate {
  readonly candidate: MemoryCandidate;
  readonly importance_label: 'important' | 'unimportant';
  readonly split: DatasetSplit;
}

// Sabit ve belirleyici veri kumelerini uretir; her bolum benzersiz kimlikler kullanir.
/**
 * 30 Egitim, 10 Gelistirme ve 20 Test adayi iceren etiketli veri kumelerini uretir.
 * Her adayin olay kimlikleri (evt_*) ve aday kimlikleri (cand_*) benzersizdir; kumeler arasi sizinti yoktur.
 */
export function generateDatasetSplits(): Record<DatasetSplit, LabeledCandidate[]> {
  const result: Record<DatasetSplit, LabeledCandidate[]> = {
    train: [],
    development: [],
    test: [],
  };

  let eventCounter = 1;
  let candidateCounter = 1;

  // Tek bir etiketli adayi olusturur; kimlikler bolum adina gore benzersizdir.
  function createRecord(
    split: DatasetSplit,
    type: 'resource_location' | 'named_place' | 'chest_location',
    summary: string,
    importance: 'important' | 'unimportant',
    namedLocation: boolean,
    chest: boolean,
    resource: boolean,
    taskRel: boolean,
    novelty: 'high' | 'medium' | 'low',
    sim: boolean,
  ): LabeledCandidate {
    const evtId = `evt_${split}_${eventCounter++}` as EventId;
    const candId = `cand_${split}_${candidateCounter++}` as CandidateId;

    // Adayi sablon ozellikleriyle olustur; policy_action baslangicta ask_confirmation.
    const candidate: MemoryCandidate = {
      schema_version: '1.0',
      candidate_id: candId,
      created_from_event_ids: [evtId],
      candidate_type: type,
      summary,
      features: {
        candidate_type: type,
        explicit_memory_request: false,
        player_named_location: namedLocation,
        task_relevance: taskRel,
        contains_resource: resource,
        contains_chest: chest,
        novelty,
        similar_record_exists: sim,
      },
      policy_action: 'ask_confirmation',
      status: 'pending',
    };

    return {
      candidate,
      importance_label: importance,
      split,
    };
  }

  // --- TRAIN (30 Aday: 15 Onemli, 15 Onemsiz) ---
  for (let i = 1; i <= 6; i++) {
    result.train.push(
      createRecord('train', 'named_place', `Oyuncu üssü alanı ${i}`, 'important', true, false, false, true, 'high', false),
    );
  }
  for (let i = 1; i <= 5; i++) {
    result.train.push(
      createRecord('train', 'chest_location', `Ana erzak sandığı ${i}`, 'important', false, true, false, true, 'high', false),
    );
  }
  for (let i = 1; i <= 4; i++) {
    result.train.push(
      createRecord('train', 'resource_location', `Görev meşe koruluğu ${i}`, 'important', false, false, true, true, 'high', false),
    );
  }
  for (let i = 1; i <= 8; i++) {
    result.train.push(
      createRecord('train', 'resource_location', `Yol kenarı çakıl taşı ${i}`, 'unimportant', false, false, false, false, 'low', true),
    );
  }
  for (let i = 1; i <= 7; i++) {
    result.train.push(
      createRecord('train', 'resource_location', `Daha önce görülen sıradan meşe ${i}`, 'unimportant', false, false, true, false, 'medium', true),
    );
  }

  // --- DEVELOPMENT (10 Aday: 5 Onemli, 5 Onemsiz) ---
  for (let i = 1; i <= 2; i++) {
    result.development.push(
      createRecord('development', 'named_place', `Gözlem kulesi ${i}`, 'important', true, false, false, true, 'high', false),
    );
  }
  for (let i = 1; i <= 2; i++) {
    result.development.push(
      createRecord('development', 'chest_location', `Madenci yedek sandığı ${i}`, 'important', false, true, false, true, 'medium', false),
    );
  }
  result.development.push(
    createRecord('development', 'resource_location', `Yeni keşfedilen meşe korusu`, 'important', false, false, true, true, 'high', false),
  );
  for (let i = 1; i <= 3; i++) {
    result.development.push(
      createRecord('development', 'resource_location', `Mükerrer kırıktaş yığını ${i}`, 'unimportant', false, false, false, false, 'low', true),
    );
  }
  for (let i = 1; i <= 2; i++) {
    result.development.push(
      createRecord('development', 'resource_location', `Eski seyahat meşesi ${i}`, 'unimportant', false, false, true, false, 'low', true),
    );
  }

  // --- TEST (20 Aday: 10 Onemli, 10 Onemsiz) ---
  for (let i = 1; i <= 4; i++) {
    result.test.push(
      createRecord('test', 'named_place', `Test sığınağı ${i}`, 'important', true, false, false, true, 'high', false),
    );
  }
  for (let i = 1; i <= 3; i++) {
    result.test.push(
      createRecord('test', 'chest_location', `Depolama sandığı ${i}`, 'important', false, true, false, true, 'high', false),
    );
  }
  for (let i = 1; i <= 3; i++) {
    result.test.push(
      createRecord('test', 'resource_location', `Yeni meşe kaynağı ${i}`, 'important', false, false, true, true, 'high', false),
    );
  }
  for (let i = 1; i <= 5; i++) {
    result.test.push(
      createRecord('test', 'resource_location', `Gereksiz toprak bloğu ${i}`, 'unimportant', false, false, false, false, 'low', true),
    );
  }
  for (let i = 1; i <= 5; i++) {
    result.test.push(
      createRecord('test', 'resource_location', `Zaten kayıtlı meşe ${i}`, 'unimportant', false, false, true, false, 'low', true),
    );
  }

  return result;
}

// Uretilen bolumleri baseDir altinda JSONL dosyalarina yazar.
/**
 * Uretilen veri kumelerini diske JSONL olarak yazar
 */
export async function persistDatasetSplits(
  baseDir: string,
  splits: Record<DatasetSplit, LabeledCandidate[]>,
): Promise<void> {
  for (const split of ['train', 'development', 'test'] as const) {
    const dir = join(baseDir, split);
    mkdirSync(dir, { recursive: true });
    const filePath = join(dir, 'candidates.jsonl');

    // Bos dosyayi hazirla veya uzerine yaz
    writeFileSync(filePath, '', 'utf-8');
    for (const record of splits[split]) {
      await appendJsonlRecord(filePath, record);
    }
  }
}

// Diskteki JSONL bolumunu okur; dosya yoksa bos dizi dondurur.
/**
 * Diskteki JSONL veri kumesini okur
 */
export async function loadDatasetSplit(
  baseDir: string,
  split: DatasetSplit,
): Promise<LabeledCandidate[]> {
  const filePath = join(baseDir, split, 'candidates.jsonl');
  if (!existsSync(filePath)) {
    return [];
  }
  return readJsonlRecords<LabeledCandidate>(filePath);
}
