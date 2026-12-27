---
"@tangle-network/agent-interface": major
---

A provider can report a child after it started. `ChildTaskEvent.time.started` is now optional. Readers must retain an earlier known start and leave duration unknown until they have a start. Update the validator used by each reader before sending events with an absent start.
