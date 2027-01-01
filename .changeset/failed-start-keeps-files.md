---
"@tangle-network/agent-provider-tangle": patch
---

A sleeping sandbox whose start failed is no longer reported as gone. `get` returned `null` for it, as for a deleted one, so a caller could give up files that were still there. It now returns an environment that reports `failed` and takes no turn. Its `wake` asks for the start again, and its `destroy` deletes it. For a sandbox that failed without having been stopped, `get` still returns `null`.
