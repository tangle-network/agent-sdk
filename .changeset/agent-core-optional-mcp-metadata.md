---
"@tangle-network/agent-core": patch
---

A plain install no longer fetches `@modelcontextprotocol/sdk` metadata. The MCP transport (`@tangle-network/agent-core/interactions/mcp`) still imports the caller's installed copy, which `peerDependenciesMeta` marks optional; install it beside agent-core to use that transport.
