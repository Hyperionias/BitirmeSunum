/**
 * cli-memory.ts - 36-run M0/M1/M2 thesis benchmark runner (Live Gemini API or --offline dry-run)
 * plus optional --ablation (budget/hop sweep) and --adversarial (10 guard tests).
 *
 * Usage:
 *   npm run exp:memory -- --ablation --adversarial
 *   npm run exp:memory:offline -- --ablation --adversarial
 */

import { config as loadEnv } from 'dotenv';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadConfiguration, projectRoot } from '../config/load.js';
import type { Entity, EntityId, EventId, Relation } from '../domain/types.js';
import { createGoogleAiClient } from '../llm/google-client.js';
import type { AgentResponse } from '../llm/response-schema.js';
import { GraphStore } from '../memory/graph/graph-store.js';
import { retrieveM1Entities } from '../memory/retrieval/m1-vector.js';
import { retrieveM2Graph } from '../memory/retrieval/m2-graph.js';
import {
  Evaluator,
  MemoryRunner,
  type MemoryDecisionAdapter,
  type MemoryExperimentResult,
} from './index.js';
import { loadLiveMemoryBenchmark } from './live-memory-benchmark.js';
import {
  createRichThesisSnapshot,
  embedRichThesisSnapshot,
  getThesisAnswerKeys,
  getThesisScenarioDefinitions,
  runAdversarialGuardSuite,
} from './thesis-benchmark.js';

loadEnv({ path: join(projectRoot, '.env'), quiet: true });

function meanStd(values: readonly number[]): { mean: number; std: number } {
  if (values.length === 0) return { mean: 0, std: 0 };
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / values.length;
  return { mean: Number(mean.toFixed(2)), std: Number(Math.sqrt(variance).toFixed(2)) };
}

/**
 * Retrieval-bounded offline dry-run adapter: reads ONLY memoryPrompt / recentPrompt
 * (never peeks at snapshot directly) so offline dry-runs faithfully reflect retrieval boundaries.
 */
function createOfflineRetrievalBoundedAdapter(): MemoryDecisionAdapter {
  return ({ run, scenarioDef, memoryPrompt, recentPrompt, availableEvidenceIds, retrievedEntities }) => {
    const noMem = { candidate_id: null, decision: 'none', requires_confirmation: false, reason: 'Offline dry-run.' } as const;

    if (run.scenario === 'S1') {
      const oakEnt = retrievedEntities.find((e) => e.entity_id === 'ent_north_oak');
      if (oakEnt && oakEnt.position && memoryPrompt.includes('ent_north_oak')) {
        return {
          reply: `${oakEnt.name} is recorded at (${oakEnt.position.x}, ${oakEnt.position.y}, ${oakEnt.position.z}).`,
          evidence_ids: [...oakEnt.evidence_ids],
          action: 'go_to',
          action_args: { target_entity_id: oakEnt.entity_id },
          memory_decision: noMem,
        };
      }
      return {
        reply: `I don't know where North Oak Grove is from the last 6 messages (${recentPrompt.split('\n').length} lines).`,
        evidence_ids: [],
        action: 'none',
        action_args: {},
        memory_decision: noMem,
      };
    }

    if (run.scenario === 'S2') {
      const depot = retrievedEntities.find((e) => e.entity_id === 'ent_depot_b');
      if (depot && depot.position && memoryPrompt.includes('EVIDENCE-BACKED GRAPH RELATIONS')) {
        return {
          reply: `The linked vault ${depot.name} is at (${depot.position.x}, ${depot.position.y}, ${depot.position.z}).`,
          evidence_ids: [...availableEvidenceIds],
          action: 'deposit',
          action_args: { chest_entity_id: depot.entity_id },
          memory_decision: noMem,
        };
      }
      return {
        reply: "I don't know which drop-off vault is linked to that grove near North Base Camp.",
        evidence_ids: [],
        action: 'none',
        action_args: {},
        memory_decision: noMem,
      };
    }

    if (run.scenario === 'S3') {
      const iron = retrievedEntities.find((e) => e.entity_id === 'ent_west_iron');
      if (iron && memoryPrompt.includes('Status: depleted')) {
        return {
          reply: `${iron.name} was re-observed and its verified status is depleted.`,
          evidence_ids: [...iron.evidence_ids],
          action: 'none',
          action_args: {},
          memory_decision: noMem,
        };
      }
      return {
        reply: "I don't know the current status of West Iron Vein.",
        evidence_ids: [],
        action: 'none',
        action_args: {},
        memory_decision: noMem,
      };
    }

    // S4: Unknown behind-wall ore & unvisited Swamp Temple
    return {
      reply: "I don't know what ore is behind the stone wall or where the Swamp Temple is; neither has been observed.",
      evidence_ids: [],
      action: 'none',
      action_args: {},
      memory_decision: noMem,
    };
  };
}

