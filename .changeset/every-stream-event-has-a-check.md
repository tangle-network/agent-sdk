---
"@tangle-network/agent-interface": minor
---

`CanonicalStreamEventSchema` and `RuntimeEventEnvelopeSchema` now accept the `usage`, `todo`, `compaction` and `background` events that `StreamEvent` already names. Before, they refused all four, so such an event could not be recorded or replayed. Update every reader before a provider sends one in a canonical envelope: an earlier version still refuses it.
