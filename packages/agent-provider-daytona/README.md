# @tangle-network/agent-provider-daytona

`AgentEnvironmentProvider` for Daytona v2: each environment is a Daytona sandbox created from the CLI Bridge box image, and every turn runs through `@tangle-network/agent-provider-cli-bridge/sandbox`.
A profile that runs on Tangle runs here unchanged: the harness comes from `profile.harness`, the model goes through the Tangle Router on the key you pass, and `workspace.repoUrl` is cloned before `create` returns.

Requires Node `>=22.19.0` (Daytona SDK 2.x itself needs Node `>=22.15`).

```ts
import { createDaytonaProvider } from '@tangle-network/agent-provider-daytona'
import { providerAsSandboxClient } from '@tangle-network/agent-runtime'

const provider = createDaytonaProvider({ router: { key: process.env.TANGLE_API_KEY! } })
const client = providerAsSandboxClient(provider, { defaults: { profile } })
```

`apiKey` defaults to the Daytona SDK's reading of `DAYTONA_API_KEY`.
`target` is the v2 region passed on create and search.
`apiUrl` sets `DAYTONA_V2_API_URL` for the process: SDK 2.x has no constructor API URL, and it ignores `DAYTONA_API_URL`.

This package uses `@daytona/sdk` 2.x and `daytona.v2`. A bump of the 0.x `@daytonaio/sdk` package stays on Daytona v0.

## The box image

Daytona v0 snapshots are v2 images. Build the box once per CLI Bridge pin from the repository root:

```sh
DAYTONA_API_KEY=... pnpm build:sandbox-image --target daytona
```

The script prints `DAYTONA_SNAPSHOT=<name>`; that name is `BOX_TEMPLATE_NAME` from `@tangle-network/agent-provider-cli-bridge/sandbox`, the default.
Pass `snapshot` to use another build, or `workspace.environment` on one create.
`pnpm build:sandbox-image --target daytona --base-image <image>` builds the same box on another base layer; the pinned Bridge and harness installs are unchanged.

v0 sandbox IDs and preview URLs do not carry over. Recreate environments after the move, and rebuild the box image on v2 (a migrated v0 snapshot converts to an image on first use).

## Checkpoints

Every environment exposes `checkpoint()` and `fork(ref)`: a checkpoint captures the running sandbox filesystem as a named Daytona image (`tangle-ckpt-…` unless you pass `name`), and `fork` creates a new environment from that image, reusing the source profile and dropping what the image already carries (repository, git ref, environment, image).

## Lifetime and idle

The bridge default lifetime is 2 hours (`lifetimeMs`, default `7200000`). Create maps that onto Daytona v2 as:

| 0.x setting | v2 |
| --- | --- |
| `ttlMinutes` from `lifetimeMs` | `lifecyclePolicy.timeoutSeconds` with `onTimeout: "delete"` |
| `autoStopInterval: 0` | `idleExpirySeconds: -1` (`DISABLED`), so a project idle default cannot stop the box |
| `autoDeleteInterval: 0` | no v2 equivalent; the lifetime timeout deletes the sandbox |

v2's lifetime timeout cannot be turned off. Omitting it would apply the platform default of 300 s and delete the sandbox. The timeout is wall-clock from create and re-arms after each start or resume; activity does not extend it.

Daytona Cloud caps the lifetime at 86400 s unless the organization allows more. The default 2 h lifetime is under that cap. A caller `lifetimeMs` above 24 h is sent as requested; if the organization still has the default cap, create fails with `CreateTtlOutOfRangeError`.

## What a create honors

| Field | Daytona |
| --- | --- |
| `profile`, `backend` | the Bridge in the box materializes the profile for the selected harness |
| `workspace.repoUrl`, `gitRef`, `cwd` (repository base) | cloned and resolved under `/home/node/workspace` |
| `workspace.environment` | the image name |
| `env`, `metadata`, `name` | `env`, `labels`, `name` |
| `egress` | `open`; `strict` as `networkPolicy` `{ blockAll, allowDomains }` plus the Router host; `blocked` as `{ blockAll: true }` |
| `signal` | an abort settles `create` at once; a sandbox that arrives later is deleted |

Every other field (`workspace.image`, `resources`, `secrets`, `idempotencyKey`, the durable `workspace.snapshot`/`workspace.checkpoint` refs, provider options and the rest) is refused with an `EnvironmentProviderError` that names it, before any Daytona call.
Each sandbox carries the run tag label and a lifetime timeout; its preview port is reached with the preview token.

## Proof

`pnpm --filter @tangle-network/agent-provider-daytona test` runs the unit tests.
`pnpm --filter @tangle-network/agent-provider-daytona test:live` runs `runLiveProfileConformance` from `@tangle-network/agent-provider-testkit`.
Without `DAYTONA_API_KEY` and `TANGLE_API_KEY` it reports `no credential: <NAME>` and proves nothing.
