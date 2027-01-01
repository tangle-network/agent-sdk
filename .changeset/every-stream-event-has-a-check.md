---
"@tangle-network/agent-interface": patch
---

`CanonicalStreamEventSchema` and `RuntimeEventEnvelopeSchema` now accept the `usage`, `todo`, `compaction` and `background` events that `StreamEvent` already names. Before, they refused all four, so such an event could not be recorded or replayed. A `background` event can also carry `toolCallId` and `child`: its kind, parent, name, model, session, turn and times, and whether it is still observed. Update every reader before a provider sends one of the four in a canonical envelope: an earlier version still refuses it.
