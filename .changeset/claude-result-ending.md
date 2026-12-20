---
'@tangle-network/harness-sessions': patch
---

Claude Code sessions: a `claude -p` stream's `result` record now decides the session ending (an `is_error` result or an `error_*` subtype ends it in error, a success closes a session the records leave open), and each system record is tallied as `system:<subtype>`, so hook records such as `stop_hook_summary` can be counted.
