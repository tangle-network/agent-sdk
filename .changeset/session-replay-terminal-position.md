---
"@tangle-network/agent-provider-testkit": patch
---

Session-replay conformance accepts the closing `stream.terminal` announcement a replay connection ends with, whose id is the position of the event delivered just before it. That reuse, of that one id, is the only repeat it allows; a terminal that reuses an earlier id, or any other event that repeats an id, still fails "replayable session event ids must be unique".
