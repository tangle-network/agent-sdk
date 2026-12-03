---
"@tangle-network/agent-interface": patch
---

Let a terminal token usage say it is not a measurement. `TokenUsage` and its strict schema accept an optional `tokensKnown: false`; absent still means measured, and `true` is refused.
