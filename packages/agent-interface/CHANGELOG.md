# @tangle-network/agent-interface

## 5.10.72

### Patch Changes

- a45d008: Closing a cli-bridge environment no longer fails when the Bridge cannot prove that an agent stopped. `environment.destroy()` finishes its clean-up and resolves with `{ agentMayStillBeRunning: [...] }`, the exact runs that may still be running. A run counts as stopped only when the Bridge says how it ended.
  
  This is a major version of the provider because a caller that ignores the answer takes the environment for gone. Before you move to it, use an agent-runtime that reads the answer: 18.0.0 or later.
  
  Cancelling a single run still fails without proof, now also when the run's end is unknown or the Bridge has no record of it. So does leaving `environment.stream()` early (`break`) when the run ends as unknown; the close afterwards names the run. The answer has a new type, `AgentEnvironmentDestroyResult`, and `AgentEnvironment.destroy` returns `Promise<void | AgentEnvironmentDestroyResult>`.
  
  Callers read the answer of `destroy()`: while `agentMayStillBeRunning` is not empty, the environment must not be treated as gone. Two more places follow the same rule for a run that ended without proof (`terminal` with the status `unknown`):
  
  - `closeExactCliBridgeSession` still closes the session of such a run and then fails with the new `CliBridgeSessionCloseUnprovenError`, whose `controlRef` names the run. It returned as if the agent had stopped. Repeating the call answers the same. Start no second run of that work before someone has looked.
  - Reading such a run again, as `session.events()` does after a restart, fails at the end of its stream. It could report a completed turn, or a safely cancelled one. Resuming `environment.stream()` with `lastEventId` after the run was reported as cancelled now asks how it ended. A proven cancel ends the stream cleanly. An unknown end fails the same way, and the close still names the run. Both readers also fail when the Bridge still calls the run active after 30 seconds. That is not an end: read again from the same event.
  
  An environment rebuilt by another process cancels nothing and names no run when closed; ask `session.status()`.

## 5.10.71

### Patch Changes

- cb432f6: The profile guide says that its example connects to DeepWiki, a public service, and when to leave it out.
- 71e65f5: Carry a structured result that is larger than the bounds of `value`. A receipt may hold `value_json`, the JSON text of the object, in place of `value`. Parse either one with `agentStructuredOutputResultSchema`, which returns the digest and the whole value. `agentStructuredOutputReceiptSchema` is unchanged. The Tangle provider accepts both forms and passes the receipt on as it came.

## 5.10.70

### Patch Changes

- b41bbeb: Token usage of a CLI Bridge run now reads the same while it runs, in its result and after a reconnect. When a model call in a retained session reported only part of its tokens, the run showed the sum of the other calls as if it were complete. It now shows the usage as unknown, and `metadata.provider_usage` keeps every counter the Bridge reported. An estimated count carries `tokensKnown: false`. `observe()` withdraws a total that turned out to be incomplete. A retained session's result also names its number of model requests.
  
  An environment observation and a child task accept usage marked `tokensKnown: false`, as a turn result already did. `createExecutionUsageLog()` in agent-interface is the one record of an execution's measured usage that both providers use.

## 5.10.69

### Patch Changes

- b7bda98: `AgentEnvironment.wake` now says that the environment has to be read again with the provider's `get` before its next turn. One that was read while it slept may lack `dispatch`, `session` and others for good.
  
  The Tangle provider's `get` now returns a sleeping sandbox that runs on a subscription credential. It threw before, so a process that restarted could not wake the sandbox.

## 5.10.68

### Patch Changes

- a5d6b1b: `CanonicalStreamEventSchema` refuses a `background` event whose `child` ended or was updated before it started, or is its own parent. `child-task` events already follow the same rules.
- 1c3cb80: An environment can now offer `sleep` and `wake`: stop its computer with the files kept, and start it again under the same id. Both are optional, and a provider offers both or neither. Agent Runtime uses the pair to let a worker wait for its payer's money.
  
  `sleep` returns `{ filesystemId }`, the name of the files. Store it and pass it to `wake`, also after a restart of your process. `wake` returns `{ files, filesystemId }`: `same`, or `restored` when the provider rebuilt the computer from a backup of this environment, so that files outside the home directory may be missing. With any other files, or when the provider does not name them, it rejects with an `EnvironmentProviderError` of code `conflict`, which is not retryable.
  
  The Tangle provider stops and resumes the sandbox, which accrues no compute charge while it is stopped. It keeps the files at least 30 days by default, or as long as `deleteAfterStoppedMs` says.

## 5.10.67

### Patch Changes

- d8a3623: `CanonicalStreamEventSchema` and `RuntimeEventEnvelopeSchema` now accept the `usage`, `todo`, `compaction` and `background` events that `StreamEvent` already names. Before, they refused all four, so such an event could not be recorded or replayed. A `background` event can also carry `toolCallId` and `child`: its kind, parent, name, model, session, turn and times, and whether it is still observed. Update every reader before a provider sends one of the four in a canonical envelope: an earlier version still refuses it.
- 61774f0: A document refused as "must be finite, acyclic RFC 8785 JSON" now says where and why, such as `(at $.3.0: a string of 512 characters, half a character at 511)`. It names no key and no value.

## 5.10.66

### Patch Changes

- 9ff995e: `docs/agent-profile.md` explains how to write an `AgentProfile`: a whole example, the field for each part of an agent, how to ask what a harness takes, and the three common mistakes. It ships with the package.

## 5.10.65

### Patch Changes

- cacbd60: `HarnessType` names `antigravity`, Google's Antigravity CLI (`agy`). It takes no reasoning level until one is read from the program.
- a876606: `HarnessType` names `bionic`, LM Studio's Bionic agent. It takes no reasoning level until one is read from the program.

## 5.10.64

### Patch Changes

- df356d6: `harnessModes` names the ways of working one coding agent has beside its reasoning levels, and the models it has them on: Claude Code's Ultracode, Codex's Ultra and Codex's Persistent. `harnessModesFor(model)` lists them for a picker, and `withHarnessMode` turns one on in a profile.

## 5.10.63

### Patch Changes

- 09adbcc: The table of reasoning levels says what Qwen Code sends for its top one: `max` for the GPT models it knows to take it, `xhigh` for any other.

## 5.10.62

### Patch Changes

- 15d69ad: Qwen Code and the ACP backend's default agent, Hermes, take a reasoning level, and the table of levels now says which.

## 5.10.61

### Patch Changes

- d22dc72: Gemini CLI and Cursor join the table of reasoning levels, and a level above a CLI's highest runs as its highest.

## 5.10.60

### Patch Changes

- b99685b: Grok takes the level its model lists, and goose offers a level only for the models it sends one for.

## 5.10.59

### Patch Changes

- 59fa2cb: `parseSeatSpec` and a profile's `seats` refuse a reasoning depth on a model whose thinking is only on or off, such as `kimi/moonshot/kimi-k2.6@xhigh`, on every harness. `seatHonorsEffort(harness, effort, model)` is that check. 5.10.58 was never published: its packed-package check found that such a seat had become valid.

## 5.10.58

### Patch Changes

- 49d145b: One table says which reasoning levels each coding agent and each model takes. `harnessEfforts` holds the control, the exact token per level and the CLI version it was read from; `modelEffortRules` and `findModelEfforts` hold the levels each vendor documents for Claude, GPT, Gemini, GLM, Kimi, DeepSeek, Qwen, Grok and MiniMax; `reasoningCell(harness, effort, model)` joins them: whether the pair takes the level, the token the process receives, and the level the model runs at.
  
  - `reasoningEffortsFor(harness, { id })` offers only the levels both the agent and the model take. Without an `id` it answers as before.
  - `nativeReasoningControl` now names tokens for amp, factory-droids, grok, github-copilot, hermes, nanocode, goose and deepseek-harness. They answered `null`, so a caller that forwarded the portable level sent `ultracode`, which amp, droid and copilot refuse and goose ignores.
  - kimi-code answers Kimi 2.6.3's `thinking.effort` values (`off`, `low` to `max`, or `on` for a model without levels) in place of `--thinking` and `--no-thinking`, flags it no longer has.
  - codex answers `max` in place of `ultra` for a model that is not OpenAI's: Codex runs `ultra` as `medium` for a model outside its own catalog.
  - `harnessHonorsEffort` is false for gemini, qwen-code, cursor, exo and cli-base, whose launchers drive no effort control, and true for amp, factory-droids and hermes. `harnessReasoningEfforts` answers `["none"]` for an agent that takes no level.
  - `ProfileKbModel.nativeEfforts` is gone; the model table owns those mappings.

## 5.10.57

### Patch Changes

- 7297b4e: Send the Max reasoning setting as `max` on OpenCode for DeepSeek V4 Pro, V4 Flash and the hosted V4.1 Flash model IDs. DeepSeek treats `xhigh` as High.

## 5.10.56

### Patch Changes

- de76bc7: `HarnessType` gains `github-copilot`, `qwen-code`, `deepseek-harness` and `goose`, appended after the existing ids, each with its display name (GitHub Copilot CLI, Qwen Code, DeepSeek Harness, goose). Existing ids are unchanged.
  
  The Tangle provider refuses a profile whose harness the Sandbox cannot host with `TangleHarnessNotHostableError` (`code: "harness_not_hostable"`, a caller failure), before the profile is handed to the Sandbox. The hostable set is checked against the Sandbox SDK's profile type in both directions.

## 5.10.55

### Patch Changes

- d9c39b9: `StreamEvent` gains four arms so every driver reports live usage, todo lists, compaction and background work in one event type: `usage` (harness-reported token counters, absent when unknown, with `scope` and `estimated: false`), `todo` (the whole list with per-item status), `compaction` (`started` or `completed`, optional summary) and `background` (`id`, `kind`, `status`). Existing arms are unchanged.

## 5.10.54

### Patch Changes

- cbe313d: Expose optional model send budget reads and close operations on attached environments. Tangle validates the issuer's receipt on each call and preserves outstanding sends and unknown charges.

## 5.10.53

### Patch Changes

- 4e38bc8: Use the built-in SHA-256 implementation on supported Node versions for small candidate records. Keep the same canonical bytes, portable fallback and streaming path for large records.
- f06be72: Forward an explicit model send budget on a subscription environment. A provider can advertise this create capability only when it can verify the authorization against the sandbox's current proxy receipt. A reconnect checks the ledger again.

