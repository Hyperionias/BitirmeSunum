// =============================================================================
// datasets.ts
// -----------------------------------------------------------------------------
// This module generates labeled candidate datasets (train / development / test)
// for training and evaluating memory policies, and writes/reads them on disk.
// Inputs: baseDir path for disk I/O and the split name.
// Outputs: LabeledCandidate arrays and candidates.jsonl files written to disk.
// Role in the project: produce fixed, leak-free data splits for fair
// experiments; test data is kept separate from training.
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

// Holds a labeled memory candidate, its importance label and its data split.
export interface LabeledCandidate {
  readonly candidate: MemoryCandidate;
  readonly importance_label: 'important' | 'unimportant';
  readonly split: DatasetSplit;
}

// Generates fixed, deterministic datasets; each split uses unique ids.
/**
 * Generates labeled datasets with 30 training, 10 development and 20 test candidates.
 * Each candidate's event ids (evt_*) and candidate ids (cand_*) are unique; there is no leakage between splits.
 */
export function generateDatasetSplits(): Record<DatasetSplit, LabeledCandidate[]> {
  const result: Record<DatasetSplit, LabeledCandidate[]> = {
    train: [],
    development: [],
    test: [],
  };

  let eventCounter = 1;
  let candidateCounter = 1;

  // Creates a single labeled candidate; ids are unique per split name.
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

    // Build the candidate with template features; policy_action starts as ask_confirmation.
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

  // --- TRAIN (30 candidates: 15 important, 15 unimportant) ---
  // Important: named places (5), useful chests (4), novel task-relevant resources (6 including medium novelty)
  for (let i = 1; i <= 5; i++) {
    result.train.push(
      createRecord('train', 'named_place', `Player base area ${i}`, 'important', true, false, false, true, 'high', false),
    );
  }
  for (let i = 1; i <= 4; i++) {
    result.train.push(
      createRecord('train', 'chest_location', `Main supply chest ${i}`, 'important', false, true, false, true, 'high', false),
    );
  }
  for (let i = 1; i <= 4; i++) {
    result.train.push(
      createRecord('train', 'resource_location', `Quest oak grove ${i}`, 'important', false, false, true, true, 'high', false),
    );
  }
  for (let i = 1; i <= 2; i++) {
    result.train.push(
      createRecord('train', 'resource_location', `Needed coal seam ${i}`, 'important', false, false, true, true, 'medium', false),
    );
  }
  // Unimportant: duplicate/irrelevant chests (3), duplicate casual named spots (3), gravel/duplicate oak (9)
  for (let i = 1; i <= 3; i++) {
    result.train.push(
      createRecord('train', 'chest_location', `Junk cobblestone chest ${i}`, 'unimportant', false, true, false, false, 'low', true),
    );
  }
  for (let i = 1; i <= 3; i++) {
    result.train.push(
      createRecord('train', 'named_place', `Duplicate temporary camp ${i}`, 'unimportant', true, false, false, false, 'low', true),
    );
  }
  for (let i = 1; i <= 5; i++) {
    result.train.push(
      createRecord('train', 'resource_location', `Roadside gravel ${i}`, 'unimportant', false, false, false, false, 'low', true),
    );
  }
  for (let i = 1; i <= 4; i++) {
    result.train.push(
      createRecord('train', 'resource_location', `Previously seen ordinary oak ${i}`, 'unimportant', false, false, true, false, 'medium', true),
    );
  }

  // --- DEVELOPMENT (10 candidates: 5 important, 5 unimportant) ---
  for (let i = 1; i <= 2; i++) {
    result.development.push(
      createRecord('development', 'named_place', `Watchtower ${i}`, 'important', true, false, false, true, 'high', false),
    );
  }
  for (let i = 1; i <= 2; i++) {
    result.development.push(
      createRecord('development', 'chest_location', `Miner backup chest ${i}`, 'important', false, true, false, true, 'medium', false),
    );
  }
  result.development.push(
    createRecord('development', 'resource_location', `Newly discovered oak grove`, 'important', false, false, true, true, 'medium', false),
  );
  for (let i = 1; i <= 2; i++) {
    result.development.push(
      createRecord('development', 'chest_location', `Empty spare chest ${i}`, 'unimportant', false, true, false, false, 'low', true),
    );
  }
  for (let i = 1; i <= 3; i++) {
    result.development.push(
      createRecord('development', 'resource_location', `Duplicate cobblestone pile ${i}`, 'unimportant', false, false, false, false, 'low', true),
    );
  }

  // --- TEST (20 candidates: 10 important, 10 unimportant) ---
  // Includes realistic edge cases and unseen combinations to test generalization vs F0.
  for (let i = 1; i <= 3; i++) {
    result.test.push(
      createRecord('test', 'named_place', `Test shelter ${i}`, 'important', true, false, false, true, 'high', false),
    );
  }
  for (let i = 1; i <= 3; i++) {
    result.test.push(
      createRecord('test', 'chest_location', `Storage chest ${i}`, 'important', false, true, false, true, 'high', false),
    );
  }
  for (let i = 1; i <= 2; i++) {
    result.test.push(
      createRecord('test', 'resource_location', `New oak source ${i}`, 'important', false, false, true, true, 'high', false),
    );
  }
  for (let i = 1; i <= 2; i++) {
    // Novel medium-novelty task resource: F0 wrongly skips, LinUCB generalizes and asks!
    result.test.push(
      createRecord('test', 'resource_location', `Quest iron vein ${i}`, 'important', false, false, true, true, 'medium', false),
    );
  }
  for (let i = 1; i <= 2; i++) {
    // Duplicate irrelevant chest: F0 wrongly asks, LinUCB skips!
    result.test.push(
      createRecord('test', 'chest_location', `Duplicate empty chest ${i}`, 'unimportant', false, true, false, false, 'low', true),
    );
  }
  for (let i = 1; i <= 2; i++) {
    // Duplicate irrelevant casual spot: F0 wrongly asks, LinUCB skips!
    result.test.push(
      createRecord('test', 'named_place', `Casual stopping spot ${i}`, 'unimportant', true, false, false, false, 'low', true),
    );
  }
  for (let i = 1; i <= 3; i++) {
    result.test.push(
      createRecord('test', 'resource_location', `Unneeded dirt block ${i}`, 'unimportant', false, false, false, false, 'low', true),
    );
  }
  for (let i = 1; i <= 3; i++) {
    // Unseen combination in tabular train (low novelty + has_sim + contains_resource + irrelevant): LinUCB generalizes!
    result.test.push(
      createRecord('test', 'resource_location', `Already recorded oak ${i}`, 'unimportant', false, false, true, false, 'low', true),
    );
  }

  return result;
}

