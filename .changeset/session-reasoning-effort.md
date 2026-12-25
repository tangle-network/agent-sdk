---
"@tangle-network/harness-sessions": patch
---

`ModelCall.reasoningEffort` holds the reasoning effort Claude Code and Codex recorded for a call, and the OTLP projection writes it as `gen_ai.request.reasoning_effort`. A call whose record names none has neither.
