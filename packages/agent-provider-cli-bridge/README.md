# @tangle-network/agent-provider-cli-bridge

Wraps a running `cli-bridge` server as an `AgentEnvironmentProvider`.

```ts
import { createCliBridgeProvider } from '@tangle-network/agent-provider-cli-bridge'

const provider = createCliBridgeProvider({
  baseUrl: 'http://127.0.0.1:8787',
  bearerToken: process.env.CLI_BRIDGE_TOKEN,
  defaultExecution: {
    kind: 'host',
    jail: { mode: 'fs-jail' },
  },
})

const environment = await provider.create({
  profile: {
    name: 'researcher',
    harness: 'codex',
    model: { default: 'gpt-5' },
  },
})

const reference = await environment.dispatch({
  prompt: 'inspect the repository',
  sessionId: 'research-session',
  executionId: 'research-turn-1',
})
await saveControlRef(reference.controlRef)
const session = environment.session(reference.id)

for await (const event of session.events({ since: '0' })) {
  // Sequence-numbered bridge events, including normalized usage and result data.
}

await session.prompt({
  prompt: 'change direction using the evidence already collected',
  executionId: 'research-turn-2',
})
```

Persist the returned `controlRef` before treating dispatch as accepted.
It contains the exact provider, environment, session, execution, run, and request digest needed after a process restart.
Reconstruct the environment with `provider.get(controlRef.environmentId)`, then call `environment.session(controlRef.sessionId, { controlRef })`.
The provider rejects any coordinate or digest mismatch instead of attaching to a different run.
If the caller crashes before saving `controlRef`, call `provider.lookupRun()` with the planned run coordinates.
The lookup returns the server-issued digest only when all five planned coordinates match the retained run.

## Which call adds a turn

Creation, a rebuild by the creating provider, ordinary reconstruction and accepted transfer attachment have different admission authority.

In the process that created the environment, `environment.dispatch()`, `environment.stream()`, and `session.prompt()` all add a turn.
Passing the same `sessionId` continues the same CLI conversation.

While the environment is not destroyed, `provider.get(environmentId)` on the provider instance that created it rebuilds the environment from the recorded create input.
The rebuilt environment carries the create `metadata` and adds a turn through the same three calls, so dispatching a turn identity the Bridge already holds reattaches to that run.

On any other provider instance, and after the environment is destroyed, `provider.get(environmentId)` reconstructs the environment from its identifier alone, and only `session.continueNative(request, { turn })` can add a turn.
It requires the `nativeContinuation` capability, which the provider publishes for every route whose running Bridge proves that contract.
The reconstructed environment deliberately refuses every other way to start work: `environment.stream()`, `environment.dispatch()` and `session.prompt()` throw "a reconstructed cli-bridge environment cannot start a turn through" followed by the name of the call.
A reconstructed environment on a route without it therefore controls its existing runs (status, cursor replay, result, cancellation, and interaction responses) but adds no turn.

When the exact deployed route confirms `contextTransfer.attach`, `provider.get(environmentId, { contextTransfer: request })` instead attaches the accepted transfer's first turn. The request must carry its exact profile. The adapter looks up the canonical operation, requires an available matching receipt for that environment, and returns it as `environment.contextTransferReceipt`. The resulting `dispatch`, `stream` and `session.prompt` accept only that request and its destination identities. They do not allocate another environment or replace a missing one. Changed context or profile fails before dispatch; a missing or uncertain receipt refuses attachment. Destroying this reconstructed handle closes its readers without canceling the accepted destination's runs.

An attached environment runs that turn on the Bridge's one-shot route, also on a route that offers a native session: the Bridge admits an imported session's turns only there and refuses to start a native session for it. The attached environment's capability document therefore has no `nativeContinuation` and no `interactions`; read controls for the imported session from it, not from the route's document.

