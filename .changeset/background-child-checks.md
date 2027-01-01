---
"@tangle-network/agent-interface": patch
---

`CanonicalStreamEventSchema` refuses a `background` event whose `child` ended or was updated before it started, or is its own parent. `child-task` events already follow the same rules.
