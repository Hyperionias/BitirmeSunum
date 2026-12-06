# Language model (Google Gemini API)

All language model and embedding calls go through the Google Gemini API (Generative Language API `v1beta`). There is no Ollama or local LLM in this project.

- `google-client.ts`: HTTP client for chat (`generateContent`, default `gemini-3.5-flash-lite`) and embeddings (`embedContent`, default `gemini-embedding-2`, fixed to 768 dimensions via `outputDimensionality`). The API key is sent in the `x-goog-api-key` header, never in the URL. Every request has a timeout (`request_timeout_ms`) and is cancellable.
- `embeddings.ts`: embedding service used by M1 and M2; both must use the same embedding model.
- `prompts.ts`: prompt construction.
- `response-schema.ts` / `response-validator.ts`: validate the model output format; output outside the schema is rejected. Model output is never executed as code.
- `ollama-client.ts`: deprecated alias that re-exports `google-client.ts`; new code must import `google-client.ts` directly.

Model names and the API key come from `config/app.json` and the `GOOGLE_*` variables in `.env`.
