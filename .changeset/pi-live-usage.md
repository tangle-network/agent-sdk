---
"@tangle-network/harness-sessions": patch
---

Read the token usage of a running Pi session. `USAGE_ROWS['pi-json']` decodes the events of `pi --mode rpc` and `pi --mode json`, and counts each response once although Pi repeats its usage in up to five records. `USAGE_ROWS['pi-session-jsonl']` decodes the entries Pi and Prime store, and the session readers now use it. A stored entry whose counters are invalid has a null `usage`.
