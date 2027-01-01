---
"@tangle-network/agent-interface": patch
"@tangle-network/agent-provider-tangle": patch
---

Carry a structured result that is larger than the bounds of `value`. A receipt may hold `value_json`, the JSON text of the object, in place of `value`. Parse either one with `agentStructuredOutputResultSchema`, which returns the digest and the whole value. `agentStructuredOutputReceiptSchema` is unchanged. The Tangle provider accepts both forms and passes the receipt on as it came.
