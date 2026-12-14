---
"@tangle-network/agent-provider-cli-bridge": patch
---

Serve a terminal run's observer through its run reference. With `interactiveAgent: true`, `environment.session(ref.run.sessionId, { controlRef: ref.run })` reads the Bridge's `GET /v1/interactive/:sid/events` as the canonical events of a structured run: each event's `id` is its replay cursor for `events({ since })`, the stream stays open while the runner lives and ends when it exits, and `result()` returns the runner's last text and the usage summed over the run, bound to the run reference. `status()` maps the terminal's state. The session observes only: `prompt()` and `cancel()` refuse and name `environment.interactive(ref)`. The same call works on an environment rebuilt with `provider.get(id)`.
