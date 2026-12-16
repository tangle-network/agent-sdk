---
"@tangle-network/agent-provider-cli-bridge": patch
---

Let private graph runners close their own finished native sessions when destroying the environment. This frees executor slots for subsequent workers while keeping sessions available for reuse by default. Preserve generated message and part IDs when a reader reconnects to an exact run.
