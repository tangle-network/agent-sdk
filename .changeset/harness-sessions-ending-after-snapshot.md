---
"@tangle-network/harness-sessions": patch
---

A Claude Code session whose last record after the answer is a prompt snapshot now reads as ended. Claude Code 2.1.346 writes the snapshot with the tool inventory after the first answer of a session; the reader took that system message for the last turn of the conversation and reported `ending.status: "open"` although the model call had ended with `end_turn`. An injected system message no longer decides the ending. A consumer that waits for a turn to end (the Bridge's terminal observer reports `waiting-for-input` from it) saw the first turn of a session as still running.
