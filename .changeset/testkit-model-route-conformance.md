---
"@tangle-network/agent-provider-testkit": patch
---

Add `runLiveModelRouteConformance`, a live check of MOD-1 across harnesses: a profile whose model id carries `profile.model.provider` as a prefix must complete a turn on every harness a deployment runs. It creates one environment and one short turn per harness, destroys each before the next, and names every environment id in its report. `formatLiveModelRouteReport` prints it.
