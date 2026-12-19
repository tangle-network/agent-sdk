---
"@tangle-network/agent-interface": patch
---

`StreamEvent` gains four arms so every driver reports live usage, todo lists, compaction and background work in one event type: `usage` (harness-reported token counters, absent when unknown, with `scope` and `estimated: false`), `todo` (the whole list with per-item status), `compaction` (`started` or `completed`, optional summary) and `background` (`id`, `kind`, `status`). Existing arms are unchanged.