The capability document keeps `sessions.continue: true` on a reconstructed environment because the Agent Interface couples that flag to `retainedControl`: a document that reports `sessions.continue: false` while keeping retained run control fails `AgentEnvironmentCapabilitiesSchema` with "retained control requires exact run, result, event, cancellation, replay, detach, turn, and session identity together".
`nativeContinuation` states whether an ordinary reconstructed environment supports `continueNative`. It does not authorize the first turn of a separate transfer.

A runtime caller continues a retained run with `RetainedRunHandle.continueNative`, not with `startRetainedRunInEnvironment`.
`startRetainedRunInEnvironment` proves ownership through the `metadata` on the environment `provider.get()` returns and then calls `environment.dispatch()`, so it needs the provider instance that created the environment; a reconstructed environment carries no metadata and refuses that dispatch.

The bridge model is selected from run data in this order: the turn, the provider default, or the profile's `harness` plus `model.default`.
Execution fails before network use when none is present.

`defaultExecution` is the existing cli-bridge `execution` request object.
The provider forwards it unchanged to the Bridge session or chat request.
Host execution accepts `jail`, `netJail`, `timeoutMs`, and `acquireTimeoutMs`.
`acquireTimeoutMs` is how long a turn may wait for a Bridge executor slot before the Bridge answers `executor_saturated`; the Bridge caps it at its own ceiling, and without it a turn waits the Bridge default.
A caller whose work queues behind its own turns, such as a graph map wider than the host's slots, sets it so those turns wait instead of failing; `MAX_CLI_BRIDGE_TIMEOUT_MS` is the largest value the Bridge accepts.
Sandbox execution accepts `repoUrl`, `gitRef`, `capability`, `ttlSeconds`, `netJail`, and `timeoutMs`.
The Bridge validates the object and applies its operator confinement rules.
Retained native sessions currently require `kind: 'host'`.
The provider rejects a sandbox default before it creates the retained session; use one-shot execution for `kind: 'sandbox'`.
The Bridge currently refuses `netJail` with `kind: 'sandbox'`; use the sandbox's own egress policy.

### Runtime attachments

The create input's `runtimeAttachments` travel in the Bridge's `runtime_attachments` field on every one-shot request and on the retained session.
A turn names its own attachments in `providerOptions.backend.runtimeAttachments`, as Agent Runtime does when it dispatches into an environment it reloaded by id.
The provider sends those in the same `runtime_attachments` field, with the turn's servers replacing the environment's servers of the same alias.
The rest of the turn's `providerOptions` goes into `metadata` on a one-shot request and into `provider_options` on a retained turn.
The Bridge validates a secret-ref header such as `Authorization` only in `runtime_attachments`, and refuses metadata or provider options that contain a credential-bearing key.
A retained turn's attachments apply to the native process that turn starts.

### Native workspace cwd

CLI Bridge accepts `workspace.cwd` only when its `base` is `"host"`.
Its `path` is a native host process directory, so it may be absolute or empty.
The adapter rejects a repository-based cwd before it sends a Bridge request.
Tangle Sandbox accepts `workspace.cwd` with `base: "repository"` and a portable POSIX path.
The capability document reports these supported cwd bases under `workspace.cwdBases`.

Passing the same `sessionId` on later turns continues the same CLI conversation while the creating process still holds the environment.
`executionId` gives a turn stable bridge identity, and `lastEventId` reattaches after a reader failure.
`dispatch()` starts a bridge-owned durable run and returns after detaching its HTTP reader.
The returned `AgentSession` exposes status, cursor-based event replay, the terminal result, continuation, and cancellation.
Cancellation returns only after cli-bridge confirms the run is terminal.
A direct stream treats a finish frame as provisional until cli-bridge returns the same run's aggregate result.
A retained replay confirms its terminal state from the retained run endpoint.
Terminal results retain the newest 1,024 events and preserve full text and usage totals.
Use `session.events()` when a caller needs the complete retained event history.
Retained native runs use canonical runtime envelopes and finish with a terminal status event.
Pass any emitted event `id` back as `since` to resume after that event.
The canonical envelope identity remains available as `event.data.eventId`.
Legacy runs keep the OpenAI chunk format and its `[DONE]` marker.
The provider uses the explicit SSE event field to select the format and rejects mixed streams.
The provider rejects a terminal response when its run id or request digest does not match the accepted stream.
Usage events and terminal result metadata include `modelRequests` only when the bridge measured an exact non-negative integer count.
Missing, malformed, partial, or estimated request counts remain unknown.

