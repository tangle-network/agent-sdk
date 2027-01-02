---
"@tangle-network/agent-interface": patch
"@tangle-network/agent-provider-cli-bridge": major
---

Closing a cli-bridge environment no longer fails when the Bridge cannot prove that an agent stopped. `environment.destroy()` finishes its clean-up and resolves with `{ agentMayStillBeRunning: [...] }`, the exact runs that may still be running. A run counts as stopped only when the Bridge says how it ended.

This is a major version of the provider because a caller that ignores the answer takes the environment for gone. Before you move to it, use an agent-runtime that reads the answer: 18.0.0 or later.

Cancelling a single run still fails without proof, now also when the run's end is unknown or the Bridge has no record of it. So does leaving `environment.stream()` early (`break`) when the run ends as unknown; the close afterwards names the run. The answer has a new type, `AgentEnvironmentDestroyResult`, and `AgentEnvironment.destroy` returns `Promise<void | AgentEnvironmentDestroyResult>`.

Callers read the answer of `destroy()`: while `agentMayStillBeRunning` is not empty, the environment must not be treated as gone. Two more places follow the same rule for a run that ended without proof (`terminal` with the status `unknown`):

- `closeExactCliBridgeSession` still closes the session of such a run and then fails with the new `CliBridgeSessionCloseUnprovenError`, whose `controlRef` names the run. It returned as if the agent had stopped. Repeating the call answers the same. Start no second run of that work before someone has looked.
- Reading such a run again, as `session.events()` does after a restart, fails at the end of its stream. It could report a completed turn, or a safely cancelled one. Resuming `environment.stream()` with `lastEventId` after the run was reported as cancelled now asks how it ended. A proven cancel ends the stream cleanly. An unknown end fails the same way, and the close still names the run. Both readers also fail when the Bridge still calls the run active after 30 seconds. That is not an end: read again from the same event.

An environment rebuilt by another process cancels nothing and names no run when closed; ask `session.status()`.
