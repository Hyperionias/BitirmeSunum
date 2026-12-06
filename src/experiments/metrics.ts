/**
 * Helpers for collecting, writing and reading experiment metrics.
 *
 * This module creates metric records for experiment runs, appends them to a
 * JSONL file, reads them back and averages records by key.
 *
 * Input: run id, seed, version, instance, configuration and metrics map.
 * Output: MetricsEntry records and averages derived from them.
 * Role: persistent recording and aggregate summarization of experiment measurements.
 */
import type { ExperimentConfig } from '../config/schema.js';
import type { DatasetSplit } from '../domain/types.js';
import { appendJsonlRecord, readJsonlRecords } from '../storage/append-jsonl.js';

// --- Types ---

// Defines the base metrics record of an experiment run.
export interface ExperimentMetrics {
  readonly runId: string;
  readonly seed: number;
  readonly version: string;
  readonly instance: string;
  readonly config: ExperimentConfig;
  readonly metrics: Record<string, number | string | boolean>;
  readonly timestamp: string;
}

// Adds the data split and evaluation index to ExperimentMetrics.
export interface MetricsEntry extends ExperimentMetrics {
  readonly split: DatasetSplit;
  readonly evaluationIndex: number;
}

// --- Collection ---

// Creates a new metrics record from the given fields.
export function collectMetrics(
  runId: string,
  seed: number,
  version: string,
  instance: string,
  config: ExperimentConfig,
  metrics: Record<string, number | string | boolean>,
  split: DatasetSplit,
  evaluationIndex: number,
): MetricsEntry {
  return {
    runId,
    seed,
    version,
    instance,
    config,
    metrics,
    timestamp: new Date().toISOString(),
    split,
    evaluationIndex,
  };
}

// --- JSONL I/O ---

// Appends entries one by one to the JSONL file.
export async function writeMetricsJsonl(
  path: string,
  entries: readonly MetricsEntry[],
): Promise<void> {
  for (const entry of entries) {
    await appendJsonlRecord(path, entry);
  }
}

// Reads metric records from the JSONL file.
export async function readMetricsJsonl(path: string): Promise<MetricsEntry[]> {
  return readJsonlRecords<MetricsEntry>(path);
}

// --- Aggregation Helpers ---

// Returns the mean of the numeric values for the given metric key.
export function computeAverageMetric<T extends { readonly metrics: Record<string, number | string | boolean> }>(
  entries: readonly T[],
  key: string,
): number | null {
  const values = entries
    .map((e) => e.metrics[key])
    .filter((v): v is number => typeof v === 'number');
  return values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length;
}

// Filters records by data split (train/dev/test).
export function getMetricsBySplit<T extends { readonly split: DatasetSplit }>(
  entries: readonly T[],
  split: DatasetSplit,
): T[] {
  return entries.filter((e) => e.split === split);
}

// Filters records by run id.
export function getMetricsByRunId<T extends { readonly runId: string }>(
  entries: readonly T[],
  runId: string,
): T[] {
  return entries.filter((e) => e.runId === runId);
}
