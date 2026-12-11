---
"@tangle-network/agent-provider-tangle": patch
---

Preserve the Sandbox replay cursor on a closing stream announcement and give the announcement a distinct stable event identity. Retained consumers can now accept both the final journal event and the following announcement at the same cursor.
