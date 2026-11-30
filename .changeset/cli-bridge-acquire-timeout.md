---
"@tangle-network/agent-provider-cli-bridge": patch
---

`CliBridgeExecution` host execution accepts `acquireTimeoutMs`, the cli-bridge wire field that sets how long a turn may wait for a host executor slot before the Bridge answers `executor_saturated`. The Bridge already accepted it and caps it at its own ceiling, but the type omitted it, so no provider caller could send it and every turn waited the Bridge's default. A local graph run lost map items to that wait when the map was wider than the host's free slots.
