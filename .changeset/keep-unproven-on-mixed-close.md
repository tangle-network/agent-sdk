---
"@tangle-network/agent-provider-cli-bridge": minor
---

If a cancellation or native session close fails while an agent's stop is unconfirmed, `environment.destroy()` now throws `CliBridgeEnvironmentCloseError`. Read its `agentMayStillBeRunning` for exact run references and its `errors` for the failures. For a single cancellation, the package now exports `CliBridgeCancellationUnprovenError`.
