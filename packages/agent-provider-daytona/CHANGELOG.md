# @tangle-network/agent-provider-daytona

## 0.10.0

### Minor Changes

- Move to the new breaking release of a dependency. This release is outside consumers' caret ranges, so they stay on the previous line until they move.
  
  - `@tangle-network/agent-provider-boat` exposes the breaking release of `@tangle-network/agent-provider-cli-bridge`.
  - `@tangle-network/agent-provider-computesdk` exposes the breaking release of `@tangle-network/agent-provider-cli-bridge`.
  - `@tangle-network/agent-provider-daytona` exposes the breaking release of `@tangle-network/agent-provider-cli-bridge`.
  - `@tangle-network/agent-provider-e2b` exposes the breaking release of `@tangle-network/agent-provider-cli-bridge`.

### Patch Changes

- Updated dependencies [a45d008]
  - @tangle-network/agent-interface@5.10.72
  - @tangle-network/agent-provider-cli-bridge@3.0.0

## 0.9.2

### Patch Changes

- ac684dc: A Daytona checkpoint whose image is still unfinished after ten minutes fails with `provision_failed` and names the image and its state. In 0.9.1 that case failed with `timeout` and named neither.
- 771f15f: A provider that continued a session after a restart now names the fields a later request changed, for example `cwd, env changed`. Before, only the process that created the session could. The Daytona README names the Node version the package needs, 22.19.
- Updated dependencies [e2c219a]
- Updated dependencies [b41bbeb]
- Updated dependencies [def7225]
- Updated dependencies [771f15f]
  - @tangle-network/agent-provider-cli-bridge@2.0.46
  - @tangle-network/agent-interface@5.10.70

## 0.9.1

### Patch Changes

- A Daytona checkpoint is returned only when its image is ready. Before, `checkpoint()` waited once, for about a minute at most, and returned the checkpoint even when its image was still being made or had failed. It now waits up to ten minutes and fails with `provision_failed`, naming the state of the image.
- Updated dependencies [170620a]
  - @tangle-network/agent-core@1.0.9
  - @tangle-network/agent-provider-cli-bridge@2.0.45

## 0.9.0

### Minor Changes

- 2586f53: Move to Daytona v2 (`@daytona/sdk` 2.x). Daytona shuts down v0 containers from January 7, 2027.
  
  Breaking: the `apiUrl` option is removed (set `DAYTONA_V2_API_URL`), Node 22.15 or later is required, the box image must exist on v2, v0 sandbox IDs do not carry over, and v2 caps `lifetimeMs` at 24 hours unless your organization allows more. Checkpoints are now filesystem images.

### Patch Changes

- Updated dependencies [a5d6b1b]
- Updated dependencies [1c3cb80]
  - @tangle-network/agent-interface@5.10.68

## 0.8.0

### Minor Changes

