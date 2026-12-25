---
"@tangle-network/agent-provider-tangle": patch
---

Return a finished run whose answer was cut off (`ANSWER_INCOMPLETE`) as a result with the text that arrived and `failure.code: "ANSWER_INCOMPLETE"`. It was refused as an invalid run status. The work is done: read the whole answer from the session's messages and do not start the turn again.