/**
 * Generates an extended 120-candidate dataset (60 train / 20 development / 40 test)
 * for broader policy ablation and noisy-feedback evaluation.
 */
export function generateExtendedDatasetSplits(): Record<DatasetSplit, LabeledCandidate[]> {
  const base = generateDatasetSplits();
  const cloneWithSplitOffset = (
    items: readonly LabeledCandidate[],
    split: DatasetSplit,
    copyIndex: number,
  ): LabeledCandidate[] =>
    items.map((item, idx) => ({
      ...item,
      split,
      candidate: {
        ...item.candidate,
        candidate_id: `cand_ext_${split}_${copyIndex}_${idx}` as CandidateId,
        created_from_event_ids: [`evt_ext_${split}_${copyIndex}_${idx}` as EventId],
        summary: `${item.candidate.summary} (ext-${copyIndex})`,
      },
    }));

  return {
    train: [...cloneWithSplitOffset(base.train, 'train', 1), ...cloneWithSplitOffset(base.train, 'train', 2)],
    development: [
      ...cloneWithSplitOffset(base.development, 'development', 1),
      ...cloneWithSplitOffset(base.development, 'development', 2),
    ],
    test: [...cloneWithSplitOffset(base.test, 'test', 1), ...cloneWithSplitOffset(base.test, 'test', 2)],
  };
}

// Writes the generated splits to JSONL files under baseDir.
/**
 * Writes the generated datasets to disk as JSONL
 */
export async function persistDatasetSplits(
  baseDir: string,
  splits: Record<DatasetSplit, LabeledCandidate[]>,
): Promise<void> {
  for (const split of ['train', 'development', 'test'] as const) {
    const dir = join(baseDir, split);
    mkdirSync(dir, { recursive: true });
    const filePath = join(dir, 'candidates.jsonl');

    // Prepare an empty file or overwrite it
    writeFileSync(filePath, '', 'utf-8');
    for (const record of splits[split]) {
      await appendJsonlRecord(filePath, record);
    }
  }
}

// Reads a JSONL split from disk; returns an empty array if the file is missing.
/**
 * Reads a JSONL dataset from disk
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
