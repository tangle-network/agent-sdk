---
"@tangle-network/agent-interface": patch
"@tangle-network/agent-provider-cli-bridge": major
---

Closing a cli-bridge environment no longer fails when the Bridge cannot prove that an agent stopped. `environment.destroy()` finishes its clean-up and resolves with `{ agentMayStillBeRunning: [...] }`, the exact runs that may still be running. A run counts as stopped only when the Bridge says how it ended.

This is a major version of the provider because a caller that ignores the answer takes the environment for gone. Before you move to it, use an agent-runtime that reads the answer: a version after 17.0.2.

Cancelling a single run still fails without proof, now also when the run's end is unknown or the Bridge has no record of it. So does leaving `environment.stream()` early (`break`) when the run ends as unknown; the close afterwards names the run. The answer has a new type, `AgentEnvironmentDestroyResult`, and `AgentEnvironment.destroy` returns `Promise<void | AgentEnvironmentDestroyResult>`.
