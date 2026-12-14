---
"@tangle-network/agent-provider-cli-bridge": patch
---

A failed run's result names the cause the Bridge recorded.

A retained session's failure ends the event stream with a terminal `status: failed` event and no error frame, and the result's `error` was the fixed text `cli-bridge run ended error`. The Bridge's `detail` stayed in its store. A boxed OpenCode lane that failed in 12 s on 2026-12-14 had `socket hang up` there, and Braid could only print that no cause was recorded. The result's `error` is now `cli-bridge: <detail>` when the Bridge gave one. A run that failed without a detail keeps the old text.
