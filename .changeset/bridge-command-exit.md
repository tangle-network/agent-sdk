---
"@tangle-network/agent-provider-cli-bridge": patch
---

Keep the command exit code in tool result metadata when CLI Bridge reports one. An older stream or an interrupted command can still report an outcome without a code.
