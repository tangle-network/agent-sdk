# @tangle-network/agent-provider-cli-bridge

## 3.0.1

### Patch Changes

- fb8c80e: Three more places say what is known about a run that ended without proof.
  
  - Reading such a run again fails with the new exported `CliBridgeRunEndUnprovenError`, whose `controlRef` names the run. The message stays as it was. A live stream that ended without a terminal result fails with the same error when the run's end is unknown, where it said only "stream ended without a terminal result".
  - `environment.destroy()` with `closeNativeSessionsOnDestroy` tries to close every session before it fails. It stopped at the first one that could not be closed and left the others open. Several failures arrive as one `AggregateError`; calling `destroy()` again closes what is left.
  - Resuming `environment.stream()` with `lastEventId`, when the run turns out to be cancelled after its stream said completed, now asks how it ended, as the other resumed streams do.

## 3.0.0

### Major Changes

- a45d008: Closing a cli-bridge environment no longer fails when the Bridge cannot prove that an agent stopped. `environment.destroy()` finishes its clean-up and resolves with `{ agentMayStillBeRunning: [...] }`, the exact runs that may still be running. A run counts as stopped only when the Bridge says how it ended.
  
  This is a major version of the provider because a caller that ignores the answer takes the environment for gone. Before you move to it, use an agent-runtime that reads the answer: 18.0.0 or later.
  
  Cancelling a single run still fails without proof, now also when the run's end is unknown or the Bridge has no record of it. So does leaving `environment.stream()` early (`break`) when the run ends as unknown; the close afterwards names the run. The answer has a new type, `AgentEnvironmentDestroyResult`, and `AgentEnvironment.destroy` returns `Promise<void | AgentEnvironmentDestroyResult>`.
  
  Callers read the answer of `destroy()`: while `agentMayStillBeRunning` is not empty, the environment must not be treated as gone. Two more places follow the same rule for a run that ended without proof (`terminal` with the status `unknown`):
  
  - `closeExactCliBridgeSession` still closes the session of such a run and then fails with the new `CliBridgeSessionCloseUnprovenError`, whose `controlRef` names the run. It returned as if the agent had stopped. Repeating the call answers the same. Start no second run of that work before someone has looked.
  - Reading such a run again, as `session.events()` does after a restart, fails at the end of its stream. It could report a completed turn, or a safely cancelled one. Resuming `environment.stream()` with `lastEventId` after the run was reported as cancelled now asks how it ended. A proven cancel ends the stream cleanly. An unknown end fails the same way, and the close still names the run. Both readers also fail when the Bridge still calls the run active after 30 seconds. That is not an end: read again from the same event.
  
  An environment rebuilt by another process cancels nothing and names no run when closed; ask `session.status()`.
  
  The types say it too: `create` and `get` of `CliBridgeProvider` return the new `CliBridgeEnvironment`, whose `destroy()` is always there and returns the answer. Code that hands the call on as `Promise<void>`, or implements `CliBridgeProvider` itself, no longer compiles until it does.

### Patch Changes

- Updated dependencies [a45d008]
  - @tangle-network/agent-interface@5.10.72

## 2.0.47

### Patch Changes

- a11cdf5: A CLI Bridge run keeps its billed cost while it runs when the Bridge reports a `cost` without `cost_known`, as earlier ones do. In 2.0.46 the cost disappeared from `observe()` after the second model call until the result arrived.

## 2.0.46

### Patch Changes

- e2c219a: Read CLI Bridge streams with the shared SSE reader in `@tangle-network/agent-core/sse` instead of a second copy of it.
- b41bbeb: Token usage of a CLI Bridge run now reads the same while it runs, in its result and after a reconnect. When a model call in a retained session reported only part of its tokens, the run showed the sum of the other calls as if it were complete. It now shows the usage as unknown, and `metadata.provider_usage` keeps every counter the Bridge reported. An estimated count carries `tokensKnown: false`. `observe()` withdraws a total that turned out to be incomplete. A retained session's result also names its number of model requests.
  
  An environment observation and a child task accept usage marked `tokensKnown: false`, as a turn result already did. `createExecutionUsageLog()` in agent-interface is the one record of an execution's measured usage that both providers use.
- def7225: A later environment can continue a cli-bridge session. Before, the provider sent the environment's metadata as part of the session's identity. Agent Runtime labels every environment with a key of its own, so a graph step that resumed a session failed each time with "has a different creation request digest". Metadata is no longer sent with a session. Sessions that an earlier release created are still found from the environment that created them.
  
  When something a session was created with did change, the error names it, for example "cwd, env changed". After a restart it can only list what is compared.
- 771f15f: A provider that continued a session after a restart now names the fields a later request changed, for example `cwd, env changed`. Before, only the process that created the session could. The Daytona README names the Node version the package needs, 22.19.
- Updated dependencies [b41bbeb]
  - @tangle-network/agent-interface@5.10.70

## 2.0.45

### Patch Changes

- 170620a: Upgrade the non-Daytona provider SDKs to current releases: e2b 2.68.0, @boatdev/sdk 1.17.0, @tangle-network/sandbox 1.0.1140, @modelcontextprotocol/sdk 1.32.3, undici 8.14.1, and @tangle-network/agent-profile-materialize 1.1.671. E2B file reads omit `format` so they stay text under 2.68's stricter check. The Tangle sandbox peer floor stays `>=1.0.913`. computesdk 4.1.14 and later stay accepted; the package is now built and tested against 4.2.9.
- Updated dependencies [170620a]
  - @tangle-network/agent-core@1.0.9

