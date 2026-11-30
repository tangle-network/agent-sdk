---
"@tangle-network/agent-provider-cli-bridge": patch
---

`CliBridgeExecution` host execution accepts `acquireTimeoutMs`, the cli-bridge wire field that sets how long a turn may wait for a host executor slot before the Bridge answers `executor_saturated`. The Bridge already accepted it and caps it at its own ceiling, but the type omitted it, so no provider caller could send it and every turn waited the Bridge's default. A local graph run lost map items to that wait when the map was wider than the host's free slots. The package also exports `MAX_CLI_BRIDGE_TIMEOUT_MS`, the largest timeout or wait the Bridge accepts, so a caller asks for the longest wait without restating it.
