/**
 * cli-train-policy.ts - CLI for F0 vs F1-Tabular vs F1-LinUCB comparison,
 * noisy-feedback ablation, and optional policy.json persistence.
 *
 * Usage:
 *   npm run exp:train
 *   npm run exp:train -- --write-policy
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadConfiguration, projectRoot } from '../config/load.js';
import type { PolicyAction } from '../domain/types.js';
import {
  FixedPolicy,
  generateDatasetSplits,
  generateExtendedDatasetSplits,
  PolicyInference,
  SimulatedPlayer,
  trainBanditPolicy,
  trainLinearBanditPolicy,
  trainingOptionsFromMemoryPolicy,
  type LabeledCandidate,
} from '../learning/index.js';
import { PolicyStorageManager, type BanditPolicyState } from '../storage/read-only-policy.js';

interface PolicyEvalMetrics {
  readonly method: string;
  readonly splitName: string;
  readonly noiseRate: number;
  readonly testSize: number;
  readonly capturedImportant: number;
  readonly missedImportant: number;
  readonly unnecessaryQuestions: number;
  readonly correctlySkipped: number;
  readonly accuracy: number;
  readonly totalReward: number;
  readonly avgReward: number;
  readonly episodeRewards?: readonly number[] | undefined;
}

function evaluatePolicyOnTest(
  method: string,
  splitName: string,
  noiseRate: number,
  testSet: readonly LabeledCandidate[],
  decideFn: (item: LabeledCandidate) => PolicyAction,
  rewardTable: ReturnType<typeof trainingOptionsFromMemoryPolicy>['rewardTable'],
  episodeRewards?: readonly number[],
): PolicyEvalMetrics {
  const cleanEvalPlayer = new SimulatedPlayer(rewardTable, 0);
  let capturedImportant = 0;
  let missedImportant = 0;
  let unnecessaryQuestions = 0;
  let correctlySkipped = 0;
  let totalReward = 0;

  for (const item of testSet) {
    const action = decideFn(item);
    const fb = cleanEvalPlayer.evaluateCandidate(
      item.candidate,
      action,
      item.importance_label,
      'test',
      method,
    );
    totalReward += fb.simulated_reward;

    if (item.importance_label === 'important') {
      if (action === 'ask_confirmation') capturedImportant += 1;
      else missedImportant += 1;
    } else {
      if (action === 'ask_confirmation') unnecessaryQuestions += 1;
      else correctlySkipped += 1;
    }
  }

  const accuracy = testSet.length > 0 ? (capturedImportant + correctlySkipped) / testSet.length : 0;
  return {
    method,
    splitName,
    noiseRate,
    testSize: testSet.length,
    capturedImportant,
    missedImportant,
    unnecessaryQuestions,
    correctlySkipped,
    accuracy: Number((accuracy * 100).toFixed(2)),
    totalReward: Number(totalReward.toFixed(4)),
    avgReward: testSet.length > 0 ? Number((totalReward / testSet.length).toFixed(4)) : 0,
    episodeRewards,
  };
}

function makeInMemoryPolicyStorage(): { storage: PolicyStorageManager; getSaved: () => BanditPolicyState | null } {
  let saved: BanditPolicyState | null = null;
  const storage = {
    loadPolicy: async () => {
      if (!saved) throw new Error('Not saved');
      return saved;
    },
    savePolicy: async (state: BanditPolicyState) => {
      saved = state;
    },
  } as unknown as PolicyStorageManager;
  return { storage, getSaved: () => saved };
}

async function main() {
  const writePolicyFlag = process.argv.includes('--write-policy');
  const { agent, experiments } = await loadConfiguration();
  const baseOpts = trainingOptionsFromMemoryPolicy(agent.memoryPolicy);
  const seed = experiments.random_seed;

  const canonical = generateDatasetSplits();
  const extended = generateExtendedDatasetSplits();
  const f0 = new FixedPolicy();

  const allResults: PolicyEvalMetrics[] = [];
  let latestFrozenLinucbState: BanditPolicyState | null = null;

  for (const [splitName, splits] of [
    ['canonical_30_10_20', canonical],
    ['extended_60_20_40', extended],
  ] as const) {
    for (const noiseRate of [0, 0.1, 0.2]) {
      // F0 Fixed baseline
      allResults.push(
        evaluatePolicyOnTest(
          'F0-FixedPolicy',
          splitName,
          noiseRate,
          splits.test,
          (item) => f0.decide(item.candidate),
          baseOpts.rewardTable,
        ),
      );

      // F1 Tabular Contextual Bandit
      const tabMem = makeInMemoryPolicyStorage();
      const tabTrain = await trainBanditPolicy(splits.train, splits.development, tabMem.storage, {
        episodes: 12,
        ...baseOpts,
        hyperparameters: { ...baseOpts.hyperparameters, random_seed: seed },
        noiseRate,
        freeze: true,
      });
      const tabInf = new PolicyInference(undefined, tabTrain.trainedPolicy);
      allResults.push(
        evaluatePolicyOnTest(
          'F1-TabularBandit',
          splitName,
          noiseRate,
          splits.test,
          (item) => tabInf.decide(item.candidate),
          baseOpts.rewardTable,
          tabTrain.episodeRewards,
        ),
      );

      // F1 LinUCB Linear Contextual Bandit
      const linMem = makeInMemoryPolicyStorage();
      const linTrain = await trainLinearBanditPolicy(splits.train, splits.development, linMem.storage, {
        episodes: 12,
        ...baseOpts,
        hyperparameters: { ...baseOpts.hyperparameters, random_seed: seed },
        noiseRate,
        freeze: true,
      });
      const linInf = new PolicyInference(undefined, linTrain.trainedPolicy);
      allResults.push(
        evaluatePolicyOnTest(
          'F1-LinUCB',
          splitName,
          noiseRate,
          splits.test,
          (item) => linInf.decide(item.candidate),
          baseOpts.rewardTable,
          linTrain.episodeRewards,
        ),
      );

      if (splitName === 'canonical_30_10_20' && noiseRate === 0) {
        latestFrozenLinucbState = linTrain.trainedPolicy;
      }
    }
  }

  const resultsDir = join(projectRoot, 'output', 'results');
  await mkdir(resultsDir, { recursive: true });

  await writeFile(
    join(resultsDir, 'feedback_comparison.json'),
    JSON.stringify({ generatedAt: new Date().toISOString(), seed, results: allResults }, null, 2) + '\n',
    'utf-8',
  );

  const mdLines: string[] = [
    '# F0 vs F1 (Tabular & LinUCB) Politika Deneyi Sonuçları',
    '',
    `Oluşturulma: ${new Date().toISOString()} | Seed: \`${seed}\``,
    '',
    '## Markdown Karşılaştırma Tablosu',
    '',
    '| Veri Seti | Gürültü | Yöntem | Doğruluk (%) | Toplam Ödül | Ort. Ödül | Yakalanan Önemli | Kaçırılan | Gereksiz Soru |',
    '|---|---|---|---|---|---|---|---|---|',
    ...allResults.map(
      (r) =>
        `| ${r.splitName} | ${(r.noiseRate * 100).toFixed(0)}% | ${r.method} | ${r.accuracy.toFixed(1)}% | ${r.totalReward.toFixed(2)} | ${r.avgReward.toFixed(3)} | ${r.capturedImportant} | ${r.missedImportant} | ${r.unnecessaryQuestions} |`,
    ),
    '',
    '## LaTeX Tablosu (Tez İçin - Canonical 30/10/20, %0 Gürültü)',
    '',
    '```latex',
    '\\begin{tabular}{lcccc}',
    '\\hline',
    'Politika & Doğruluk (\\%) & Toplam Ödül & Kaçırılan Önemli & Gereksiz Soru \\\\',
    '\\hline',
    ...allResults
      .filter((r) => r.splitName === 'canonical_30_10_20' && r.noiseRate === 0)
      .map(
        (r) =>
          `${r.method} & ${r.accuracy.toFixed(1)} & ${r.totalReward.toFixed(2)} & ${r.missedImportant} & ${r.unnecessaryQuestions} \\\\`,
      ),
    '\\hline',
    '\\end{tabular}',
    '```',
    '',
  ];

  await writeFile(join(resultsDir, 'feedback_summary.md'), mdLines.join('\n'), 'utf-8');

  if (writePolicyFlag && latestFrozenLinucbState) {
    const policyPath = join(projectRoot, 'data', 'memory', 'policy.json');
    const storage = new PolicyStorageManager(policyPath);
    await storage.savePolicy(latestFrozenLinucbState, 'training');
    console.log(`✓ Frozen LinUCB policy written to ${policyPath}`);
  }

  console.log('=== F0 vs F1-Tabular vs F1-LinUCB (Canonical 30/10/20, Noise 0%) ===');
  for (const r of allResults.filter((x) => x.splitName === 'canonical_30_10_20' && x.noiseRate === 0)) {
    console.log(
      `- ${r.method.padEnd(18)} | Acc: ${String(r.accuracy).padStart(5)}% | TotalReward: ${String(r.totalReward).padStart(6)} | Missed: ${r.missedImportant} | Unnecessary: ${r.unnecessaryQuestions}`,
    );
  }
  console.log(`✓ Reports saved to ${resultsDir}`);
}

main().catch((err) => {
  console.error('exp:train failed:', err);
  process.exitCode = 1;
});