## 2.0.44

### Patch Changes

- 61774f0: Requests to a CLI Bridge or a sandbox box don't follow redirects. If your `baseUrl` redirects, set it to the final address.
- Updated dependencies [d8a3623]
- Updated dependencies [61774f0]
  - @tangle-network/agent-interface@5.10.67

## 2.0.43

### Patch Changes

- 643dce5: Box create now waits on the Bridge's readiness read, `GET /health?ready=1`, instead of `GET /health`. From cli-bridge #574 on, plain `/health` is liveness and reports a backend that no probe has reached as `unknown`, which the old read treated as a failed box. A Bridge older than #574 ignores the query and measures as before, so every pinned box image keeps working.

## 2.0.42

### Patch Changes

- 0de9b07: Let private graph runners close their own finished native sessions when destroying the environment. This frees executor slots for subsequent workers while keeping sessions available for reuse by default. Preserve generated message and part IDs when a reader reconnects to an exact run.

## 2.0.41

### Patch Changes

- 694b40d: Retain the subscription error and sign-in guidance when Bridge refuses a session before its first turn.
- Updated dependencies [4e38bc8]
- Updated dependencies [f06be72]
  - @tangle-network/agent-interface@5.10.53

## 2.0.40

### Patch Changes

- 7fd808a: A failed run's result names the cause the Bridge recorded.
  
  A retained session's failure ends the event stream with a terminal `status: failed` event and no error frame, and the result's `error` was the fixed text `cli-bridge run ended error`. The Bridge's `detail` stayed in its store. A boxed OpenCode lane that failed in 12 s on 2026-12-14 had `socket hang up` there, and Braid could only print that no cause was recorded. The result's `error` is now `cli-bridge: <detail>` when the Bridge gave one. A run that failed without a detail keeps the old text.

## 2.0.39

### Patch Changes

- 0827485: Run the first turn of an imported session on the Bridge's one-shot route.
  
  Since 2.0.34 the capability document selects the retained native route for every runner that offers one. An environment attached to a context transfer (`provider.get(environmentId, { contextTransfer })`) took that route too, and the Bridge refused the imported session's first turn with `409 ... already owned by the legacy session API and cannot be used by the retained session API`. A model switch on a Claude Code or Codex route therefore failed after its transfer was accepted. The attached environment now runs one-shot, and its capability document has no `nativeContinuation` and no `interactions`.

## 2.0.38

### Patch Changes

- d67fc73: Carry an estimated cost as an estimate. `TokenUsage` gains `costStatus` (`known`, `estimated` or `unknown`) and `estimatedCost`; `cost` stays the billed amount. `tokenUsageCostStatus(usage)` answers the status for a producer that sets it and for one that predates it (a `cost` reads as `known`, none as `unknown`).
  
  The CLI Bridge provider now reads the price the Bridge names as an estimate: `estimated_cost` on the OpenAI wire and `estimatedCostUsd` in a retained session's usage event, which is how a Claude Code turn reports the runner's own figure. It arrives on events and on `result().usage` as `estimatedCost` with `costStatus: "estimated"` and never as `cost`, so a caller can show it as an estimate for a seat that is not billed per token. Sums keep the distinction: one estimated part makes the total an estimate, and a part with neither amount leaves it unknown. A runner that reports tokens and no price stays unknown.
  
  `costStatus` is the first field of `TokenUsage` that is not a number. Code that walks the type's keys and adds the values up, such as `Exclude<keyof TokenUsage, "tokensKnown">`, must leave `costStatus` out as well.
  
  The capability document gains two optional keys a provider states for a runner: `sessions.commands` (the runner lists the commands a session accepts) and `turnInput.image` (an image part reaches the runner as its own image input). Absent means the provider does not say. The CLI Bridge provider carries both from the Bridge's document, and `cliBridgeControls` reads them as `runnerCommands` and `nativeImageInput`, so a client need not probe once the Bridge publishes them.
- Updated dependencies [d67fc73]
  - @tangle-network/agent-interface@5.10.51

## 2.0.37

### Patch Changes

- 78623d8: Add the runner's own lists to the provider. `provider.runnerCommands({ sessionId })` reads the Bridge's `GET /v1/sessions/:id/commands`: the slash commands the session's runner offers, each with its `name`, `description`, `argumentHint`, `aliases` and `source`. It answers `[]` for a runner that does not list its commands and for a Bridge that predates the list. `provider.nativeSessions({ cwd, model?, limit? })` reads `GET /v1/native-sessions`: the sessions the runner started itself in one working directory, newest first, each with `id`, `cwd`, `updatedAt` and `title`. A refusal is a `CliBridgeListingError` carrying the Bridge's code and HTTP status.
  
  A terminal run's `result()` now names the first event its sums start from (`metadata.firstEventId`), so a caller can tell a whole-run usage total from one the Bridge's event retention cut short.
- 2a0a18e: Add an optional `privilege` to the portable AgentProfile: who the profile's sandbox runs commands as, `user` (uid 1000), `rootless` (root inside the sandbox's own user namespace) or `root`. Unset uses the account's default, then `user`. The strict profile and candidate schemas admit only those three values, `AGENT_PROFILE_PRIVILEGES` and `agentProfilePrivilegeSchema` export them, and a profile diff can set or remove the field. A privilege is a materialization axis at `/privilege`: an execution preparation receipt must cover it, and an unsupported privilege is refused even when `resources.failOnError` is false, so it never runs as another user. The CLI Bridge sandbox provider runs `user` and refuses `rootless` and `root`.
- Updated dependencies [2a0a18e]
  - @tangle-network/agent-interface@5.10.50

