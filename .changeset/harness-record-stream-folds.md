---
'@tangle-network/harness-sessions': patch
---

`readSessionInput` and `summarizeSessionInput` read two more record streams: Codex's `codex exec --json` events (`thread.started`, `item.started`/`item.completed` with command, file change, MCP, web search and collaboration items named as the same calls are in a rollout, `turn.completed` usage, `turn.failed` and `error`), and OpenCode records (`opencode run --format json` lines, exported `{info, parts}` messages, and bare message and part records), folded by the same row logic as the OpenCode store.
