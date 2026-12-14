---
"@tangle-network/agent-interface": patch
"@tangle-network/agent-provider-cli-bridge": patch
---

Add an optional `privilege` to the portable AgentProfile: who the profile's sandbox runs commands as, `user` (uid 1000), `rootless` (root inside the sandbox's own user namespace) or `root`. Unset uses the account's default, then `user`. The strict profile and candidate schemas admit only those three values, `AGENT_PROFILE_PRIVILEGES` and `agentProfilePrivilegeSchema` export them, and a profile diff can set or remove the field. A privilege is a materialization axis at `/privilege`: an execution preparation receipt must cover it, and an unsupported privilege is refused even when `resources.failOnError` is false, so it never runs as another user. The CLI Bridge sandbox provider runs `user` and refuses `rootless` and `root`.
