---
"@tangle-network/agent-provider-tangle": minor
---

`sandbox_exec` in the Sandbox MCP server waits 5 minutes for a command instead of 30 seconds, so an install or a test run can finish. `timeoutSeconds` sets up to 10 minutes, and `background` starts a longer command or a server and names a log file to look at later. A command stopped at its limit now says so, and what to do next.
