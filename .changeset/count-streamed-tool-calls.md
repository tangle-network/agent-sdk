---
"@tangle-network/agent-core": patch
---

Count a streamed tool call once across status updates and replays. The usage extractor reads flat and nested parts, uses each call ID within its session and message, and falls back to the part ID. Updates without either ID keep their per-event count.
