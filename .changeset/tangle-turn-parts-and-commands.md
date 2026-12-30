---
"@tangle-network/agent-interface": patch
"@tangle-network/agent-provider-tangle": patch
---

A Tangle environment now says which input parts its selected backend accepts (`turnInput.parts`), whether a running turn can be steered (`retainedControl.steer`), and lists the slash commands of a session (`AgentSession.commands`). Files and images can be sent by content hash: pass `readTurnAttachment` to the provider and use `tangleTurnAttachmentUrl(sha256)` as the part's `url`. A remote file reference is forwarded without its local `path`. Authored `outputSchema` works on every backend whose deployment proves it, no longer on Claude Code alone.
