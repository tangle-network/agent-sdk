---
"@tangle-network/agent-interface": patch
"@tangle-network/agent-provider-cli-bridge": patch
"@tangle-network/agent-provider-tangle": patch
---

Token usage of a CLI Bridge run now reads the same while it runs, in its result and after a reconnect. When a model call in a retained session reported only part of its tokens, the run showed the sum of the other calls as if it were complete. It now shows the usage as unknown, and `metadata.provider_usage` keeps every counter the Bridge reported. An estimated count carries `tokensKnown: false`. `observe()` withdraws a total that turned out to be incomplete. A retained session's result also names its number of model requests.

An environment observation and a child task accept usage marked `tokensKnown: false`, as a turn result already did. `createExecutionUsageLog()` in agent-interface is the one record of an execution's measured usage that both providers use.
