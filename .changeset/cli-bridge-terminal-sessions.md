---
"@tangle-network/agent-provider-cli-bridge": patch
---

Expose the Bridge's terminal sessions as `interactiveAgent`. With the new provider option `interactiveAgent: true`, the provider reads `GET /v1/interactive` beside each capability document. When the Bridge serves the terminal routes and the environment's runner is installed there, it publishes the nine `interactiveAgent` flags and puts `startInteractive` and `interactive(ref)` on the environment, including one rebuilt with `provider.get`. `cliBridgeControls(capabilities).terminal` carries the flags. A session handle claims control, reads status, attaches a terminal (events with a replay cursor, input, resize, detach), sends a prompt and stops the runner; a refusal is a `CliBridgeInteractiveError` with the Bridge's `code`. Without the option nothing changes: no request goes to the new path.