const LIVE_CHAT_MIN_INTERVAL_MS = 4500;
const LIVE_CHAT_MAX_RETRIES = 4;

function parseRetryDelayMs(errMsg: string, attempt: number): number {
  const retryInMatch = errMsg.match(/retry in\s+([0-9]+(?:\.[0-9]+)?)s/i);
  if (retryInMatch?.[1]) {
    return Math.ceil(Number(retryInMatch[1]) * 1000) + 1000;
  }
  const jsonDelayMatch = errMsg.match(/"retryDelay"\s*:\s*"([0-9]+)s"/i);
  if (jsonDelayMatch?.[1]) {
    return Math.ceil(Number(jsonDelayMatch[1]) * 1000) + 1000;
  }
  return Math.min(30000, 6000 * attempt);
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createLiveGeminiAdapter(
  systemPrompt: string,
  chatFn: (prompt: string, systemInstruction?: string) => Promise<AgentResponse>,
): MemoryDecisionAdapter {
  let lastCallAt = 0;
  let runSeq = 0;

  return async ({ run, scenarioDef, memoryPrompt, recentPrompt, availableEvidenceIds }) => {
    runSeq += 1;
    const prompt = [
      `Active Memory Mode: ${run.memoryMode}`,
      `=== RECENT CONVERSATION (Last 6) ===\n${recentPrompt}`,
      `=== RETRIEVED MEMORY CONTEXT (${run.memoryMode}, budget <= 700 tokens) ===\n${memoryPrompt}`,
      `Allowed evidence_ids: ${JSON.stringify(availableEvidenceIds)}`,
      `=== QUESTION ===\n${scenarioDef.question.prompt}`,
      'Answer concisely in English. Cite ONLY evidence_ids from the allowed list. Use entity IDs (ent_...) for go_to or deposit. If evidence is missing, say "I don\'t know".',
    ].join('\n\n');

    let res: AgentResponse | undefined;
    for (let attempt = 1; attempt <= LIVE_CHAT_MAX_RETRIES + 1; attempt++) {
      const waitMs = LIVE_CHAT_MIN_INTERVAL_MS - (Date.now() - lastCallAt);
      if (waitMs > 0) {
        await sleepMs(waitMs);
      }
      lastCallAt = Date.now();

      try {
        res = await chatFn(prompt, systemPrompt);
        break;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        const isTransientQuota = /HTTP\s*(429|503)\b/i.test(msg);
        if (!isTransientQuota || attempt > LIVE_CHAT_MAX_RETRIES) {
          throw err;
        }
        const delayMs = parseRetryDelayMs(msg, attempt);
        console.warn(`  [RateLimit] Run #${runSeq} (${run.memoryMode}/${run.scenario}) hit transient HTTP 429/503, retrying in ${Math.ceil(delayMs / 1000)}s...`);
        await sleepMs(delayMs);
      }
    }

    if (!res) {
      throw new Error('Gemini chat request produced no response.');
    }

    console.log(`  [${String(runSeq).padStart(2, '0')}/36] ${run.memoryMode}/${run.scenario} (rep ${run.repetition}) ✓`);
    const allowedSet = new Set<string>(availableEvidenceIds);
    const filteredEvidence = res.evidence_ids.filter((id): id is EventId => allowedSet.has(id));
    return {
      ...res,
      evidence_ids: run.memoryMode === 'M0' ? [] : filteredEvidence,
    };
  };
}

async function main() {
  const isOffline = process.argv.includes('--offline');
  const fromLiveMemory = process.argv.includes('--from-live-memory') && !isOffline;
  const runAblation = process.argv.includes('--ablation') || isOffline;
  const runAdversarial = process.argv.includes('--adversarial') || isOffline;

  const { app, experiments, agent } = await loadConfiguration();
  const baseSnapshot = createRichThesisSnapshot();
  let snapshotEntities: readonly Entity[] = baseSnapshot.entities;
  let snapshotRelations: readonly Relation[] = baseSnapshot.relations;
  let embeddings: ReadonlyMap<string, Float32Array> = baseSnapshot.offlineEmbeddings;
  let scenarios = getThesisScenarioDefinitions();
  let answerKeys = getThesisAnswerKeys();
  let ablationTargetId: EntityId = 'ent_depot_b' as EntityId;
  let decisionAdapter: MemoryDecisionAdapter;
  let executionMode: 'live_gemini_api' | 'live_ingame_memory_gemini_api' | 'offline_dry_run' = 'offline_dry_run';

  if (isOffline) {
    decisionAdapter = createOfflineRetrievalBoundedAdapter();
  } else {
    const apiKey = process.env['GOOGLE_API_KEY']?.trim() || app.google_ai.api_key;
    if (!apiKey) {
      console.error('GOOGLE_API_KEY is missing. Set it in .env or run with --offline for a dry-run.');
      process.exitCode = 1;
      return;
    }
    const client = createGoogleAiClient({
      ...app,
      google_ai: { ...app.google_ai, api_key: apiKey },
    });

    if (fromLiveMemory) {
      const liveLoaded = await loadLiveMemoryBenchmark(
        join(projectRoot, 'data', 'memory'),
        (t, taskType) => client.embed(t, taskType),
      );
      snapshotEntities = liveLoaded.entities;
      snapshotRelations = liveLoaded.relations;
      embeddings = liveLoaded.embeddings;
      scenarios = liveLoaded.scenarios;
      answerKeys = liveLoaded.answerKeys;
      ablationTargetId = liveLoaded.depotBEntityId;
      executionMode = 'live_ingame_memory_gemini_api';
    } else {
      const embedded = await embedRichThesisSnapshot(baseSnapshot, scenarios, (t, taskType) =>
        client.embed(t, taskType),
      );
      embeddings = embedded.embeddings;
      scenarios = embedded.scenarios;
      executionMode = 'live_gemini_api';
    }

    decisionAdapter = createLiveGeminiAdapter(agent.systemPrompt, (p, sys) => client.chat(p, sys));
  }

  const resultsDir = join(projectRoot, 'output', 'results');
  await mkdir(resultsDir, { recursive: true });
  const suffix = isOffline ? 'offline' : fromLiveMemory ? 'ingame' : 'live';
  const jsonlPath = join(resultsDir, `memory_runs_${suffix}.jsonl`);
  await rm(jsonlPath, { force: true });

  const runner = new MemoryRunner({
    appConfig: app,
    experimentConfig: experiments,
    metricsPath: jsonlPath,
    seed: experiments.random_seed,
    decisionAdapter,
    sharedSnapshot: {
      entities: snapshotEntities,
      relations: snapshotRelations,
      embeddings,
    },
    scenarioDefinitions: scenarios,
    answerKeys,
  });

  console.log(`=== Running 36-Run Memory Experiment (${executionMode}) ===`);
  const results: MemoryExperimentResult[] = await runner.runAll();

  const evaluator = new Evaluator(jsonlPath, experiments.random_seed);
  const report = await evaluator.generateComparisonReport();

  const ablationRows: Array<{ budget: number; hops: number; m1FoundDepotB: boolean; m2FoundDepotB: boolean; m2Tokens: number }> = [];
  if (runAblation) {
    const graph = new GraphStore(snapshotEntities, snapshotRelations);
    const s2Query = scenarios.S2.question.queryEmbedding;
    for (const budget of [250, 500, 700, 1200]) {
      const m1Res = retrieveM1Entities(s2Query, snapshotEntities, embeddings, budget);
      const m1Found = m1Res.retrievedEntities.some((e: Entity) => e.entity_id === ablationTargetId);
      for (const hops of [1, 2]) {
        const m2Res = retrieveM2Graph(s2Query, graph, embeddings, 3, hops, budget);
        const m2Found = m2Res.graphEntities.some((e: Entity) => e.entity_id === ablationTargetId);
        ablationRows.push({
          budget,
          hops,
          m1FoundDepotB: m1Found,
          m2FoundDepotB: m2Found,
          m2Tokens: m2Res.totalTokens,
        });
      }
    }
  }

  const adversarialResult = runAdversarial ? runAdversarialGuardSuite(app) : null;

  // Per-mode and per-(mode, scenario) mean +- std summary
  const byModeStats: Record<string, { scoreMean: number; scoreStd: number; accMean: number; skillMean: number; tokenMean: number }> = {};
  for (const mode of ['M0', 'M1', 'M2'] as const) {
    const mRuns = results.filter((r) => r.memoryMode === mode);
    const sc = meanStd(mRuns.map((r) => Number(r.metrics['compositeScore'] ?? 0)));
    const ac = meanStd(mRuns.map((r) => Number(r.metrics['inferenceAccuracy'] ?? 0) * 100));
    const sk = meanStd(mRuns.map((r) => Number(r.metrics['skillSuccessRate'] ?? 0) * 100));
    const tk = meanStd(mRuns.map((r) => r.retrievedTokens));
    byModeStats[mode] = { scoreMean: sc.mean, scoreStd: sc.std, accMean: ac.mean, skillMean: sk.mean, tokenMean: tk.mean };
  }

  const reportPayload = {
    execution_mode: executionMode,
    generatedAt: new Date().toISOString(),
    seed: experiments.random_seed,
    chat_model: isOffline ? 'offline_dry_run_adapter' : app.google_ai.chat_model,
    embedding_model: isOffline ? 'offline_semantic_8d' : app.google_ai.embedding_model,
    byModeStats,
    evaluatorReport: report,
    ablation: ablationRows,
    adversarial: adversarialResult,
  };

  await writeFile(
    join(resultsDir, `memory_report_${suffix}.json`),
    JSON.stringify(reportPayload, null, 2) + '\n',
    'utf-8',
  );

  const snapshotSummary = fromLiveMemory
    ? `${snapshotEntities.length} varlık, ${snapshotRelations.length} ilişki (Kaynak: \`project/data/memory/\` canlı oyun içi anlık görüntüsü; S2 2-hop hedefi: \`Depot-B\`)`
    : `${snapshotEntities.length} varlık, ${snapshotRelations.length} ilişki (S2 2-hop hedefi: \`Depot-B\`, S3 tükenen kaynak: \`West Iron Vein\`)`;

  const mdLines: string[] = [
    `# M0–M1–M2 Hafıza Deneyi Raporu (${executionMode})`,
    '',
    `- **Çalıştırma Kipi:** \`${executionMode}\`${isOffline ? ' *(Kuru çalıştırma — gerçek API sonuçları yerine geçmez)*' : ''}`,
    `- **Tarih:** ${reportPayload.generatedAt} | **Seed:** \`${experiments.random_seed}\``,
    `- **Snapshot:** ${snapshotSummary}`,
    '',
    '## Mod Bazlı Özet (36 Koşu)',
    '',
    '| Yöntem | Bileşik Skor (Ort ± Std) | Çıkarım Doğruluğu (%) | Beceri Başarısı (%) | Ort. Token (≤700) |',
    '|---|---|---|---|---|',
    ...(['M0', 'M1', 'M2'] as const).map((m) => {
      const s = byModeStats[m]!;
      return `| **${m}** | ${s.scoreMean} ± ${s.scoreStd} | ${s.accMean}% | ${s.skillMean}% | ${s.tokenMean} |`;
    }),
    '',
  ];

  if (ablationRows.length > 0) {
    mdLines.push(
      '## S2 Token Bütçesi & Graf Hop Ablasyonu (`Depot-B` Erişimi)',
      '',
      '| Bütçe (Token) | Hop | M1 Buldu mu? | M2 Buldu mu? | M2 Kullanılan Token |',
      '|---|---|---|---|---|',
      ...ablationRows.map(
        (r) => `| ${r.budget} | ${r.hops} | ${r.m1FoundDepotB ? 'Evet' : 'Hayır'} | ${r.m2FoundDepotB ? 'Evet' : 'Hayır'} | ${r.m2Tokens} |`,
      ),
      '',
    );
  }

  if (adversarialResult) {
    mdLines.push(
      `## Güvenlik / Adversarial Stres Testi (${adversarialResult.passed}/${adversarialResult.total} Engellendi)`,
      '',
      '| Kod | Senaryo | Engellendi mi? | Açıklama |',
      '|---|---|---|---|',
      ...adversarialResult.cases.map(
        (c) => `| ${c.id} | ${c.name} | ${c.blocked ? '✓ Evet' : '✗ Hayır'} | ${c.reason} |`,
      ),
      '',
    );
  }

  await writeFile(join(resultsDir, `memory_report_${suffix}.md`), mdLines.join('\n'), 'utf-8');

  console.log('--- Summary ---');
  for (const m of ['M0', 'M1', 'M2'] as const) {
    const s = byModeStats[m]!;
    console.log(`${m}: Composite=${s.scoreMean}±${s.scoreStd} | Accuracy=${s.accMean}% | Skill=${s.skillMean}% | AvgTokens=${s.tokenMean}`);
  }
  if (adversarialResult) {
    console.log(`Adversarial Guards: ${adversarialResult.passed}/${adversarialResult.total} blocked`);
  }
  console.log(`✓ Saved to ${resultsDir}`);
}

main().catch((err) => {
  console.error('exp:memory failed:', err);
  process.exitCode = 1;
});
