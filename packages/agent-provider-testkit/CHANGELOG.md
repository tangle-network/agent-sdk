# @tangle-network/agent-provider-testkit

## 0.12.11

### Patch Changes

- 170620a: Upgrade the non-Daytona provider SDKs to current releases: e2b 2.68.0, @boatdev/sdk 1.17.0, @tangle-network/sandbox 1.0.1140, @modelcontextprotocol/sdk 1.32.3, undici 8.14.1, and @tangle-network/agent-profile-materialize 1.1.671. E2B file reads omit `format` so they stay text under 2.68's stricter check. The Tangle sandbox peer floor stays `>=1.0.913`. computesdk 4.1.14 and later stay accepted; the package is now built and tested against 4.2.9.

## 0.12.10

### Patch Changes

- 99431f4: Add `runLiveModelRouteConformance`, a live check of MOD-1 across harnesses: a profile whose model id carries `profile.model.provider` as a prefix must complete a turn on every harness a deployment runs. It creates one environment and one short turn per harness, destroys each before the next, and names every environment id in its report. `formatLiveModelRouteReport` prints it.

## 0.12.9

### Patch Changes

- 2fbbbc2: OpenCode seats can replace the default system prompt, append instructions, or do both. CLI Bridge and the provider test kit use the workspace materializer that selects the profile's primary agent.
- Updated dependencies [2fbbbc2]
  - @tangle-network/agent-interface@5.10.49

## 0.12.8

### Patch Changes

- f64c1a2: Session-replay conformance accepts the closing `stream.terminal` announcement a replay connection ends with, whose id is the position of the event delivered just before it. That reuse, of that one id, is the only repeat it allows; a terminal that reuses an earlier id, or any other event that repeats an id, still fails "replayable session event ids must be unique".

## 0.12.7

### Patch Changes

- 70dfdd7: The box carries opencode and codex, each routed through the Router: opencode by an ambient `OPENCODE_CONFIG_CONTENT` provider table built from the registry's `MANAGED_MODEL_LADDER`, codex by `CODEX_TANGLE_ROUTER_URL`, which the pinned CLI Bridge turns into a `model_providers` entry pointing at the Router's responses wire. The live suite proves where a codex turn dials by pointing the provider at a key-rejecting listener inside the box and asserting the captured request. The live suite declares a probe axis only when the provider claims it, builds each row's provider for that row's harness alone so the document is exact, and the provider's capability document lowers the hooks, permissions and subagents axes to what a turn actually honors for the harness (opencode hooks; codex permissions, hooks and subagents), so those probes are skipped instead of failing create. Codex hooks and subagents lower on measured behavior: the pinned planner emits no codex hook artifact, and codex 0.164 exposes no in-turn delegation tool through the box's exec path.
- 2e8c48f: Every turn now restores the box's process set: the provider snapshots `/proc` before a turn and sweeps any pid the turn left behind after the stream settles, so timing-out and aborted turns no longer leak detached tool children (opencode's Bash tool spawns them detached) into later checks. The testkit accepts opencode's per-turn config files as ephemeral when the axis that proves them (deny, subagent, system) ran green.
- 57de66f: A live conformance row retries a proving turn once when its proving signal is absent after the turn — the serving model occasionally answers a probe with prose instead of the proving call (recorded on every harness under Router load; each miss was green on the same SHA in another run), which failed the row for model variance instead of box behavior. The retry re-runs the same probe and the assertion is unchanged; only the kept attempt is observed.

## 0.12.6

### Patch Changes

- b866947: Keep live secret inspection on the host instead of sending credential values in sandbox command arguments, and fail both secret and Router-key absence checks when inspection is incomplete.

## 0.12.5

### Patch Changes