## 5.10.52

### Patch Changes

- 8bc8d56: An agent profile can request the final assistant message with `outputText: true`. Profile comparisons and execution receipts track this choice. A profile can select only one of final text, native structured output and file output.

## 5.10.51

### Patch Changes

- d67fc73: Carry an estimated cost as an estimate. `TokenUsage` gains `costStatus` (`known`, `estimated` or `unknown`) and `estimatedCost`; `cost` stays the billed amount. `tokenUsageCostStatus(usage)` answers the status for a producer that sets it and for one that predates it (a `cost` reads as `known`, none as `unknown`).
  
  The CLI Bridge provider now reads the price the Bridge names as an estimate: `estimated_cost` on the OpenAI wire and `estimatedCostUsd` in a retained session's usage event, which is how a Claude Code turn reports the runner's own figure. It arrives on events and on `result().usage` as `estimatedCost` with `costStatus: "estimated"` and never as `cost`, so a caller can show it as an estimate for a seat that is not billed per token. Sums keep the distinction: one estimated part makes the total an estimate, and a part with neither amount leaves it unknown. A runner that reports tokens and no price stays unknown.
  
  `costStatus` is the first field of `TokenUsage` that is not a number. Code that walks the type's keys and adds the values up, such as `Exclude<keyof TokenUsage, "tokensKnown">`, must leave `costStatus` out as well.
  
  The capability document gains two optional keys a provider states for a runner: `sessions.commands` (the runner lists the commands a session accepts) and `turnInput.image` (an image part reaches the runner as its own image input). Absent means the provider does not say. The CLI Bridge provider carries both from the Bridge's document, and `cliBridgeControls` reads them as `runnerCommands` and `nativeImageInput`, so a client need not probe once the Bridge publishes them.

## 5.10.50

### Patch Changes

- 2a0a18e: Add an optional `privilege` to the portable AgentProfile: who the profile's sandbox runs commands as, `user` (uid 1000), `rootless` (root inside the sandbox's own user namespace) or `root`. Unset uses the account's default, then `user`. The strict profile and candidate schemas admit only those three values, `AGENT_PROFILE_PRIVILEGES` and `agentProfilePrivilegeSchema` export them, and a profile diff can set or remove the field. A privilege is a materialization axis at `/privilege`: an execution preparation receipt must cover it, and an unsupported privilege is refused even when `resources.failOnError` is false, so it never runs as another user. The CLI Bridge sandbox provider runs `user` and refuses `rootless` and `root`.

## 5.10.49

### Patch Changes

- 2fbbbc2: OpenCode seats can replace the default system prompt, append instructions, or do both. CLI Bridge and the provider test kit use the workspace materializer that selects the profile's primary agent.

## 5.10.48

### Patch Changes

- bb1699c: Let a provider and viewer derive the same interactive session identity from an exact dispatched run and harness. The binding covers the run ID and request digest and stays stable across terminal resizes.

## 5.10.47

### Patch Changes

- d4a5985: Bind an independently scheduled turn to its exact retained predecessor. Prepare its selected model and profile in the existing native session while preserving the session creation request and scoped credentials.

## 5.10.46

### Patch Changes

- 9f46457: Inspect the model-change boundary on an exact retained execution and acknowledge native model selection with a digest-bound receipt on the existing steering transport. Read an admitted selection for the next independently scheduled turn from exact execution status.

## 5.10.45

### Patch Changes

- c7a7a0b: Add an optional named durable workspace request to the portable AgentProfile contract. Launchers resolve the validated logical name within the target sandbox and verify execution authority.

## 5.10.44

### Patch Changes

- 45db3ba: Expose a tool-free retained turn when the selected backend can enforce it.

## 5.10.43

### Patch Changes

- 505e5ca: Add the agent problem report: a typed `AgentProblemReport` (kind, summary, blocked step, target and quoted evidence) and the portable `report_problem` tool a harness lists for the model, from the root and the `/problem-report` entry. Credential-looking text is refused, and a malformed call is answered with the issues to fix.

## 5.10.42

### Patch Changes

- cdcd868: Allow checkpoint cleanup callers to request a retained response with the provider's reason, code and HTTP status. Add a validator for binding any cleanup response to its exact request.

## 5.10.41

### Patch Changes

- 4c1d2f0: Bind protected graph dispatch to the exact candidate source and compiled invocation. A graph execution receipt binds the executed invocation and its independently graded task outcome.

## 5.10.40

### Patch Changes

- be0c3a4: Accept GLM 5.3 Flash on OpenCode's Z.ai Coding Plan so a hosted graph can select an enrolled plan seat with the bare model ID `glm-5.3-flash`.

## 5.10.39

### Patch Changes

- f386909: Allow a supervisor to steer an exact running execution through a provider that supports live input. Callers can distinguish accepted, replayed and unconfirmed delivery and request interruption of the current step.
- feacfd3: Let a terminal token usage say it is not a measurement. `TokenUsage` and its strict schema accept an optional `tokensKnown: false`; absent still means measured, and `true` is refused.

## 5.10.38

### Patch Changes

