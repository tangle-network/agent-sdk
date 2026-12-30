---
"@tangle-network/agent-interface": patch
"@tangle-network/agent-provider-cli-bridge": patch
---

Closing a cli-bridge environment no longer fails when the Bridge cannot prove that an agent stopped. `environment.destroy()` finishes its clean-up and resolves with `{ agentMayStillBeRunning: [...] }`, the exact runs that may still be running. Read that answer before you record the environment as destroyed. Cancelling a single run still fails without proof.
