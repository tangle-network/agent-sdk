---
"@tangle-network/agent-provider-tangle": patch
---

A fork or source destroy waits for the Sandbox delete to finish when Sandbox answers `accepted`, so it reports `deleted` only once the sandbox is gone.
