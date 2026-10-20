/**
 * Hafiza getirme icin token butcesi yardimcilari.
 *
 * Bu modul, metnin token sayisini yaklasik olarak tahmin eder ve verilen
 * ogeleri varsayilan 700 tokenlik butceyi asmayacak sekilde oncelik
 * sirasina gore paketler.
 *
 * Girdi: metin veya metne cevrilebilen ogeler ve azami token butcesi.
 * Cikti: tahmini token sayisi ve BudgetPackResult paketi.
 * Projedeki rolu: M1 ve M2 getirme ciktilarinin ortak token sinirini korur.
 */
// Ortak hafiza butcesi: 700 token (deneyde M1 ve M2 icin sabit).
export const DEFAULT_MEMORY_BUDGET_TOKENS = 700;

/**
 * Türkçe ve kod karışık metin için karakterden token tahmini (~3 karakter / token).
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3);
}

/**
 * Butce icinde paketlenmis ogelerin sonucu; limitin asilip asilmadigini bildirir.
 */
export interface BudgetPackResult<T> {
  readonly items: readonly T[];
  readonly totalTokens: number;
  readonly exceeded: boolean;
}

/**
 * Verilen öğeleri bütçeyi (varsayılan 700 token) aşmayacak şekilde öncelik sırasıyla paketler.
 */
export function packWithinBudget<T>(
  items: readonly T[],
  itemToText: (item: T) => string,
  maxBudgetTokens: number = DEFAULT_MEMORY_BUDGET_TOKENS,
): BudgetPackResult<T> {
  const packed: T[] = [];
  let currentTokens = 0;
  let exceeded = false;

  // Asima olusana kadar ogeleri sirayla pakete ekler.
  for (const item of items) {
    const text = itemToText(item);
    const tokens = estimateTokens(text);

    // Yeni oge butceyi asacaksa paketlemeyi durdurur ve asim isaretler.
    if (currentTokens + tokens > maxBudgetTokens) {
      exceeded = true;
      break;
    }

    packed.push(item);
    currentTokens += tokens;
  }

  return {
    items: packed,
    totalTokens: currentTokens,
    exceeded,
  };
}
