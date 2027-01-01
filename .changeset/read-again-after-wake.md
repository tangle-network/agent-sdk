---
"@tangle-network/agent-interface": patch
"@tangle-network/agent-provider-tangle": patch
---

`AgentEnvironment.wake` now says that the environment has to be read again with the provider's `get` before its next turn. One that was read while it slept may lack `dispatch`, `session` and others for good.

The Tangle provider's `get` now returns a sleeping sandbox that runs on a subscription credential. It threw before, so a process that restarted could not wake the sandbox.