`metadata.model` and event `data.model` retain Bridge's compatibility response value; they do not prove which model served a request.
Explicit provider-response observations appear as `provider_models` in event data and result metadata.
`provider_model` is present only for one distinct observation, and never on a failed result.
The collector retains disagreements independently of its bounded result event history; overflow or malformed evidence refuses certification.
Requested routes, init records, fingerprints, configured session models and application JSON never establish provider identity.
Opaque native records remain in their existing envelope and cannot promote their own fields into host evidence.

On the qualified OpenAI wire path, raw Bridge usage is retained in `event.providerEvent.usage` even when a partial receipt cannot form `TokenUsage`.
`metadata.provider_usage` folds those receipts outside the bounded event history: a missing count stays unknown across later deltas, and a cumulative receipt replaces counts and coverage.
Events declare this distinction with the existing `usageMode` field.
Measured usage requires explicit `estimated: false` and valid reported input and output totals; `estimated: true` is an estimate, and absent provenance remains unknown.
Observed zero is retained. Missing cache classes and cost remain unknown; `cost_scope` applies only to cost.
`usage.cost` is a billed amount and nothing else. A price the Bridge names as an estimate (a runner's own figure from token rates, `estimated_cost` on the wire or `estimatedCostUsd` in a retained session's usage event) arrives as `usage.estimatedCost` with `usage.costStatus: "estimated"`: nobody was billed it, and a subscription seat is not billed per token. `tokenUsageCostStatus(usage)` from `@tangle-network/agent-interface` answers `known`, `estimated` or `unknown` for any usage. In a sum, one estimated part makes the total an estimate, and a part with neither amount leaves the total unknown. A runner that reports tokens and no price (Codex) stays unknown.
`result.usage` is absent when any receipt left out its input or output count, and carries `tokensKnown: false` when the counters are an estimate. The event of such a receipt carries `data.tokensKnown: false`.
Old peers and opaque canonical native envelopes remain readable with uncertified provenance; nested native or application records cannot assert host observation authority.
When `dispatch()` receives no `sessionId`, it creates one from that turn's stable run id and returns it.
Replay and result reads fail loudly after cli-bridge's configured replay retention expires.
Stopping a `session.events()` reader detaches only that replay observer.
Stopping a direct `environment.stream()` reader or destroying the environment cancels its active bridge runs and waits for terminal confirmation.
When the only uncertainty is whether a run's agent stopped, `environment.destroy()` still closes the environment and resolves with `{ agentMayStillBeRunning: [run] }`. That agent can go on working on the Bridge's machine and use its account. Cancelling that run alone still fails.
If a cancellation or native session close also fails, `destroy()` rejects with `CliBridgeEnvironmentCloseError`. Read `agentMayStillBeRunning` for the exact run references and `errors` for the failures. This also applies when the Bridge can't confirm the cancellation and then fails to close the same session. Check the references before starting more work. A single run's `cancel()` can instead throw `CliBridgeCancellationUnprovenError` with its `controlRef`.
By default, destroying an environment leaves terminal native sessions open for later turns.
A later environment continues such a session: dispatch a turn with its `sessionId` from an environment created with the same profile, model, working directory, environment variables and provider options. The environment's `name`, `metadata` and `idempotencyKey` can differ. When something the session was created with did change, the turn is refused, and the error names it.
An isolated session can occupy an executor slot between turns. A private graph runner with exclusive ownership can set `closeNativeSessionsOnDestroy: true` and destroy the environment after saving its result and transcript.
This closes sessions the handle created with a confirmed HTTP 201 and an exact terminal run. Sessions read through another handle or recovered from a create conflict stay open.
Leave the option off when a later step resumes the session: the Bridge starts no turn in a closed one.
For manual cleanup, call `closeExactCliBridgeSession(options, controlRef)` once the session's last run has ended.
The provider verifies the exact run and session before it closes the session.
Repeat cleanup of the same closed session succeeds without sending another close request.
When the Bridge does not know how that run ended, the session is closed and the call fails with `CliBridgeSessionCloseUnprovenError`, whose `controlRef` names the run: its agent may still be working. Repeating the call answers the same. Start no second run of that work before someone has looked.
Reading such a run again, as `session.events()` does after a restart, fails at the end of its stream with `CliBridgeRunEndUnprovenError` instead of reporting a completed turn. Its `controlRef` names the run.
Keep the `controlRef` from durable admission so a process restart can perform the same cleanup.

