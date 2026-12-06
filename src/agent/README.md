# Orchestration

Implemented files: `guards.ts`, `orchestrator.ts` and `index.ts`. Visible evidence, real player approval, retrieved `evidence_ids`, genuine navigation requests, allowed skills and cancellation checks tie together all submodules (`bot`, `observation`, `conversation`, `memory`, `learning`, `llm`, `skills`). Passing the model schema alone does not grant permission to act; actions are checked with `evaluateAgentGuards` before execution.
