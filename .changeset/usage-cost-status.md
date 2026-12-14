---
"@tangle-network/agent-interface": patch
"@tangle-network/agent-provider-cli-bridge": patch
---

Carry an estimated cost as an estimate. `TokenUsage` gains `costStatus` (`known`, `estimated` or `unknown`) and `estimatedCost`; `cost` stays the billed amount. `tokenUsageCostStatus(usage)` answers the status for a producer that sets it and for one that predates it (a `cost` reads as `known`, none as `unknown`).

The CLI Bridge provider now reads the price the Bridge names as an estimate: `estimated_cost` on the OpenAI wire and `estimatedCostUsd` in a retained session's usage event, which is how a Claude Code turn reports the runner's own figure. It arrives on events and on `result().usage` as `estimatedCost` with `costStatus: "estimated"` and never as `cost`, so a caller can show it as an estimate for a seat that is not billed per token. Sums keep the distinction: one estimated part makes the total an estimate, and a part with neither amount leaves it unknown. A runner that reports tokens and no price stays unknown.

`costStatus` is the first field of `TokenUsage` that is not a number. Code that walks the type's keys and adds the values up, such as `Exclude<keyof TokenUsage, "tokensKnown">`, must leave `costStatus` out as well.

The capability document gains two optional keys a provider states for a runner: `sessions.commands` (the runner lists the commands a session accepts) and `turnInput.image` (an image part reaches the runner as its own image input). Absent means the provider does not say. The CLI Bridge provider carries both from the Bridge's document, and `cliBridgeControls` reads them as `runnerCommands` and `nativeImageInput`, so a client need not probe once the Bridge publishes them.
