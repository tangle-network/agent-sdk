---
"@tangle-network/agent-interface": patch
---

`parseSeatSpec` and a profile's `seats` refuse a reasoning depth on a model whose thinking is only on or off, such as `kimi/moonshot/kimi-k2.6@xhigh`, on every harness. `seatHonorsEffort(harness, effort, model)` is that check. 5.10.58 was never published: its packed-package check found that such a seat had become valid.
