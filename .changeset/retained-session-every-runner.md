---
"@tangle-network/agent-provider-cli-bridge": minor
---

Select the Bridge's retained native session by capability for every runner, and add steering.

A route whose running Bridge reports the whole retained contract with `nativeContinuation` now runs every turn in the runner's one retained process (`/v1/sessions`), whatever the runner; before, only a Pi route did, and Claude Code and Codex turns each started a new process. `session.steerRun` sends text to the running turn through `/v1/sessions/:id/steer`. Interaction kinds, answer fields and scopes are published as the Bridge advertises them. `cliBridgeControls(capabilities)` projects a capability document onto `retainedSession`, `steer`, `interactionKinds`, `inputParts`, `nativeContinuation` and `terminal`.

What changes for a consumer that calls `provider.capabilities()` before `create` on a Claude Code or Codex route of a Bridge with native sessions for them:

- The runner asks before it uses a tool. A consumer that never answers interactions must set `interactionPolicy: 'unattended-allow'`; with the default `interactive`, each prompt waits for `respondToInteraction`.
- The session keeps one runner process and one Bridge executor slot until `closeExactCliBridgeSession` closes it.
- A session id that already has one-shot turns on the Bridge is refused on its next turn, with the Bridge's reason; continue it under a new session id.
- Sandbox execution, `workspace.repoUrl`, `gitRef`, `image` or `environment`, `resources`, `secrets` and a turn `timeoutMs` are refused at dispatch on such a route.

Pass `capabilities: defaultCliBridgeCapabilities(harness)` to keep one process per turn. A create that `provider.capabilities()` did not precede is unchanged.
