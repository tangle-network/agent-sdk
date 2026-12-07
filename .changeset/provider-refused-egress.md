---
"@tangle-network/agent-provider-tangle": minor
---

A turn the runtime fails with `provider_refused_egress` (OpenCode's free tier refusing Tangle's egress) now throws the new `TangleModelEgressRefusedError`, whose message says to pick another model and whose failure kind is `caller`. It used to come back as an unclassified failure. `TangleCredentialCapacityError` now names the model provider's quota, its code and its reset time, instead of "Subscription account capacity is unavailable", which was wrong for keyed and keyless model providers.