## 2.0.36

### Patch Changes

- c3abb97: Serve a terminal run's observer through its run reference. With `interactiveAgent: true`, `environment.session(ref.run.sessionId, { controlRef: ref.run })` reads the Bridge's `GET /v1/interactive/:sid/events` as the canonical events of a structured run: each event's `id` is its replay cursor for `events({ since })`, the stream stays open while the runner lives and ends when it exits, and `result()` returns the runner's last text and the usage summed over the run, bound to the run reference. `status()` maps the terminal's state. The session observes only: `prompt()` and `cancel()` refuse and name `environment.interactive(ref)`. The same call works on an environment rebuilt with `provider.get(id)`.

## 2.0.35

### Patch Changes

- b2cba00: Expose the Bridge's terminal sessions as `interactiveAgent`. With the new provider option `interactiveAgent: true`, the provider reads `GET /v1/interactive` beside each capability document. When the Bridge serves the terminal routes and the environment's runner is installed there, it publishes the nine `interactiveAgent` flags and puts `startInteractive` and `interactive(ref)` on the environment, including one rebuilt with `provider.get`. `cliBridgeControls(capabilities).terminal` carries the flags. A session handle claims control, reads status, attaches a terminal (events with a replay cursor, input, resize, detach), sends a prompt and stops the runner; a refusal is a `CliBridgeInteractiveError` with the Bridge's `code`. Without the option nothing changes: no request goes to the new path.

## 2.0.34

### Patch Changes

- 7346679: Select the Bridge's retained native session by capability for every runner, and add steering.
  
  A route whose running Bridge reports the whole retained contract with `nativeContinuation` now runs every turn in the runner's one retained process (`/v1/sessions`), whatever the runner; before, only a Pi route did, and Claude Code and Codex turns each started a new process. `session.steerRun` sends text to the running turn through `/v1/sessions/:id/steer`. Interaction kinds, answer fields and scopes are published as the Bridge advertises them. `cliBridgeControls(capabilities)` projects a capability document onto `retainedSession`, `steer`, `interactionKinds`, `inputParts`, `nativeContinuation` and `terminal`.
  
  What changes for a consumer that calls `provider.capabilities()` before `create` on a Claude Code or Codex route of a Bridge with native sessions for them:
  
  - The runner asks before it uses a tool. A consumer that never answers interactions must set `interactionPolicy: 'unattended-allow'`; with the default `interactive`, each prompt waits for `respondToInteraction`.
  - The session keeps one runner process and one Bridge executor slot until `closeExactCliBridgeSession` closes it.
  - A session id that already has one-shot turns on the Bridge is refused on its next turn, with the Bridge's reason; continue it under a new session id.
  - Sandbox execution, `workspace.repoUrl`, `gitRef`, `image` or `environment`, `resources`, `secrets` and a turn `timeoutMs` are refused at dispatch on such a route.
  
  Pass `capabilities: defaultCliBridgeCapabilities(harness)` to keep one process per turn. A create that `provider.capabilities()` did not precede is unchanged.

## 2.0.33

### Patch Changes

- 2fbbbc2: OpenCode seats can replace the default system prompt, append instructions, or do both. CLI Bridge and the provider test kit use the workspace materializer that selects the profile's primary agent.
- Updated dependencies [2fbbbc2]
- Updated dependencies [231cdf4]
  - @tangle-network/agent-interface@5.10.49
  - @tangle-network/agent-core@1.0.5

## 2.0.32

### Patch Changes

- e8c0304: Keep the command exit code in tool result metadata when CLI Bridge reports one. An older stream or an interrupted command can still report an outcome without a code.

## 2.0.31

### Patch Changes

- 57990bc: Wait for the Bridge to commit a streamed error on the same run. Return confirmed provider rate limits as capacity failures with any supplied reset time, preserving the observed usage.

## 2.0.30

### Patch Changes

- 12a3ea5: Show the command or other tool inputs as soon as the Bridge finishes streaming them. One-shot turns keep the same call ID through execution, completion and failure.

## 2.0.29

### Patch Changes

- a1a6f24: Allow a graph to request a typed response from OpenCode when its Bridge reports native retained JSON schema support.

## 2.0.28

### Patch Changes

- 45db3ba: Expose a tool-free retained turn when the selected backend can enforce it.
- Updated dependencies [45db3ba]
  - @tangle-network/agent-interface@5.10.44

## 2.0.27

### Patch Changes

- ee13ba6: Preserve the declared usage mode on retained native Bridge events so consumers can account for token receipts without guessing whether they are incremental or cumulative.

## 2.0.26

### Patch Changes

- 1fe232b: Preserve the observed provider model from retained native Bridge events so graph evaluation can verify the model that answered.

## 2.0.25

### Patch Changes

- 866d966: Match Bridge's retained session identity when runtime attachments change and send the current attachments with each live turn.

## 2.0.24

### Patch Changes

- 1ce5854: Send the Runtime coordination bearer only with the live retained turn, keeping it out of session creation.

## 2.0.23

### Patch Changes

- edb388e: Route authored Claude JSON schemas through exact native retained sessions. The provider refuses a schema when the selected Bridge route lacks that support.

## 2.0.22

### Patch Changes

- 6503142: Let an agent profile declare a native JSON output schema. Include the schema in profile identity and diffs. Discover structured output support on the exact retained Claude route.
- Updated dependencies [6503142]
  - @tangle-network/agent-interface@5.10.35

## 2.0.21

### Patch Changes

