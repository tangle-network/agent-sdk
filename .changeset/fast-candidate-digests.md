---
"@tangle-network/agent-interface": patch
---

Use the built-in SHA-256 implementation on supported Node versions for small candidate records. Keep the same canonical bytes, portable fallback and streaming path for large records.
