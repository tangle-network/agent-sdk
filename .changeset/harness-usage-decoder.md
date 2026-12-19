---
'@tangle-network/harness-sessions': minor
---

Add one token-usage decoder for every harness: `USAGE_ROWS` declares where each harness reports usage (stream, store, OTel export or ACP), whether its input count includes the cache and how its records add up, and `decodeUsage(row, record, state)` returns the usage one raw record adds, with the per-response dedup for Claude, the cached/reasoning subset invariants and thread-total baseline and replay check for Codex, OpenCode `step_finish`, ACP prompt usage, `_meta.usage` and `usage_update`, DeepSeek Harness's projection-cache totals and nanocode's trace spans. `STORE_USAGE` names the row for each declared store; `STORES` stays the single store declaration.