- 62bd89a: `CliBridgeExecution` host execution accepts `acquireTimeoutMs`, the cli-bridge wire field that sets how long a turn may wait for a host executor slot before the Bridge answers `executor_saturated`. The Bridge already accepted it and caps it at its own ceiling, but the type omitted it, so no provider caller could send it and every turn waited the Bridge's default. A local graph run lost map items to that wait when the map was wider than the host's free slots. The package also exports `MAX_CLI_BRIDGE_TIMEOUT_MS`, the largest timeout or wait the Bridge accepts, so a caller asks for the longest wait without restating it.
- d988e24: Refuse an exact keyless native model request on Router-backed sandbox placement.
- Updated dependencies [94a99fd]
  - @tangle-network/agent-interface@5.10.34

## 2.0.20

### Patch Changes

- 536cd7e: Preserve Bridge tool completions and errors as canonical retained tool parts, with the original arguments when available.

## 2.0.19

### Patch Changes

- 3d195bd: A turn's `providerOptions.backend.runtimeAttachments` now travel in the Bridge's `runtime_attachments` field, with the turn's servers replacing the environment's servers of the same alias, on one-shot requests and on retained turns. The provider used to copy them into request `metadata` or `provider_options`. Agent Runtime puts its coordination attachment there when it dispatches a replacement into the prior session of an environment it reloaded by id. The attachment's `headers.Authorization` secret-ref is a credential-bearing key, so cli-bridge refused the replacement with HTTP 400, and one harness abort ended the run (drewstone/cli-bridge#394). The rest of the turn's `providerOptions` travel as before.

## 2.0.18

### Patch Changes

- 76bdac5: `createCliBridgeProvider({ interactionPolicy })` sets who answers a retained harness's permission prompts. `unattended-allow` makes cli-bridge answer each one with allow, as a one-shot unattended turn already runs. Consumers that never answer interactions (graph runs, lanes, boxes) should set it. The default stays `interactive`.
- a3a1fda: `get(id)` on the provider that created an environment asks the Bridge for the route's capabilities when `create` did not. It repeated the document `create` published, and a `create` that runs before `provider.capabilities()` has verified the route publishes no `retainedControl`. Runtime's `reconnectRetainedRun` and `startRetainedRunInEnvironment` read that document from the environment and refused it with "cannot control a retry-safe retained run", although the route passes discovery. A document `create` resolved from the Bridge is still reused without another request, so a reattached turn keeps its transport.

## 2.0.17

### Patch Changes

- eaf4c51: `get(id)` rebuilds an environment this provider created from its recorded create input, without that create call's signal. The rebuilt environment carries the create `metadata`, including Runtime's `retainedIdempotencyKey`, and can dispatch the same turn identity again, so after one failed observation a retained turn reattaches to the run the Bridge already holds. An environment created by another provider instance, or already destroyed, is reconstructed as before: no metadata and no dispatch.

## 2.0.16

### Patch Changes

- 770f545: `AgentEnvironmentCapabilities` accepts an optional boolean `modelReroutes`: the stream reports a served-model reroute when it happens, as the CLI Bridge declares on `GET /v1/capabilities`. The CLI Bridge provider's capability discovery now drops keys it does not know, at any depth, instead of failing on a document from a newer Bridge; every known key is still validated strictly, and the shared schema stays strict for every other reader.
- Updated dependencies [770f545]
  - @tangle-network/agent-interface@5.10.27

## 2.0.15

### Patch Changes

- 767fee7: Keep the Bridge's structured subscription remedy (`cause`, `fix`, `harness`, `provider`) on a failed stream's status event as `remediation`, so a consumer can tell the caller which native login or setting to fix. The remedy is read only from the Bridge's structured fields, never from its message text.

## 2.0.14

### Patch Changes

- 2840123: Keep the Bridge's failure type and HTTP status on a failed stream's status event as `errorCode` and `statusCode`, so a consumer classifies a subscription refusal as a credential refusal instead of an unknown failure. Mark a usage receipt the Bridge estimated for a CLI that reported no usage with `tokensKnown: false`, so its counters are not settled as measured tokens.

## 2.0.13

### Patch Changes

- 93aa080: The adapter keeps `create.runtimeAttachments.mcp` after Bridge capability discovery, so dispatches that carry runtime MCP attachments are no longer refused.
  Environment ids up to the shared 512-character Agent Interface identifier limit are accepted, both minted and requested, and longer ids are refused with a message naming the limit.

## 2.0.12

### Patch Changes

- 6c2693f: Advertise create.runtimeAttachments.mcp and forward runtime MCP attachments on cli-bridge session create and chat completions.

## 2.0.11

### Patch Changes

- 70dfdd7: The box carries opencode and codex, each routed through the Router: opencode by an ambient `OPENCODE_CONFIG_CONTENT` provider table built from the registry's `MANAGED_MODEL_LADDER`, codex by `CODEX_TANGLE_ROUTER_URL`, which the pinned CLI Bridge turns into a `model_providers` entry pointing at the Router's responses wire. The live suite proves where a codex turn dials by pointing the provider at a key-rejecting listener inside the box and asserting the captured request. The live suite declares a probe axis only when the provider claims it, builds each row's provider for that row's harness alone so the document is exact, and the provider's capability document lowers the hooks, permissions and subagents axes to what a turn actually honors for the harness (opencode hooks; codex permissions, hooks and subagents), so those probes are skipped instead of failing create. Codex hooks and subagents lower on measured behavior: the pinned planner emits no codex hook artifact, and codex 0.164 exposes no in-turn delegation tool through the box's exec path.
- 2e8c48f: Every turn now restores the box's process set: the provider snapshots `/proc` before a turn and sweeps any pid the turn left behind after the stream settles, so timing-out and aborted turns no longer leak detached tool children (opencode's Bash tool spawns them detached) into later checks. The testkit accepts opencode's per-turn config files as ephemeral when the axis that proves them (deny, subagent, system) ran green.

