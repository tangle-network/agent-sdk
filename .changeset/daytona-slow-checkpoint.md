---
"@tangle-network/agent-provider-daytona": patch
---

A Daytona checkpoint whose image is still unfinished after ten minutes fails with `provision_failed` and names the image and its state. In 0.9.1 that case failed with `timeout` and named neither.
