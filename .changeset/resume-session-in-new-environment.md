---
"@tangle-network/agent-provider-cli-bridge": patch
---

A later environment can continue a cli-bridge session. Before, the provider sent the environment's metadata as part of the session's identity. Agent Runtime labels every environment with a key of its own, so a graph step that resumed a session failed each time with "has a different creation request digest". Metadata is no longer sent with a session. Sessions that an earlier release created are still found from the environment that created them.

When something a session was created with did change, the error names it, for example "cwd, env changed". After a restart it can only list what is compared.