- d8fcaf9: The Sandbox peer floor is 1.0.788 (spent-key diagnostics, #22518, and the seat-ancestry fix, #22512). An aborted Tangle provider call no longer waits up to 1 s for the operation's own rejection: it waits one task turn, which is when the Sandbox SDK's abort rejection lands, so the `cause` (the server's last answer) is kept and an operation that never settles cannot delay the abort. `AgentEnvironmentGetOptions.retry.attempts` has no upper bound; the caller names its own number.

## 5.10.37

### Patch Changes

- d2e17c2: Keep the Sandbox's answer when a call is refused or aborted. An aborted Tangle provider call now rejects with an AbortError whose `cause` is the SDK's own rejection (with Sandbox 1.0.780, the server's last answer: status, code, request id and Retry-After). `AgentEnvironmentGetOptions.retry` (`{ attempts }`) reaches `client.get`, so `{ attempts: 1 }` returns a refused lookup's 503 and its Retry-After to a caller that paces its own retries. The Sandbox peer floor is 1.0.780.

## 5.10.36

### Patch Changes

- 93795cc: Export `harnessDisplayName`, the product name for each harness identity ("Claude Code" for `claude-code`, "Codex" for `codex`), so interfaces show product names without keeping their own table.

## 5.10.35

### Patch Changes

- 6503142: Let an agent profile declare a native JSON output schema. Include the schema in profile identity and diffs. Discover structured output support on the exact retained Claude route.

## 5.10.34

### Patch Changes

- 94a99fd: Record symbolic links as Git mode 120000 in candidate workspace manifests. Their digest and length identify the link target bytes.

## 5.10.33

### Patch Changes

- 3d18914: Add a versioned identity for evaluator-admitted single-bundle search cells.
- eef9371: Add separately versioned protected plans and evidence for admitted single-bundle search attempts.

## 5.10.32

### Patch Changes

- aca8dea: Add `mountSkillDirectory(source, files, { skillsDirectory })`. It mounts a skill directory read at one commit: `SKILL.md` as an inline skill, and every other file as an inline `resources.files` mount at `<skillsDirectory>/<name>/<relative path>`, so the skill's relative links resolve after materialization. It returns a provenance record per file and refuses a path that leaves the skill directory. `verifyResourceProvenance` now checks such a skill's whole directory: every listed file has a record at the skill's commit and source directory, its exact bytes are mounted at the same relative path, and no unlisted file is mounted in the skill's directory. Records without the new optional `mountedAt`, `siblings` and `skill` fields are checked as before, and `mountSkill` is unchanged.

## 5.10.31

### Patch Changes

- bf9baf1: Admit the GLM-5.4 Coding Plan seat and map the Kimi Code membership model k3.1-pro to its native OpenCode reasoning efforts.

## 5.10.30

### Patch Changes

- 901ff0c: Recognize Pi's enrolled `zai-coding-paas/glm-5.3` provider name when validating a GLM-5.3 seat chain.

## 5.10.29

### Patch Changes

- a227481: Inspect an issued workspace checkpoint by its exact reference. Tangle can restore an original physical capture after its operation record expires when the native seal, source and request still match.

## 5.10.28

### Patch Changes

- 4849694: Retire Forge from new profiles, seats and execution requests. Historical profile and execution evidence retains its original harness identity.

## 5.10.27

### Patch Changes

- 770f545: `AgentEnvironmentCapabilities` accepts an optional boolean `modelReroutes`: the stream reports a served-model reroute when it happens, as the CLI Bridge declares on `GET /v1/capabilities`. The CLI Bridge provider's capability discovery now drops keys it does not know, at any depth, instead of failing on a document from a newer Bridge; every known key is still validated strictly, and the shared schema stays strict for every other reader.

## 5.10.26

### Patch Changes

- 62c7061: `canonicalCandidateDigest` hashes the RFC 8785 encoding in 64 Ki-character chunks instead of building the whole string and a byte copy first. The digest is byte-for-byte the same. On a 101 MiB provider event stream (108,093 events) hashing no longer raises peak memory above parsing the value (697 MiB RSS, against 1,455 MiB before), and it takes 1,169 ms against 1,627 ms. `canonicalCandidateJson` and the digest now share one serializer.

## 5.10.25

### Patch Changes

- ce06d55: Add authored per-profile outputFile policy and optional exact retained-file publication through the provider environment contract. Tangle delegates stopped capture and immutable regular-file receipts to the Sandbox SDK; missing source authority or a lost acknowledgment returns unavailable without recapturing a later invocation.

## 5.10.24

### Patch Changes

- f4aed4e: Add opt-in per-arm profile model binding and explicit unavailable accounting for retained profile-improvement measurements. Preserve fixed-task model binding and complete accounting as the defaults; incomplete records cannot support promotion.

## 5.10.23

### Patch Changes

- 2630c09: `harnessTypeSchema` recognizes `exo`, the Exo CLI (`exo run`) harness.

## 5.10.22

### Patch Changes

- 0757faf: `harnessTypeSchema` recognizes `nanocode`, the nanocode CLI (`nc exec`) harness.

## 5.10.21

### Patch Changes

- 3418f5f: pi runs google/gemini-3.8-flash again: Router #994 carries Gemini 3's thought_signature in the tool call id, so the measured exclusion is removed.

## 5.10.20

### Patch Changes

- bf7c90a: Reuse Sandbox account-owner transports while preserving rotating authority, caller cancellation and typed owner failures.
  
  Normalize DeepSeek Flash native reasoning controls from the shared sourced model knowledge base while preserving authored effort and model identity.

## 5.10.19

### Patch Changes

- 69ff234: Carry producer-owned turn failures as kind, code, resetAt and retryAfterMs. Map stopped-generation retirement and retained paths onto the platform lifecycle. Tangle credential resolvers expose read-only route validation during spawn preflight; unclassified command failures retain a stable code and process status without private stderr.

## 5.10.18

### Patch Changes

- 9d34f96: The profile credential vocabulary is `router | api-key | subscription` (#440).
  
  `credentialSource` is typed and parsed as the three real sources, with `managed` kept as a deprecated spelling of `router`: authored profiles carrying it keep parsing and their canonical digests are unchanged, and the first-seat agreement accepts either spelling against either default. The provider seam normalizes at the boundary (`profileCredentialSource` returns only the new vocabulary), the credential command and HTTP resolvers skip `router` (as they skipped `managed`), and the native-credential refusals speak `router`.
  
  agent-runtime accepts the full vocabulary in its profile policy (paired PR); new authoring should say `router`.

## 5.10.17

### Patch Changes

- 36b97c6: Environment lifetimes, deterministic credential/dispatch failures, and live OpenCode raw frames.
  
  - `CreateAgentEnvironmentInput` gains optional `maxLifetimeMs` and `idleTimeoutMs` (#309). The Tangle provider validates whole seconds and maps them to the Sandbox create's `maxLifetimeSeconds`/`idleTimeoutSeconds`; a provider that cannot enforce a lifetime fails the create rather than dropping it. The bridge providers clamp a requested hard lifetime to the configured one and refuse an idle timeout (these sandboxes enforce a wall clock, not idleness).
  - A credential command's deterministic binding refusals (`acct sandbox resolve`'s ResolutionError lines: seat conflicts, already-bound identities, unenrolled seats) now throw typed `model_credential_refused` naming the bounded reason, and every generic command failure carries the command's bounded last stderr line as `stderrTail` (#475) — a retry loop can finally see why.
  - A dispatch that Sandbox answers with a different execution id throws `TangleDispatchExecutionChangedError` (`code: DISPATCH_EXECUTION_CHANGED`) naming the requested and returned ids, instead of a plain Error retried as transient (#475). Runtime pairing: classify `DISPATCH_EXECUTION_CHANGED` terminal.
  - A session-bound stream treats a live `raw` frame's harness-native sessionID as backend content, like `session.updated`'s resume key; envelope positions the sidecar rewrites still compare (#328).
  
  Also: failed upstream qualification checks retain bounded, scrubbed failing-test diagnostics before cohort cleanup and upload them as distinct `-failure` artifacts (#608); the README gains the published-adapter walkthrough and the third-party adapter boundary (#514).

## 5.10.16

### Patch Changes

- 98b115c: `AgentProfileSeat.credentialSource` lets one seat stage carry its own credential intent (`subscription` or `managed`); omitted, it inherits `profile.model.metadata.credentialSource`. A first stage that names one must match the profile's effective source.

## 5.10.15

### Patch Changes

- 58eef3e: An `AgentProfile.seats` stage can name OpenCode's keyless free route: harness `opencode`, provider `opencode`, model `glm-5.3-flash-free` (or `deepseek-v4.1-flash-free`) is valid as a pool stage or the first stage, matching what `parseSeatSpec('opencode/opencode/glm-5.3-flash-free')` already accepted. The profile knowledge base names both routes, cited to OpenCode's own model catalog. A stage still fails when its model belongs to another provider's family and the knowledge base lists no such spelling (provider `anthropic` with `glm-5.3-flash-free`); a model outside every family (`big-pickle`) is now left to its provider, as `harnessModelSupport` already leaves it to the harness. The unreachable vendor-lock branch of `harnessModelSupport` and its `allowedProviders` field are removed; `harnessProviders` returns `null` for every harness, as it already did.

## 5.10.14

### Patch Changes

- bed491f: A seat whose provider is a knowledge-base alias of its model, such as opencode's `zai-coding-plan/glm-5.3`, passes the profile schema; the seat rule read only the bare model's family provider (`zai`) and refused every GLM coding-plan seat.

## 5.10.13

### Patch Changes

- 311d38b: Kimi Code runs any Router model. A managed Kimi Code box writes an `openai_legacy` provider that sends chat completions to the Router, so `harnessModelSupport("kimi-code", "zai/glm-5.3")` is supported instead of refused as "runs only moonshot models". A caller's own Kimi login stays limited to Moonshot models, as a vendor login is for Claude Code and Codex.

## 5.10.12

### Patch Changes

- 92c7514: Add `EnvironmentProviderError` and the closed `EnvironmentProviderErrorCode` set so every environment provider reports refusal, capacity, authentication, transport, timeout and abort failures with a stable code, a scrubbed bounded message and the vendor error as `cause`.

## 5.10.11

### Patch Changes

- c353fbe: Recognize grok as a harness and read its session directory.

## 5.10.10

### Patch Changes

- 28735b7: Accept the Sandbox platform's strict-egress entry shape: `allowDomains` carries `string | { domain, allowPrivateIps: cidr[] }`, the provider forwards each entry unchanged, and its Sandbox SDK floor moves to 1.0.141, the first release that carries the shape.

## 5.10.9

### Patch Changes

- 5a984bb: Export the existing own-property record schema and validated proxy-secret scope intersection for trusted issuers. Preserve structural scope inputs, reject ambiguous semicolon paths in canonical declarations, and share packed public HTTP admission cases.

## 5.10.8

### Patch Changes

- 08622c0: Keep existing stored-secret selection compatible with all-secret requests, and expose canonical policy and retained reason metadata on the optional host store. Accept both prior and current HTTPS capability literals while keeping the existing proxy declaration unchanged. This widens public metadata and input types without changing provider delivery defaults.

## 5.10.7

### Patch Changes

- 55d78ef: Accept explicit stored-secret raw-delivery consent alongside host-bound selections. Preserve consent and host custody through custom mapping, reject conflicting delivery modes, keep bare names subject to stored platform policy, and expose the optional provider store only when its SDK supports fenced updates. Fold legacy model routing and credential aliases into canonical model fields before SDK normalization, refusing conflicting or unsupported controls.

## 5.10.6

### Patch Changes

- 2270bff: Expose existing host-secret metadata and conditional update/delete options so runtimes can renew and retire a grant without mutating a newer owner's stored revision. Stored values remain outside profiles and guest input.

## 5.10.5

### Patch Changes

- 0c74920: Accept stored-secret host bindings through environment creation and lower supported proxySecrets onto Sandbox SecretBinding entries without requiring an unserved receipt protocol. Expose the host secret manager for per-run creation, acknowledged updates when supported, and settlement deletion.

## 5.10.4

### Patch Changes

- fdccf19: Expose an optional execution-scoped interaction snapshot on AgentSession. Distinguish available, missing and unavailable owners, retain the existing durable response delivery states independently of outstanding requests, and avoid treating a recorded response as proof of native delivery. The shared schema is the single owner for provider and Sidecar projections; existing session implementations remain valid.

## 5.10.3

### Patch Changes

- ec369ee: Share server-safe transcript speaker grouping with UI rendering and history projection.

## 5.10.2

### Patch Changes

- 20cdccc: Profile metadata bounds strings by the 1 MiB serialized budget instead of 16 KiB per string, so metadata that copies a valid profile (such as a graph node with a large inline file) is admitted again; node, depth, entry and accessor bounds are unchanged.

## 5.10.1

### Patch Changes

- 76e55a3: Validation issues inside own-property records now report the caller's record key in their path instead of the internal hex-encoded key.

## 5.10.0

### Minor Changes

- 0d05379: Admit profile collections before element validation and record-key copying using the shared contract limits. Preserve typed training and knowledge limits, strict-object schema APIs and canonical identity. Snapshot validation now precedes the detached copy; opaque metadata must be bounded portable data without accessors.
  
  `canonicalAgentProfileValue`, `canonicalAgentProfileJson` and `canonicalAgentProfileDigest` now refuse accessor properties instead of reading them, and every profile-value refusal is an exported `AgentProfileValueError` carrying the offending path; profile metadata parse issues report that nested path and reason.

## 5.9.0

### Minor Changes

- 987324f: `nativeReasoningControl` now matches the flags the pinned CLIs accept, so the sandbox sidecar, cli-bridge and agent-runtime can all read it instead of keeping their own effort maps. pi's `ultracode` sends `max` (pi 1.4.0 accepts `--thinking max`; it sent `xhigh`). openclaw gains its `--thinking` entry (`off` through `max`; it answered `null`). opencode takes an optional `model` argument and sends the model's ceiling for `ultracode`: `max` for GLM and `xhigh` otherwise (it sent `ultracode`, which every provider refuses), and `none` omits the flag instead of sending `--variant none`.

## 5.8.1

### Patch Changes

- 9c35a6d: Depend on zod `^4.6.6` instead of an exact version. Each Tangle library pinned a different exact zod (4.6.5, 4.6.6 or 4.6.7), so every app installed two or more zod copies, and agent-knowledge's single-copy package check refused the cohort. The range keeps the GHSA-mrhx-c7xc-m3w5 floor (4.6.6) and lets pnpm and npm resolve one copy.

## 5.8.0

### Minor Changes

- 2a51f64: Export one canonical seat grammar and admit per-stage reasoning effort without changing omitted-field profile identity.

## 5.7.1

### Patch Changes

- 9a5151c: Pin zod 4.6.6 to fix GHSA-mrhx-c7xc-m3w5 (zod below 4.6.6: memory exhaustion when an array schema without a length limit validates a large failing input). Consumers inherit the exact pin, so they clear the alert once they take this release.

## 5.7.0

### Minor Changes

- 2b30ac2: Add `mountSkill(source, content)` and `verifyResourceProvenance(profile, { read })`. `mountSkill` returns an inline skill and its provenance record (repository, full commit SHA, path, SHA-256). `verifyResourceProvenance` returns every reason the records at `extensions[<profile name>].resourceProvenance` do not hold: a ref that is not a commit, a record naming no inline resource, inline bytes that do not hash to the record, and, with `read`, source bytes at that commit that do not hash to it.

## 5.6.1

### Patch Changes

- ddbd607: Derive HarnessType from its unchanged runtime identity schema. Keep historical IDs independent of executable retirement. Validate native-capture capability lists independently of the client's enum size, retaining known entries when a newer server advertises additional IDs without ever granting unknown execution. Preserve malformed-list rejection and exact selected-harness, protocol and container-proof admission checks.

## 5.6.0

### Minor Changes

- 9847b3a: Let claude-code and codex run any router-served model. The Tangle Router passes only a vendor's own models through its Anthropic Messages and OpenAI Responses wires and translates every other model to chat completions, so those two harnesses no longer carry a provider lock: `harnessModelSupport("claude-code", "zai/glm-5.3")` and `harnessModelSupport("codex", "google/gemini-2.5-flash-lite")` are supported, and `harnessProviders` returns `null` for both. `kimi-code` stays locked to Moonshot. A vendor's model still adopts its native harness when the caller names none (`preferredHarnessForModel`, and `snapHarnessToModel` from a locked harness); `snapModelToHarness` no longer ranks Anthropic or OpenAI ids for claude-code and codex because they never snap.

### Patch Changes

- 6fa8378: Export the readOnly discovery schema from the package root as well as environment-provider, and verify both entry points in the installed control-artifact cohort.

## 5.5.0

### Minor Changes

- e2cc3b4: Add explicit readOnly discovery to existing environment get options, excluding attachment and mutation controls and requiring a non-executable custody snapshot from qualified providers.

## 5.4.0

### Minor Changes

- 56a6e4a: Export host-only total proxy-secret parent selection, API delegation marker validation and create/reconnect/readback types without changing portable declarations or profiles.

## 5.3.1

### Patch Changes

- ca00679: Reject Keep-Alive, Proxy-Connection, and Proxy-Authenticate proxy-secret header selectors, including case variants, because the proxy strips them before forwarding.

## 5.3.0

### Minor Changes

- 2fbbc4a: Add the canonical reference-only proxySecrets declaration, strict matching and metadata schemas, profile identity and materialization evidence, and bounded scope comparisons. Forward declarations through Tangle credential selection and creation, and require live acknowledged custody receipts before retained execution.

## 5.2.1

### Patch Changes

- 62f761e: Preserve explicitly empty resource arrays when generating exact profile replacement diffs alongside changed resource siblings. Keep existing removal semantics and avoid copying unchanged nonempty or unresolved resources into replacement patches.
- 69b2160: Preserve own metadata and record keys such as `__proto__` when merging profiles or applying profile diffs, without changing the returned record's prototype. Undefined overlay entries remain unspecified.

## 5.2.0

### Minor Changes

- 586eab1: Represent immutable Hub knowledge source generations in AgentProfile.resources.knowledge. Preserve pins across profile snapshots, candidate validation, merges, diffs and exact materialization axes. Profiles carry public identity only; execution hosts must independently authorize and materialize each saved source generation.

## 5.1.0

### Minor Changes

- 8c45b71: Expose the shared authorized candidate artifact reader for context-transfer attempts. Allow durable read-only context-transfer lookup independently of fresh admission, and declare transfer-only workspace snapshot support separately from ordinary create. Fresh admission, attachment, and snapshot transfer retain their required idempotency and lookup guarantees.

## 5.0.0

### Major Changes

- b8f79b3: Keep complete context plans local. Transfer only selected typed content and hash commitments, and verify the same accepted plan digest at the destination. Use `createContextTransferRequest` to project a local plan into the new wire contract. The plan digest algorithm and transfer plan shape change; receivers and consumers must upgrade together, with explicit recovery for earlier operation records.

### Minor Changes

- 66b02e3: Allow a qualified provider to reconstruct the existing destination of an accepted context transfer through get, with its authoritative receipt and exact profile, workspace, and resources. The returned handle can admit only that transfer's first turn. Missing or uncertain receipts never fall back to create, and ordinary lookup remains control-only.
  
  CLI Bridge requires deployment-confirmed attachment support. Tangle, Daytona, E2B and ComputeSDK refuse attachment before credentials or platform calls until their receivers support it. This change does not establish live provider handoff.
- 5f55bcd: Add reference-only portable workspace snapshots to the existing workspace request and an explicit create capability. Requests bind both canonical file manifests and archives, including Git state, to the existing public source lease and policy identities. Embedded file bytes and competing workspace sources are refused.
  
  Adapters without a qualified receiver refuse the request before credentials, allocation or native admission. Provider conformance checks that refusal after reconstruction and requires a restore fixture for advertised support. This contract does not claim a live provider restore until its deployed receiver is qualified.

## 4.0.0

### Major Changes

- b0eec83: Allow accepted context-transfer plans to leave provider-allocated environment identity unbound until the exact receipt. Bind the profile, workspace and resources to the transfer request digest. Runner session creation carries the caller session identifier and canonical accepted transfer request.

## 3.2.0

### Minor Changes

- 2ea5923: Add opt-in native learning identity, capability, opaque state reference and bounded text interchange contracts. Keep native memory/provider owners and AgentProfile unchanged; bind exports to immutable bases and exact adapter revisions, preserve tombstones and untrusted provenance, and document new-harness conformance requirements.

## 3.1.2

### Patch Changes

- f25f004: Carry an exact native session resume request through a restored, subscription-backed Tangle environment and refuse mismatched checkpoint or harness bindings before dispatch.

## 3.1.1

### Patch Changes

- 48dfe97: Allow explicit per-seat tool and permission replacement maps for cross-harness continuation.

## 3.1.0

### Minor Changes

- e31f38b: Add an ordered, validated subscription seat chain to AgentProfile for explicit cross-provider continuation.

## 3.0.0

### Major Changes

- d3c2f9b: Delete exports that no consumer imports.
  
  A search of every checkout and every GitHub repository that depends on this package found no import of the names below, so 3.0.0 removes them. Every remaining export is unchanged, and no remaining type changed shape. A consumer that imports none of these names upgrades by changing its range to `^3.0.0`.
  
  Removed subpaths: `./agent-instance` and `./environment-interactive`. The interactive-session schemas stay on the root, `./environment-provider` and `./environment-interactive-control`.
  
  Removed modules and their exports:
  
  - The agent-instance contract: `AgentInstance*` types, `agentInstance*Schema`, `AGENT_INSTANCE_STATUSES`, `AGENT_INSTANCE_WORKSPACE_MODES`.
  - Certified context: `CertifiedContext*` types, `certifiedContext*Schema`, `certifiedContextContentHash`, `certifiedContextEntryContentHash`, `parseCertifiedContext`.
  - Generic run control: `AgentRunControlRequest`, `AgentRunControlRequestMaterial`, `AgentRunControlAction`, `AgentRunControlAcknowledgement`, `AgentRunControlRequestSchema`, `AgentRunControlAcknowledgementSchema`, `agentRunControlRequestDigest`, `agentRunControlAcknowledgementMatchesRequest`. Run cancellation is unchanged.
  
  Removed helpers and schemas:
  
  - `validateAgentExecutionPreparationReceipt`, `assertAgentExecutionPreparationReceipt`, `ValidateAgentExecutionPreparationReceiptOptions`. `buildAgentExecutionPreparationReceipt` still validates every receipt it builds; the `execution-binding-mismatch` issue code is gone with the validator that emitted it.
  - `assertAgentExecutionWithinLimits`, `agentExecutionLimitObservationSchema`. `refineAgentExecutionWithinLimits` is unchanged.
  - `canonicalAgentWorkspaceLeaseRecordDigest` and the lease request and per-phase record aliases (`AgentWorkspaceLeaseAuthorization`, `AgentWorkspaceSealRequest`, `AgentWorkspaceExecutionBindingRequest`, `AgentWorkspaceLeaseRenewalRequest`, `AgentWorkspaceCopyReadyLeaseRecord`, `AgentWorkspaceDestroyingLeaseRecord`, `AgentWorkspaceCleanupFailedLeaseRecord`, `AgentWorkspaceDestroyedLeaseRecord`).
  - `validateAndParseInteractionResponse`, `interactionResponseIsValid`. Use `validateInteractionResponse`.
  - `assertObservationCredentialFree`, `ObservationState`, `ObservationStateSchema`, `AccountUsage`. Use `observationContainsCredential`.
  - `pruneAgentProfileDiff`, `isInputTextPart`, `isInputFilePart`, `isInputImagePart`, `PlanProviderKind`, `PlanProviderKindSchema`, `PlanDecision`, `InteractionFieldType`, `AgentSourceLicense`, `AgentSourceTransformation`, `AgentEnvironmentCreationSchema`.
  - `findProfileKbHarness`, `findProfileKbModel`, `profileKbGuidance`, `PROFILE_KB_CHECKED_AT`. `withProfileKb` and the exported knowledge-base records are unchanged.
  - Module-internal helpers that were exported by accident: `replayedAgentEnvironmentView`, `agentInteractiveSessionRequestDigest`, `confidentialTeeMatchesRequest`, `validateEmbeddedArtifact`.

## 2.20.1

### Patch Changes

- ad39a25: Word the provider-lock refusal without an article that is wrong for most provider names: "Harness claude-code runs only anthropic models, not zai/glm-5.3 (provider zai)."

## 2.20.0

### Minor Changes

- 363fc8e: Resolve bare catalog model ids through their provider family before the harness provider lock applies, so claude-code no longer accepts glm-5.3. Add harnessModelSupport, which returns the refusal message, and harnessModelExclusions, the pi pairs measured to fail on production on 2026-10-05 (Anthropic models and GPT-5.6 Luna with a reasoning effort, Gemini 3.8 Flash always). harnessSupportsModel accepts the run reasoning effort.

## 2.19.0

### Minor Changes

- 63fe5b2: Add optional per-claim provenance to profile knowledge-base entries while preserving the derived prompt and operator arrays. Refresh model and harness facts, retain conditions on composed guidance, and remove unsupported behavioral instructions. Historical checks remain dated; source research does not establish a platform performance improvement.

## 2.18.0

### Minor Changes

- c9622ad: Add measureAgentProfile for canonical declaration measurements: profile bytes, per-prompt and inline-resource bytes and lines, tool and MCP enablement counts, and subagent counts. External resource content, tokenization, materialization, and usage remain explicitly unmeasured. Consumers can cache these content-free measurements with existing profile records.

## 2.17.0

### Minor Changes

- Carry exact per-turn AgentProfiles outside bounded provider metadata.
  Preserve mounted payloads, reject conflicting duplicate profiles, and keep native credential preparation from copying the typed profile back into metadata.

## 2.16.0

### Minor Changes

- a82131f: Bind Claude Code OAuth selection into the exact interactive-start request identity.

## 2.15.0

### Minor Changes

- 36101d1: Separate private provider-native identity observations from public session resume updates.
  The Sandbox provider rejects private identity events on its public event stream.

## 2.14.0

### Minor Changes

- a5c29d0: Add private content-addressed artifact locators and bounded, attributed Tangle workspace evidence export.

## 2.13.1

### Patch Changes

- 8c66bb7: Update runtime dependencies to their latest releases: zod 4.6.5 and undici 8.11.2. The Daytona provider's optional `@daytonaio/sdk` peer range now admits every 0.x release from 0.192.0, including the current 0.218.0.

## 2.13.0

### Minor Changes

- bcdd9aa: `CreateAgentEnvironmentInput.workspace.checkpoint` starts a new environment from a durable `WorkspaceCheckpointRef`, and `AgentEnvironmentCapabilities.create.workspaceCheckpoint` states that create honors it. The provider restores the checkpoint before create returns or fails the create; the new environment's variables, secrets, egress and runtime attachments come from the create, never from the checkpoint's source. A checkpoint cannot be combined with `repoUrl`.
  
  The Tangle provider restores a checkpoint as a Sandbox snapshot (`fromSnapshot` with its source box), including one whose source box is deleted, and states `create.workspaceCheckpoint: true`. It refuses a checkpoint another provider took, a `mapCreateInput` that drops the restore, and a mapper that restores a snapshot the input did not name.
- 99c2a22: `looksLikeCredential(value)` is exported from the package root, so the agent-eval redaction core and candidate validation use one credential check.

## 2.12.0

### Minor Changes

- 0573146: `withProfileKb` now replaces only the block sources it owns. `composeAgentProfileGuidance` takes an optional `replaceSources` for selective replacement (without it, every block is replaced, as in 2.11), and `withProfileKb` owns `harness`, `model`, and `learning` (`PROFILE_KB_SOURCES`), so a team's own guidance layer and blocks a user wrote survive recomposition. The knowledge base adds GPT-6 Astra, Sol, and Luna, which Codex 0.156.1 serves; records Codex 0.156.1, OpenCode 1.18.32, Pi 0.87.1, and Kimi Code 2.0.2; lists the router surface only where a dated router check served the id; drops a comparative line from Claude Haiku 4.5, and composes from a frozen load-time snapshot, so editing an exported record cannot change later compositions (exported types are unchanged). An instruction line counts as composed guidance only when it is one complete block. Direct callers of `composeAgentProfileGuidance` keep the 2.11 replace-all default; pass `replaceSources` to keep other layers in place. Two edge cases differ from 2.11: an instruction line that only starts with an opener is now kept, and a block whose nested markers make its extent ambiguous is kept whole rather than cut, so caller text is never truncated. Accepted inputs are unchanged from 2.11: block text may carry an opening marker but not a closing one. `@tangle-network/agent-interface/profile-kb` also exports `composeAgentProfileGuidance` and its types, and Pi cites its vendor CLI and RPC docs.

## 2.11.0

### Minor Changes

- 86d97c9: Add the profile knowledge base at `@tangle-network/agent-interface/profile-kb`: sourced, dated guidance for the frontier harnesses and models the platform runs, `withProfileKb` to compose harness, model, and profile guidance into an `AgentProfile` prompt, and `composeAgentProfileGuidance` as the reusable composer.

## 2.10.0

### Minor Changes

- 06b8f6d: `AgentProfile.metadata.training` pins checkpoint lineage: a `AgentTrainingReceipt` (dataset digest and sorted task inventory, parent profile digest, parent receipt digest, trainer identity, mode, revision and public parameters, checkpoint artifact digest and size, Router model id and serving digest) plus up to eight complete ancestor receipts. `agentProfileSchema` refuses a `tangle-trained/` model without a receipt, a receipt whose Router id is not artifact-addressed, altered or incomplete ancestry, and auxiliary trained models that differ from the receipted checkpoint. `TRAINED_MODEL_PREFIX`, `trainedModelIdForArtifact`, `agentTrainingTaskKey` and the receipt schemas are exported.

## 2.9.0

### Minor Changes

- b5862e9: Expose an immutable failure receipt for observed execution usage and timing.
  Adapters can reject failed execution without discarding resource accounting.
  Failure receipts do not assert that all usage was reported.

## 2.6.1

### Patch Changes

- Allow streamed event content and terminal response text up to the existing 1 MiB serialized UTF-8 contract limit.
  Keep metadata, identifiers, and structural bounds unchanged, and export the shared content validator for providers.

## 2.6.0

### Minor Changes

- 8491351: feat(agent-interface): `agentCandidateLineageSchema` accepts a frontier-authored candidate
  
  `AgentCandidateLineage.source` gains `frontier-author`: a profile one agent wrote for another. That is a shipped capability — a supervising agent authors a child's full `AgentProfile` from inside a run and may promote it to a sub-supervisor — and no existing member described it. `optimizer` was the closest and was closed to this caller by its own refinement, which mandates a `developmentSplitDigest`; a run-time author has no held-out split, so the field could only be satisfied by fabricating a digest or by declaring `human`.
  
  The member is `frontier-author`, the word `AgentProfileDiff.source.kind` already uses for the same actor, so the two enums name one thing with one word rather than two.
  
  `generatedCandidateSources` and `isGeneratedCandidateSource` are new exports and the single owner of "this candidate was produced from a parent". Three call sites — the lineage refinement and both experiment schemas — branched on `optimizer || compound` independently, so a new generated source was exempt from the "name your baseline" rule in two of them; they now read one list. The development split stays required by `optimizer` and `compound` only.
  
  Additive: every lineage that parsed before parses unchanged.

## 2.5.0

### Minor Changes

- c40bba2: Preserve canonical knowledge state scope in portable agent candidates.
  Include the pages directory and research-state selection in the existing candidate identity.

## 2.4.0

### Minor Changes

- 2f6c186: Require materialization coverage for all model token ceilings and add explicit per-turn event usage aggregation semantics.
  Tangle marks terminal usage totals as cumulative and preserves explicit usage modes.
  Direct sandbox adapters reject unsupported keyed creation before provisioning instead of relying on process-local retry state.
- f890c89: Add runtime-owned MCP create attachments without changing authored profiles.
  Providers without runtime attachment support refuse the request before creating an environment.

## 2.3.1

### Patch Changes

- 8a1b261: Bind keyed environment creation and its idempotency digest to one immutable canonical JSON snapshot.
  Unkeyed creates retain opaque provider-native values for custom mappers.

## 2.3.0

### Minor Changes

- 10efdb9: Bind confidential workspace evidence to its requested TEE and persistence requirements.
  Refuse new Tangle confidential workspace forks until the deployed job can carry snapshot restore and sealed-persistence inputs.

## 2.2.0

### Minor Changes

- 646270c: Carry an egress policy and a billing owner on the generic environment create input.
  
  `CreateAgentEnvironmentInput` gains `egress` and `billingOwner`, and `AgentEnvironmentCapabilities` gains an optional `create` document that names the egress modes a provider accepts and whether it carries a billing owner. Each member of that document is itself optional and the block must state at least one, so a provider that takes a billing owner but no caller-controlled egress says exactly that instead of advertising a mode it does not accept. A provider that cannot satisfy the requested mode must fail the create rather than weaken or widen the policy, and a strict allowlist entry that matches no host is rejected rather than trimmed.
  
  The Tangle provider maps both fields onto `CreateSandboxOptions.egressPolicy` and `CreateSandboxOptions.billingOwnerId`, and refuses a domain list outside `strict` mode instead of sending one Sandbox ignores. Callers no longer need a private `mapCreateInput` or a `SandboxClient` wrapper to reach either field.

### Patch Changes

- d95d892: Hold the Tangle provider's `create()` until the sandbox reports `running`, so it returns an environment that can accept a turn.
  The Sandbox client waits by itself only when the create response reports `pending` or `provisioning`, and a sandbox that reports `running` is not usable until its filesystem incarnation is ready.
  A sandbox that never reaches running fails the create call with the platform's reason, and `readyTimeoutMs` bounds the wait.
  
  Forward `AgentTurnInput.providerOptions.backend` to the Sandbox prompt options, so a turn can select its model, its inline profile, or a session credential bundle.
  Refuse a field the Sandbox prompt options do not declare, read an inline profile with `agentProfileSchema`, and bind the accepted options into the retained request digest without their bearer material.
  
  State the readiness rule on `AgentEnvironmentProvider.create`, and require `running` in the provider conformance suite.

## 2.1.1

### Patch Changes

- 07b0e31: Bind candidate materialization receipts to workspace-root profile mounts while preserving agent-root evidence.

## 2.1.0

### Minor Changes

- adc9e23: Add an optional agent-root marker to candidate profile-plan files.
  Workspace-root files omit the marker, preserving their existing canonical bytes and digests.

## 2.0.0

### Major Changes

- 8b87e06: Replace ambiguous workspace cwd strings with explicitly based repository or host path references.
  Advertise supported cwd bases in provider capability documents.

## 1.9.1

### Patch Changes

- Export a strict, bounded `WorkspaceRequestSchema` for runtime validation of portable workspace inputs.
- Validate and canonicalize repository-relative POSIX `WorkspaceCwd` path references at the shared boundary.
- Refresh release evidence against the current Bridge and Sandbox control contracts.

## 1.9.0

### Minor Changes

- 1b7c003: Add provider-owned, retry-safe portable context transfer for exact fresh sessions.
  
  Allow an accepted destination contract to select its exact environment identifier.

## 1.8.0

### Minor Changes

- 069e9cd: Expose the exact continued run after durable admission and before terminal output.

  The CLI Bridge provider can now hand control to runtimes before it waits for the continued turn to finish.

## 1.7.1

### Patch Changes

- ab7945c: Use a bounded canonical base64url TEE quote that fits the shared attestation contract.

## 1.7.0

### Minor Changes

- 19e8678: Implement managed Sandbox workspace checkpoint and fork operations with durable recovery, dependency-safe cleanup, and fail-closed TEE attestation verification.

  The Tangle provider now requires `@tangle-network/sandbox` 0.33.1 or newer.

## 1.6.0

### Minor Changes

- 73e334c: Give the improvement-surface list and the native reasoning control one owner each.

  `AgentImprovementSurface` is now derived from the exported `AGENT_IMPROVEMENT_SURFACES` list, which the promotion schema's enum also reads, and it gains `rollout-policy`. A rollout-policy improvement can now be named in a proposal; before, `improve()` could produce a surface no proposal could report.

  `nativeReasoningControl(harness, effort)` returns the exact control token a harness process receives — the value a materialization receipt carries as `reasoningEffort.applied`. Adapters that build harness argv and callers that verify the receipt now read one table instead of two hand-rolled copies that had already drifted apart. A harness with no native control answers `null`.

## 1.5.0

### Minor Changes

- e04c96c: Add `commandTurnEvents`, `execResultFromUnknown`, and `execOnlyEnvironmentCapabilities` to `@tangle-network/agent-interface/environment-provider`.
  They own the three rules every workspace-only environment adapter needs: the order a turn's command is resolved in and the refusal when none resolves, how a sandbox SDK's untyped command result is read and the refusal when it carries no exit status, and the capability document of an adapter that runs commands and moves files but owns no agent profile, stream, session, or branch.

  The ComputeSDK, Daytona, and E2B adapters now call those three instead of keeping a private copy each.
  Their published capability documents, turn events, and refusal messages are unchanged.

- 6397cbb: Add `deepFreeze` to `@tangle-network/agent-interface`.
  It owns the rule that a validated value handed to a caller must not be writable afterwards, and it skips a value it has already visited so a self-referring value is frozen once instead of recursing until the stack runs out.

  `snapshotAgentProfile`, `parseCertifiedContext`, the Tangle adapter's capability document, and the Tangle adapter's environment metadata snapshot now call it instead of keeping a private copy each.
  Two of those copies had no such guard and exhausted the stack on a value that referred to itself.

- 655a60f: Add `sameAgentRunControlRef` to `@tangle-network/agent-interface`.
  It owns the question "do these two references name the same run", and answers it over the reference's canonical form rather than a list of field names, so a reference that gains a coordinate is compared on it without a caller having to remember.

  The two cancellation and control acknowledgement matchers and the cli-bridge adapter's retained control and native continuation checks now call it instead of comparing by hand.

### Patch Changes

- 22070e6: Give the candidate evidence schemas one owner for the rule that a captured artifact must be the canonical bytes of its material.
  The execution-plan and outcome schema modules each built that check by hand, so the artifact-hash and empty-artifact refusals were stated twice; they now come from one place.
  The published schemas accept and refuse exactly the same values, with the same issue paths and messages.
- a0d7d70: Give the durable workspace checkpoint and fork schemas one owner for the two rules they share.
  `refuseSelfConflict` states once that a conflict answer must name a different existing request, and `operationResourceIdentityMatches` states once that the checkpoint or forked environment an answer carries must repeat the key and digest of the operation that made it.
  The four result and lookup schemas now call them instead of restating each rule.
  The public types, the accepted and refused values, and every issue path and message are unchanged.

## 1.4.0

### Minor Changes

- c1ca2fc: Add the `child-task` stream event that reports a provider-native child task lifecycle with a stable `childId`, an optional `parentChildId`, a status, start and update times, optional runner, model, usage, and terminal reason, and a `sourceEventId` for replay deduplication.
  The runtime schema validates it as a member of `CanonicalStreamEventSchema` and `RuntimeEventEnvelope`.

  Add the optional `AgentEnvironment.creation` verdict (`created` | `replayed`) reporting what the create call that returned the object did.
  The shared idempotency helper now returns a `replayed` view for every same-key call after the first, so a caller can decide whether a failed follow-up may destroy the environment.

## 1.3.0

### Minor Changes

- cc281ff: Add a focused interactive control entry that excludes profile preparation builders.

## 1.2.0

### Minor Changes

- 4a5509a: Add a narrow environment-interactive entry for browser and control clients.

  The entry uses the canonical interactive schemas without loading the full provider surface.

## 1.1.0

### Minor Changes

- ba5e02f: Add minimal provider-neutral Agent instance contracts for optional managed Agents inside an existing execution environment, including workspace intent, public lifecycle records, profile identity, and idempotent stop acknowledgements.

## 1.0.1

### Patch Changes

- b594b96: Define and enforce canonical idempotency for generic environment creation.
- 249611e: Default the Tangle router to `zai/glm-5.2`, a model the router both routes and
  holds a spend-authorizing price for. The previous default, `zai/glm-4.7`, is
  not in the router catalog, so a managed run that named no model asked for a
  model the router does not carry and received a 503 that a CLI retries until its
  own timeout.

## 1.0.0

### Major Changes

- ca3901d: Adopt a stated compatibility promise and release it as 1.0.0.

  The published surface of 1.0.0 equals the published surface of 0.56.0.
  No export is added, removed, or narrowed by this release.
  The version number changes so that a caret range can read the promise the package already keeps.

  The promise from this release forward:

  - A minor release is additive. A new export, a new optional field, and a new member on an exported union are minor.
  - A patch release is a fix. A behaviour correction that keeps every declared type is patch.
  - A major release removes or narrows. A deleted export, a removed member, a narrowed type, and a new required field are major.

  Two limits of that promise, stated because a caret range makes them reachable:

  - A `switch` over an exported union must have a `default` branch. An exhaustiveness check that assigns the remaining case to `never` fails when a minor adds a member, and this promise does not cover it.
  - Declare the lowest 1.x you actually use. A package that reads an export added in 1.4.0 must declare `^1.4.0`, because `^1.0.0` lets a resolver keep 1.0.0.

  Consumers must declare `^1.<lowest minor used>.0`.
  A caret range admits every later additive minor without a consumer release.
  The single-generation window `>=X.Y.0 <X.(Y+1).0` is retired and must not be reintroduced.

## 0.56.0

### Minor Changes

- 4245a0b: Bind exact interactive session references to the canonical execution preparation receipt.

  Add retry-safe typed prompt commands and provider-issued control claims for prompt, stop, and writable terminal attachment.

## 0.55.0

### Minor Changes

- 986ef57: Add durable references and controls for exact native coding-agent TUI sessions.

  The contract binds each session to one canonical start request, exact run, requested profile, admitted profile, harness, and process incarnation.
  It keeps generic shell terminals separate from native coding-agent sessions.

## 0.54.0

### Minor Changes

- d7be4d4: Allow namespaced provider interaction kinds to use the canonical per-turn request, response, and replay protocol.
  Make omitted posture keys type as `boolean | undefined`.
  Export shared checks for credential-bearing config names and runtime process-control environment names.

## 0.53.0

### Minor Changes

- 5ab7e8c: Carry strict per-turn interaction requests from the shared interface to Sandbox backend prompt options.

## 0.52.0

### Minor Changes

- c4e1978: Add caller cancellation as a canonical stream status and keep the Agent Core status type aligned with that contract.
- 18dd3ce: State the replay cursors an interactive terminal can serve.

  `AgentTerminalSession` now carries `cursors`, the `earliest` cursor `events` accepts and the `latest` frame the handle holds, validated by `TerminalReplayWindowSchema`.
  A terminal retains a bounded number of frames, so a consumer that holds no cursor, or holds one the handle dropped, reads the window and resumes from a cursor that still exists instead of being refused for good.

## 0.51.0

### Minor Changes

- 3cdb9d4: Expose detached environment metadata and preserve a recursively frozen Sandbox metadata snapshot in the Tangle provider.

## 0.50.0

### Minor Changes

- bdb076b: Add the environment-scoped capability document.

  `AgentEnvironment.capabilities` is an optional document that describes one environment.
  A capability the connected deployment decides cannot be stated by `AgentEnvironmentProvider.capabilities()`, because one provider reaches deployments of different ages; a provider that measures such a capability per environment publishes the measured answer here, and the operations that environment exposes match it.

  `runAgentEnvironmentProviderConformance` and `runSessionReplayConformance` now bind every environment-scoped check to that document when the environment publishes one, and to the provider document otherwise.
  The provider report gains `environmentCapabilities`, which is the document the checks ran against.

## 0.49.0

### Minor Changes

- a47e59e: Add an optional `maxTotalTokens` execution limit for the accounted input and output token total.
  Terminal model settlements now carry required accounted input tokens per call and the router's `usageWithinLimits` result.
  The strict schemas reject missing or malformed accounting fields.
- d93bac3: Add an optional normalized environment observation surface and an optional provider-neutral interactive-terminal contract.
  Each observation carries a required freshness discriminator, so a missing value never reads as a measured zero, and the endpoint type holds no credential field.
  All additions are optional and additive; a provider that declares neither surface still validates.

## 0.48.0

### Minor Changes

- c9856a0: Reject non-canonical inputs, add narrow subpath exports, and add typed token
  limits to model hints.

  `isCanonicalJsonValue` now rejects a sparse array. `Array.prototype.every` and
  `Array.prototype.map` both skip holes, so a sparse `Array(1)` passed validation
  and then serialized to the same bytes as a dense `[]`. Two observably different
  values collapsed to one content digest, which read as false idempotency. The
  serializer output is unchanged, so existing digests hold; only the input gate is
  stricter. A dense `[null]` still passes.

  `InteractionDataSchema` now rejects a reserved key rather than silently dropping
  it. A record parser assigns keys onto an ordinary object, so a raw own
  `__proto__` invoked the legacy prototype setter and vanished before the field
  name schema ran, and `InteractionDataSchema.safeParse(JSON.parse('{"__proto__":"x"}'))`
  returned an empty object while `validateInteractionResponse` rejected the same
  input. The schema now inspects the raw own keys, fails loud on `__proto__`,
  `constructor`, or `prototype`, and still returns a null-prototype object. The two
  paths now agree. The reserved-name set has one owner in `interaction-fields`.

  The package now declares narrow subpath exports for the existing leaf modules:
  `profile`, `profile-snapshot`, `profile-schema`, `profile-security`, `harness`,
  `harness-capabilities`, and `interaction`. A caller can load one leaf without
  evaluating the root barrel graph.

  `AgentProfile.model` gains three optional token ceilings:
  `maxVisibleOutputTokens`, `maxReasoningTokens`, and `maxTotalOutputTokens`. Each
  is a positive integer, and each is independent. A refinement fails loud when a
  single ceiling exceeds the total; it never clamps. `reasoningEffort` stays a
  quality dial and never bounds spend. This change is the schema half only.
  Provider and materializer enforcement — recording requested against applied and
  lowering to a provider's `max_tokens` or `max_completion_tokens` before spend —
  is a tracked phase 2, the same split used for #146 and #154.

  The two input rejections are stricter validation. For a 0.x package a minor
  release is correct. A caller that relied on a sparse array or a `__proto__` key
  passing now receives a validation error; no caller in this repository does.

## 0.47.0

### Minor Changes

- facff5c: Export a model-facing JSON Schema generated from the canonical `AgentProfile` validator.

### Patch Changes

- facff5c: Document and test that authored harness and model-routing preferences participate in canonical profile identity while execution receipts separately bind overrides.

## 0.46.1

### Patch Changes

- 077635f: Add exact provider-turn interaction binding to `AgentExecutionInput` so runtimes and provider adapters share one typed identity contract.

## 0.46.0

### Minor Changes

- b44d502: Expose exact, digest-bound run-control requests and acknowledgements for retry-safe steering, cancellation, status, and reconnect operations.

  Split interaction, context transfer, workspace branching, provider conformance, and Tangle environment behavior into focused public modules while preserving the package-root API.

  Harden provider inputs, replay identity, cleanup ownership, iterator cancellation, capability reporting, and packed-consumer checks.

- d27deb9: Omit unset optional keys from merged and diffed profiles instead of writing them as `undefined`.

  `mergeAgentProfiles` wrote every axis it resolved, so merging two profiles that mention neither `tools` nor `mcp` still produced `{ tools: undefined, mcp: undefined, … }` — eleven keys on a two-key merge. RFC 8785 canonicalization enumerates own keys, so that shape is not the same document as one omitting them: `canonicalCandidateJson` refuses it outright. `applyAgentProfileDiff` and `defineGitHubResource` blanked keys the same way and now delete them.

  This changes published merge semantics, so it is a minor rather than a patch: an overlay entry holding `undefined` no longer erases the base value. `{ harness: 'codex' }` merged with `{ harness: undefined }` now keeps `codex`, matching the rule profile canonicalization already applies — an `undefined` entry reads as "not specified", and removal stays the `remove` channel's job.

## 0.45.0

### Minor Changes

- d8020a5: Add `prime` (PrimeIntellect prime-agent, the RLM fork of the pi line) to the canonical harness enum, with its reasoning-effort set (`none…ultracode`, mapping to the fork's `--thinking off…max`) and system-prompt controls (`replace` + `append`). `prime` is router-backed: no provider lock. It is deliberately distinct from `pi` — the fork's wire protocol has diverged and its daemon rejects pi-line clients.

## 0.44.0

### Minor Changes

- 3bbafd2: Separate replacing the harness's system prompt from adding to it.

  `AgentProfilePrompt.systemPrompt` was documented as full replacement but reached most harnesses as an addition — `agent-provider-cli-bridge` pushes it as a leading `role: "system"` message on top of the harness's own prompt, and claude-code folds it into `--append-system-prompt`. Only harnesses with a real replacement control (`pi --system-prompt` with context files, skills, and templates off; gemini `.gemini/system.md`) delete the built-in prompt. One field carried two opposite meanings and nothing reported which one a caller got, so a profile written to remove the harness's instructions silently ran with them still in force.

  Add `AgentProfilePrompt.appendSystemPrompt` for the additive intent, distinct from both `systemPrompt` (replacement) and `instructions` (the lower-privilege project-instruction surface). Setting replacement and addition together is legal and ordered — the addition composes on top of the replacement — because `mergeAgentProfiles` composes the two fields independently, and refusing the pair would let two valid profiles merge into an invalid one. Additive text now concatenates on merge rather than overwriting, so an overlay cannot silently delete what a base added.

  Change `AgentProfileCapabilities.systemPrompt` from `boolean` to `{ replace: boolean; append: boolean }`, both required. A backend that can only add text declares `replace: false` and must refuse a profile carrying `systemPrompt` instead of appending it. The object is required rather than an added optional flag so every declaration site is a compile error and every capability document still carrying the bare boolean fails validation, rather than being read as "replacement supported" — which for every append-only backend is false.

  Carry the split through the rest of the contract: `appendSystemPrompt` is the thirtieth canonical materialization leaf at `/prompt/appendSystemPrompt`, `AgentProfilePromptRemoval` can remove either intent alone, and `AgentCandidateProfilePlanMaterial` records the added prompt separately from the replacement so the same bytes under the two intents are two different plan identities.

  Declare the measured bits at every provider, from the harness rather than from the wire. `harnessSystemPromptIntents(harness)` joins the harness capability layer as the single measured table: claude-code and pi own both intents, codex and gemini own replacement only, opencode owns addition only, and every other harness owns neither — including the ones whose prompt path is a `role: "system"` chat message, which is flattened into the user turn before the CLI sees it. `defaultCliBridgeCapabilities(harness?)` and `defaultTangleSandboxCapabilities(harness?)` now read that table; both adapters forward the profile to a layer that picks the harness, so an unnamed harness declares `{ replace: false, append: false }` rather than promising what it cannot check. Declaring from expressibility was the failure this replaces — a caller reading `replace: true` from the tangle adapter and running an opencode sandbox got a refusal. daytona, e2b, and computesdk materialize no profile prompt and keep `{ replace: false, append: false }`.

  `harnessSystemPromptIntents` answers for a plan-forwarding executor, and now says so. Both callers lower a profile to files, env vars, and flags and hand the result to a launcher they do not own, so the harness alone decides what they can promise. One control in the table does not fit that shape: opencode's `agent.<name>.prompt` really does replace its built-in prompt, but it binds to the single agent whoever starts the server selects, which a plan cannot name — so `opencode` reads `replace: false` here while an executor that writes opencode's server config and picks the primary agent honors replacement and declares `replace: true` for itself. The table stays harness-keyed rather than widening: a `true` there would promise the intent to every plan-forwarding caller, and none of them can deliver it. An executor that owns a launcher control states that where it binds it.

  Stop `agent-provider-cli-bridge` synthesizing a `role: "system"` message from `prompt.systemPrompt`. It lowered the replacement intent as an addition — the defect this release exists to remove — and, since the same request also carries `agent_profile`, the bridge rejected it outright for mixing system-role messages with a profile. Both intents now travel only on `agent_profile`, where the bridge binds each to the control its harness owns or refuses it.

## 0.43.1

### Patch Changes

- 682814e: Offer codex `none` and pi `ultracode` in the reasoning-effort sets.

  Both were measured against the pinned CLI binaries and both were reachable all along: the codex API enumerates `none` first in its own error, and `pi --thinking` accepts `max`, which canonical `ultracode` maps to. The picker hid them, so turning thinking off on codex and reaching pi's top rung were not selectable.

## 0.43.0

### Minor Changes

- 7000e82: Define explicit retained-run capability proof and digest-bound, retry-safe cancellation requests and acknowledgements.

## 0.42.1

### Patch Changes

- f681bb0: Add caller-defined maximum lengths to text and secret interaction fields and enforce them when validating answers.

## 0.42.0

### Minor Changes

- cece8b3: Bind native same-session continuation requests to the exact new turn digest.
  Add an optional provider capability and session operation that atomically verifies the boundary, durably admits one operation identifier and request digest, returns a runtime-validated result plus current control reference, replays that exact outcome after uncertain transport failures, and rejects changed input without dispatch.

  Keep timeout and abort controls outside the digest-bound turn.
  Extend portable-context conformance to prove exact turn binding, result and control-reference recovery, changed-turn conflict, and zero duplicate continuation effects.

## 0.41.0

### Minor Changes

- 7011e7e: Add provider-neutral durable run references, strictly validated capabilities and replayable event envelopes, scope-bound interaction acknowledgements, request-bound portable context transfer with enforced token limits and provider-confirmed fresh sessions, retry-safe native continuation, and recoverable workspace branching contracts.
  Keep the original SDK adapter interaction method source-compatible and add a separate durable command method.

  Add reusable conformance checks for detached competing-run isolation, every interaction acknowledgement outcome, real over-limit planning, cross-request rejection, context receipts, retry conflicts, continuation boundaries, workspace operation recovery, dependency-ordered cleanup, absent disabled operations, and combined operation/cleanup failures.

  Add exact session and immutable execution control references to detached and reconstructed Tangle sessions, bind result, replay, and cancel to that exact execution, validate capability and Sandbox result data, omit disabled methods, adapt inclusive Sandbox replay to exclusive cursors, reject unproven or mismatched receipts without advancing local state, and fail explicitly for unsupported context inputs.
  Pack and test the Tangle provider together with the interface, testkit, and public Sandbox 0.17.0 dependency.

- 32acb32: Add `forge` and `cursor` to `HarnessType` / `harnessTypeSchema`.

  Both ship full provider adapters downstream (`sdk-provider-forge`,
  `sdk-provider-cursor`), but were absent from the canonical enum, which forced
  agent-dev-container and agent-app to maintain divergent copies of the harness
  taxonomy. They are multi-provider CLI runners with no vendor lock, so they carry
  no entry in the capability tables and resolve as router-backed — matching the
  behavior downstream already relied on.

## 0.40.0

### Minor Changes

- 886666b: Add the canonical `snapshotAgentProfile` intake function to detach, validate, and recursively freeze an exact `AgentProfile` without adding execution policy or defaults.

## 0.39.0

### Minor Changes

- 7c68070: Accept exact `AgentProfileDiff` changes across every profile axis in measured profile-improvement experiments while preserving existing granular surface labels.
- dfec816: Add a canonical `diffAgentProfiles` inverse that constructs deterministic existing `AgentProfileDiff` steps across every profile axis.

## 0.38.0

### Minor Changes

- 71d3391: Add a strict pre-compute execution preparation receipt with exact AgentProfile path coverage, model fidelity, workspace lease/source/prepared-content binding, profile activation evidence, expiry, and canonical digest validation.
  Represent MCP arguments, environment, headers, and hook environment as explicit public values or opaque secret references, while treating all remaining profile text and reference keys as caller-declared public identity with recognizable-pattern refusal as defense in depth.
  Add a self-hashed provider-neutral workspace lease lifecycle whose sealed and execution-bound phases connect source policy, profile activation, prepared content, and the exact execution-preparation receipt without serializing the private owner capability.

## 0.37.0

### Minor Changes

- 6ebe9d2: Add content-bound source, license, attribution, notice, and transformation provenance to frozen candidate resources.

## 0.36.0

### Minor Changes

- c8da041: Require an `executionRef` on every measured profile-improvement experiment and run receipt.
  Activation records targeting `agent-profile` must carry that reference, and validators reject receipts produced by a different runner.

## 0.35.0

### Minor Changes

- 87bae75: Require candidate and profile-improvement run receipts to record executed steps.
  Validate duration, steps, model calls, input tokens, output tokens, and execution spend against the exact frozen limits before evidence can support an improvement decision.

### Patch Changes

- 0660698: Export the candidate identity primitives (`Sha256Digest`, `sha256DigestSchema`, `sha256Utf8`, `sha256Bytes`, `canonicalCandidateJson`, `canonicalCandidateBytes`, `canonicalCandidateDigest`) as explicit named exports on the package root so external consumers can rely on them independent of internal barrel layout.

## 0.34.0

### Minor Changes

- dc2990e: Add a portable, validated source reference for signed agent improvement proposals.
- 9483fb0: Define source-bound measured prompt and skill improvements as ordered `AgentProfileDiff` patches without persisting full profiles.
  Use `candidateDigest` as the activation record's single candidate identity field.
  Remove the old question adapter types and helper; providers now emit `InteractionRequest` directly.
  Require canonical runner names and remove shorthand runner aliases and normalization.

## 0.33.0

### Minor Changes

- b24db38: Define immutable, tenant-bound context delivery for Tangle Intelligence.

## 0.32.0

### Minor Changes

- fada902: Define a provider-neutral exact process environment with immutable images, explicit resources, bounded exact-byte files, collision-safe creation, and recoverable shell-free processes with exact terminal reasons.
  Implement provider-secret-free, network-limited execution and recovery for attested Tangle sandboxes, with reusable lifecycle checks for every contract.

## 0.31.0

### Minor Changes

- d8227eb: Add expiring apply/restore authorizations and typed idempotent activation outcomes.

## 0.30.0

### Minor Changes

- 4074c47: Reject unknown fields at every defined AgentProfile object boundary, make profile and candidate MCP definitions exact local, remote, or disabled configurations, align reasoning capabilities with the native CLI controls, and bind exact system-prompt replacement to candidate profile-plan identity.

## 0.29.0

### Minor Changes

- e1c362e: Add one immutable candidate experiment shared by evaluation and execution, with exact baseline and candidate bundles, benchmark tasks, repetitions, seeds, and Runtime receipts.

### Patch Changes

- a00d0a3: Build only before publishing so installed package artifacts can be repacked with lifecycle scripts enabled.

## 0.28.0

### Minor Changes

- f6dfea0: Collapse the unlaunched candidate, profile-diff, and improvement contracts to one canonical shape without schema version fields or frozen compatibility exports.

## 0.27.2

### Patch Changes

- d6685fa: Declare the package side-effect-free so bundlers tree-shake unused modules (the deprecated candidate compat schemas in particular) out of application bundles.

## 0.27.1

### Patch Changes

- 0103410: Restore the pre-unification candidate outcome and receipt exports as deprecated compatibility aliases so published consumers that still import the old names resolve at ESM import time. Shape-identical renames (profile-plan/benchmark-result material, settlement call and settlement material V2, and their schemas) re-export the current symbols; symbols whose shape changed (bundle/workspace-manifest/execution-plan/materialization-receipt/run-receipt V1, run-receipt V2, the run-receipt union, settlement material V1, and model usage) are re-declared under their frozen shapes. `sameFixedSpend` is re-exported.

## 0.27.0

### Minor Changes

- f10a949: Add the durable plan submission host, typed plan continuation, plan stream record, and required execution outcome contract.

## 0.26.1

### Patch Changes

- 8f8d4bb: Validate large embedded base64 artifacts with a stack-safe linear scan instead of a backtracking regular expression.

## 0.26.0

### Minor Changes

- d5d542d: Candidate tasks can declare either a workspace change or a bounded media output.
  Repository identity is tracked independently, and output receipts retain their media constraints.
  The package now owns the improvement proposal, review, measured comparison, and successful execution evidence schemas.
  Candidate bundles, workspace records, execution plans, materialization receipts, model-settlement evidence, and task outcomes use version 2; run receipts use version 3.
  Model-settlement material retains its previously published version 2 shape.

### Patch Changes

- d5d542d: Preserve absent resource arrays when merging agent profiles so empty profile diffs remain no-ops.

## 0.25.0

### Minor Changes

- a26171f: Bind the exact benchmark grader implementation to every candidate execution plan.

## 0.24.0

### Minor Changes

- 8b2576f: Add a backward-compatible V2 candidate model settlement that binds every model call to its router-generated identity, terminal status, exact timing, token accounting, and fixed-point cost.

## 0.23.0

### Minor Changes

- bca9ea6: Bind each model-calling candidate execution plan to an exact evaluator-approved gateway domain allowlist while preserving disabled general network access.

## 0.22.0

### Minor Changes

- 96c6e84: Add V2 candidate run receipts with fixed-point model usage, per-call settlement evidence, exact repository outcomes, and pinned benchmark results.

### Patch Changes

- 73759a5: Require every candidate benchmark result to carry a non-empty durable reference to the raw grader output behind its score and pass verdict.

## 0.21.0

### Minor Changes

- 2d70211: Add the versioned sealed `AgentCandidateBundle` contract with content-addressed profile, source, built-workspace, task, and trace evidence; one exact model and reasoning effort; evaluator-owned authorization; shell-free network-disabled execution; fresh task-scoped memory; lineage and spend; RFC 8785 identity documents; and materialization and run receipts.

### Patch Changes

- f5cbf34: Bind the exact UTF-8 task instruction digest, byte length, and closed delivery mode in every candidate execution plan.
- 9ad63d0: Add the profile harness preference to `AgentProfileDiff` set, removal, changed-axis, and pruning operations, while ensuring removals and pruned fields cannot affect unrelated profile axes.

## 0.20.0

### Minor Changes

- afe552d: Add optional `AgentProfile.harness` — a typed, executor-overridable preferred execution harness (`HarnessType`). Formalizes the `profile.harness` runtimes already read untyped; the authored preference participates in canonical profile identity while execution receipts separately bind any override, and it becomes a first-class lever an improvement loop can optimize.

## 0.19.0

### Minor Changes

- e0a8e98: Add AgentProfileDiff, a portable full-profile patch contract with apply, prune, changed-axis, and schema validation helpers.

## 0.18.0

### Minor Changes

- 1f2821b: Add `allowCustom` to select interaction fields: when set, `validateInteractionAnswer` accepts non-blank write-in values beyond the declared options, and `questionAnswerSpec` propagates the flag from `LegacyQuestion.allowCustom`. Enables "Other…" style questions where the user supplies their own text as the answer value.

## 0.17.1

### Patch Changes

- f7ca568: Align Codex reasoning support with the live model catalog in harness capability helpers.

## 0.17.0

### Minor Changes

- 175521c: Reconcile per-harness reasoning-effort sets with the real cli-bridge adapters so the chat picker no
  longer offers levels a harness can't actually run (gtm-agent#398):

  - `codex` → `minimal·low·medium·high` (drop the inert `none`; xhigh/ultracode aren't accepted)
  - `claude-code` → `low·medium·high·xhigh·ultracode` (its `--effort` ladder; `ultracode` stands in for
    the adapter's `max`; `none`/`minimal` dropped as redundant)
  - `pi` / `openclaw` → cap at `xhigh`
  - `kimi-code` → binary `minimal`/`high` (its `--thinking` on/off toggle), not five levels
  - `acp` added to the ignore-effort set (its runner reads no `reasoningEffort`)

  Adds an explicit `harnessReasoningEffortsOverride` for non-`none…ceiling` sets; `harnessReasoningEfforts`
  prefers it over the ceiling slice.

## 0.16.0

### Minor Changes

- dd7c4fe: Add harness selector-support capability: `harnessHonorsModel`, `harnessHonorsEffort`, and
  `harnessHonorsSelectors`. These report whether a harness's runner actually honors the per-turn model
  and reasoning-effort pickers (grounded in the cli-bridge adapter audit: `amp` drops both;
  `openclaw`/`nanoclaw` drop the model; `factory-droids`/`hermes`/`nanoclaw` drop the effort). Chat
  pickers use these to trim or mark harnesses up front, so a user's model/effort choice is never
  silently ignored. Distinct from `reasoningEffortsFor` (which levels a harness can express).

## 0.15.0

### Minor Changes

- ecd2adc: Make agent-interface the single source of truth for harness↔model snapping, and correct nanoclaw's capabilities.

  - `nanoclaw` is now treated as router-backed (runs any model via the Tangle router) instead of Anthropic-locked, and its reasoning ceiling is `none` (its runner sends no thinking flag) instead of `ultracode`.
  - Add `snapModelToHarness(harness, modelId, candidateIds)` and `snapHarnessToModel(harness, modelId)` so consumers (sandbox-ui, agent-app) import the catalog-aware snap logic instead of hand-rolling divergent copies.

## 0.14.0

### Minor Changes

- 6591b16: Add the provider-neutral agent environment contract plus provider packages for Tangle Sandbox, CLI bridge, ComputeSDK, E2B, Daytona, and shared provider conformance tests.

## 0.13.0

### Minor Changes

- 5d8d8ec: BREAKING: remove the deprecated `question` stream event and `submitQuestionAnswer` adapter method. Use the generalized `interaction` event (`kind: "question"`) and `respondToInteraction` introduced in 0.12.0.

## 0.12.0

### Minor Changes

- c63e325: Add the generalized interaction contract for human-in-the-loop.

  `InteractionRequest`/`InteractionResponse` envelope with a self-describing `answerSpec` (text/number/boolean/select/secret fields), an open `kind` label (well-known: `question`, `permission`, `plan`), graduated `PermissionGrant` values, generic `validateInteractionAnswer`, the `respondToInteraction` adapter method, and a `BackendCapabilities.interactions` declaration. New ask types need no contract change; the shape mirrors MCP elicitation. The legacy `question` stream event and `submitQuestionAnswer` adapter method remain (deprecated) for back-compat.
