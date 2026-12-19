---
'@tangle-network/harness-sessions': patch
---

`UsageDecodeError` names the wire field and the value it received (`usage.input_tokens must be a non-negative safe integer, received "5"`, `cached_input_tokens exceeds input_tokens`) and carries `wire` and `detail`, so a caller can report the record in its own words.