## 2.0.10

### Patch Changes

- 67241c8: The box reads its harness set, versions and version probes from the harness catalog (`HARNESSES` in `@tangle-network/cli-agent-registry` 0.15.30, generated from agent-container's `agent-clis.json`), so it carries the Tangle sandbox image's CLI versions (`claude-code` 2.1.318, was 2.1.311). Every Router-eligible catalog harness is a box recipe or a `BOX_EXCLUSIONS` row with its reason and owner. `boxInstallScript()` is the one install step for the image and Boat. The image build refuses a registry lockfile behind the latest publish. The testkit's version and process probes come from the catalog instead of its own tables.
- 9d6cc6c: Accept compatible Profile materializer patches so applications can deduplicate the provider and Runtime onto one supported Profile release.

## 2.0.9

### Patch Changes

- 69ff234: Carry producer-owned turn failures as kind, code, resetAt and retryAfterMs. Map stopped-generation retirement and retained paths onto the platform lifecycle. Tangle credential resolvers expose read-only route validation during spawn preflight; unclassified command failures retain a stable code and process status without private stderr.
- Updated dependencies [69ff234]
  - @tangle-network/agent-interface@5.10.19

## 2.0.8

### Patch Changes

- 36b97c6: Environment lifetimes, deterministic credential/dispatch failures, and live OpenCode raw frames.
  
  - `CreateAgentEnvironmentInput` gains optional `maxLifetimeMs` and `idleTimeoutMs` (#309). The Tangle provider validates whole seconds and maps them to the Sandbox create's `maxLifetimeSeconds`/`idleTimeoutSeconds`; a provider that cannot enforce a lifetime fails the create rather than dropping it. The bridge providers clamp a requested hard lifetime to the configured one and refuse an idle timeout (these sandboxes enforce a wall clock, not idleness).
  - A credential command's deterministic binding refusals (`acct sandbox resolve`'s ResolutionError lines: seat conflicts, already-bound identities, unenrolled seats) now throw typed `model_credential_refused` naming the bounded reason, and every generic command failure carries the command's bounded last stderr line as `stderrTail` (#475) — a retry loop can finally see why.
  - A dispatch that Sandbox answers with a different execution id throws `TangleDispatchExecutionChangedError` (`code: DISPATCH_EXECUTION_CHANGED`) naming the requested and returned ids, instead of a plain Error retried as transient (#475). Runtime pairing: classify `DISPATCH_EXECUTION_CHANGED` terminal.
  - A session-bound stream treats a live `raw` frame's harness-native sessionID as backend content, like `session.updated`'s resume key; envelope positions the sidecar rewrites still compare (#328).
  
  Also: failed upstream qualification checks retain bounded, scrubbed failing-test diagnostics before cohort cleanup and upload them as distinct `-failure` artifacts (#608); the README gains the published-adapter walkthrough and the third-party adapter boundary (#514).
- Updated dependencies [36b97c6]
  - @tangle-network/agent-interface@5.10.17

## 2.0.7

### Minor Changes

- 4948c06: Vendor snapshots: checkpoint and fork on every cloud that snapshots.
  
  - `BridgeSandboxVendor` gains an optional `snapshots.create(sandboxId)` lifecycle and `BridgeSandboxCreateRequest` gains a `snapshot` restore field, distinct from a caller-chosen `environment`.
  - `createBridgeSandboxProvider` environments expose `checkpoint()` and `fork(ref)` exactly when the vendor snapshots; a vendor without the lifecycle refuses both, as it refuses every capability it cannot honor. A fork reuses the source create input minus what the snapshot already carries (repository, git ref, environment, image), keeping the requested working directory.
  - Daytona: snapshots a running sandbox by name and restores it through `create({ snapshot })`.
  - computesdk: accepts the computesdk snapshot manager, restores through `CreateInstanceOptions.snapshotId`, and honors `workspace.image` (the image must be box-compatible; build one with `pnpm build:sandbox-image --base-image`, which parameterizes the box Dockerfile's base layer without touching the pinned Bridge and harness installs).

## 2.0.6

### Patch Changes

- fce6d23: `createComputeSdkProvider({ compute, router: { key } })` runs CLI Bridge from the box image on any computesdk backing provider through `createBridgeSandboxProvider`. `turnCommand`, `mapCreateInput`, `capabilities`, `name`, `ComputeSdkLike`, `ComputeSandboxLike` and `defaultComputeSdkCapabilities` are removed: a turn runs the profile's harness through the Bridge, never a shell command built from the prompt. The cli-bridge sandbox entry exports `markedExec`, `envFileLaunch` and `untilAborted`, which the Daytona and computesdk vendors share; the Daytona Bridge env file now sits in a directory only the box user can open.

## 2.0.5

### Patch Changes

- f368d52: `createE2BProvider({ apiKey?, router: { key } })` runs each environment as an E2B sandbox from the CLI Bridge box template through `createBridgeSandboxProvider`, so a profile that runs on Tangle runs on E2B. The `turnCommand`, `Sandbox`, `capabilities` and `mapCreateInput` options and `defaultE2BCapabilities` are removed. `BOX_TEMPLATE_NAME` names the E2B template and Daytona snapshot the image build publishes.

## 2.0.4

### Patch Changes

- 92c7514: Add the `./sandbox` entry: `createBridgeSandboxProvider` turns a vendor sandbox that runs CLI Bridge from the box image into a spec-conforming `AgentEnvironmentProvider`, delegating every turn to `createCliBridgeProvider`. It refuses unsupported create fields with a typed error that names the field, validates profiles with the shared materializer, bounds turns by `timeoutMs`, and destroys a sandbox whose create fails. `renderBoxDockerfile` renders the one box image from the registry's harness pins.
- Updated dependencies [92c7514]
  - @tangle-network/agent-interface@5.10.12

## 2.0.3

### Patch Changes

- 70b86a4: Retain explicit provider model observations, identity conflicts and measured, estimated or partial usage provenance through retained results and replay. Keep compatibility model values and opaque native records separate from provider evidence, and respect cumulative usage receipts.

## 2.0.2

### Patch Changes

- a10c10e: Raise the `@tangle-network/agent-interface` floor to `^5.10.2` (bounded profile admission, Zod 54404), so an install whose lock still holds an earlier Interface fails instead of resolving silently.

## 2.0.1

### Patch Changes

- e2cc3b4: Reject unsupported readOnly environment discovery before lookup instead of silently accepting a side-effect-free contract the adapter does not implement.
- Updated dependencies [e2cc3b4]
  - @tangle-network/agent-interface@5.5.0

## 2.0.0

### Major Changes

- b8f79b3: Keep complete context plans local. Transfer only selected typed content and hash commitments, and verify the same accepted plan digest at the destination. Use `createContextTransferRequest` to project a local plan into the new wire contract. The plan digest algorithm and transfer plan shape change; receivers and consumers must upgrade together, with explicit recovery for earlier operation records.

### Minor Changes

- 66b02e3: Allow a qualified provider to reconstruct the existing destination of an accepted context transfer through get, with its authoritative receipt and exact profile, workspace, and resources. The returned handle can admit only that transfer's first turn. Missing or uncertain receipts never fall back to create, and ordinary lookup remains control-only.
  
  CLI Bridge requires deployment-confirmed attachment support. Tangle, Daytona, E2B and ComputeSDK refuse attachment before credentials or platform calls until their receivers support it. This change does not establish live provider handoff.

### Patch Changes

- 5f55bcd: Add reference-only portable workspace snapshots to the existing workspace request and an explicit create capability. Requests bind both canonical file manifests and archives, including Git state, to the existing public source lease and policy identities. Embedded file bytes and competing workspace sources are refused.
  
  Adapters without a qualified receiver refuse the request before credentials, allocation or native admission. Provider conformance checks that refusal after reconstruction and requires a restore fixture for advertised support. This contract does not claim a live provider restore until its deployed receiver is qualified.
- Updated dependencies [66b02e3]
- Updated dependencies [5f55bcd]
- Updated dependencies [b8f79b3]
  - @tangle-network/agent-interface@5.0.0

## 1.1.3

### Patch Changes

- b0eec83: Allow accepted context-transfer plans to leave provider-allocated environment identity unbound until the exact receipt. Bind the profile, workspace and resources to the transfer request digest. Runner session creation carries the caller session identifier and canonical accepted transfer request.
- Updated dependencies [b0eec83]
  - @tangle-network/agent-interface@4.0.0

## 1.1.2

### Patch Changes

- Updated dependencies [d3c2f9b]
  - @tangle-network/agent-interface@3.0.0

## 1.1.1

### Patch Changes

- 8c66bb7: Update runtime dependencies to their latest releases: zod 4.6.5 and undici 8.11.2. The Daytona provider's optional `@daytonaio/sdk` peer range now admits every 0.x release from 0.192.0, including the current 0.218.0.
- Updated dependencies [8c66bb7]
  - @tangle-network/agent-interface@2.13.1

## 1.1.0

### Minor Changes

- b52b455: Add an exact, idempotent close operation for completed native CLI Bridge sessions.

## 1.0.3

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

## 1.0.2

### Patch Changes

- f890c89: Add runtime-owned MCP create attachments without changing authored profiles.
  Providers without runtime attachment support refuse the request before creating an environment.
- Updated dependencies [2f6c186]
- Updated dependencies [f890c89]
  - @tangle-network/agent-interface@2.4.0

## 1.0.1

### Patch Changes

- 8a1b261: Bind keyed environment creation and its idempotency digest to one immutable canonical JSON snapshot.
  Unkeyed creates retain opaque provider-native values for custom mappers.
- Updated dependencies [8a1b261]
  - @tangle-network/agent-interface@2.3.1

## 1.0.0

### Major Changes

- 8b87e06: Replace ambiguous workspace cwd strings with explicitly based repository or host path references.
  Advertise supported cwd bases in provider capability documents.

### Patch Changes

- Updated dependencies [8b87e06]
  - @tangle-network/agent-interface@2.0.0

## 0.11.2

### Patch Changes

- Refresh release evidence against the current Bridge and Sandbox control contracts.
- Updated dependencies
  - @tangle-network/agent-interface@1.9.1

## 0.11.1

### Patch Changes

- a8c09d0: Bound retained result events while preserving complete text and usage totals.

## 0.11.0

### Minor Changes

- 1b7c003: Add provider-owned, retry-safe portable context transfer for exact fresh sessions.
  
  Allow an accepted destination contract to select its exact environment identifier.

### Patch Changes

- Updated dependencies [1b7c003]
  - @tangle-network/agent-interface@1.9.0

## 0.10.0

### Minor Changes

- 069e9cd: Expose the exact continued run after durable admission and before terminal output.

  The CLI Bridge provider can now hand control to runtimes before it waits for the continued turn to finish.

### Patch Changes

- Updated dependencies [069e9cd]
  - @tangle-network/agent-interface@1.8.0

## 0.9.6

### Patch Changes

- 655a60f: Add `sameAgentRunControlRef` to `@tangle-network/agent-interface`.
  It owns the question "do these two references name the same run", and answers it over the reference's canonical form rather than a list of field names, so a reference that gains a coordinate is compared on it without a caller having to remember.

  The two cancellation and control acknowledgement matchers and the cli-bridge adapter's retained control and native continuation checks now call it instead of comparing by hand.

- Updated dependencies [22070e6]
- Updated dependencies [e04c96c]
- Updated dependencies [6397cbb]
- Updated dependencies [655a60f]
- Updated dependencies [a0d7d70]
  - @tangle-network/agent-interface@1.5.0

## 0.9.5

### Patch Changes

- 07cc02e: State which call can add a turn to a reconstructed environment.
  The README carries the two-tier continuation rule, one refusal replaces three near-copies of the same rule, and the message names `session.continueNative` and the capability it needs.
  The contract test covers the `already_resolved_different`, `already_resolved_same`, and `cancelled` interaction acknowledgements against the real Bridge.
- c1ca2fc: Report the `AgentEnvironment.creation` verdict: the Tangle provider maps the platform create receipt, the CLI Bridge provider states `created` for the call that builds the environment handle, and the provider conformance rejects a same-key replay that claims it created the environment.
- Updated dependencies [c1ca2fc]
  - @tangle-network/agent-interface@1.4.0

## 0.9.4

### Patch Changes

- fdb69bc: Expose cli-bridge execution options, including host jail settings, through `CliBridgeProviderOptions` and forward them unchanged.

## 0.9.3

### Patch Changes

- 8ad10d4: Exclude reasoning parts from retained assistant result text.

## 0.9.2

### Patch Changes

- 218203f: Bind retained dispatch, status, replay, result, and cancellation to the complete run identity.
  Expose exact run lookup for recovery after a caller loses the dispatch response.

## 0.9.1

### Patch Changes

- 48656f3: Advertise generic retained run control for every CLI Bridge harness route.
  Keep native context continuation and permission interactions limited to Pi, where the adapter implements those protocols.

## 0.9.0

### Minor Changes

- 2cd50ba: Implement Agent Interface native context boundary reads and retry-safe same-session continuation through CLI Bridge.

## 0.8.1

### Patch Changes

- ca6e7e9: Accept Runtime's detached dispatch control on native retained turns.

  The provider keeps this local control out of the CLI Bridge request body.
  Direct streamed turns still reject detached execution.

## 0.8.0

### Minor Changes

- d3abf3e: Route retry-safe retained Pi interaction turns through cli-bridge's native session API, preserve exact replay bindings, and expose idempotent permission responses through the Agent Environment interaction contract.
  Discover the complete interaction contract from the exact running Bridge model route before enabling native control.
  Retain the selected harness and model route inside the opaque environment identifier for safe process restart.
  Bind the canonical create digest into that identifier and keep native turns on the discovered model route.
  Reject caller-owned plain identifiers so reconnection cannot silently select another route.
  Validate terminal events and cancellation snapshots before exposing their effects.
  Clean compiled output before each build and keep source tests separate from generated files.

## 0.7.8

### Patch Changes

- 32e7341: Decode retained canonical runtime events with exact run, event, sequence, and replay identities.
  Make every emitted event id valid as the next exclusive replay cursor.
  Keep legacy OpenAI chunk streams and reject malformed or mixed stream formats.

## 0.7.7

### Patch Changes

- b594b96: Define and enforce canonical idempotency for generic environment creation.
- Updated dependencies [b594b96]
- Updated dependencies [249611e]
  - @tangle-network/agent-interface@1.0.1

## 0.7.6

### Patch Changes

- Updated dependencies [ca3901d]
  - @tangle-network/agent-interface@1.0.0

## 0.7.5

### Patch Changes

- Updated dependencies [4245a0b]
  - @tangle-network/agent-interface@0.56.0

## 0.7.4

### Patch Changes

- Updated dependencies [986ef57]
  - @tangle-network/agent-interface@0.55.0

## 0.7.3

### Patch Changes

- Updated dependencies [d7be4d4]
  - @tangle-network/agent-interface@0.54.0

## 0.7.2

### Patch Changes

- Updated dependencies [5ab7e8c]
  - @tangle-network/agent-interface@0.53.0

## 0.7.1

### Patch Changes

- 2da20c6: Make retained CLI Bridge state authoritative for completion, cancellation, and replay.
  Reject aggregate responses that do not match the accepted run identity.
  Read cancelled retained state when a stream ends with only its protocol marker.
  Consume rejected aggregate responses before returning identity errors.

## 0.7.0

### Minor Changes

- 18dd3ce: Add the normalized environment observation to the cli-bridge provider.

  `environment.observe()` reports provider identity, the credential-free bridge endpoint, and the token usage and cost of the newest execution the handle measured.
  cli-bridge never probes the bridge, so the configured execution kind is carried as the requested placement, and the verified placement and the lifecycle of a live handle state `unavailable` with that reason.
  A destroyed handle reports a stopped lifecycle, because the adapter performed the destroy.
  The usage of one run is summed across its events and attributed to that run's execution id.
  cli-bridge provisions no compute and holds no account, so the compute shape, resource use, compute cost, and account surfaces are never claimed and always carry `unavailable` with the reason.
  The observation surface is offered only where the provider document claims it, and the endpoint claim is cleared when the base URL states no reachable host.

### Patch Changes

- c4e1978: Preserve caller cancellation from retained CLI Bridge SSE terminal events as a cancelled run state.
- Updated dependencies [c4e1978]
- Updated dependencies [18dd3ce]
  - @tangle-network/agent-interface@0.52.0

## 0.6.4

### Patch Changes

- Updated dependencies [3cdb9d4]
  - @tangle-network/agent-interface@0.51.0

## 0.6.3

### Patch Changes

- Updated dependencies [bdb076b]
  - @tangle-network/agent-interface@0.50.0

## 0.6.2

### Patch Changes

- Updated dependencies [a47e59e]
- Updated dependencies [d93bac3]
  - @tangle-network/agent-interface@0.49.0

## 0.6.1

### Patch Changes

- 7601435: Bump `undici` from 7.28.0 to 7.29.0 to clear GHSA-4cwx-7wf7-3272 (high) and four
  moderate advisories, all fixed at undici >=7.29.0.

  `undici` is declared through the workspace catalog, and this package is the only
  catalog consumer. The cleared advisories are:

  - GHSA-4cwx-7wf7-3272 (high) — cross-user information disclosure and parse-time
    crash via degenerate private cache directives.
  - GHSA-8xcm-r25x-g524 (moderate) — downstream response desynchronization via the
    retry interceptor.
  - GHSA-m8rv-5g2x-5cg5 (moderate) — CRLF injection via a blob-like body `type`
    property.
  - GHSA-jr45-8vmc-qm54 (moderate) — cross-user information disclosure via
    whitespace around equals in `Cache-Control` directives.
  - GHSA-v3r7-h72x-cjcm (moderate) — cookie attribute injection via an unsanitized
    domain and unparsed `setCookie` fields.

  The provider imports only `Agent` and `fetch` from `undici` in `transport.ts`.
  Both stay unchanged across the 7.x line, so 7.29.0 is a drop-in minor bump with
  no API change.

- Updated dependencies [c9856a0]
  - @tangle-network/agent-interface@0.48.0

## 0.6.0

### Minor Changes

- 8fd0d63: Add exact retained-run dispatch, restart reconstruction, event replay, continuation, cancellation, and model-request telemetry.

  Split transport, wire parsing, retained state, control, streaming, execution, and environment ownership into focused modules.

## 0.5.0

### Minor Changes

- facff5c: Expose cli-bridge durable runs through `AgentEnvironment.dispatch()` and `AgentEnvironment.session()` with exact identity, cursor replay, usage-preserving results, continuation, and terminal-confirmed cancellation.

### Patch Changes

- facff5c: Keep the task message separate from the exact `AgentProfile`, and forward the profile's reasoning effort to cli-bridge.
- Updated dependencies [facff5c]
- Updated dependencies [facff5c]
  - @tangle-network/agent-interface@0.47.0

## 0.4.3

### Patch Changes

- Updated dependencies [077635f]
  - @tangle-network/agent-interface@0.46.1

## 0.4.2

### Patch Changes

- Updated dependencies [b44d502]
- Updated dependencies [d27deb9]
  - @tangle-network/agent-interface@0.46.0

## 0.4.1

### Patch Changes

- Updated dependencies [d8020a5]
  - @tangle-network/agent-interface@0.45.0

## 0.4.0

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

## 0.3.5

### Patch Changes

- Updated dependencies [682814e]
  - @tangle-network/agent-interface@0.43.1

## 0.3.4

### Patch Changes

- Updated dependencies [7000e82]
  - @tangle-network/agent-interface@0.43.0

## 0.3.3

### Patch Changes

- Updated dependencies [f681bb0]
  - @tangle-network/agent-interface@0.42.1

## 0.3.2

### Patch Changes

- Updated dependencies [cece8b3]
  - @tangle-network/agent-interface@0.42.0

## 0.3.1

### Patch Changes

- Updated dependencies [7011e7e]
- Updated dependencies [32acb32]
  - @tangle-network/agent-interface@0.41.0

## 0.3.0

### Minor Changes

- b5e6e1b: Make CLI bridge turns resumable, idempotent, and cancellation-safe using server-owned run state, and derive bridge selection from run data.

### Patch Changes

- Updated dependencies [886666b]
  - @tangle-network/agent-interface@0.40.0

## 0.2.33

### Patch Changes

- Updated dependencies [7c68070]
- Updated dependencies [dfec816]
  - @tangle-network/agent-interface@0.39.0

## 0.2.32

### Patch Changes

- Updated dependencies [71d3391]
  - @tangle-network/agent-interface@0.38.0

## 0.2.31

### Patch Changes

- Updated dependencies [6ebe9d2]
  - @tangle-network/agent-interface@0.37.0

## 0.2.30

### Patch Changes

- Updated dependencies [c8da041]
  - @tangle-network/agent-interface@0.36.0

## 0.2.29

### Patch Changes

- Updated dependencies [0660698]
- Updated dependencies [87bae75]
  - @tangle-network/agent-interface@0.35.0

## 0.2.28

### Patch Changes

- 1ca3978: Disable response-header and body-idle timeouts by default, reuse connections across turns, and close provider resources with the environment.

## 0.2.27

### Patch Changes

- 02c966a: Emit canonical text and tool-call events, report usage once, and fail when the bridge stream errors or ends without a terminal result.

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
