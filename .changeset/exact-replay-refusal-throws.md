---
"@tangle-network/agent-provider-tangle": patch
---

A replay the runtime refuses now throws. The Sandbox SDK reports that refusal in band (an error event with HTTP 403 when the run is another session's, or 404 when no session names it, then a failed `done`), and the session's `events()` and a replayed turn's `stream()` used to read it as a failed run.
