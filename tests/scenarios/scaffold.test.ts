// Baslangic yapilandirmasi ve deney planinin tekrar uretilebilirlik testi.
// Girdi: MEMORY_MODE ortam degiskeniyle yapilandirma yukleme ve policy.json dosyasi.
// Cikti: ayni girdiyle iki yuklemenin esit oldugu ve 36 kosulu plan uretildigi dogrulanir.
// Rol: deneyin tekrar uretilebilir oldugunu ve test sirasinda policy.json'un
//      degismedigini kanitlar.

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadConfiguration, projectRoot } from '../../src/config/load.js';

// Oyun deneyi degil: ayni girdiyle baslangic ve deney planinin tekrar uretilebilirlik kontrolu.
// Ayni girdiyle yapilandirmanin ve deney planinin tekrar uretilebilirligini kontrol eder.
test('Tekrar üretilebilir başlangıç, 36 koşu planı ve ayrı politika deneyi', async () => {
  const policyPath = join(projectRoot, 'data/memory/policy.json');
  // Testten onceki politika dosya icerigini sakla.
  const policyBefore = await readFile(policyPath, 'utf8');
  const first = await loadConfiguration({ MEMORY_MODE: 'M1' });
  const second = await loadConfiguration({ MEMORY_MODE: 'M1' });
  // Ayni girdi ayni yapilandirmayi uretmelidir.
  assert.deepEqual(first, second);
  const comparison = first.experiments.memory_comparison;
  // Senaryo x yontem x tekrar carpimindan 36 kosulu plan olusturulur.
  const plan = comparison.scenarios.flatMap(scenario => comparison.methods.flatMap(method =>
    Array.from({ length: comparison.repetitions }, (_, index) => `${scenario}-${method}-${index + 1}`),
  ));
  // Plani tekil olarak say; beklenen 36 kosulu dogrula.
  assert.equal(new Set(plan).size, 36);
  assert.equal(first.experiments.feedback_comparison.separate_from_memory_comparison, true);
  // Test sonunda policy.json degismemis olmalidir.
  assert.equal(await readFile(policyPath, 'utf8'), policyBefore);
});
