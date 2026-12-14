---
"@tangle-network/agent-provider-cli-bridge": patch
---

Add the runner's own lists to the provider. `provider.runnerCommands({ sessionId })` reads the Bridge's `GET /v1/sessions/:id/commands`: the slash commands the session's runner offers, each with its `name`, `description`, `argumentHint`, `aliases` and `source`. It answers `[]` for a runner that does not list its commands and for a Bridge that predates the list. `provider.nativeSessions({ cwd, model?, limit? })` reads `GET /v1/native-sessions`: the sessions the runner started itself in one working directory, newest first, each with `id`, `cwd`, `updatedAt` and `title`. A refusal is a `CliBridgeListingError` carrying the Bridge's code and HTTP status.

A terminal run's `result()` now names the first event its sums start from (`metadata.firstEventId`), so a caller can tell a whole-run usage total from one the Bridge's event retention cut short.
