# Experiments and measurement

Implemented files: `manifest.ts`, `metrics.ts`, `memory-runner.ts`, `feedback-runner.ts`, `evaluator.ts` and `index.ts`. 36 main memory runs (S1–S4 × M0–M2 × 3 repetitions) and a separate F0/F1 policy test are prepared. The agent's access to answer keys (`getScenarioAnswerKeys`) and hidden world state is isolated. Each run records the seed (22011645), version, configuration and raw measurements as JSONL. Real game/model runs have not been executed yet; the current tests provide deterministic verification.
