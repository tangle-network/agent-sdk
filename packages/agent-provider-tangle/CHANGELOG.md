# @tangle-network/agent-provider-tangle

## 5.0.53

### Patch Changes

- 71e65f5: Carry a structured result that is larger than the bounds of `value`. A receipt may hold `value_json`, the JSON text of the object, in place of `value`. Parse either one with `agentStructuredOutputResultSchema`, which returns the digest and the whole value. `agentStructuredOutputReceiptSchema` is unchanged. The Tangle provider accepts both forms and passes the receipt on as it came.
- Updated dependencies [cb432f6]
- Updated dependencies [71e65f5]
  - @tangle-network/agent-interface@5.10.71

## 5.0.52

### Patch Changes

- b41bbeb: Token usage of a CLI Bridge run now reads the same while it runs, in its result and after a reconnect. When a model call in a retained session reported only part of its tokens, the run showed the sum of the other calls as if it were complete. It now shows the usage as unknown, and `metadata.provider_usage` keeps every counter the Bridge reported. An estimated count carries `tokensKnown: false`. `observe()` withdraws a total that turned out to be incomplete. A retained session's result also names its number of model requests.
  
  An environment observation and a child task accept usage marked `tokensKnown: false`, as a turn result already did. `createExecutionUsageLog()` in agent-interface is the one record of an execution's measured usage that both providers use.
- 1b0d4b3: A caller can name the sandbox runtime at creation: `provider.create({ profile, providerOptions: { runtime: "firecracker" } })`. `"docker"` and `"firecracker"` are accepted and sent to Sandbox unchanged; without the option the account's default or the platform chooses, as before.
- Updated dependencies [b41bbeb]
  - @tangle-network/agent-interface@5.10.70

## 5.0.51

### Patch Changes

- 170620a: Upgrade the non-Daytona provider SDKs to current releases: e2b 2.68.0, @boatdev/sdk 1.17.0, @tangle-network/sandbox 1.0.1140, @modelcontextprotocol/sdk 1.32.3, undici 8.14.1, and @tangle-network/agent-profile-materialize 1.1.671. E2B file reads omit `format` so they stay text under 2.68's stricter check. The Tangle sandbox peer floor stays `>=1.0.913`. computesdk 4.1.14 and later stay accepted; the package is now built and tested against 4.2.9.

## 5.0.50

### Patch Changes

- 4023ed8: A sleeping sandbox whose start failed is no longer reported as gone. `get` returned `null` for it, as for a deleted one, so a caller could give up files that were still there. It now returns an environment that reports `failed` and takes no turn. Its `wake` asks for the start again, and its `destroy` deletes it. For a sandbox that failed without having been stopped, `get` still returns `null`.
- b7bda98: `AgentEnvironment.wake` now says that the environment has to be read again with the provider's `get` before its next turn. One that was read while it slept may lack `dispatch`, `session` and others for good.
  
  The Tangle provider's `get` now returns a sleeping sandbox that runs on a subscription credential. It threw before, so a process that restarted could not wake the sandbox.
- b2fa352: Restore deployment-backed operations on a recovered sandbox handle after waking it.
- Updated dependencies [b7bda98]
  - @tangle-network/agent-interface@5.10.69

## 5.0.49

### Patch Changes

- 1c3cb80: An environment can now offer `sleep` and `wake`: stop its computer with the files kept, and start it again under the same id. Both are optional, and a provider offers both or neither. Agent Runtime uses the pair to let a worker wait for its payer's money.
  
  `sleep` returns `{ filesystemId }`, the name of the files. Store it and pass it to `wake`, also after a restart of your process. `wake` returns `{ files, filesystemId }`: `same`, or `restored` when the provider rebuilt the computer from a backup of this environment, so that files outside the home directory may be missing. With any other files, or when the provider does not name them, it rejects with an `EnvironmentProviderError` of code `conflict`, which is not retryable.
  
  The Tangle provider stops and resumes the sandbox, which accrues no compute charge while it is stopped. It keeps the files at least 30 days by default, or as long as `deleteAfterStoppedMs` says.
- Updated dependencies [a5d6b1b]
- Updated dependencies [1c3cb80]
  - @tangle-network/agent-interface@5.10.68

## 5.0.48

### Patch Changes

- 61774f0: `sandbox_exec` in the Sandbox MCP server waits 5 minutes for a command instead of 30 seconds, so an install or a test run can finish. `timeoutSeconds` sets up to 10 minutes, and `background` starts a longer command or a server and names a log file to look at later. A command stopped at its limit now says so, and what to do next.
  
  `sandbox_create` says when a sandbox stops by itself and what it bills until then. The limit stays 5 minutes without work; `idleMinutes` changes it.
- 515500e: A turn's profile can name every harness that your installed `@tangle-network/sandbox` hosts. Before, the provider kept its own list and refused GitHub Copilot CLI, Qwen Code, DeepSeek Harness and goose, which Sandbox 1.0.1138 added. A Sandbox package that cannot host Gemini CLI (before 1.0.1138) now gets the refusal `harness_not_hostable` from the provider.
- Updated dependencies [d8a3623]
- Updated dependencies [61774f0]
  - @tangle-network/agent-interface@5.10.67

## 5.0.47

### Patch Changes

- fe34ab4: Give every Sandbox MCP tool a title and read-only, destructive and open-world hints, so clients can ask before a command or a delete. Plugin directories require them.

## 5.0.46

### Patch Changes

- 1ba987e: Refuse a subscription profile on a provider without credentials as a credential refusal (`model_credential_refused`), so a caller ends the work at once instead of repeating a create that can never succeed.

## 5.0.45

### Patch Changes

- 375f615: Open the README with how to install and use the Sandbox MCP server.
- Updated dependencies [15d69ad]
  - @tangle-network/agent-interface@5.10.62

## 5.0.44

### Patch Changes

- f884c9c: A fork or source destroy waits for the Sandbox delete to finish when Sandbox answers `accepted`, so it reports `deleted` only once the sandbox is gone.

## 5.0.43

### Patch Changes

- de76bc7: `HarnessType` gains `github-copilot`, `qwen-code`, `deepseek-harness` and `goose`, appended after the existing ids, each with its display name (GitHub Copilot CLI, Qwen Code, DeepSeek Harness, goose). Existing ids are unchanged.
  
  The Tangle provider refuses a profile whose harness the Sandbox cannot host with `TangleHarnessNotHostableError` (`code: "harness_not_hostable"`, a caller failure), before the profile is handed to the Sandbox. The hostable set is checked against the Sandbox SDK's profile type in both directions.
- Updated dependencies [de76bc7]
  - @tangle-network/agent-interface@5.10.56

## 5.0.42

### Patch Changes

- 6ff8c54: Clarify the sandbox code execution task and lifetime spending cap in the MCP registry listing.

## 5.0.41

### Patch Changes

- bf7d33b: Expose the spend-capped sandbox MCP over stdio with `npx -y @tangle-network/agent-provider-tangle` and include its agent skill.

## 5.0.40

### Patch Changes

- b254199: An explicit `credentialSource: "api-key"` profile created with a `modelCredentials` resolver now calls that resolver and sends the selected `{ apiKeyEnv, baseUrl }` as the create's `backend.model`, with its proxy bindings. Before this change the resolver ran only for subscription profiles, so an api-key create went out without the caller's credential and the Sandbox applied its own key's managed allow-list (`MODEL_NOT_ALLOWED`). The create carries only stored-secret references, never a key value.

## 5.0.39

### Patch Changes

- cbe313d: Expose optional model send budget reads and close operations on attached environments. Tangle validates the issuer's receipt on each call and preserves outstanding sends and unknown charges.
- Updated dependencies [cbe313d]
  - @tangle-network/agent-interface@5.10.54

## 5.0.38

### Patch Changes

- 5056d74: Refuse to fork a budgeted workspace into a child without its own model send authorization. Preserve lookup of existing forks.

## 5.0.37

### Patch Changes

- f06be72: Forward an explicit model send budget on a subscription environment. A provider can advertise this create capability only when it can verify the authorization against the sandbox's current proxy receipt. A reconnect checks the ledger again.
- Updated dependencies [4e38bc8]
- Updated dependencies [f06be72]
  - @tangle-network/agent-interface@5.10.53

## 5.0.36

### Patch Changes

- b855f13: Release the changes listed under 5.0.35 as 5.0.36. Version 5.0.35 has been staged on npm since the release run of 2026-12-13 21:42Z and never became installable, and npm refuses to publish over a staged version, so the release moves to the next patch. There is no source change.

## 5.0.35

### Patch Changes

- 2fbbbc2: OpenCode seats can replace the default system prompt, append instructions, or do both. CLI Bridge and the provider test kit use the workspace materializer that selects the profile's primary agent.
- 231cdf4: Keep incomplete token receipts marked through normalization and addition. Omit unknown spend and token attributes from measured totals. Count cached prompt tokens once when translating Agent Interface receipts.
- Updated dependencies [2fbbbc2]
  - @tangle-network/agent-interface@5.10.49

## 5.0.34

### Patch Changes

- d4a5985: Bind an independently scheduled turn to its exact retained predecessor. Prepare its selected model and profile in the existing native session while preserving the session creation request and scoped credentials.
- Updated dependencies [d4a5985]
  - @tangle-network/agent-interface@5.10.47

## 5.0.33

### Patch Changes

- 9f46457: Inspect the model-change boundary on an exact retained execution and acknowledge native model selection with a digest-bound receipt on the existing steering transport. Read an admitted selection for the next independently scheduled turn from exact execution status.
- Updated dependencies [9f46457]
  - @tangle-network/agent-interface@5.10.46

## 5.0.32

### Patch Changes

