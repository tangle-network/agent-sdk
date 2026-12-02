---
"@tangle-network/agent-interface": patch
"@tangle-network/agent-provider-tangle": patch
---

The Sandbox peer floor is 1.0.788 (spent-key diagnostics, #22518, and the seat-ancestry fix, #22512). An aborted Tangle provider call no longer waits up to 1 s for the operation's own rejection: it waits one task turn, which is when the Sandbox SDK's abort rejection lands, so the `cause` (the server's last answer) is kept and an operation that never settles cannot delay the abort. `AgentEnvironmentGetOptions.retry.attempts` has no upper bound; the caller names its own number.