- 4948c06: Vendor snapshots: checkpoint and fork on every cloud that snapshots.
  
  - `BridgeSandboxVendor` gains an optional `snapshots.create(sandboxId)` lifecycle and `BridgeSandboxCreateRequest` gains a `snapshot` restore field, distinct from a caller-chosen `environment`.
  - `createBridgeSandboxProvider` environments expose `checkpoint()` and `fork(ref)` exactly when the vendor snapshots; a vendor without the lifecycle refuses both, as it refuses every capability it cannot honor. A fork reuses the source create input minus what the snapshot already carries (repository, git ref, environment, image), keeping the requested working directory.
  - Daytona: snapshots a running sandbox by name and restores it through `create({ snapshot })`.
  - computesdk: accepts the computesdk snapshot manager, restores through `CreateInstanceOptions.snapshotId`, and honors `workspace.image` (the image must be box-compatible; build one with `pnpm build:sandbox-image --base-image`, which parameterizes the box Dockerfile's base layer without touching the pinned Bridge and harness installs).

### Patch Changes

- Updated dependencies [4948c06]
  - @tangle-network/agent-provider-cli-bridge@2.1.0

## 0.7.1

### Patch Changes

- fce6d23: `createComputeSdkProvider({ compute, router: { key } })` runs CLI Bridge from the box image on any computesdk backing provider through `createBridgeSandboxProvider`. `turnCommand`, `mapCreateInput`, `capabilities`, `name`, `ComputeSdkLike`, `ComputeSandboxLike` and `defaultComputeSdkCapabilities` are removed: a turn runs the profile's harness through the Bridge, never a shell command built from the prompt. The cli-bridge sandbox entry exports `markedExec`, `envFileLaunch` and `untilAborted`, which the Daytona and computesdk vendors share; the Daytona Bridge env file now sits in a directory only the box user can open.
- Updated dependencies [fce6d23]
  - @tangle-network/agent-provider-cli-bridge@2.0.6

## 0.7.0

### Minor Changes

- bec73de: `createDaytonaProvider({ router: { key } })` now runs each environment as a Daytona sandbox created from the CLI Bridge box snapshot, so a profile that runs on Tangle runs on Daytona unchanged. Create fields Daytona cannot honor are refused with `EnvironmentProviderError` before any Daytona call. The `turnCommand`, `daytona`, `Daytona`, `config`, `capabilities` and `mapCreateInput` options and `defaultDaytonaCapabilities` are removed; `@daytonaio/sdk` is now a dependency.

### Patch Changes

- Updated dependencies [f368d52]
  - @tangle-network/agent-provider-cli-bridge@2.0.5

## 0.6.1

### Patch Changes

- a10c10e: Raise the `@tangle-network/agent-interface` floor to `^5.10.2` (bounded profile admission, Zod 54404), so an install whose lock still holds an earlier Interface fails instead of resolving silently.

## 0.6.0

### Minor Changes

- Move to the new breaking release of a dependency. This is a minor release, so `^0.x` consumers stay on the previous line until they move.
  
  - `@tangle-network/agent-provider-daytona` depends on the breaking release of `@tangle-network/agent-interface`.
  - `@tangle-network/agent-provider-e2b` depends on the breaking release of `@tangle-network/agent-interface`.

### Patch Changes

- 66b02e3: Allow a qualified provider to reconstruct the existing destination of an accepted context transfer through get, with its authoritative receipt and exact profile, workspace, and resources. The returned handle can admit only that transfer's first turn. Missing or uncertain receipts never fall back to create, and ordinary lookup remains control-only.
  
  CLI Bridge requires deployment-confirmed attachment support. Tangle, Daytona, E2B and ComputeSDK refuse attachment before credentials or platform calls until their receivers support it. This change does not establish live provider handoff.
- 5f55bcd: Add reference-only portable workspace snapshots to the existing workspace request and an explicit create capability. Requests bind both canonical file manifests and archives, including Git state, to the existing public source lease and policy identities. Embedded file bytes and competing workspace sources are refused.
  
  Adapters without a qualified receiver refuse the request before credentials, allocation or native admission. Provider conformance checks that refusal after reconstruction and requires a restore fixture for advertised support. This contract does not claim a live provider restore until its deployed receiver is qualified.
- Updated dependencies [66b02e3]
- Updated dependencies [5f55bcd]
- Updated dependencies [b8f79b3]
  - @tangle-network/agent-interface@5.0.0

## 0.5.0

### Minor Changes

- Move to the new breaking release of a dependency. This is a minor release, so `^0.x` consumers stay on the previous line until they move.
  
  - `@tangle-network/agent-core` depends on the breaking release of `@tangle-network/agent-interface`.
  - `@tangle-network/agent-provider-daytona` depends on the breaking release of `@tangle-network/agent-interface`.
  - `@tangle-network/agent-provider-e2b` depends on the breaking release of `@tangle-network/agent-interface`.
  - `@tangle-network/agent-provider-testkit` depends on the breaking release of `@tangle-network/agent-interface`.

### Patch Changes

- abbceb9: Recover only an exact recorded sandbox ID after adapter reconstruction. Map missing resources and lifecycle states without creating replacements, require running create results, pass documented SDK execution arguments, and refuse stop-only destruction. Durable keyed creation remains unsupported.
- Updated dependencies [b0eec83]
  - @tangle-network/agent-interface@4.0.0

## 0.4.5

### Patch Changes

- Updated dependencies [d3c2f9b]
  - @tangle-network/agent-interface@3.0.0

## 0.4.4

### Patch Changes

- 8c66bb7: Update runtime dependencies to their latest releases: zod 4.6.5 and undici 8.11.2. The Daytona provider's optional `@daytonaio/sdk` peer range now admits every 0.x release from 0.192.0, including the current 0.218.0.
- Updated dependencies [8c66bb7]
  - @tangle-network/agent-interface@2.13.1

## 0.4.3

### Patch Changes

- 2f6c186: Require materialization coverage for all model token ceilings and add explicit per-turn event usage aggregation semantics.
  Tangle marks terminal usage totals as cumulative and preserves explicit usage modes.
  Direct sandbox adapters reject unsupported keyed creation before provisioning instead of relying on process-local retry state.
- f890c89: Add runtime-owned MCP create attachments without changing authored profiles.
  Providers without runtime attachment support refuse the request before creating an environment.
- Updated dependencies [2f6c186]
- Updated dependencies [f890c89]
  - @tangle-network/agent-interface@2.4.0

## 0.4.2

### Patch Changes

- 8a1b261: Bind keyed environment creation and its idempotency digest to one immutable canonical JSON snapshot.
  Unkeyed creates retain opaque provider-native values for custom mappers.
- Updated dependencies [8a1b261]
  - @tangle-network/agent-interface@2.3.1

## 0.4.1

### Patch Changes

- Updated dependencies [8b87e06]
  - @tangle-network/agent-interface@2.0.0

## 0.4.0

### Minor Changes

- bd76ed8: Refuse a command result that carries no exit status instead of reading it as exit zero.

  Exit zero is the one value that means a command succeeded. A sandbox SDK that answers with captured output but no `exitCode` or `code` was read as zero, so `environment.exec()` reported success for a command whose outcome was never measured, and a turn over that command finished with `status: "completed"`. A failing build that printed to stdout and returned no status read as a build that worked.

  Such a result now throws, naming the SDK call whose answer could not be read. A turn fails loudly rather than completing on evidence nobody has.

### Patch Changes

- e04c96c: Add `commandTurnEvents`, `execResultFromUnknown`, and `execOnlyEnvironmentCapabilities` to `@tangle-network/agent-interface/environment-provider`.
  They own the three rules every workspace-only environment adapter needs: the order a turn's command is resolved in and the refusal when none resolves, how a sandbox SDK's untyped command result is read and the refusal when it carries no exit status, and the capability document of an adapter that runs commands and moves files but owns no agent profile, stream, session, or branch.

  The ComputeSDK, Daytona, and E2B adapters now call those three instead of keeping a private copy each.
  Their published capability documents, turn events, and refusal messages are unchanged.

- Updated dependencies [22070e6]
- Updated dependencies [e04c96c]
- Updated dependencies [6397cbb]
- Updated dependencies [655a60f]
- Updated dependencies [a0d7d70]
  - @tangle-network/agent-interface@1.5.0

## 0.3.15

### Patch Changes

- b594b96: Define and enforce canonical idempotency for generic environment creation.
- Updated dependencies [b594b96]
- Updated dependencies [249611e]
  - @tangle-network/agent-interface@1.0.1

## 0.3.14

### Patch Changes

- Updated dependencies [ca3901d]
  - @tangle-network/agent-interface@1.0.0

## 0.3.13

### Patch Changes

- Updated dependencies [4245a0b]
  - @tangle-network/agent-interface@0.56.0

## 0.3.12

### Patch Changes

- Updated dependencies [986ef57]
  - @tangle-network/agent-interface@0.55.0

## 0.3.11

### Patch Changes

- Updated dependencies [d7be4d4]
  - @tangle-network/agent-interface@0.54.0

## 0.3.10

### Patch Changes

- Updated dependencies [5ab7e8c]
  - @tangle-network/agent-interface@0.53.0

## 0.3.9

### Patch Changes

- Updated dependencies [c4e1978]
- Updated dependencies [18dd3ce]
  - @tangle-network/agent-interface@0.52.0

## 0.3.8

### Patch Changes

- Updated dependencies [3cdb9d4]
  - @tangle-network/agent-interface@0.51.0

## 0.3.7

### Patch Changes

- Updated dependencies [bdb076b]
  - @tangle-network/agent-interface@0.50.0

## 0.3.6

### Patch Changes

- Updated dependencies [a47e59e]
- Updated dependencies [d93bac3]
  - @tangle-network/agent-interface@0.49.0

## 0.3.5

### Patch Changes

- Updated dependencies [c9856a0]
  - @tangle-network/agent-interface@0.48.0

## 0.3.4

### Patch Changes

- Updated dependencies [facff5c]
- Updated dependencies [facff5c]
  - @tangle-network/agent-interface@0.47.0

## 0.3.3

### Patch Changes

- Updated dependencies [077635f]
  - @tangle-network/agent-interface@0.46.1

## 0.3.2

### Patch Changes

- Updated dependencies [b44d502]
- Updated dependencies [d27deb9]
  - @tangle-network/agent-interface@0.46.0

## 0.3.1

### Patch Changes

- Updated dependencies [d8020a5]
  - @tangle-network/agent-interface@0.45.0

## 0.3.0

### Minor Changes

- 3bbafd2: Separate replacing the harness's system prompt from adding to it.

  `AgentProfilePrompt.systemPrompt` was documented as full replacement but reached most harnesses as an addition — `agent-provider-cli-bridge` pushes it as a leading `role: "system"` message on top of the harness's own prompt, and claude-code folds it into `--append-system-prompt`. Only harnesses with a real replacement control (`pi --system-prompt` with context files, skills, and templates off; gemini `.gemini/system.md`) delete the built-in prompt. One field carried two opposite meanings and nothing reported which one a caller got, so a profile written to remove the harness's instructions silently ran with them still in force.

  Add `AgentProfilePrompt.appendSystemPrompt` for the additive intent, distinct from both `systemPrompt` (replacement) and `instructions` (the lower-privilege project-instruction surface). Setting replacement and addition together is legal and ordered — the addition composes on top of the replacement — because `mergeAgentProfiles` composes the two fields independently, and refusing the pair would let two valid profiles merge into an invalid one. Additive text now concatenates on merge rather than overwriting, so an overlay cannot silently delete what a base added.

  Change `AgentProfileCapabilities.systemPrompt` from `boolean` to `{ replace: boolean; append: boolean }`, both required. A backend that can only add text declares `replace: false` and must refuse a profile carrying `systemPrompt` instead of appending it. The object is required rather than an added optional flag so every declaration site is a compile error and every capability document still carrying the bare boolean fails validation, rather than being read as "replacement supported" — which for every append-only backend is false.

  Carry the split through the rest of the contract: `appendSystemPrompt` is the thirtieth canonical materialization leaf at `/prompt/appendSystemPrompt`, `AgentProfilePromptRemoval` can remove either intent alone, and `AgentCandidateProfilePlanMaterial` records the added prompt separately from the replacement so the same bytes under the two intents are two different plan identities.

  Declare the measured bits at every provider, from the harness rather than from the wire. `harnessSystemPromptIntents(harness)` joins the harness capability layer as the single measured table: claude-code and pi own both intents, codex and gemini own replacement only, opencode owns addition only, and every other harness owns neither — including the ones whose prompt path is a `role: "system"` chat message, which is flattened into the user turn before the CLI sees it. `defaultCliBridgeCapabilities(harness?)` and `defaultTangleSandboxCapabilities(harness?)` now read that table; both adapters forward the profile to a layer that picks the harness, so an unnamed harness declares `{ replace: false, append: false }` rather than promising what it cannot check. Declaring from expressibility was the failure this replaces — a caller reading `replace: true` from the tangle adapter and running an opencode sandbox got a refusal. daytona, e2b, and computesdk materialize no profile prompt and keep `{ replace: false, append: false }`.

  `harnessSystemPromptIntents` answers for a plan-forwarding executor, and now says so. Both callers lower a profile to files, env vars, and flags and hand the result to a launcher they do not own, so the harness alone decides what they can promise. One control in the table does not fit that shape: opencode's `agent.<name>.prompt` really does replace its built-in prompt, but it binds to the single agent whoever starts the server selects, which a plan cannot name — so `opencode` reads `replace: false` here while an executor that writes opencode's server config and picks the primary agent honors replacement and declares `replace: true` for itself. The table stays harness-keyed rather than widening: a `true` there would promise the intent to every plan-forwarding caller, and none of them can deliver it. An executor that owns a launcher control states that where it binds it.

  Stop `agent-provider-cli-bridge` synthesizing a `role: "system"` message from `prompt.systemPrompt`. It lowered the replacement intent as an addition — the defect this release exists to remove — and, since the same request also carries `agent_profile`, the bridge rejected it outright for mixing system-role messages with a profile. Both intents now travel only on `agent_profile`, where the bridge binds each to the control its harness owns or refuses it.

### Patch Changes

- Updated dependencies [3bbafd2]
  - @tangle-network/agent-interface@0.44.0

## 0.2.37

### Patch Changes

- Updated dependencies [682814e]
  - @tangle-network/agent-interface@0.43.1

## 0.2.36

### Patch Changes

- Updated dependencies [7000e82]
  - @tangle-network/agent-interface@0.43.0

## 0.2.35

### Patch Changes

- Updated dependencies [f681bb0]
  - @tangle-network/agent-interface@0.42.1

## 0.2.34

### Patch Changes

- Updated dependencies [cece8b3]
  - @tangle-network/agent-interface@0.42.0

## 0.2.33

### Patch Changes

- Updated dependencies [7011e7e]
- Updated dependencies [32acb32]
  - @tangle-network/agent-interface@0.41.0

## 0.2.32

### Patch Changes

- Updated dependencies [886666b]
  - @tangle-network/agent-interface@0.40.0

## 0.2.31

### Patch Changes

- Updated dependencies [7c68070]
- Updated dependencies [dfec816]
  - @tangle-network/agent-interface@0.39.0

## 0.2.30

### Patch Changes

- Updated dependencies [71d3391]
  - @tangle-network/agent-interface@0.38.0

## 0.2.29

### Patch Changes

- Updated dependencies [6ebe9d2]
  - @tangle-network/agent-interface@0.37.0

## 0.2.28

### Patch Changes

- Updated dependencies [c8da041]
  - @tangle-network/agent-interface@0.36.0

## 0.2.27

### Patch Changes

- Updated dependencies [0660698]
- Updated dependencies [87bae75]
  - @tangle-network/agent-interface@0.35.0

## 0.2.26

### Patch Changes

- Republish the checked pnpm artifacts after the failed provider release.

## 0.2.25

### Patch Changes

- 8521060: Publish Core and provider adapters with registry-valid Agent Interface dependencies.

## 0.2.24

### Patch Changes

- Updated dependencies [dc2990e]
- Updated dependencies [9483fb0]
  - @tangle-network/agent-interface@0.34.0

## 0.2.23

### Patch Changes

- Updated dependencies [b24db38]
  - @tangle-network/agent-interface@0.33.0

## 0.2.22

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