- e6203d4: Preserve the Sandbox replay cursor on a closing stream announcement and give the announcement a distinct stable event identity. Retained consumers can now accept both the final journal event and the following announcement at the same cursor.
- Updated dependencies [c7a7a0b]
  - @tangle-network/agent-interface@5.10.45

## 5.0.31

### Patch Changes

- 45db3ba: Expose a tool-free retained turn when the selected backend can enforce it.
- Updated dependencies [45db3ba]
  - @tangle-network/agent-interface@5.10.44

## 5.0.30

### Patch Changes

- b55ed2d: A turn the runtime fails with `provider_refused_egress` (OpenCode's free tier refusing Tangle's egress) now throws the new `TangleModelEgressRefusedError`, whose message says to pick another model and whose failure kind is `caller`. It used to come back as an unclassified failure. `TangleCredentialCapacityError` now names the model provider's quota, its code and its reset time, instead of "Subscription account capacity is unavailable", which was wrong for keyed and keyless model providers.

## 5.0.29

### Patch Changes

- 06b548d: A replay the runtime refuses now throws. The Sandbox SDK reports that refusal in band (an error event with HTTP 403 when the run is another session's, or 404 when no session names it, then a failed `done`), and the session's `events()` and a replayed turn's `stream()` used to read it as a failed run.

## 5.0.28

### Patch Changes

- 48373e5: End checkpoint cleanup on the first typed Sandbox retention hold (`resume_generation_unconfirmed` or `snapshot_delete_in_flight`) under `onRetained: "return"`.
- 8e63bc3: Skip OpenCode coding-plan seat rebind on non-subscription environments so a configured modelCredentials resolver does not break ordinary OpenCode turns.
- 6b15b5d: Apply selected OpenCode coding-plan apiKeyEnv credentials on retained-environment turns when the deployment reports opencodeCredentialContinuations.

## 5.0.27

### Patch Changes

- 8286aa9: When requested, return the first provider-confirmed hold on an unconfirmed resume generation during checkpoint deletion. Include the Sandbox status, code and reason and allow later cleanup to recheck the checkpoint.

## 5.0.26

### Patch Changes

- f386909: Allow a supervisor to steer an exact running execution through a provider that supports live input. Callers can distinguish accepted, replayed and unconfirmed delivery and request interruption of the current step.
- Updated dependencies [f386909]
- Updated dependencies [feacfd3]
  - @tangle-network/agent-interface@5.10.39

## 5.0.25

### Patch Changes

- d8fcaf9: The Sandbox peer floor is 1.0.788 (spent-key diagnostics, #22518, and the seat-ancestry fix, #22512). An aborted Tangle provider call no longer waits up to 1 s for the operation's own rejection: it waits one task turn, which is when the Sandbox SDK's abort rejection lands, so the `cause` (the server's last answer) is kept and an operation that never settles cannot delay the abort. `AgentEnvironmentGetOptions.retry.attempts` has no upper bound; the caller names its own number.
- Updated dependencies [d8fcaf9]
  - @tangle-network/agent-interface@5.10.38

## 5.0.24

### Patch Changes

- d2e17c2: Keep the Sandbox's answer when a call is refused or aborted. An aborted Tangle provider call now rejects with an AbortError whose `cause` is the SDK's own rejection (with Sandbox 1.0.780, the server's last answer: status, code, request id and Retry-After). `AgentEnvironmentGetOptions.retry` (`{ attempts }`) reaches `client.get`, so `{ attempts: 1 }` returns a refused lookup's 503 and its Retry-After to a caller that paces its own retries. The Sandbox peer floor is 1.0.780.
- Updated dependencies [d2e17c2]
  - @tangle-network/agent-interface@5.10.37

## 5.0.23

### Patch Changes

- d219bee: Carry an authored JSON schema to a hosted Claude Code sandbox that advertises native structured output. Keep its schema digest and terminal result bound to the same accepted execution after reconnecting.

## 5.0.22

### Patch Changes

- 7bb50a5: Bind free OpenCode profiles to an exact keyless model and reuse the sealed Sandbox profile preparation before dispatch.
- Updated dependencies [94a99fd]
  - @tangle-network/agent-interface@5.10.34

## 5.0.21

### Patch Changes

- 334648a: Checkpoint cleanup reads a Sandbox delete that answered 200 with outcome `unknown` as `deleted`. Sandbox answers 200 only when the snapshot is gone, and `unknown` declines to say whether this call removed it; this handle had just listed the snapshot, so it did. Read as `unknown`, Runtime kept naming the removed checkpoint as its restore point and a reopen's create from it was refused with "Snapshot not found". A 200 that names no outcome still answers `unknown`.

## 5.0.20

### Patch Changes

- a227481: Inspect an issued workspace checkpoint by its exact reference. Tangle can restore an original physical capture after its operation record expires when the native seal, source and request still match.
- Updated dependencies [a227481]
  - @tangle-network/agent-interface@5.10.29

## 5.0.19

### Patch Changes

- 42a1d52: Accept Agent Container terminal results that explicitly declare `unreported` usage with `tokensKnown: false`. Preserve their output and unknown token and cost semantics without emitting measured usage; contradictory, nonterminal, and invalid declarations remain refused.

## 5.0.18

### Patch Changes

- 4849694: Retire Forge from new profiles, seats and execution requests. Historical profile and execution evidence retains its original harness identity.
- Updated dependencies [4849694]
  - @tangle-network/agent-interface@5.10.28

## 5.0.17

### Patch Changes

- 58dabc9: Checkpoint cleanup deletes a sealed checkpoint again. A cleanup target that matches exactly one snapshot by its `seal.<id>` alias, carries this source's checkpoint marker and has a succeeded checkpoint operation naming that id is deleted by the physical snapshot id Sandbox lists. Two witnesses, an unmarked snapshot or another source's marker still answer `unknown` with no delete. Each `unknown` acknowledgement names the step that answered it: `inventory unavailable`, `ambiguous seal alias`, `invalid snapshot metadata`, `not marked by this source`, `operation not confirmed`, or the delete's `deletion not attested`.

## 5.0.16

### Patch Changes

- ce06d55: Add authored per-profile outputFile policy and optional exact retained-file publication through the provider environment contract. Tangle delegates stopped capture and immutable regular-file receipts to the Sandbox SDK; missing source authority or a lost acknowledgment returns unavailable without recapturing a later invocation.
- Updated dependencies [ce06d55]
  - @tangle-network/agent-interface@5.10.25

## 5.0.15

### Patch Changes

- 1fa54fb: Recover a checkpoint's acknowledged seal ID and creation time from its uniquely marked physical snapshot and succeeded operation. Preserve source, request and digest checks; ambiguous aliases remain unresolved, and alias-only cleanup remains refused. The separately required create idempotency acknowledgement is unchanged.
- e7357db: `validateProfile` refuses an invalid inline file mount, or an oversize profile, before any box exists even when the profile names no harness. Create still applies those checks to such a profile, so validation no longer reports ok for a create that fails.

## 5.0.14

### Patch Changes

- bf7c90a: Reuse Sandbox account-owner transports while preserving rotating authority, caller cancellation and typed owner failures.
  
  Normalize DeepSeek Flash native reasoning controls from the shared sourced model knowledge base while preserving authored effort and model identity.
- Updated dependencies [bf7c90a]
  - @tangle-network/agent-interface@5.10.20

## 5.0.13

### Patch Changes

- 5355015: Refuse a custom create mapper that drops or changes requested stopped-generation retirement or retained paths before Sandbox creation.

## 5.0.12

### Patch Changes

- 69ff234: Carry producer-owned turn failures as kind, code, resetAt and retryAfterMs. Map stopped-generation retirement and retained paths onto the platform lifecycle. Tangle credential resolvers expose read-only route validation during spawn preflight; unclassified command failures retain a stable code and process status without private stderr.
- Updated dependencies [69ff234]
  - @tangle-network/agent-interface@5.10.19

## 5.0.11

### Patch Changes

- a1ea476: A profile over the Sandbox gateway bound now refuses at spawn (PAYLOAD_TOO_LARGE) instead of only warning: create sends the whole profile, and a live 1.5 MB create answered 413.

## 5.0.10

### Patch Changes

- 007fb95: validateProfile runs the Sandbox pre-box verdict (`validateProfileForCreate`, Sandbox SDK 1.0.216+): an unsupported plan, such as a codex reader asking for no tools, refuses the spawn with PROFILE_UNSUPPORTED before any box. Reconnect to a box the Sandbox reports failed or deleted returns null, and interactive stop acknowledges effect not_live, so Runtime replaces it.

## 5.0.9

### Patch Changes

- 9d34f96: The profile credential vocabulary is `router | api-key | subscription` (#440).
  
  `credentialSource` is typed and parsed as the three real sources, with `managed` kept as a deprecated spelling of `router`: authored profiles carrying it keep parsing and their canonical digests are unchanged, and the first-seat agreement accepts either spelling against either default. The provider seam normalizes at the boundary (`profileCredentialSource` returns only the new vocabulary), the credential command and HTTP resolvers skip `router` (as they skipped `managed`), and the native-credential refusals speak `router`.
  
  agent-runtime accepts the full vocabulary in its profile policy (paired PR); new authoring should say `router`.
- Updated dependencies [9d34f96]
  - @tangle-network/agent-interface@5.10.18

## 5.0.8

### Patch Changes

- 36b97c6: Environment lifetimes, deterministic credential/dispatch failures, and live OpenCode raw frames.
  
  - `CreateAgentEnvironmentInput` gains optional `maxLifetimeMs` and `idleTimeoutMs` (#309). The Tangle provider validates whole seconds and maps them to the Sandbox create's `maxLifetimeSeconds`/`idleTimeoutSeconds`; a provider that cannot enforce a lifetime fails the create rather than dropping it. The bridge providers clamp a requested hard lifetime to the configured one and refuse an idle timeout (these sandboxes enforce a wall clock, not idleness).
  - A credential command's deterministic binding refusals (`acct sandbox resolve`'s ResolutionError lines: seat conflicts, already-bound identities, unenrolled seats) now throw typed `model_credential_refused` naming the bounded reason, and every generic command failure carries the command's bounded last stderr line as `stderrTail` (#475) — a retry loop can finally see why.
  - A dispatch that Sandbox answers with a different execution id throws `TangleDispatchExecutionChangedError` (`code: DISPATCH_EXECUTION_CHANGED`) naming the requested and returned ids, instead of a plain Error retried as transient (#475). Runtime pairing: classify `DISPATCH_EXECUTION_CHANGED` terminal.
  - A session-bound stream treats a live `raw` frame's harness-native sessionID as backend content, like `session.updated`'s resume key; envelope positions the sidecar rewrites still compare (#328).
  
  Also: failed upstream qualification checks retain bounded, scrubbed failing-test diagnostics before cohort cleanup and upload them as distinct `-failure` artifacts (#608); the README gains the published-adapter walkthrough and the third-party adapter boundary (#514).
- Updated dependencies [36b97c6]
  - @tangle-network/agent-interface@5.10.17

## 5.0.7

### Patch Changes

- ae7e990: Re-pairs the provider's tests with Sandbox SDK 1.0.151: `/v1/backends` entries now require `callerCredentialOnly`, capability documents require a boolean `interactions.responseDedupe`, mapped create options require a JSON-form `backend`, turn-scoped secret launches carry `metadata.profileSecretIsolation` and run through the session-preparation seam, managed creates carry the default `cwd: "workspace"`, and the stored-secrets refusal message is "Tangle secrets require bounded explicit stored selection". `MAX_MACHINE_ID_LENGTH` left the SDK (machine identity moved to unbounded instance metadata) and its seam entry is retired with the reason recorded; the new raw-archive `MAX_OMIT_CONTENT_QUERY_BYTES` limit is paired as internal to the evidence download path.
  
  Closes #696.

## 5.0.6

### Patch Changes

- Export `createProfileBoundViolation(profile)`, the JSON bound check create applies to a profile, so a caller can size mounted files to fit before it spawns: a 1,019-file profile passed the AgentProfile contract and was refused at its 8,193rd JSON node.

## 5.0.5

### Patch Changes

- 4e48c5e: Require Sandbox 1.0.151 or later. Sandbox 1.0.141 fails a turn that carries a profile whose files exceed one gateway request, because its file-mount delivery cannot read its upload manifest; 1.0.151 delivers it.

## 5.0.4

### Patch Changes

- e411430: Launch a native-auth canonical turn without preparation when its profile is too large for one gateway request. Preparation posted the whole profile to create its session, so a worker profile over 1 MiB failed its first turn with HTTP 413 before any launch. The turn now takes the path every other turn takes, where the SDK stages the profile's files like create-time mounts.

## 5.0.3

### Patch Changes

- 3fdbbea: Launch a native-auth canonical turn without preparation when the sidecar answers prepare with 409 "Concurrent public profile materialization is disabled". A sidecar with no public revision root served every such first turn with that refusal; any other prepare failure still fails the turn.

## 5.0.2

### Patch Changes

- 28735b7: Accept the Sandbox platform's strict-egress entry shape: `allowDomains` carries `string | { domain, allowPrivateIps: cidr[] }`, the provider forwards each entry unchanged, and its Sandbox SDK floor moves to 1.0.141, the first release that carries the shape.
- Updated dependencies [28735b7]
  - @tangle-network/agent-interface@5.10.10

## 5.0.1

### Patch Changes

- 69f59ea: Prepare canonical native turns against the complete current proxy receipt using the supporting Sandbox SDK floor in peerDependencies. Pin the selected public or private profile revision before prompt, detached dispatch and session admission, preserving legacy prompt behavior.

## 5.0.0

### Major Changes

- c6e5d04: Require Sandbox1.0.111 or newer so canonical declarations cannot silently disappear in an older serializer. This raises the required SDK peer to its1.x line. Forward the existing full profile proxy-secret declaration without lowering its scope or presentation. Preserve legacy stored-name, host-object and all-secret selections, native stored-name selection, explicit raw consent and mapper custody, and expose canonical policy metadata through the existing optional host store.

## 4.5.7

### Patch Changes

- 55d78ef: Accept explicit stored-secret raw-delivery consent alongside host-bound selections. Preserve consent and host custody through custom mapping, reject conflicting delivery modes, keep bare names subject to stored platform policy, and expose the optional provider store only when its SDK supports fenced updates. Fold legacy model routing and credential aliases into canonical model fields before SDK normalization, refusing conflicting or unsupported controls.
- Updated dependencies [55d78ef]
  - @tangle-network/agent-interface@5.10.7

## 4.5.6

### Patch Changes

- 0c74920: Accept stored-secret host bindings through environment creation and lower supported proxySecrets onto Sandbox SecretBinding entries without requiring an unserved receipt protocol. Expose the host secret manager for per-run creation, acknowledged updates when supported, and settlement deletion.
- Updated dependencies [0c74920]
  - @tangle-network/agent-interface@5.10.5

## 4.5.5

### Patch Changes

- cd08cff: Create isolated secret-profile sessions with workspace retention so native process evidence is captured under the normal Sidecar policy.

## 4.5.4

### Patch Changes

- 619777a: Prepare secret-bearing native turns through Sandbox's isolated-session and prelaunch-receipt APIs before stream, detached dispatch or session prompt. Keep bearer values out of persisted session creation and retained request identity. Fresh environments without an authored working directory or SDK Git checkout use the existing SDK create `cwd` field to place all initial inputs, repository setup and later sessions in one `workspace` child; explicit working directories, SDK Git roots, checkpoint restoration and existing environment lookups remain unchanged. Replaying an older create key with a different default working directory can refuse as a changed request; it never relocates the original workspace.

## 4.5.3

### Patch Changes

- 607d8dd: Recover the authoritative control reference from session status when an older Sandbox SDK omits it from an exact reused-dispatch receipt, preserving all original identity and request-digest checks.
- Updated dependencies [ec369ee]
  - @tangle-network/agent-interface@5.10.3

## 4.5.2

### Patch Changes

- 74c9c5f: A run that failed on the harness's exhausted subscription quota (`errorCode: "provider_quota_exhausted"`, as the Sandbox sidecar now reports it) throws `TangleCredentialCapacityError` with `code: "provider_quota_exhausted"`, `reason: "exhausted"`, its `resetAt` and status 429: the same typed refusal the credential owner gives before dispatch, instead of a failed turn carrying only the assistant's text.

## 4.5.1

### Patch Changes

- a10c10e: Raise the `@tangle-network/agent-interface` floor to `^5.10.2` (bounded profile admission, Zod 54404), so an install whose lock still holds an earlier Interface fails instead of resolving silently.

## 4.5.0

### Minor Changes

- 01fcf5a: Admit Sandbox 1.x: the `@tangle-network/sandbox` peer range is `>=0.60.88 <2.0.0`. Sandbox 1.0 ships the 0.69 API, so a consumer on Sandbox 1.x installs this provider without a peer conflict, and later compatible Sandbox 1.x releases need no provider release.

## 4.4.7

### Patch Changes

- 2a85a28: Allow an explicitly ephemeral managed-agent provider to create disposable Sandbox workspaces. Reject retained native-session capture and checkpoint restoration for that provider.

## 4.4.6

### Patch Changes

- 9485ff6: Directory evidence capture records `provenance.sessions[].nativeStore.copyMs`: the wall time of the bounded export that copied the session's native store out of the sandbox, so a consumer can measure native copy against a bar.

## 4.4.5

### Patch Changes

- 7f60b1e: Native session copies ask the Sidecar to leave harness cache and install bytes on the box: `exportRawEvidence` passes `omitContent` with the codex download caches and `.config/opencode/node_modules/`. The list is derived from the same rules that already keep those files as metadata in the capture, and a module-load check refuses a prefix those rules would not keep as metadata. The files stay in the inventory with their metadata. An SDK or Sidecar older than the option sends every byte as before.

## 4.4.4

### Patch Changes

- 3e0a0d8: The provider's `validateProfile` now runs the Sandbox SDK's create-time check of a profile's inline file mounts (`splitInlineProfileFileMounts` + `validateDeferredProfileFileMounts`) before any box exists, and returns a refusal as an `error` issue with the SDK's code and path (`PROFILE_FILE_MOUNT_INVALID` when the SDK gives none). A caller-supplied `validateProfile` still runs and its issues are kept. A coordinator can call it in its spawn preflight and return the refusal to the caller instead of creating boxes that fail at create.

## 4.4.3

### Patch Changes

- 1329f40: Export the evidence workspace as one Sandbox `downloadArchive` stream per top-level directory instead of one listing per directory plus serial 100-file batch reads. Each archive is verified against its SHA-256 receipt and recorded in `provenance.workspace.archives`. A 32 MB workspace exported in 17.7-19.9 s on a live box (4.4.2: 227.9 s). Credential and runtime-owned top-level directories are never archived. Archived entries carry the archive metadata: `modifiedAt` to the second, `accessedAt` null, and directory `sizeBytes` 0.

## 4.4.2

### Patch Changes

- 91ec4fc: Keep Codex caches out of Tangle evidence bytes. Files under a session home's `.codex/plugins/cache`, `.codex/cache/remote_plugin_catalog` and `.codex/cache/codex_apps_tools` keep their path, size and digest with `contentOmitted: "harness-cache"`; Codex downloads them again on start. Session state such as `.codex/sessions` keeps its bytes.

## 4.4.1

### Patch Changes

- 313b352: Keep Tangle evidence captures small. A streamed `message.part.updated` whose text is exactly the part's previous text plus its `delta` keeps the delta and drops the repeated text (`part.textFromDeltas: true`; both retained files declare `partText: "delta-when-text-equals-previous-plus-delta"`), in the session transport file and the native manifest's frames. Files under a harness's `node_modules` keep their inventory metadata (size, digest) with `contentOmitted: "harness-install"` and no bytes. A 1.43 GB Discovery capture was 1.44 GB of repeated part text and 52 MB of OpenCode's installed packages.

## 4.4.0

### Minor Changes

- c50a8ac: Accept `providerOptions.routing` at creation and send it as the Sandbox `backend.routing`, so an environment can pin its Tangle Router providers (`only`), disable fallbacks and require the exact model. Requires `@tangle-network/sandbox` 0.60.88 or later. Routing stays creation-only; the SDK refuses it on a turn.

## 4.3.1

### Patch Changes

- a8adfde: Remove `model.metadata.credentialSource: "cli"` (added in 4.3.0, no consumers). The route for a harness-native model is chosen by its model id: Sandbox runs an `opencode/*` model on OpenCode's own provider in CLI mode with no Router key (agent-container #11534), so a profile needs no credential field for it. `credentialSource` again accepts only `managed` or `subscription`.

## 4.3.0

### Minor Changes

- a88e7dd: An AgentProfile can state `model.metadata.credentialSource: "cli"`: the harness CLI authenticates its own provider, such as OpenCode's keyless free tier (`opencode/glm-5.3-flash-free`). Sandbox creation maps it to OpenCode CLI mode (`backend.model.mode: "cli"` with the profile's provider and model) and sends no model credential; the credential resolvers skip it; a mapped create or prompt that adds a key or a subscription credential to it is refused. Before, a keyless seat could not be written in a profile, and Sandbox placement sent the free model through the Router, which refused it (503 `provider_pricing_unavailable`).

## 4.2.2

### Patch Changes

- ddbd607: Derive HarnessType from its unchanged runtime identity schema. Keep historical IDs independent of executable retirement. Validate native-capture capability lists independently of the client's enum size, retaining known entries when a newer server advertises additional IDs without ever granting unknown execution. Preserve malformed-list rejection and exact selected-harness, protocol and container-proof admission checks.
- b0ec5c8: Preserve a strict unsupported-route credential refusal from command and HTTP resolvers as a typed error without exposing resolver diagnostics. Keep capacity and transient failures on their existing paths.
- Updated dependencies [ddbd607]
  - @tangle-network/agent-interface@5.6.1

## 4.2.1

### Patch Changes

- 8898a98: Accept nullable capability responses from the Sandbox SDK so its client can be passed directly to createTangleProvider. A null response continues to refuse proxy-secret requests before credential resolution or sandbox creation.

## 4.2.0

### Minor Changes

- 2fbbc4a: Add the canonical reference-only proxySecrets declaration, strict matching and metadata schemas, profile identity and materialization evidence, and bounded scope comparisons. Forward declarations through Tangle credential selection and creation, and require live acknowledged custody receipts before retained execution.

### Patch Changes

- Updated dependencies [2fbbc4a]
  - @tangle-network/agent-interface@5.3.0

## 4.1.0

### Minor Changes

- 4660975: Allow directory evidence callers that retain their source through verified durable offload to skip per-file sync of temporary staging files.

## 4.0.0

### Major Changes

- b8f79b3: Keep complete context plans local. Transfer only selected typed content and hash commitments, and verify the same accepted plan digest at the destination. Use `createContextTransferRequest` to project a local plan into the new wire contract. The plan digest algorithm and transfer plan shape change; receivers and consumers must upgrade together, with explicit recovery for earlier operation records.

### Patch Changes

- 66b02e3: Allow a qualified provider to reconstruct the existing destination of an accepted context transfer through get, with its authoritative receipt and exact profile, workspace, and resources. The returned handle can admit only that transfer's first turn. Missing or uncertain receipts never fall back to create, and ordinary lookup remains control-only.
  
  CLI Bridge requires deployment-confirmed attachment support. Tangle, Daytona, E2B and ComputeSDK refuse attachment before credentials or platform calls until their receivers support it. This change does not establish live provider handoff.
- 5f55bcd: Add reference-only portable workspace snapshots to the existing workspace request and an explicit create capability. Requests bind both canonical file manifests and archives, including Git state, to the existing public source lease and policy identities. Embedded file bytes and competing workspace sources are refused.
  
  Adapters without a qualified receiver refuse the request before credentials, allocation or native admission. Provider conformance checks that refusal after reconstruction and requires a restore fixture for advertised support. This contract does not claim a live provider restore until its deployed receiver is qualified.
- Updated dependencies [66b02e3]
- Updated dependencies [5f55bcd]
- Updated dependencies [b8f79b3]
  - @tangle-network/agent-interface@5.0.0

## 3.6.12

### Patch Changes

- Updated dependencies [b0eec83]
  - @tangle-network/agent-interface@4.0.0

## 3.6.11

### Patch Changes

- 26296aa: Throw `TangleDispatchNotAdmittedError` (code `DISPATCH_NOT_ADMITTED`) when Sandbox answers a dispatch with `dispatched: false` and a different execution id, which means another execution owns the session or turn. The error carries `sessionId`, `requestedExecutionId` and `activeExecutionId`. Nothing ran for the request, so a caller can treat it as a refusal before admission instead of an execution of unknown state. A different execution id from a dispatch that ran still throws the untyped error.

## 3.6.10

### Patch Changes

- 5db3529: Reconnect to a stopped sandbox: `get()` now resumes the sandbox before it requires a native capture proof. A stopped sandbox has no container and reports no proof, so the old order refused every reconnect with "Tangle native session capture has no verified current container proof" and never ran the resume.

## 3.6.9

### Patch Changes

- 31e0cbe: Wait for a running sandbox's filesystem incarnation to be ready before reading its selected backend during native reconnect.

## 3.6.8

### Patch Changes

- 1bb1a95: Pass the configured Sandbox readiness timeout to the create request so cold image pulls can finish before the provider waits for a running environment.

## 3.6.7

### Patch Changes

- f25f004: Carry an exact native session resume request through a restored, subscription-backed Tangle environment and refuse mismatched checkpoint or harness bindings before dispatch.
- Updated dependencies [f25f004]
  - @tangle-network/agent-interface@3.1.2

## 3.6.6

### Patch Changes

- dbf0f9e: Preserve bounded Hub approval evidence through the Sandbox-owned terminal projection and omit original terminal payloads from normalized events. Accept current Sandbox backend fields through its canonical normalizer, while preserving native credential intent and excluding turn-only secret values from retained request identity.
- 6846aef: Grant selected Codex native credentials before a retained subscription turn when the serving Sandbox image proves Codex continuation support.

## 3.6.5

### Patch Changes

- 5102476: `fork` no longer pages the whole account to look for a child of a key the handle has not recorded. It creates with the same idempotency key, and Sandbox replays the child it already created for that key. On an account with thousands of sandboxes the search timed out or repeated rows, so a fork answered `unknown`. The same search was removed from `deleteCheckpoint` in #439. A confidential fork, which this provider can only recover, and `lookupFork` still search.

## 3.6.4

### Patch Changes

- Updated dependencies [d3c2f9b]
  - @tangle-network/agent-interface@3.0.0

## 3.6.3

### Patch Changes

- ec1038a: Workspace evidence capture no longer lists every directory below a credential directory. It records the directory as excluded and accounts for its subtree with one complete usage scan, so the inventory still reconciles with the workspace totals. On a served Sandbox workspace a capture fell from 288 list requests and 82–87 s to 13 list and 5 usage requests and 6–7 s, with identical totals.

## 3.6.2

### Patch Changes

- 427a991: Delete a workspace checkpoint without scanning the account's sandbox inventory. A child created from a checkpoint holds a full restore of it, so deleting the checkpoint does not change the child; only Sandbox's last-resort sidecar recreation still names it, and that replay then fails with `SNAPSHOT_NOT_FOUND` (agent-dev-container#9388). The scan paged a listing Sandbox rebuilds on every page; on a busy account it failed, deletion was never attempted, and Runtime kept the source sandbox running after its run settled.

## 3.6.1

### Patch Changes

- 9271876: A native capture of a running turn now stores the events the Sidecar had buffered when the capture started, ending at the replay end marker, instead of following the live turn until it finished. Every 2-minute copy of a live turn previously blocked until the turn ended or the caller timed it out, so a box lost mid-turn kept no copy of its session.

## 3.6.0

### Minor Changes

- f56a8a8: Environment evidence capture accepts `workspace: "none"`, which exports the attributed sessions' native evidence without walking the workspace. A caller can now copy a harness session while its turn is still running, or when the workspace is over the byte bound, without the workspace scan failing the whole capture. On 2026-10-04 one Discovery root failed all 12 capture attempts with "Tangle workspace exceeds evidence byte limit", so its native session was never retained. The provenance records `workspaceScope: "none"` and an incomplete workspace inventory, so a native-only capture is never mistaken for a workspace capture.

## 3.5.2

### Patch Changes

- 19b296a: Resume a suspended sandbox before a native-capture reconnect reads its selected backend. A root turn stalled on an upstream 429 past the platform's idle window came back to a stopped box, and every later `get()` refused with "Tangle native capture requires the current selected backend before reconnect" until the driver exhausted its attempts. `get()` now resumes the stopped box once, waits for it to run, and reads the backend from the new container, so the caller settles the interrupted execution and replaces it once. A backend read that fails while the box is still suspending stays the error's cause, so Runtime classifies it as a transport fault.

## 3.5.1

### Patch Changes

- e97f838: Recover prior caller attribution from retained server admission frames when a native session is reconstructed. Preserve each original control reference and request digest, anchor recovery to the current exact turn, and keep missing or conflicting records explicit in both memory and streaming directory captures.

## 3.5.0

### Minor Changes

- d176bc6: Add bounded directory evidence capture with streamed workspace and native payloads, exact legacy retention manifests, hash-verified consumption, and cleanup on failure. The new capture API requires the maintained Sandbox archive export and does not fall back to aggregate native JSON.

## 3.4.2

### Patch Changes

- 131468c: Keep the creation-selected account on later turns for Codex and Kimi subscription environments.
  Per-turn account selection remains limited to Claude setup tokens; before this change every fresh Codex turn under a resolver failed.

## 3.4.1

### Patch Changes

- 2e90533: Validate terminal summaries independently of cumulative tool history.
  Remove output truncation and preserve native tool arguments and results through existing retained evidence.
  Keep text, identity, usage, and individual event bounds unchanged.

## 3.4.0

### Minor Changes

- Carry exact per-turn AgentProfiles outside bounded provider metadata.
  Preserve mounted payloads, reject conflicting duplicate profiles, and keep native credential preparation from copying the typed profile back into metadata.

### Patch Changes

- Updated dependencies
  - @tangle-network/agent-interface@2.17.0

## 3.3.0

### Minor Changes

- f9a7c9b: Resolve exact-profile subscription credentials for each fresh Claude token turn through durable account-owner bindings and authenticated named grants. Preserve exact execution replay, stable retry identity, session locks across selection, and fail closed on unqualified deployments.

## 3.2.0

### Minor Changes

- 2b1e430: Add a bounded HTTP resolver for remote subscription account owners.
  Preserve exact profile intent, immutable create identity, and the fixed validity deadline.
  Accept only public stored-secret references and keep narrow broker grants separate from Bridge launch credentials.
  
  
  Preserve typed account-capacity metadata across HTTP and command transports. HTTP errors retain only their actual response status, and private diagnostics never enter public errors.

### Patch Changes

- 2faa157: Batch workspace evidence reads with bounded file counts and declared byte sizes.
  Preserve exact file attribution, binary bytes, modes, size/hash checks, aggregate limits, credential exclusions, and native provenance.
  Stop further workspace reads when capture is cancelled.

## 3.1.4

### Patch Changes

- c0c86e9: Retain large workspace files through the Sandbox SDK bounded binary downloader after an explicit JSON size refusal.
  Verify its exact size and SHA-256 receipt while preserving archive limits, credential exclusions, and native-session proof.

## 3.1.3

### Patch Changes

- 1c5d4f0: Use the existing UTF-8 resource payload bound for workspace reads so Runtime can resolve source files beyond 16 KiB without model transcription.
  Keep control-plane paths and oversized file reads bounded.

## 3.1.2

### Patch Changes

- 09868d9: Refuse explicit credential and harness substitutions on exact execution replay without rewriting the admitted request.
- 73b1016: Preserve the selected stored native credential reference on new Provider turns, including detached dispatch, recursive child creation, session prompts, and cold reconnect.
  Refuse account, harness, and credential-channel substitution while keeping admitted replay unchanged.

## 3.1.1

### Patch Changes

- eb393b1: Bind reconstructed workspace capture to the exact admitted control reference. Preserve Runtime artifact identity separately from native session and execution coordinates, including partial pre-harness failure evidence.

## 3.1.0

### Minor Changes

- 66aab07: Honor explicit AgentProfile subscription intent when selecting stored native or API credentials for each exact create identity.
  Grant only the selected stored secret for static and dynamic references, retain its public reference in environment metadata, and reject unsupported native channels before provisioning.
  Keep managed profiles on their managed path, preserve exact profiles and runtime attachments, and refuse credential-source changes on retained environments.

## 3.0.0

### Major Changes

- af3a89b: Remove deployment-wide evidence capability helpers and their client contract. Capture admission uses the selected container proof and exact harness capabilities. Raw evidence and managed process capture remain available.

### Patch Changes

- 812ec45: Qualify required native capture against the selected container instead of fleet-wide inventory.
  Reuse its measured harness capabilities before agent dispatch and reconnect.
  Preserve exact-process and checkpoint receipts, forward capture requirements through environment branching, and retain ambiguous resources for recovery.

## 2.0.0

### Major Changes

- 27b51d3: Retain every original source, attempt, and metadata field across account rotation and reconnect.
  Namespace native files and process streams by source.
  Require Sandbox 0.58.4 for this capture contract.
  Replace the optional scalar process source with the complete source array.

### Patch Changes

- 052e725: Retain the exact Sidecar execution and retry inventory with native session evidence.
  Preserve readable files, process frames, and events from partial captures while reporting incomplete coverage.
  Reject unrelated attempts and unattributed processes before certifying complete evidence.
- 228607c: Preserve the complete raw evidence response in one private manifest, with verified references to binary content.
  Retain unknown metadata and skipped native paths without duplicate source bytes.

## 1.9.2

### Patch Changes

- 05bb15b: Require the selected profile harness in the deployment native-capture admission list before creating a sandbox.
  Keep unprofiled exact-process and checkpoint paths behind the universal capture guarantee.

## 1.9.1

### Patch Changes

- 36101d1: Separate private provider-native identity observations from public session resume updates.
  The Sandbox provider rejects private identity events on its public event stream.
- Updated dependencies [36101d1]
  - @tangle-network/agent-interface@2.15.0

## 1.9.0

### Minor Changes

- 76d3f82: Allow a provider to require native session capture on every Sandbox create, including custom create mappings.

## 1.8.1

### Patch Changes

- a2ceb39: Require the served Sidecar bundle revision in attributed native session evidence.

## 1.8.0

### Minor Changes

- d7d677d: Capture attributed raw session roots and process streams through a generic Sandbox contract, with a pre-create evidence gate and a direct box export for shared workers.
- a5c29d0: Add private content-addressed artifact locators and bounded, attributed Tangle workspace evidence export.

### Patch Changes

- f09e4cb: Preserve native file ownership and timestamps, reconcile process terminal receipts, and bind captured bytes to the running sidecar image digest.
- Updated dependencies [a5c29d0]
  - @tangle-network/agent-interface@2.14.0

## 1.7.0

### Minor Changes

- bcdd9aa: `CreateAgentEnvironmentInput.workspace.checkpoint` starts a new environment from a durable `WorkspaceCheckpointRef`, and `AgentEnvironmentCapabilities.create.workspaceCheckpoint` states that create honors it. The provider restores the checkpoint before create returns or fails the create; the new environment's variables, secrets, egress and runtime attachments come from the create, never from the checkpoint's source. A checkpoint cannot be combined with `repoUrl`.
  
  The Tangle provider restores a checkpoint as a Sandbox snapshot (`fromSnapshot` with its source box), including one whose source box is deleted, and states `create.workspaceCheckpoint: true`. It refuses a checkpoint another provider took, a `mapCreateInput` that drops the restore, and a mapper that restores a snapshot the input did not name.

### Patch Changes

- Updated dependencies [bcdd9aa]
- Updated dependencies [99c2a22]
  - @tangle-network/agent-interface@2.13.0

## 1.6.0

### Minor Changes

- 5a93f65: Bound file-mount and inline-resource content as payload, in bytes, instead of holding it to the control-plane string limit.
  
  `MAX_STRING_LENGTH` (16,384) exists to stop absurd names, identifiers, env values and metadata. It was also governing data: `profile.resources.files[].resource.content` and the inline `tools`, `skills`, `agents`, `commands` and `instructions` resources. An 18 KB Python file was therefore refused, and the refusal arrived after `spawn_worker` had already returned a worker id, so the caller paid for a child it could not equip (agent-sdk#340). Retyping and base64-encoding files through model output, the workaround, corrupted files and destroyed about 21 child runs in one day on 2026-09-17.
  
  Payload now answers to its own bounds, measured with `Buffer.byteLength` so a CJK or emoji file is counted at its UTF-8 weight rather than its UTF-16 code-unit count: `MAX_PAYLOAD_STRING_BYTES` (4 MiB) per string, matching agent-runtime's `SPAWN_RESOURCE_PATH_MAX_BYTES` so a by-path mount the runtime resolves is not then refused here; `MAX_INLINE_PAYLOAD_BYTES` (1 MiB less 8 KiB of request envelope) across the inline resources, which ride the create and profile-priming requests whole and cannot exceed the gateway's 1 MiB cap; and `MAX_TOTAL_PAYLOAD_BYTES` (64 MiB) across the whole value, because a per-string bound multiplies by `MAX_ARRAY_LENGTH`. All three are exported.
  
  A string is payload by its POSITION in the profile, never by a flag on the call, so the same shape reached through `metadata` keeps `MAX_STRING_LENGTH`. `MAX_ARRAY_LENGTH`, `MAX_MAP_ENTRIES`, `MAX_JSON_NODES` and `MAX_JSON_DEPTH` are unchanged and tested against a profile that is now allowed large mounts. A refused mount names its path, its size in bytes, the limit and what to do instead.

### Patch Changes

- Updated dependencies [06b8f6d]
  - @tangle-network/agent-interface@2.10.0

## 1.5.0

### Minor Changes

- 5a21744: A JSON bound refusal is a `JsonBoundError` — `name: "JsonBoundError"`, `code: "JSON_BOUND_VIOLATION"`, with the caller `label` and the whole `JsonBoundViolation` (rule, path, observed, limit) on the error — instead of a plain `Error` that only its message could describe.
  
  The runtime that supervises these environments classifies a failed retained execution from the error's structure, never its message, because this package's messages are not a contract. A bound refusal therefore reached the run journal under the one name reserved for an execution nobody can observe — "requires reconciliation before replacement" — telling the operator to reconcile before retrying when nothing had run and nothing needed reconciling (agent-runtime#1204, exhibit 6: `mech-interp-foundations-glm2-b-20260912a`, 2026-09-12). With a stable `code` the runtime files it as a rejected request at admission or a provider contract violation after, and `disco report` shows which. Messages are unchanged; `JsonBoundError` and its types are exported.

## 1.4.0

### Minor Changes

- 7a5fe31: Offer verified same-session continuation on a retained Tangle session.
  
  The session now implements `contextBoundary` and `continueNative`, and the adapter declares `nativeContinuation: { atomicBoundary: true, requestIdempotency: true }` wherever it declares retained control. The boundary is the executing run's identity; a continuation is verified against exactly that run and refused with `boundary_mismatch` if another turn has moved it. The continued turn is dispatched through the adapter's own prompt path under the operation id as `turnId`, so the sandbox's turn cache and the adapter's operation record together make a retry replay the original result and control reference without a second dispatch, and a changed turn under the same operation id a `conflict`. `admissionControl` is not claimed, because the adapter learns the continued run's identity from the prompt result.
  
  This is the provider half of letting a re-prompted supervisor continue its own conversation instead of starting a fresh one in a new environment (agent-runtime#1246). It is proven without a sandbox in `native-continuation.test.ts`.

### Patch Changes

- 7a5fe31: Deliver a session event that arrives without a stable id instead of ending the stream.
  
  The sidecar stamps an SSE `id:` only on frames that have a replay-buffer position; a frame with no position carries no id by the SSE contract, so a reconnect resumes from the last frame that had one. The adapter refused any id-less frame as a contract violation and ended the whole event stream, which also lost the terminal `done` receipt that carries the execution's token usage. Three long pi turns on 2026-09-15 settled at zero tokens over 846 to 1693 seconds each for this reason. An id-less frame cannot be replayed, so it cannot arrive twice; it is now yielded without dedup and the cursor is left where it was.

## 1.3.2

### Patch Changes

- 957ab9d: Deliver a session event that arrives without a stable id instead of ending the stream.
  
  The sidecar stamps an SSE `id:` only on frames that have a replay-buffer position; a frame with no position carries no id by the SSE contract, so a reconnect resumes from the last frame that had one. The adapter refused any id-less frame as a contract violation and ended the whole event stream, which also lost the terminal `done` receipt that carries the execution's token usage. Three long pi turns on 2026-09-15 settled at zero tokens over 846 to 1693 seconds each for this reason. An id-less frame cannot be replayed, so it cannot arrive twice; it is now yielded without dedup and the cursor is left where it was.

## 1.3.1

### Patch Changes

- 5eb2f6c: Name the value that exceeded a JSON bound instead of throwing "value exceeds its JSON bound".
  
  The error now carries which bound was exceeded, the JSON path to the offending value, its observed size and the limit, and never the value itself, since these payloads carry prompt text. A spawn refused for an oversized inline resource is now diagnosable from the error alone: a 20,872-character inline file against MAX_STRING_LENGTH 16,384 cost a research run all three of its children with nothing to read but the bare sentence.
  
  No bound is widened and acceptance is unchanged, which a differential test pins across 4,013 values against the previous walker.

## 1.3.0

### Minor Changes

- 4943b30: Report an OpenCode execution's running token usage on each step frame, before the terminal receipt.
  Sandbox forwards OpenCode's `step_finish` event with that step's counts, and the adapter now attaches the execution's cumulative total to it as `usage` with `usageMode: "cumulative"`.
  A token reservation can therefore stop an execution while it runs; previously every event before the receipt carried no usage.
  Only streams that start at the execution's first frame report a total, a repeated step counts once, and the terminal receipt is delivered unchanged.

## 1.2.3

### Patch Changes

- 8a7b037: Preserve backend catalog errors before provisioning instead of reporting missing capability support.
  An absent backend still refuses required attachments without creating a sandbox.

## 1.2.2

### Patch Changes

- eb1f49e: Forward an explicitly granted named model credential and endpoint during default Sandbox creation.
  Preserve profiles and runtime attachments, snapshot provider configuration, and refuse ambiguous custom mapping or credential values.

## 1.2.1

### Patch Changes

- ba7a885: Require an `@tangle-network/agent-interface` that bounds a turn prompt as content.
  
  Both packages validate a turn with `AgentTurnInputSchema`, so the agent-interface copy each one
  resolves decides what a turn may contain — not the copy the consumer installed at its own top level.
  agent-interface 2.7.0 moved every `prompt` field off the 16 KiB metadata bound onto the 1 MiB content
  bound, and 2.8.0 made the contract bound constants public. The Tangle provider still declared `^2.6.1`
  and the CLI bridge `^2.4.0`, so a consumer whose lockfile already held an older entry kept validating
  turns against the metadata bound on a stack whose manifests said the bug was fixed.
  
  The Tangle provider now requires `^2.8.0`, because it also imports the contract bounds that became
  public there. The CLI bridge requires `^2.7.0`, the release that changed the bound it validates with.
  `resolved-interface-floor.test.ts` fails when the Tangle provider resolves an agent-interface below
  its declared floor, when the declared floor is below the release its validation needs, or when the
  resolved copy refuses a prompt larger than the metadata bound.

## 1.2.0

### Minor Changes

- dc6a503: Transport runtime MCP attachments through Sandbox create and turn requests without changing the authored profile.
  Validate backend support before provisioning and reject attachment conflicts or mapper loss.
  Require Sandbox SDK 0.39.0 for the maintained attachment transport.

## 1.1.8

### Patch Changes

- f8f4548: Separate workspace metadata encoding and durable recovery from operation handling.
  Reuse the canonical attestation codec and shared identifier validation without changing the public provider contract.

## 1.1.7

### Patch Changes

- Accept complete Sandbox tool output and assistant text within the shared bounded event-content contract.
  Validate the complete frame's serialized UTF-8 size while retaining identifier, usage metadata, and structural limits.
  This fixes stream failures caused by applying a 16 KiB metadata string limit to backend content.
- Updated dependencies
  - @tangle-network/agent-interface@2.6.1

## 1.1.6

### Patch Changes

- 2f6c186: Require materialization coverage for all model token ceilings and add explicit per-turn event usage aggregation semantics.
  Tangle marks terminal usage totals as cumulative and preserves explicit usage modes.
  Direct sandbox adapters reject unsupported keyed creation before provisioning instead of relying on process-local retry state.
- Updated dependencies [2f6c186]
- Updated dependencies [f890c89]
  - @tangle-network/agent-interface@2.4.0

## 1.1.5

### Patch Changes

- 8a1b261: The default create mapping uses the inline profile's harness when the caller and provider declare no backend override.
  Custom mappers retain control of the Sandbox options.
  Created environment capabilities use the mapped backend.
  Tangle snapshots create requests and mapped options before asynchronous work.
- 8a1b261: Bind keyed environment creation and its idempotency digest to one immutable canonical JSON snapshot.
  Unkeyed creates retain opaque provider-native values for custom mappers.
- Updated dependencies [8a1b261]
  - @tangle-network/agent-interface@2.3.1

## 1.1.4

### Patch Changes

- 92526ff: Send attached terminal input, resize, and close operations directly through the authenticated terminal connection.
  Keep separate control validation for attach, prompt, and stop operations.
  Permit stale terminal handles to close their own socket without changing the running process.

## 1.1.3

### Patch Changes

- ae8ede9: Recover a live checkpoint from its owner-scoped operation record when snapshot inventory omits provider marker tags.
  Never revive a deleted snapshot from a stale durable operation record.

## 1.1.2

### Patch Changes

- 10efdb9: Bind confidential workspace evidence to its requested TEE and persistence requirements.
  Refuse new Tangle confidential workspace forks until the deployed job can carry snapshot restore and sealed-persistence inputs.
- Updated dependencies [10efdb9]
  - @tangle-network/agent-interface@2.3.0

## 1.1.1

### Patch Changes

- 5f08e0e: Destroy a Tangle environment once, however many owners end it.
  
  One environment has more than one owner of its end: a runtime that destroys on settle and then tears its executor down calls `destroy()` twice for the same box. The platform refuses the second `DELETE` with "A sandbox lifecycle operation is already in progress" while the first delete's cleanup still holds that sandbox's lifecycle lease. Because the second destroy runs inside a caller's `finally`, its throw replaced the run's own outcome, and a completed agent turn was reported as a failed one at zero tokens.
  
  `destroy()` now answers once per environment handle and every later caller joins that answer, for both the streaming environment and the exact-process one, which reaches the same guarded route. This is not a retry and hides no platform error: a delete that fails is not remembered, so the next caller issues a real one.
  
  The header of `tangle-readiness.ts` is corrected with it. It claimed the readiness wait addressed this same error; the measurement withdraws that. The platform guards exactly three routes with the lifecycle lease — resume, stop and delete — and the route a prompt takes is not one of them, so no readiness wait could have prevented it.
  
  Measured 2026-09-01 (#280): 2 of 2 provider-seam runs lost a completed turn this way. On a live box, two concurrent deletes returned one 200 `destroyed` and one 409.

## 1.1.0

### Minor Changes

- 646270c: Carry an egress policy and a billing owner on the generic environment create input.
  
  `CreateAgentEnvironmentInput` gains `egress` and `billingOwner`, and `AgentEnvironmentCapabilities` gains an optional `create` document that names the egress modes a provider accepts and whether it carries a billing owner. Each member of that document is itself optional and the block must state at least one, so a provider that takes a billing owner but no caller-controlled egress says exactly that instead of advertising a mode it does not accept. A provider that cannot satisfy the requested mode must fail the create rather than weaken or widen the policy, and a strict allowlist entry that matches no host is rejected rather than trimmed.
  
  The Tangle provider maps both fields onto `CreateSandboxOptions.egressPolicy` and `CreateSandboxOptions.billingOwnerId`, and refuses a domain list outside `strict` mode instead of sending one Sandbox ignores. Callers no longer need a private `mapCreateInput` or a `SandboxClient` wrapper to reach either field.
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

## 1.0.2

### Patch Changes

- d79b976: Restore Tangle workspace forks from checkpoint snapshots so durable file state survives branching.

## 1.0.1

### Patch Changes

- 9bf2e9a: Recover fork children when Sandbox operation results omit their creation timestamp.

## 1.0.0

### Major Changes

- 8b87e06: Replace ambiguous workspace cwd strings with explicitly based repository or host path references.
  Advertise supported cwd bases in provider capability documents.

### Patch Changes

- Updated dependencies [8b87e06]
  - @tangle-network/agent-interface@2.0.0

## 0.14.5

### Patch Changes

- Forward each interaction's inner runner binding to the Sandbox deployment.
- Keep `awaiting_interaction` runs reconnectable instead of treating them as terminal failures.
- Recover exact checkpoint and fork timestamps from durable operation results after restart.
- Forward the portable workspace working directory to Sandbox and preserve it across keyed retries.
- Refresh release evidence against the current Bridge and Sandbox control contracts.
- Updated dependencies
  - @tangle-network/agent-interface@1.9.1

## 0.14.4

### Patch Changes

- b9c6441: Require Sandbox 0.34.4 or newer for exact interactive terminal attachment.
  Sandbox 0.34.4 preserves the runtime receiver while reading terminal metadata.

## 0.14.3

### Patch Changes

- 6451a40: Preserve each bounded Sandbox HTTP status and service error code in provider failure reasons.

## 0.14.2

### Patch Changes

- b0b718e: Use the Sandbox exact interactive handle for start, control, terminal attach, prompt, status, and stop operations.
  Replay an exited interactive session after its write lease expires without changing its identity.
  Reconstruct control-bound Sandbox handles from persisted claims before interactive mutations.
  Recover a fork child by exact identifier when its first acknowledgement omits durable provider metadata.
  Remove only a confirmed-new child when the platform cannot preserve its recovery marker.

## 0.14.1

### Patch Changes

- ab7945c: Use a bounded canonical base64url TEE quote that fits the shared attestation contract.
- Updated dependencies [ab7945c]
  - @tangle-network/agent-interface@1.7.1

## 0.14.0

### Minor Changes

- 19e8678: Implement managed Sandbox workspace checkpoint and fork operations with durable recovery, dependency-safe cleanup, and fail-closed TEE attestation verification.

  The Tangle provider now requires `@tangle-network/sandbox` 0.33.1 or newer.

### Patch Changes

- Updated dependencies [19e8678]
  - @tangle-network/agent-interface@1.7.0

## 0.13.3

### Patch Changes

- 99bb7e0: Accept the Sandbox SDK interaction field when an exact result has no pending interaction.

## 0.13.2

### Patch Changes

- 6397cbb: Add `deepFreeze` to `@tangle-network/agent-interface`.
  It owns the rule that a validated value handed to a caller must not be writable afterwards, and it skips a value it has already visited so a self-referring value is frozen once instead of recursing until the stack runs out.

  `snapshotAgentProfile`, `parseCertifiedContext`, the Tangle adapter's capability document, and the Tangle adapter's environment metadata snapshot now call it instead of keeping a private copy each.
  Two of those copies had no such guard and exhausted the stack on a value that referred to itself.

- Updated dependencies [22070e6]
- Updated dependencies [e04c96c]
- Updated dependencies [6397cbb]
- Updated dependencies [655a60f]
- Updated dependencies [a0d7d70]
  - @tangle-network/agent-interface@1.5.0

## 0.13.1

### Patch Changes

- c1ca2fc: Report the `AgentEnvironment.creation` verdict: the Tangle provider maps the platform create receipt, the CLI Bridge provider states `created` for the call that builds the environment handle, and the provider conformance rejects a same-key replay that claims it created the environment.
- Updated dependencies [c1ca2fc]
  - @tangle-network/agent-interface@1.4.0

## 0.13.0

### Minor Changes

- bbc9b2e: Narrow provider interaction capabilities from the Sandbox backend catalog.

## 0.12.3

### Patch Changes

- b594b96: Define and enforce canonical idempotency for generic environment creation.
- Updated dependencies [b594b96]
- Updated dependencies [249611e]
  - @tangle-network/agent-interface@1.0.1

## 0.12.2

### Patch Changes

- Updated dependencies [ca3901d]
  - @tangle-network/agent-interface@1.0.0

## 0.12.1

### Patch Changes

- 09a4304: Reject mismatched or replaced Tangle interactive processes before control, status, or terminal operations.
  Test providers whose launch reserves the first control generation.

## 0.12.0

### Minor Changes

- 5b99d49: Implement the exact Agent Interface 0.56 native interactive session contract.

  Bind sessions to canonical provider receipts, replay-safe control claims, typed prompt and stop commands, and claim-bound terminal mutations.

## 0.11.4

### Patch Changes

- Updated dependencies [4245a0b]
  - @tangle-network/agent-interface@0.56.0

## 0.11.3

### Patch Changes

- Updated dependencies [986ef57]
  - @tangle-network/agent-interface@0.55.0

## 0.11.2

### Patch Changes

- 8537e54: Report a cancelled Tangle run as `cancelled` on the event stream.

  `statusFromSandboxValue` mapped `cancelled` to `failed`, so a caller cancellation
  and a run error reached the consumer as one state. The session status surface
  already keeps them apart, so the same cancellation rendered differently
  depending on which surface a consumer read, and differently again from an
  identically cancelled CLI Bridge run.

  The local `CanonicalStatus` union is replaced by `StreamStatus` from
  `@tangle-network/agent-interface`. The duplicate union is what let the two
  contracts drift: a widening of the shared type could not reach this file.

## 0.11.1

### Patch Changes

- Updated dependencies [d7be4d4]
  - @tangle-network/agent-interface@0.54.0

## 0.11.0

### Minor Changes

- 5ab7e8c: Carry strict per-turn interaction requests from the shared interface to Sandbox backend prompt options.

### Patch Changes

- Updated dependencies [5ab7e8c]
  - @tangle-network/agent-interface@0.53.0

## 0.10.0

### Minor Changes

- e2d6933: Answer an exact interaction through the Tangle provider.

  `respondToInteraction` is offered on a Tangle environment and on a session
  handle. It takes the canonical `InteractionResponseCommand` and returns the
  canonical `InteractionAcknowledgement`, carrying the deployment's own durable
  result: a repeated command reads as `already_resolved_same`, and a different
  answer for a recorded ask reads as `already_resolved_different` with the
  recorded digest named. A refusal is never reported as a success, and a
  response the deployment records without confirming delivery is reported as
  `transport_failure` rather than `accepted`.

  The command carries only the answer the caller supplied. An answer that omits
  a field the outstanding ask requires is refused with that field named, so no
  value is invented for a question the caller did not answer.

  The `interactions` capability is claimed only when the connected deployment
  reports `interactions.responseDedupe`, because the adapter keeps no record of
  its own and every replay answer comes from the deployment. An absent flag, a
  `null` capability document, and an unreadable one all claim nothing.

  The `@tangle-network/sandbox` peer floor moves to `>=0.23.0 <1.0.0`.
  `session.respondToInteraction` first shipped in 0.23.0. The adapter
  feature-detects it, so an older SDK claims no interactions; the floor stands
  because the earlier answer path resolves the session's first outstanding
  question rather than the one a response names, and this adapter never falls
  back to it.

- 18dd3ce: Wire the Tangle provider to the observation and interactive-terminal contracts.

  `environment.observe()` returns the normalized observation over the Sandbox SDK: provider and session identity, lifecycle with its scheduled retirement, the credential-free runtime endpoint, verified placement, requested and effective compute shape, current and peak memory use, the newest execution's token usage and cost, GPU-lease compute billing, and the account plan, credits, quota, and billing period.
  Each surface carries its freshness state, so a value Sandbox does not report is visibly absent instead of arriving as a measured zero.
  Sandbox states no effective CPU or disk, no CPU utilization, and no per-sandbox container compute cost, so those surfaces report `unavailable` with the reason.

  `environment.attachTerminal()` and `environment.terminal()` bind the sandbox terminal WebSocket: attach and reattach, ordered output with an exclusive replay cursor, input, resize, detach, and close, each bound to its parent execution and to a fail-closed expiry.

  Both capability blocks are claimed only where a concrete source backs them, and the create call now sends the compute shape Sandbox reads (`cpuCores`, `memoryMB`, `diskGB`, `accelerator`) instead of passing the contract's field names through unchanged.

  A transport failure never reaches a payload as its own message, because the Sandbox SDK states the request URL there and that URL can carry a credential.
  Each degraded surface names the read that failed and a structured cause: an HTTP status, an error code, or an abort.
  Each surface is also held to its own schema, so one value the contract refuses degrades that surface alone instead of destroying the observation beside it.
  The observation subject names only the provider and the environment id, which both a create handle and a handle rebuilt by id can produce, so the two bind to each other.
  A detached or dropped terminal socket makes its reference unusable, a reattach closes the socket it replaces, and the terminal states the replay cursors it can serve.

### Patch Changes

- 45cb44f: Report a cancelled Tangle run as `cancelled` on the event stream.

  `statusFromSandboxValue` mapped `cancelled` to `failed`, so a caller cancellation
  and a run error reached the consumer as one state. The session status surface
  already keeps them apart, so the same cancellation rendered differently
  depending on which surface a consumer read, and differently again from an
  identically cancelled CLI Bridge run.

  The local `CanonicalStatus` union is replaced by `StreamStatus` from
  `@tangle-network/agent-interface`. The duplicate union is what let the two
  contracts drift: a widening of the shared type could not reach this file.

- 8697c59: Bind a Sandbox event's session identity to the field position that carried it.
  The run-frame position (`data.sessionId`/`data.sessionID`) holds the
  harness-native session id on `session.updated`, so a stream-bound iterator keeps
  it as content and it reaches the normalized event with the frame's title and
  time. The envelope position (`properties`, `properties.info`,
  `properties.part`) holds the runtime session id and is compared to the expected
  session id on every frame, including a `session.updated` frame that fills both
  positions.

  Session-bus frames that carry their session id only inside `properties.part`
  now pass identity binding. A session surface opened without an exact execution
  id reads that bus, and `message.part.updated` puts the id in no other position,
  so every part frame on that lane was refused. The part position is read only on
  a frame type whose part the sidecar rewrites. A `raw` frame carries a backend
  event the sidecar does not shape, so its payload stays opaque to the identity
  read.

  Every check that compares a session id compares each position the frame fills,
  not a single precedence winner. This holds for the expected-session check, for a
  supplied `normalized` block, and for the connection marker of a session stream.

  Scope of the other identity rules this adds, by the shape each applies to:

  - The envelope rule engages on the session bus, which serves envelope frames.
    The run/stream lane and the execution replay lane serve flat run frames, so on
    those lanes the rule refuses only a frame that fills both positions. Neither
    lane emits that shape, so the rule adds no refusal to their current traffic.
  - A frame whose id aliases disagree is refused. Previously the first alias won
    and the rest went unread.
  - A supplied `normalized` block that names a session the frame's own positions
    do not carry is refused. Previously the block was returned unread. The block
    names no field position of its own, so it cannot say which position it
    repeats. A frame whose positions name two sessions therefore supplies no
    block.
  - A frame that omits its executionId or sessionId off an iterator that is not
    stream-bound now reports that absence, rather than reporting the mismatch of a
    value it never carried.

- 18dd3ce: Hold the Tangle terminal to its replay window, its attach result, and its registry lifetime.

  `events()` called with no cursor now starts at the oldest frame the log still retains, resolved when the read begins.
  It previously started at cursor 0, which the log refuses once the bounded buffer has evicted an output frame, so a consumer that held no cursor was locked out of a terminal it had just attached.
  A cursor the consumer names is still refused when its successors were evicted, because the consumer believes it received the frames that gap would drop.

  `attachTerminal()` now reads the ready acknowledgement inside a guard and reports a failed read as `unknown` with the structured cause.
  The Sandbox stream exposes `ready` as an accessor that throws before the runtime acknowledges, so an unguarded read replaced the attach result with a raw transport error and abandoned the socket the attach had opened.
  That error states the request URL, and the URL can carry a credential, so the result names the read and the cause instead.

  A terminal handle now releases its registry entry when it detaches or closes, so a long-lived provider does not retain every terminal it ever attached.
  A handle releases only the entry built on its own socket, so a stale handle cannot evict the terminal a later attach installed.

- Updated dependencies [c4e1978]
- Updated dependencies [18dd3ce]
  - @tangle-network/agent-interface@0.52.0

## 0.9.0

### Minor Changes

- 3cdb9d4: Expose detached environment metadata and preserve a recursively frozen Sandbox metadata snapshot in the Tangle provider.

### Patch Changes

- Updated dependencies [3cdb9d4]
  - @tangle-network/agent-interface@0.51.0

## 0.8.0

### Minor Changes

- bdb076b: Derive retained control from deployment capability discovery, and publish the result on the environment.

  Composing an environment now calls `box.capabilities()` once and takes every deployment-decided claim from that document instead of from the linked Sandbox SDK's method surface.
  The narrowed document is published as `environment.capabilities`, which is the document to read before offering an operation: the operations an environment exposes match it exactly, while `provider.capabilities()` states the adapter's ceiling before any sandbox exists.

  Every flag the capability document carries now gates the claims it backs.
  `streaming.detach` and `streaming.turnIdempotency` need `dispatch.runControlRef` with `dispatch.executionIdOnAdmission`; `streaming.replay` needs `runs.eventReplay`; `sessions.continue`, `retainedControl`, and `session.cancelRun` need those plus `cancel.canonicalRunCancellation`, `cancel.digestBound`, `cancel.idempotent`, and `runs.executionScopedStatus`.
  Detached dispatch also needs a session handle, because a detached run is reachable only through one.

  Four inputs claim nothing: an SDK older than 0.22.0, a sandbox that is not running, a `null` document, and a capability read that fails.
  Such environments omit `dispatch` and `session`.
  A document that leaves a flag unset drops the claims that flag gates and keeps the rest, so it can still carry `streaming.detach` and `streaming.replay`.
  A failed read no longer fails `create()` and no longer deletes the sandbox a cold provision has already paid for; it claims nothing and reports the failure on the warning channel.

### Patch Changes

- Updated dependencies [bdb076b]
  - @tangle-network/agent-interface@0.50.0

## 0.7.3

### Patch Changes

- b4b9f3d: Accept harness-native session identifiers on execution-bound session update events.
  Normalize absent optional Sandbox result fields before strict JSON validation.

## 0.7.2

### Patch Changes

- Updated dependencies [a47e59e]
- Updated dependencies [d93bac3]
  - @tangle-network/agent-interface@0.49.0

## 0.7.1

### Patch Changes

- Updated dependencies [c9856a0]
  - @tangle-network/agent-interface@0.48.0

## 0.7.0

### Minor Changes

- 4346f58: Derive Tangle capability claims from probed facts.

  One narrowing core produces the capability document for the provider and for each sandbox.
  The provider claims retainedControl only when a lazy probe of the linked SDK surface proves dispatchPrompt, session, and cancelRun, and the client exposes get for reconstruction; an unproven client fails closed before any sandbox is created.
  SandboxClientLike documents an optional fetch member: retained control requires an SDK-backed client, and object-spread wrappers lose it.
  Each sandbox narrows the declared document from its own measured facts, so a capable sandbox keeps retained control under a wrapper client.
  Session status bound to an exact control reference reports unknown unless the payload names that execution; queued sessions map to pending.
  Removed: the TanglePromptOptions export (use PromptOptions from @tangle-network/sandbox) and SandboxInstanceLike.checkpoint/fork with the unreachable environment checkpoint and fork methods.
  Requires @tangle-network/sandbox >=0.19.6.

## 0.6.3

### Patch Changes

- 2c93c67: Add retry-safe retained-run cancellation, exact result identity metadata, and capability checks for Sandbox sessions.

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

## 0.5.1

### Patch Changes

- Updated dependencies [d8020a5]
  - @tangle-network/agent-interface@0.45.0

## 0.5.0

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

## 0.4.11

### Patch Changes

- Updated dependencies [682814e]
  - @tangle-network/agent-interface@0.43.1

## 0.4.10

### Patch Changes

- Updated dependencies [7000e82]
  - @tangle-network/agent-interface@0.43.0

## 0.4.9

### Patch Changes

- Updated dependencies [f681bb0]
  - @tangle-network/agent-interface@0.42.1

## 0.4.8

### Patch Changes

- Updated dependencies [cece8b3]
  - @tangle-network/agent-interface@0.42.0

## 0.4.7

### Patch Changes

- 7011e7e: Add provider-neutral durable run references, strictly validated capabilities and replayable event envelopes, scope-bound interaction acknowledgements, request-bound portable context transfer with enforced token limits and provider-confirmed fresh sessions, retry-safe native continuation, and recoverable workspace branching contracts.
  Keep the original SDK adapter interaction method source-compatible and add a separate durable command method.

  Add reusable conformance checks for detached competing-run isolation, every interaction acknowledgement outcome, real over-limit planning, cross-request rejection, context receipts, retry conflicts, continuation boundaries, workspace operation recovery, dependency-ordered cleanup, absent disabled operations, and combined operation/cleanup failures.

  Add exact session and immutable execution control references to detached and reconstructed Tangle sessions, bind result, replay, and cancel to that exact execution, validate capability and Sandbox result data, omit disabled methods, adapt inclusive Sandbox replay to exclusive cursors, reject unproven or mismatched receipts without advancing local state, and fail explicitly for unsupported context inputs.
  Pack and test the Tangle provider together with the interface, testkit, and public Sandbox 0.17.0 dependency.

- Updated dependencies [7011e7e]
- Updated dependencies [32acb32]
  - @tangle-network/agent-interface@0.41.0

## 0.4.6

### Patch Changes

- Updated dependencies [886666b]
  - @tangle-network/agent-interface@0.40.0

## 0.4.5

### Patch Changes

- Updated dependencies [7c68070]
- Updated dependencies [dfec816]
  - @tangle-network/agent-interface@0.39.0

## 0.4.4

### Patch Changes

- Updated dependencies [71d3391]
  - @tangle-network/agent-interface@0.38.0

## 0.4.3

### Patch Changes

- Updated dependencies [6ebe9d2]
  - @tangle-network/agent-interface@0.37.0

## 0.4.2

### Patch Changes

- Updated dependencies [c8da041]
  - @tangle-network/agent-interface@0.36.0

## 0.4.1

### Patch Changes

- Updated dependencies [0660698]
- Updated dependencies [87bae75]
  - @tangle-network/agent-interface@0.35.0

## 0.4.0

### Minor Changes

- dda1a39: Require Sandbox 0.13 and map its session interruption API to agent session cancellation.

## 0.3.5

### Patch Changes

- Accept the Sandbox SDK's file-write receipt while preserving the provider contract's `Promise<void>` write method.

## 0.3.4

### Patch Changes

- 365efe8: Forward environment creation abort signals to the Tangle Sandbox client.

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
