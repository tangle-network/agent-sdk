---
"@tangle-network/agent-interface": major
---

A provider can report a child after it started. `ChildTaskEvent.time.started` is now optional. Readers must retain an earlier known start and leave duration unknown until they have a start. Update the validator used by each reader before sending events with an absent start.

The canonical event validator now accepts bare `background` events with `id`, `kind`, and `status`. It also accepts classified background events and preserves their optional `child` metadata and `toolCallId` during retained replay. Upgrade readers before sending either form through a canonical envelope. Earlier validators reject both forms.
