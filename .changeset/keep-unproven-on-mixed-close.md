---
"@tangle-network/agent-provider-cli-bridge": minor
---

When one cancellation fails and the Bridge cannot confirm that another agent stopped, `environment.destroy()` now includes both errors in its `AggregateError`. Use the new `CliBridgeCancellationUnprovenError` export to recognize the unconfirmed agent and recover its exact `controlRef`.
