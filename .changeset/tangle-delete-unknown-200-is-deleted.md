---
"@tangle-network/agent-provider-tangle": patch
---

Checkpoint cleanup reads a Sandbox delete that answered 200 with outcome `unknown` as `deleted`. Sandbox answers 200 only when the snapshot is gone, and `unknown` declines to say whether this call removed it; this handle had just listed the snapshot, so it did. Read as `unknown`, Runtime kept naming the removed checkpoint as its restore point and a reopen's create from it was refused with "Snapshot not found". A 200 that names no outcome still answers `unknown`.
