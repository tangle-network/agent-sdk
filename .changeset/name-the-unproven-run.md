---
"@tangle-network/agent-provider-cli-bridge": patch
---

Three more places say what is known about a run that ended without proof.

- Reading such a run again fails with the new exported `CliBridgeRunEndUnprovenError`, whose `controlRef` names the run. The message stays as it was. A live stream that ended without a terminal result fails with the same error when the run's end is unknown, where it said only "stream ended without a terminal result".
- `environment.destroy()` with `closeNativeSessionsOnDestroy` tries to close every session before it fails. It stopped at the first one that could not be closed and left the others open. Several failures arrive as one `AggregateError`; calling `destroy()` again closes what is left.
- Resuming `environment.stream()` with `lastEventId`, when the run turns out to be cancelled after its stream said completed, now asks how it ended, as the other resumed streams do.
