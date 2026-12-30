---
"@tangle-network/agent-interface": patch
"@tangle-network/agent-provider-tangle": patch
---

A Tangle environment now says which input parts its selected backend accepts (`turnInput.parts`), whether a running turn can be steered (`retainedControl.steer`), and lists the slash commands of a session (`AgentSession.commands`). Files and images can be sent by content hash: pass `readTurnAttachment` to the provider and use `tangleTurnAttachmentUrl(sha256)` as the part's `url`. A remote file reference is forwarded without its local `path`. Authored `outputSchema` also works on a backend other than Claude Code when both the Sandbox catalog and the deployment report it. Without the catalog report it is refused before a sandbox is created.

A catalog that does not report steering leaves it unknown: `steerRun` stays available, and only an explicit `false` removes it.

Update every reader of `AgentEnvironmentCapabilities` to this `@tangle-network/agent-interface` version before you update the Tangle provider. Earlier versions refuse a capability document that carries `turnInput.parts` or `retainedControl.steer`, which stops retained runs. The provider sends these fields only when the Sandbox catalog reports them.
