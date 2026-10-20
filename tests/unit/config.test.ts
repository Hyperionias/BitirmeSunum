/**
 * config.test.ts - Yapilandirma ve sema dogrulama birim testleri.
 *
 * Bu dosya uygulama ve deney yapilandirma semalarinin (AppConfig, ExperimentConfig)
 * gecersiz port, gecersiz hafiza yontemi ve deney kurallari ihlallerini
 * basariyla yakalayip reddettigini dogrular.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { loadConfiguration } from '../../src/config/load.js';
import { experimentConfigSchema } from '../../src/config/schema.js';

// Gecersiz port numaralari (sinir disi veya sayisal olmayan) ve gecersiz hafiza modu reddedilir.
test('Geçersiz port ve hafıza yöntemi reddedilir', async () => {
  // 65535 uzeri port numarasi gecersizdir.
  await assert.rejects(loadConfiguration({ MINECRAFT_PORT: '65536' }));
  // Sayisal olmayan port degeri gecersizdir.
  await assert.rejects(loadConfiguration({ MINECRAFT_PORT: 'komut' }));
  // M0, M1 veya M2 haricindeki hafiza modu (ornegin M3) reddedilir.
  await assert.rejects(loadConfiguration({ MEMORY_MODE: 'M3' }));
});

// Bilimsel deney sinirlarini (max_hops <= 2, test sirasinda egitim yapilmama) cigneyen yapilandirma reddedilir.
test('Deney kurallarını ihlal eden yapılandırma reddedilir', async () => {
  const { experiments } = await loadConfiguration({});
  const invalid = structuredClone(experiments);
  // Graf adim sayisi en fazla 2 olabilir; 3 adim kurali ihlal eder.
  Object.assign(invalid.memory_comparison.graph, { max_hops: 3 });
  assert.equal(experimentConfigSchema.safeParse(invalid).success, false);

  // Test sirasinda politikanin guncellenmesi deney guvenligini bozar.
  const trainingDuringTest = structuredClone(experiments);
  Object.assign(trainingDuringTest.feedback_comparison, { update_policy_during_test: true });
  assert.equal(experimentConfigSchema.safeParse(trainingDuringTest).success, false);
});
