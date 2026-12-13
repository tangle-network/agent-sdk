---
"@tangle-network/harness-sessions": patch
---

Allow a single native transcript to use the full 16 MiB family read budget. Reject a file before reading it when its declared size exceeds the remaining budget.
