---
"@tangle-network/agent-provider-cli-bridge": patch
"@tangle-network/agent-provider-daytona": patch
---

A provider that continued a session after a restart now names the fields a later request changed, for example `cwd, env changed`. Before, only the process that created the session could. The Daytona README names the Node version the package needs, 22.19.
