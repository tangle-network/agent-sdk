---
"@tangle-network/agent-core": patch
---

`ResponseCache.invalidatePrefix(prefix)` now removes only entries whose generated keys start with the supplied prefix. Previously it cleared every entry. Use `clear()` to invalidate the entire cache explicitly.
