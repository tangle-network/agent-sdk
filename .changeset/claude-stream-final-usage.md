---
"@tangle-network/harness-sessions": patch
---

Count a Claude Code stream's output tokens from its final counts. `claude-stream-json` read them from `assistant` records, which carry only what a response opened with, so a reply of 901 tokens counted as 2. It now also reads `message_delta` and the turn's `result`, which covers subagents and interrupted responses. A turn whose total cannot be told raises `UsageDecodeError`, and `UsageState.turn` stays set when a stream ends inside a turn. A stream capture read as a session holds the same totals. Pass every record of the stream to `decodeUsage`; a caller that passes only `assistant` records gets what it got before.
