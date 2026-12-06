# Local storage

`append-jsonl.ts`, `atomic-json.ts` and `read-only-policy.ts` are implemented. JSONL files are appended with exactly one valid JSON object per line; existing lines are preserved. JSON views are written via a temp file and atomic rename. Inference and test paths other than training ('training') cannot modify `policy.json`; a frozen policy cannot be updated.
