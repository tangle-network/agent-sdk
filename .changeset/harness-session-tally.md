---
'@tangle-network/harness-sessions': patch
---

`HarnessSession` and `SessionSummary` carry `tally`: what the session's own records counted, in the harness's terms. `records` keys each native record or content block by kind (Claude `record:<type>` and `content:<block>`, Kimi `role:`, `message:` and `content:`, OpenCode `role:`, `finish:`, `part:` and `part:tool:<status>`, Codex `record:`, `event_msg:`, `response_item:` and `item:`), so a consumer reproduces a per-record count exactly; `turns` (started, completed, aborted), `compactions`, `patches` (attempts, succeeded, failed) and `backgroundFailures` (a Kimi task notification that timed out or exited nonzero) come from the same records.
