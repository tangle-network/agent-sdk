---
"@tangle-network/agent-provider-daytona": patch
---

A Daytona checkpoint is returned only when its image is ready. Before, `checkpoint()` waited once, for about a minute at most, and returned the checkpoint even when its image was still being made or had failed. It now waits up to ten minutes and fails with `provision_failed`, naming the state of the image.
