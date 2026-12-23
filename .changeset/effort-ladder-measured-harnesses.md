---
"@tangle-network/agent-interface": patch
---

`nativeReasoningControl` names the native effort token for factory-droids, grok, github-copilot, nanocode and goose, measured against their pinned CLIs (droid 1.21.0, grok 1.0.92, copilot 1.0.116, nanocode 0.7.0, goose 1.64.0). Each maps `ultracode` to its own top level, `max`; nanocode and goose, which have no `minimal`, take `low` for it. Before, these harnesses answered `null`, and a caller that forwarded the canonical level sent `ultracode`, which droid and copilot refuse and goose silently ignores.

`harnessHonorsEffort("factory-droids")` is now `true`: droid takes `-r` and a `reasoningEffort` session setting. `harnessReasoningEfforts` lists nanocode without `minimal` and goose without `minimal` or `xhigh` (goose reads `xhigh` as its `max`).
