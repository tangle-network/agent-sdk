---
"@tangle-network/agent-provider-cli-bridge": patch
---

Box create now waits on the Bridge's readiness read, `GET /health?ready=1`, instead of `GET /health`. From cli-bridge #574 on, plain `/health` is liveness and reports a backend that no probe has reached as `unknown`, which the old read treated as a failed box. A Bridge older than #574 ignores the query and measures as before, so every pinned box image keeps working.
