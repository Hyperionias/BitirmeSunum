# F0 vs F1 (Tabular & LinUCB) Politika Deneyi Sonuçları

Oluşturulma: 2026-12-05T19:22:22.589Z | Seed: `22011645`

## Markdown Karşılaştırma Tablosu

| Veri Seti | Gürültü | Yöntem | Doğruluk (%) | Toplam Ödül | Ort. Ödül | Yakalanan Önemli | Kaçırılan | Gereksiz Soru |
|---|---|---|---|---|---|---|---|---|
| canonical_30_10_20 | 0% | F0-FixedPolicy | 70.0% | 8.00 | 0.400 | 8 | 2 | 4 |
| canonical_30_10_20 | 0% | F1-TabularBandit | 85.0% | 12.75 | 0.637 | 10 | 0 | 3 |
| canonical_30_10_20 | 0% | F1-LinUCB | 100.0% | 15.00 | 0.750 | 10 | 0 | 0 |
| canonical_30_10_20 | 10% | F0-FixedPolicy | 70.0% | 8.00 | 0.400 | 8 | 2 | 4 |
| canonical_30_10_20 | 10% | F1-TabularBandit | 85.0% | 12.75 | 0.637 | 10 | 0 | 3 |
| canonical_30_10_20 | 10% | F1-LinUCB | 100.0% | 15.00 | 0.750 | 10 | 0 | 0 |
| canonical_30_10_20 | 20% | F0-FixedPolicy | 70.0% | 8.00 | 0.400 | 8 | 2 | 4 |
| canonical_30_10_20 | 20% | F1-TabularBandit | 70.0% | 10.50 | 0.525 | 10 | 0 | 6 |
| canonical_30_10_20 | 20% | F1-LinUCB | 75.0% | 11.25 | 0.563 | 10 | 0 | 5 |
| extended_60_20_40 | 0% | F0-FixedPolicy | 70.0% | 16.00 | 0.400 | 16 | 4 | 8 |
| extended_60_20_40 | 0% | F1-TabularBandit | 85.0% | 25.50 | 0.637 | 20 | 0 | 6 |
| extended_60_20_40 | 0% | F1-LinUCB | 100.0% | 30.00 | 0.750 | 20 | 0 | 0 |
| extended_60_20_40 | 10% | F0-FixedPolicy | 70.0% | 16.00 | 0.400 | 16 | 4 | 8 |
| extended_60_20_40 | 10% | F1-TabularBandit | 85.0% | 25.50 | 0.637 | 20 | 0 | 6 |
| extended_60_20_40 | 10% | F1-LinUCB | 100.0% | 30.00 | 0.750 | 20 | 0 | 0 |
| extended_60_20_40 | 20% | F0-FixedPolicy | 70.0% | 16.00 | 0.400 | 16 | 4 | 8 |
| extended_60_20_40 | 20% | F1-TabularBandit | 70.0% | 21.00 | 0.525 | 20 | 0 | 12 |
| extended_60_20_40 | 20% | F1-LinUCB | 75.0% | 22.50 | 0.563 | 20 | 0 | 10 |

## LaTeX Tablosu (Tez İçin - Canonical 30/10/20, %0 Gürültü)

```latex
\begin{tabular}{lcccc}
\hline
Politika & Doğruluk (\%) & Toplam Ödül & Kaçırılan Önemli & Gereksiz Soru \\
\hline
F0-FixedPolicy & 70.0 & 8.00 & 2 & 4 \\
F1-TabularBandit & 85.0 & 12.75 & 0 & 3 \\
F1-LinUCB & 100.0 & 15.00 & 0 & 0 \\
\hline
\end{tabular}
```