A route with a native session also exposes typed interactions, steering and native continuation; see [Native sessions](#native-sessions).
The provider stores the selected harness, exact model route, and canonical create digest inside its opaque environment identifier.
This identifier lets `provider.get()` reconstruct profile-selected routes after process death without a cache or repeated configuration.
The create digest prevents an altered profile or workspace from reusing the previous retained identity.
An accepted portable-context destination can supply its exact environment identifier through `requestedId`.
The provider recovers that caller-owned route from cli-bridge's durable transfer receipt.
An unknown caller-owned identifier returns `null`.
`provider.capabilities()` queries `/v1/capabilities` for the configured default route before the Runtime selects retained execution.
`provider.create()` queries a Pi route and a route `provider.capabilities()` already queried; any other create sends no query and, without an explicit capability document, publishes no retained control.
`provider.get()` queries the route of each environment it restores, except that an environment rebuilt by the provider that created it keeps the document create resolved from the Bridge.
The provider shares concurrent discovery requests and refreshes every later query.
It enables retained control only when the running Bridge proves the complete contract.
It enables a native session, and the interactions the Bridge advertises for it, only when the running Bridge proves the whole retained contract with `nativeContinuation` for that route; no runner name is read.
Every native turn stays on the model route used for that discovery; another model requires another environment.
An explicit capability document remains available for a caller that already performed the same discovery.
That capability selects cli-bridge's native `/v1/sessions` and `/turns` transport; it never sends an interactive turn to `/v1/chat/completions`.
The environment and session then expose `respondToInteraction()` for exact response commands.
Each command carries its run, session, execution, request digest, and stable operation identifier.
Native turns require caller-stable `turnId` and `executionId` values so an ambiguous admission cannot create another run.
The bridge records repeated operations and rejects a different answer for an existing operation.
Repeating one operation identifier returns its stored acknowledgement; a new operation identifier for an interaction that is already resolved returns `already_resolved_same` when the answer matches and `already_resolved_different` when it does not, and answering an interaction that a run cancellation closed returns `cancelled`.
The `expired` acknowledgement stays in the contract, but the Bridge never emits it, so only the unit contradiction table covers it.
The provider reports an unconfirmed network result as retryable and never reports it as accepted.
Native replay reads `/v1/runs/:runId/events` and validates each canonical envelope through Agent Interface before exposing it.
When a turn supplies `interactions`, the provider carries its exact map, including an explicit `{}`; an omitted map remains omitted.
Every requested key must be advertised by the selected environment, including keys set to `false`; an unsupported key fails before transport use.
One-shot requests keep this posture as a top-level `interactions` field rather than moving it into `metadata`.
The cli-bridge turn schema must accept that top-level field and include it in its request digest.

To run the real cross-repository contract, point the test at an installed cli-bridge source checkout:

```sh
CLI_BRIDGE_INTEGRATION_ROOT=/path/to/cli-bridge pnpm test -- tests/cli-bridge.integration.test.ts
```

Use `pnpm test:integration` for the fail-closed form of this command.
It exits before Vitest when `CLI_BRIDGE_INTEGRATION_ROOT` is missing.
The regular `pnpm test` command builds the package and runs every test that needs nothing beyond this checkout, including the integration tests under `tests/` that talk to a loopback Bridge peer.
`vitest.config.ts` names each test that needs a Bridge checkout or a sandbox box image and leaves it out until the variable that supplies it is set, so a run never reports one of them as skipped.

The test launches the actual Bridge server and a jailed Pi RPC process.
It proves dispatch, permission response, completion, reconnect, replay, and idempotent response retry.
CI runs this test in a separate job against a pinned Bridge checkout, rebuilds its native SQLite binding, and fails if the checkout cannot build or the integration test is skipped.

Response headers and streamed bodies have no transport timeout by default.
For unattended runs, set `headersTimeoutMs`, `bodyTimeoutMs`, or an `AbortSignal` so an unresponsive bridge cannot wait forever.

## Native sessions

The capability document selects the transport.
A route whose running Bridge reports the whole retained contract with `nativeContinuation` runs every turn in the runner's one retained process (`POST /v1/sessions`, then `/v1/sessions/:id/turns`).
Any other route starts one process per turn through `/v1/chat/completions`.
Claude Code, Codex, Pi and any runner the Bridge later gives a native session take the same path.

```ts
import { cliBridgeControls } from '@tangle-network/agent-provider-cli-bridge'

const controls = cliBridgeControls(await provider.capabilities())
```

| Field | Meaning |
|---|---|
| `retainedSession` | Every turn runs in the runner's one retained process, so what an earlier turn started is still there. |
| `steer` | `environment.session(id).steerRun` exists and reaches the running turn. |
| `interactionKinds` | The interaction kinds the Bridge advertises for the route, unchanged. Empty means none reach the caller. |
| `inputParts` | The part types `AgentTurnInput.parts` carries to the Bridge unchanged. |
| `nativeImageInput` | Whether an image part reaches the runner as its own image input (`turnInput.image` in the document). Absent when the Bridge does not say. |
| `runnerCommands` | Whether the runner lists its commands (`sessions.commands` in the document). Absent when the Bridge does not say; `provider.runnerCommands` then answers `[]` for a runner without a list. |
| `nativeContinuation` | `session.continueNative` and `session.contextBoundary` exist. |
| `terminal` | The `interactiveAgent` flags, when the Bridge offers the runner's own terminal; see [Terminal sessions](#terminal-sessions). |

Each flag is true exactly when its method exists on the environment.

```ts
const session = environment.session(controlRef.sessionId, { controlRef })
const acknowledgement = await session.steerRun({
  operationId: 'steer-1', // stable per user action; retry a thrown transport failure with the same id
  run: controlRef,        // the exact reference of the running turn
  message: 'use the staging database instead',
  interrupt: false,
})
```

| Status | Meaning |
|---|---|
| `queued` | The native session accepted the text. The run's later output shows its use. |
| `replayed` | This handle already received `queued` for the same operation; the runner read the text once. |
| `not_live` | The run ended, was cancelled, or is not live in this Bridge. |
| `conflict` | The reference is not the run the Bridge admitted, or the operation id was used for other text. |
| `unknown` | The Bridge could not prove the effect. Do not resend the text under a new operation id. |
| `unsupported` | `interrupt: true`, which the Bridge does not offer: cancel the run, then send a new turn. |

`steerRun` waits at most `cancelWaitMs` for the Bridge and throws when no acknowledgement arrives, which decides nothing about the operation.

A native session changes three things for a consumer that ran one process per turn:

- The runner asks before it uses a tool. `interactionPolicy` names who answers. With the default `interactive`, each prompt reaches the caller as an `interaction` event and the turn waits for `respondToInteraction`; a turn whose `interactions` map leaves a kind out or sets it false has that kind denied. A consumer that never answers sets `interactionPolicy: 'unattended-allow'`.
- The session keeps its runner until closed. On an isolated Bridge this also holds an executor slot. Use `closeExactCliBridgeSession` or opt into cleanup on environment destruction.
- A session id whose earlier turns ran one process per turn cannot become a native session: the Bridge binds an id to the API that first used it, and the next turn is refused with that reason. Continue such a conversation under a new session id.
- An input the native session cannot carry (sandbox execution, `workspace.repoUrl`, `gitRef`, `image` or `environment`, `resources`, `secrets`, a turn `timeoutMs`) is refused at dispatch instead of running one-shot.

A consumer that needs one process per turn on such a route passes `capabilities: defaultCliBridgeCapabilities(harness)`, which declares no native session.
Create asks the Bridge only for a route `provider.capabilities()` has read, a Pi route, or an `outputSchema` route, so call `provider.capabilities()` first.

### The runner's commands and its own sessions

Two lists come from the runner itself, through the Bridge:

```ts
// The slash commands the session's runner offers: its built-ins and the user's and project's own.
const commands = await provider.runnerCommands({ sessionId })
// [{ name: 'review-pr', description: 'Review a pull request', argumentHint: '<number>', source: 'user' }, ...]

// The sessions the runner started itself in one working directory, newest first.
const sessions = await provider.nativeSessions({ cwd: '/path/to/project' })
// [{ id, cwd, updatedAt, title }]
```

- A turn whose text starts with `/name` runs a listed command, with the rest of the line as its arguments. `name` carries no slash.
- `runnerCommands` needs a session the Bridge holds, so call it after the session's first dispatch. The Bridge asks a short-lived runner process that takes no turn and calls no model, and keeps the answer for 30 seconds.
- `runnerCommands` answers `[]` for a runner that does not list its commands (the Bridge's 501) and for a Bridge that predates the list. Every other refusal throws.
- `nativeSessions` asks the runner of `model`, or of the provider's `defaultModel`. To continue one of the sessions, create the environment with `providerOptions: { nativeSessionId: id }` and the same working directory.
- Only a Bridge its user started with their own configuration (`BRIDGE_HOST_CONFIGURATION=user`) lists the runner's sessions: they are that user's conversations. Any other Bridge refuses.
- A refusal is a `CliBridgeListingError` with the Bridge's `code` and HTTP `status`: `not_found_error` (404) for a session the Bridge does not hold, `invalid_state` (409) for a closed one, `capability_denied` (403 or 501) for a Bridge or runner that does not offer the list, `invalid_request_error` (400) for a relative `cwd` or a model no runner serves.
- Both wait at most `cancelWaitMs` and end with the caller's `signal`.

## Terminal sessions

A Bridge can run the runner's own terminal UI in a pseudo-terminal it keeps (`/v1/interactive`).
The provider offers it when asked:

```ts
const provider = createCliBridgeProvider({ baseUrl, bearerToken, defaultModel: 'claude-code/sonnet', interactiveAgent: true })
const terminal = cliBridgeControls(await provider.capabilities()).terminal // the nine flags, or undefined
```

With `interactiveAgent: true` the provider reads `GET /v1/interactive` beside each capability document.
It publishes `capabilities.interactiveAgent`, and puts `startInteractive` and `interactive(ref)` on the environment, when the Bridge serves the terminal routes and the environment's runner is installed there.
Without the option no request goes to that path and no terminal is offered.

```ts
const profile = { name: 'terminal', harness: 'claude-code' as const }
const input = { profile, requestedProfileDigest: canonicalAgentProfileDigest(profile), cwd: '/path/to/project', cols: 120, rows: 36 }
const run = agentInteractiveSessionRunRef(
  { provider: environment.provider, environmentId: environment.id, sessionId: 'terminal-1', executionId: 'terminal-1-run' },
  input,
)
const ref = await environment.startInteractive({ run, ...input })
const session = environment.interactive(ref)

// The Bridge holds generation 1 from launch. A coordinator claims the next one, then attaches.
const claim = await session.claimControl(claimRequest) // expectedGeneration: 1
const attached = await session.attach({ control: claim.control })
for await (const frame of attached.events()) { /* ready, output, resize, exit, error */ }
```

- The same start request returns the same reference, while the runner runs and after it exits. The runner starts with the Bridge user's own home, login and settings; a profile that asks for more than a harness and a model is refused.
- A terminal lives in the Bridge until its runner exits or `session.stop(command)` ends it. `detach()`, `close()` and `environment.destroy()` end only this client's reading.
- `events({ since })` replays from a cursor and then follows live output. It ends after an `exit` or `error` frame. A stream that ends any other way while the runner runs throws `stream_interrupted`.
- The Bridge forgets a connection when its last stream closes. To read again, call `session.attach` again and pass `since: attached.cursors.latest + 1`.
- A client that restarted needs the environment id, the reference and its control claim: `(await provider.get(environmentId)).interactive(ref)`.
- Every write (attach, input, resize, prompt, stop) carries the current control claim. A stale or expired claim is refused; claim the next generation.
- A refusal is a `CliBridgeInteractiveError` whose `code` is the Bridge's: `unknown_session`, `unknown_connection`, `stale_control`, `control_expired`, `ref_mismatch`, `session_running`, `session_limit`, `not_running`, `cursor_evicted`, `runner_missing`, `unsupported_start`.
- Sessions live in the Bridge's memory. After a Bridge restart `status()` answers `unknown` with `retryable: false`.
- `stop` answers with effect `stopped` or `stop_requested`. On `stop_requested` the runner is still leaving: keep reading until the `exit` frame or until `status()` says `exited`, and do not send a second stop to hurry it.
- A reattach without `since` replays the retained output and the runner repaints. With `since` the stream carries exactly the frames after the cursor; `cursor_evicted` means read again without it.

### What the runner did, beside its terminal

The run reference of a terminal session opens its observer: the runner's own record of the session, as the canonical events of a structured run. Nothing here parses terminal bytes.

```ts
const observed = environment.session(ref.run.sessionId, { controlRef: ref.run })
for await (const event of observed.events({ since: lastEventId })) { /* text, reasoning and tool parts, status, usage */ }
const result = await observed.result() // once the runner has exited: its last text and the usage summed over the run
```

- Each event's `id` is its cursor: pass the last id you hold as `since` and the stream continues after it.
- The stream stays open while the runner lives and ends when it exits. If it ends while `status()` still says `running`, read again from your last id.
- `status` events are per turn: `completed` with detail `waiting-for-input` means the runner sits at its own prompt. The last one carries how the process ended (`exited`, `exited:<code>` or `stopped`).
- A prompt typed in the terminal arrives as a `raw` event whose inner event is `{ type: "user-message", text }`. Each model call arrives as a `raw` usage event, which sets `usage` and `usageMode: "delta"` on the event.
- `result()` returns when the runner has exited. It carries `sessionId`, `metadata.runId`, `metadata.executionId` and `metadata.requestDigest` equal to the run reference, and `success` only when the runner exited with code 0.
- `result().usage` sums the events the Bridge still holds, and it keeps the newest 20,000 of a session. `metadata.firstEventId` is `"1"` when the sum covers the whole run; a later id means earlier events were already dropped and the sum is partial.
- This session observes only. `prompt()` and `cancel()` refuse: a terminal takes prompts and stops through `environment.interactive(ref)` under a control claim.
- The same call works on an environment rebuilt with `provider.get(id)`. It needs `interactiveAgent: true`, like the terminal itself.

## Environment observation

`environment.observe()` returns the normalized `AgentEnvironmentObservation` when the provider document carries an `observation` block.
Every surface keeps a freshness discriminator, so a value this bridge cannot report is visibly absent instead of arriving as a measured zero.

| Surface | cli-bridge source | State when the source is missing |
| --- | --- | --- |
| `identity` | provider name and environment id | always known |
| `lifecycle.status` | `running` until the environment is destroyed | always known |
| `endpoint` | scheme, host, and explicit port of `baseUrl` | `unavailable` |
| `placement.verified` | `defaultExecution.kind` as `sandbox` or `local` | always known |
| `modelUsage` | the token usage and cost the newest execution measured | `unavailable` |

cli-bridge forwards a turn and provisions no compute, so it states no requested or effective compute shape, no resource use, and no compute cost.
It holds no account, so it states no plan, credit balance, quota, or billing period.
Those five surfaces are never claimed in the capability document and always carry `unavailable` with the reason.

The usage of one run is summed across its events and attributed to that run's execution id, which the observation carries as the provenance source.
An estimate or a partial receipt withdraws that run's total, because the rest is then no measurement of the whole run.
An environment rebuilt with `provider.get(id)` has measured nothing yet, so it reports the usage surface as unavailable until a turn completes through it.
The endpoint holds only a scheme, a host, and an explicit port; userinfo, path, and query are dropped, and the bearer beside the base URL is never read.

## Cloud sandboxes (`./sandbox`)

`@tangle-network/agent-provider-cli-bridge/sandbox` turns a vendor sandbox that runs CLI Bridge into an `AgentEnvironmentProvider`.
The vendor adapter implements `BridgeSandboxVendor`: `create`, `connect`, `list`, and per sandbox `exec`, `spawn`, `read`, `write`, `endpoint`, `status` and `destroy`.
A vendor whose command call runs to completion, as Daytona's and computesdk's do, builds `exec` from `markedExec` and `spawn` from `envFileLaunch`.
`createBridgeSandboxProvider({ vendor, router: { key } })` does the rest:

- It refuses every create field the vendor cannot honor with an `EnvironmentProviderError` that names the field, before any vendor call, and validates the profile with the materializer the Bridge in the box uses.
- It creates the sandbox from the box image with a finite lifetime and a run tag, starts the Bridge with a random bearer and the per-run Router key on that process only, waits for the selected backend to report ready on `GET /health?ready=1`, checks the harness CLI against the registry's pin, clones `workspace.repoUrl`, and creates the environment through `createCliBridgeProvider` at the exposed URL.
- Any failure after the vendor create destroys the sandbox before the error surfaces; a destroy that fails carries the sandbox id as `cleanupHandle`.
- Turns run through the Bridge. `turn.timeoutMs` cancels the run and ends the stream with a failed `result` that names the timeout, an abort rejects with `AbortError`, and a second turn on a busy environment is refused with `conflict`.
- Events carry `execution.started` with the declared model and a terminal `result` with the model the harness reported serving. The Bridge's dollar figure is the harness's catalog estimate, so events omit `usage.cost` and carry it as `usage.estimatedCost` with `costStatus: "estimated"`.

The box image is `renderBoxDockerfile()`: Node, CLI Bridge at the commit in `BOX_PINS`, and each harness CLI at the version the harness catalog pins.
The catalog is `HARNESSES` from `@tangle-network/cli-agent-registry`, which agent-container generates from `infra/nix/agent-clis.json`, the pins the Tangle sandbox image is built from.
The box decides only how it installs and routes each catalog harness: every Router-eligible catalog harness has a recipe in `BOX_HARNESSES` or a reason and owner in `BOX_EXCLUSIONS`, and the type fails when the registry adds a harness the box does not place.
A harness joins `BOX_HARNESSES` only after a live turn through the Router completed in a box.
`boxInstallScript()` is the one install step; the image build and Boat's setup script both run it.
The image build refuses a lockfile whose registry pins differ from the latest published registry, so the box never ships older CLIs than the Tangle image.
Build the image for a cloud with `pnpm build:sandbox-image --target e2b|daytona|docker` from the repository root.
`@tangle-network/agent-provider-testkit` runs the live profile conformance suite against the result.

