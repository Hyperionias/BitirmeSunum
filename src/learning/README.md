# Memory confirmation policy

Planned files: features.ts, simulated-player.ts, fixed-policy.ts, contextual-bandit.ts, train.ts, inference.ts. F0 is fixed, F1 is a two-action contextual bandit. Only ask_confirmation / skip_candidate; no permanent write permission. Explicit remember requests bypass the learned decision. policy.json is written only through training; inference/test is read-only. Not implemented yet.
