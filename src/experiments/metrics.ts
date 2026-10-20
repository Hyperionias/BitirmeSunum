/**
 * Deney metrikleri toplama, yazma ve okuma yardimcilari.
 *
 * Bu modul deney kosularinin metrik kayitlarini olusturur, JSONL dosyasina
 * ekler, geri okur ve kayitlari anahtara gore ortalama alir.
 *
 * Girdi: kosu kimligi, tohum, surum, ornek, yapilandirma ve metrik sozlugu.
 * Cikti: MetricsEntry kayitlari ve bunlardan turetilen ortalama degerler.
 * Rol: Deney olcumlerinin kalici kaydi ve toplu ozetlenmesi.
 */
import type { ExperimentConfig } from '../config/schema.js';
import type { DatasetSplit } from '../domain/types.js';
import { appendJsonlRecord, readJsonlRecords } from '../storage/append-jsonl.js';

// --- Types ---

// Bir deney kosusunun temel metrik kaydini tanimlar.
export interface ExperimentMetrics {
  readonly runId: string;
  readonly seed: number;
  readonly version: string;
  readonly instance: string;
  readonly config: ExperimentConfig;
  readonly metrics: Record<string, number | string | boolean>;
  readonly timestamp: string;
}

// ExperimentMetrics'e veri bolumu (split) ve degerlendirme sirasi ekler.
export interface MetricsEntry extends ExperimentMetrics {
  readonly split: DatasetSplit;
  readonly evaluationIndex: number;
}

// --- Collection ---

// Verilen alanlardan yeni bir metrik kaydi olusturur.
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

// Girdileri tek tek JSONL dosyasina ekler.
export async function writeMetricsJsonl(
  path: string,
  entries: readonly MetricsEntry[],
): Promise<void> {
  for (const entry of entries) {
    await appendJsonlRecord(path, entry);
  }
}

// JSONL dosyasindaki metrik kayitlarini okur.
export async function readMetricsJsonl(path: string): Promise<MetricsEntry[]> {
  return readJsonlRecords<MetricsEntry>(path);
}

// --- Aggregation Helpers ---

// Verilen metrik anahtarinin sayisal degerlerinin ortalamasini dondurur.
export function computeAverageMetric<T extends { readonly metrics: Record<string, number | string | boolean> }>(
  entries: readonly T[],
  key: string,
): number | null {
  const values = entries
    .map((e) => e.metrics[key])
    .filter((v): v is number => typeof v === 'number');
  return values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length;
}

// Kayitlari veri bolumune (train/dev/test) gore filtreler.
export function getMetricsBySplit<T extends { readonly split: DatasetSplit }>(
  entries: readonly T[],
  split: DatasetSplit,
): T[] {
  return entries.filter((e) => e.split === split);
}

// Kayitlari kosu kimligine gore filtreler.
export function getMetricsByRunId<T extends { readonly runId: string }>(
  entries: readonly T[],
  runId: string,
): T[] {
  return entries.filter((e) => e.runId === runId);
}
