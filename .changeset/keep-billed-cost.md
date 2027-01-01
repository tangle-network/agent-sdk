---
"@tangle-network/agent-provider-cli-bridge": patch
---

A CLI Bridge run keeps its billed cost while it runs when the Bridge reports a `cost` without `cost_known`, as earlier ones do. In 2.0.46 the cost disappeared from `observe()` after the second model call until the result arrived.
