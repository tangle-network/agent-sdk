---
"@tangle-network/agent-provider-e2b": patch
---

Apply exec cancellation and timeouts during E2B command startup. A handle that arrives after cancellation is killed without waiting for its command output.
