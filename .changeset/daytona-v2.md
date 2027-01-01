---
"@tangle-network/agent-provider-daytona": minor
---

Move to Daytona v2 (`@daytona/sdk` 2.x). Daytona shuts down v0 containers from January 7, 2027.

Breaking: the `apiUrl` option is removed (set `DAYTONA_V2_API_URL`), Node 22.15 or later is required, the box image must exist on v2, v0 sandbox IDs do not carry over, and v2 caps `lifetimeMs` at 24 hours unless your organization allows more. Checkpoints are now filesystem images.
