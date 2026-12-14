---
"@tangle-network/agent-provider-cli-bridge": patch
---

Run the first turn of an imported session on the Bridge's one-shot route.

Since 2.0.34 the capability document selects the retained native route for every runner that offers one. An environment attached to a context transfer (`provider.get(environmentId, { contextTransfer })`) took that route too, and the Bridge refused the imported session's first turn with `409 ... already owned by the legacy session API and cannot be used by the retained session API`. A model switch on a Claude Code or Codex route therefore failed after its transfer was accepted. The attached environment now runs one-shot, and its capability document has no `nativeContinuation` and no `interactions`.
