# Mineflayer connection and lifecycle

Implemented modules:
- `owner.ts`: Single authorized-player check (`isAuthorizedPlayer`) and the `UnauthorizedPlayerError` class.
- `connection.ts`: Mineflayer `createBot` factory and the `createBotConnection` wrapper that supports mock injection in tests.
- `lifecycle.ts`: Skill lifecycle (`AbortController`, `timeout_ms` timeout and safe `stopBot`).

Unit tests live in `tests/unit/bot-lifecycle.test.ts`.
