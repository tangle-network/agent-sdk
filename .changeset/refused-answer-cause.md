---
"@tangle-network/agent-interface": patch
"@tangle-network/agent-provider-tangle": patch
---

Keep the Sandbox's answer when a call is refused or aborted. An aborted Tangle provider call now rejects with an AbortError whose `cause` is the SDK's own rejection (with Sandbox 1.0.780, the server's last answer: status, code, request id and Retry-After). `AgentEnvironmentGetOptions.retry` (`{ attempts }`) reaches `client.get`, so `{ attempts: 1 }` returns a refused lookup's 503 and its Retry-After to a caller that paces its own retries. The Sandbox peer floor is 1.0.780.
