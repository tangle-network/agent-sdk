---
"@tangle-network/agent-interface": minor
"@tangle-network/agent-provider-cli-bridge": minor
---

Closing a cli-bridge environment no longer fails when the Bridge cannot prove that an agent stopped. `environment.destroy()` finishes its clean-up and resolves with `{ agentMayStillBeRunning: [...] }`, the exact runs that may still be running. That includes a streamed run that ended without proof, which a close used to pass over. Read that answer before you record the environment as destroyed. Cancelling a single run still fails without proof. The answer has a new type, `AgentEnvironmentDestroyResult`, and `AgentEnvironment.destroy` now returns `Promise<void | AgentEnvironmentDestroyResult>`.