- 67241c8: The box reads its harness set, versions and version probes from the harness catalog (`HARNESSES` in `@tangle-network/cli-agent-registry` 0.15.30, generated from agent-container's `agent-clis.json`), so it carries the Tangle sandbox image's CLI versions (`claude-code` 2.1.318, was 2.1.311). Every Router-eligible catalog harness is a box recipe or a `BOX_EXCLUSIONS` row with its reason and owner. `boxInstallScript()` is the one install step for the image and Boat. The image build refuses a registry lockfile behind the latest publish. The testkit's version and process probes come from the catalog instead of its own tables.

## 0.12.4

### Patch Changes

- 6f0c5ca: Probe a profile carrying more than 2 MiB of files in the live conformance suite: as the create profile and carried by a later turn, with the files required byte-exact and the turn required to complete. A provider that refuses the differing turn profile passes the second half.

## 0.12.3

### Patch Changes

- 2c6dd84: Add the `nativeAuth` option to `runLiveProfileConformance`: it runs a turn that carries native CLI auth and fails MOD-4 if the turn dies on a sidecar's refusal to prepare its profile. Without the fixture MOD-4 reports unproven, and a missing credential reports `no credential: <NAME>`.

## 0.12.2

### Patch Changes

- 92c7514: Add `runLiveProfileConformance`, which runs the requirements of SPEC.md against a real provider with a real profile (harness, model, system prompt, MCP server, hook, denied tool, subagent, mounted files) and reports every requirement id as pass, fail, skip or unproven. A missing credential skips the run with `no credential: <NAME>`; it never reports a pass. Remove the kit's own fake-backed tests.
- Updated dependencies [92c7514]
  - @tangle-network/agent-interface@5.10.12

## 0.12.1

### Patch Changes

- a10c10e: Raise the `@tangle-network/agent-interface` floor to `^5.10.2` (bounded profile admission, Zod 54404), so an install whose lock still holds an earlier Interface fails instead of resolving silently.

## 0.12.0

### Minor Changes

- 5f55bcd: Add reference-only portable workspace snapshots to the existing workspace request and an explicit create capability. Requests bind both canonical file manifests and archives, including Git state, to the existing public source lease and policy identities. Embedded file bytes and competing workspace sources are refused.
  
  Adapters without a qualified receiver refuse the request before credentials, allocation or native admission. Provider conformance checks that refusal after reconstruction and requires a restore fixture for advertised support. This contract does not claim a live provider restore until its deployed receiver is qualified.
- b8f79b3: Keep complete context plans local. Transfer only selected typed content and hash commitments, and verify the same accepted plan digest at the destination. Use `createContextTransferRequest` to project a local plan into the new wire contract. The plan digest algorithm and transfer plan shape change; receivers and consumers must upgrade together, with explicit recovery for earlier operation records.

### Patch Changes

- Updated dependencies [66b02e3]
- Updated dependencies [5f55bcd]
- Updated dependencies [b8f79b3]
  - @tangle-network/agent-interface@5.0.0

## 0.11.0

### Minor Changes

- Move to the new breaking release of a dependency. This is a minor release, so `^0.x` consumers stay on the previous line until they move.
  
  - `@tangle-network/agent-core` depends on the breaking release of `@tangle-network/agent-interface`.
  - `@tangle-network/agent-provider-daytona` depends on the breaking release of `@tangle-network/agent-interface`.
  - `@tangle-network/agent-provider-e2b` depends on the breaking release of `@tangle-network/agent-interface`.
  - `@tangle-network/agent-provider-testkit` depends on the breaking release of `@tangle-network/agent-interface`.

### Patch Changes

- Updated dependencies [b0eec83]
  - @tangle-network/agent-interface@4.0.0

## 0.10.2

### Patch Changes

- Updated dependencies [d3c2f9b]
  - @tangle-network/agent-interface@3.0.0

## 0.10.1

### Patch Changes

- 427a991: Workspace branching conformance takes `forks: "dependent" | "copies"`. With `copies`, deleting the checkpoint while a fork lives must succeed, the checkpoint must no longer be found, and the fork must stay recoverable unchanged. The default, `dependent`, keeps the existing rule: answer `in_use`, name the fork and delete nothing.

## 0.10.0

### Minor Changes

- 2f6c186: Require materialization coverage for all model token ceilings and add explicit per-turn event usage aggregation semantics.
  Tangle marks terminal usage totals as cumulative and preserves explicit usage modes.
  Direct sandbox adapters reject unsupported keyed creation before provisioning instead of relying on process-local retry state.

### Patch Changes

- Updated dependencies [2f6c186]
- Updated dependencies [f890c89]
  - @tangle-network/agent-interface@2.4.0

## 0.9.2

### Patch Changes

- 92526ff: Send attached terminal input, resize, and close operations directly through the authenticated terminal connection.
  Keep separate control validation for attach, prompt, and stop operations.
  Permit stale terminal handles to close their own socket without changing the running process.

## 0.9.1

### Patch Changes

- f8d52b9: Publish through npm trusted publishing (OIDC): this release exists to prove the tokenless path end to end after every package was registered as a trusted publisher for `release.yml`. No code change.

## 0.9.0

### Minor Changes

- d95d892: Hold the Tangle provider's `create()` until the sandbox reports `running`, so it returns an environment that can accept a turn.
  The Sandbox client waits by itself only when the create response reports `pending` or `provisioning`, and a sandbox that reports `running` is not usable until its filesystem incarnation is ready.
  A sandbox that never reaches running fails the create call with the platform's reason, and `readyTimeoutMs` bounds the wait.
  
  Forward `AgentTurnInput.providerOptions.backend` to the Sandbox prompt options, so a turn can select its model, its inline profile, or a session credential bundle.
  Refuse a field the Sandbox prompt options do not declare, read an inline profile with `agentProfileSchema`, and bind the accepted options into the retained request digest without their bearer material.
  
  State the readiness rule on `AgentEnvironmentProvider.create`, and require `running` in the provider conformance suite.

### Patch Changes

- Updated dependencies [646270c]
- Updated dependencies [d95d892]
  - @tangle-network/agent-interface@2.2.0

## 0.8.6

### Patch Changes

- Updated dependencies [8b87e06]
  - @tangle-network/agent-interface@2.0.0

## 0.8.5

### Patch Changes

- Refresh release evidence against the current Bridge and Sandbox control contracts.
- Updated dependencies
  - @tangle-network/agent-interface@1.9.1

## 0.8.4

### Patch Changes

- c1ca2fc: Report the `AgentEnvironment.creation` verdict: the Tangle provider maps the platform create receipt, the CLI Bridge provider states `created` for the call that builds the environment handle, and the provider conformance rejects a same-key replay that claims it created the environment.
- Updated dependencies [c1ca2fc]
  - @tangle-network/agent-interface@1.4.0

## 0.8.3

### Patch Changes

- b594b96: Define and enforce canonical idempotency for generic environment creation.
- Updated dependencies [b594b96]
- Updated dependencies [249611e]
  - @tangle-network/agent-interface@1.0.1

## 0.8.2

### Patch Changes

- Updated dependencies [ca3901d]
  - @tangle-network/agent-interface@1.0.0

## 0.8.1

### Patch Changes

- 09a4304: Reject mismatched or replaced Tangle interactive processes before control, status, or terminal operations.
  Test providers whose launch reserves the first control generation.

## 0.8.0

### Minor Changes

- 5b99d49: Implement the exact Agent Interface 0.56 native interactive session contract.

  Bind sessions to canonical provider receipts, replay-safe control claims, typed prompt and stop commands, and claim-bound terminal mutations.

## 0.7.6

### Patch Changes

- Updated dependencies [4245a0b]
  - @tangle-network/agent-interface@0.56.0

## 0.7.5

### Patch Changes

- Updated dependencies [986ef57]
  - @tangle-network/agent-interface@0.55.0

## 0.7.4

### Patch Changes

- Updated dependencies [d7be4d4]
  - @tangle-network/agent-interface@0.54.0

## 0.7.3

### Patch Changes

- Updated dependencies [5ab7e8c]
  - @tangle-network/agent-interface@0.53.0

## 0.7.2

### Patch Changes

- Updated dependencies [c4e1978]
- Updated dependencies [18dd3ce]
  - @tangle-network/agent-interface@0.52.0

## 0.7.1

### Patch Changes

- Updated dependencies [3cdb9d4]
  - @tangle-network/agent-interface@0.51.0

## 0.7.0

### Minor Changes

- bdb076b: Add the environment-scoped capability document.

  `AgentEnvironment.capabilities` is an optional document that describes one environment.
  A capability the connected deployment decides cannot be stated by `AgentEnvironmentProvider.capabilities()`, because one provider reaches deployments of different ages; a provider that measures such a capability per environment publishes the measured answer here, and the operations that environment exposes match it.

  `runAgentEnvironmentProviderConformance` and `runSessionReplayConformance` now bind every environment-scoped check to that document when the environment publishes one, and to the provider document otherwise.
  The provider report gains `environmentCapabilities`, which is the document the checks ran against.

### Patch Changes

- Updated dependencies [bdb076b]
  - @tangle-network/agent-interface@0.50.0

## 0.6.4

### Patch Changes

- Updated dependencies [a47e59e]
- Updated dependencies [d93bac3]
  - @tangle-network/agent-interface@0.49.0

## 0.6.3

### Patch Changes

- Updated dependencies [c9856a0]
  - @tangle-network/agent-interface@0.48.0

## 0.6.2

### Patch Changes

- Updated dependencies [facff5c]
- Updated dependencies [facff5c]
  - @tangle-network/agent-interface@0.47.0

## 0.6.1

### Patch Changes

- Updated dependencies [077635f]
  - @tangle-network/agent-interface@0.46.1

## 0.6.0

### Minor Changes

- b44d502: Expose exact, digest-bound run-control requests and acknowledgements for retry-safe steering, cancellation, status, and reconnect operations.

  Split interaction, context transfer, workspace branching, provider conformance, and Tangle environment behavior into focused public modules while preserving the package-root API.

  Harden provider inputs, replay identity, cleanup ownership, iterator cancellation, capability reporting, and packed-consumer checks.

### Patch Changes

- Updated dependencies [b44d502]
- Updated dependencies [d27deb9]
  - @tangle-network/agent-interface@0.46.0

## 0.5.5

### Patch Changes

- Updated dependencies [d8020a5]
  - @tangle-network/agent-interface@0.45.0

## 0.5.4

### Patch Changes

- Updated dependencies [3bbafd2]
  - @tangle-network/agent-interface@0.44.0

## 0.5.3

### Patch Changes

- Updated dependencies [682814e]
  - @tangle-network/agent-interface@0.43.1

## 0.5.2

### Patch Changes

- Updated dependencies [7000e82]
  - @tangle-network/agent-interface@0.43.0

## 0.5.1

### Patch Changes

- Updated dependencies [f681bb0]
  - @tangle-network/agent-interface@0.42.1

## 0.5.0

### Minor Changes

- cece8b3: Bind native same-session continuation requests to the exact new turn digest.
  Add an optional provider capability and session operation that atomically verifies the boundary, durably admits one operation identifier and request digest, returns a runtime-validated result plus current control reference, replays that exact outcome after uncertain transport failures, and rejects changed input without dispatch.

  Keep timeout and abort controls outside the digest-bound turn.
  Extend portable-context conformance to prove exact turn binding, result and control-reference recovery, changed-turn conflict, and zero duplicate continuation effects.

### Patch Changes

- Updated dependencies [cece8b3]
  - @tangle-network/agent-interface@0.42.0

## 0.4.0

### Minor Changes

- 7011e7e: Add provider-neutral durable run references, strictly validated capabilities and replayable event envelopes, scope-bound interaction acknowledgements, request-bound portable context transfer with enforced token limits and provider-confirmed fresh sessions, retry-safe native continuation, and recoverable workspace branching contracts.
  Keep the original SDK adapter interaction method source-compatible and add a separate durable command method.

  Add reusable conformance checks for detached competing-run isolation, every interaction acknowledgement outcome, real over-limit planning, cross-request rejection, context receipts, retry conflicts, continuation boundaries, workspace operation recovery, dependency-ordered cleanup, absent disabled operations, and combined operation/cleanup failures.

  Add exact session and immutable execution control references to detached and reconstructed Tangle sessions, bind result, replay, and cancel to that exact execution, validate capability and Sandbox result data, omit disabled methods, adapt inclusive Sandbox replay to exclusive cursors, reject unproven or mismatched receipts without advancing local state, and fail explicitly for unsupported context inputs.
  Pack and test the Tangle provider together with the interface, testkit, and public Sandbox 0.17.0 dependency.

### Patch Changes

- Updated dependencies [7011e7e]
- Updated dependencies [32acb32]
  - @tangle-network/agent-interface@0.41.0

## 0.3.10

### Patch Changes

- Updated dependencies [886666b]
  - @tangle-network/agent-interface@0.40.0

## 0.3.9

### Patch Changes

- Updated dependencies [7c68070]
- Updated dependencies [dfec816]
  - @tangle-network/agent-interface@0.39.0

## 0.3.8

### Patch Changes

- Updated dependencies [71d3391]
  - @tangle-network/agent-interface@0.38.0

## 0.3.7

### Patch Changes

- Updated dependencies [6ebe9d2]
  - @tangle-network/agent-interface@0.37.0

## 0.3.6

### Patch Changes

- Updated dependencies [c8da041]
  - @tangle-network/agent-interface@0.36.0

## 0.3.5

### Patch Changes

- Updated dependencies [0660698]
- Updated dependencies [87bae75]
  - @tangle-network/agent-interface@0.35.0

## 0.3.4

### Patch Changes

- Republish the checked pnpm artifacts after the failed provider release.

## 0.3.3

### Patch Changes

- 8521060: Publish Core and provider adapters with registry-valid Agent Interface dependencies.

## 0.3.2

### Patch Changes

- Updated dependencies [dc2990e]
- Updated dependencies [9483fb0]
  - @tangle-network/agent-interface@0.34.0

## 0.3.1

### Patch Changes

- Updated dependencies [b24db38]
  - @tangle-network/agent-interface@0.33.0

## 0.3.0

### Minor Changes

- fada902: Define a provider-neutral exact process environment with immutable images, explicit resources, bounded exact-byte files, collision-safe creation, and recoverable shell-free processes with exact terminal reasons.
  Implement provider-secret-free, network-limited execution and recovery for attested Tangle sandboxes, with reusable lifecycle checks for every contract.

### Patch Changes

- Updated dependencies [fada902]
  - @tangle-network/agent-interface@0.32.0

## 0.2.21

### Patch Changes

- Updated dependencies [d8227eb]
  - @tangle-network/agent-interface@0.31.0

## 0.2.20

### Patch Changes

- Updated dependencies [4074c47]
  - @tangle-network/agent-interface@0.30.0

## 0.2.19

### Patch Changes

- a00d0a3: Build only before publishing so installed package artifacts can be repacked with lifecycle scripts enabled.
- Updated dependencies [e1c362e]
- Updated dependencies [a00d0a3]
  - @tangle-network/agent-interface@0.29.0

## 0.2.18

### Patch Changes

- Updated dependencies [f6dfea0]
  - @tangle-network/agent-interface@0.28.0

## 0.2.17

### Patch Changes

- Updated dependencies [d6685fa]
  - @tangle-network/agent-interface@0.27.2

## 0.2.16

### Patch Changes

- Updated dependencies [0103410]
  - @tangle-network/agent-interface@0.27.1

## 0.2.15

### Patch Changes

- Updated dependencies [f10a949]
  - @tangle-network/agent-interface@0.27.0

## 0.2.14

### Patch Changes

- Updated dependencies [8f8d4bb]
  - @tangle-network/agent-interface@0.26.1

## 0.2.13

### Patch Changes

- Updated dependencies [d5d542d]
- Updated dependencies [d5d542d]
  - @tangle-network/agent-interface@0.26.0

## 0.2.12

### Patch Changes

- Updated dependencies [7e34b8c]
- Updated dependencies [a26171f]
- Updated dependencies [1fc1bc7]
  - @tangle-network/agent-interface@0.25.0

## 0.2.11

### Patch Changes

- Updated dependencies [8b2576f]
  - @tangle-network/agent-interface@0.24.0

## 0.2.10

### Patch Changes

- Updated dependencies [bca9ea6]
  - @tangle-network/agent-interface@0.23.0

## 0.2.9

### Patch Changes

- Updated dependencies [73759a5]
- Updated dependencies [96c6e84]
  - @tangle-network/agent-interface@0.22.0

## 0.2.8

### Patch Changes

- Updated dependencies [f5cbf34]
- Updated dependencies [2d70211]
- Updated dependencies [9ad63d0]
  - @tangle-network/agent-interface@0.21.0

## 0.2.7

### Patch Changes

- Updated dependencies [afe552d]
  - @tangle-network/agent-interface@0.20.0

## 0.2.6

### Patch Changes

- Updated dependencies [e0a8e98]
  - @tangle-network/agent-interface@0.19.0

## 0.2.5

### Patch Changes

- Updated dependencies [1f2821b]
  - @tangle-network/agent-interface@0.18.0

## 0.2.4

### Patch Changes

- Updated dependencies [f7ca568]
  - @tangle-network/agent-interface@0.17.1

## 0.2.3

### Patch Changes

- Updated dependencies [175521c]
  - @tangle-network/agent-interface@0.17.0

## 0.2.2

### Patch Changes

- Updated dependencies [dd7c4fe]
  - @tangle-network/agent-interface@0.16.0

## 0.2.1

### Patch Changes

- Updated dependencies [ecd2adc]
  - @tangle-network/agent-interface@0.15.0

## 0.2.0

### Minor Changes

- 6591b16: Add the provider-neutral agent environment contract plus provider packages for Tangle Sandbox, CLI bridge, ComputeSDK, E2B, Daytona, and shared provider conformance tests.

### Patch Changes

- Updated dependencies [6591b16]
  - @tangle-network/agent-interface@0.14.0
