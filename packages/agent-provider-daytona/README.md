# @tangle-network/agent-provider-daytona

`AgentEnvironmentProvider` for Daytona: each environment is a Daytona sandbox created from the CLI Bridge box image, and every turn runs through `@tangle-network/agent-provider-cli-bridge/sandbox`.
A profile that runs on Tangle runs here unchanged: the harness comes from `profile.harness`, the model goes through the Tangle Router on the key you pass, and `workspace.repoUrl` is cloned before `create` returns.

```ts
import { createDaytonaProvider } from '@tangle-network/agent-provider-daytona'
import { providerAsSandboxClient } from '@tangle-network/agent-runtime'

const provider = createDaytonaProvider({ router: { key: process.env.TANGLE_API_KEY! } })
const client = providerAsSandboxClient(provider, { defaults: { profile } })
```

This package uses Daytona v2 (`@daytona/sdk` 2.x, Node 22.15 or later). `apiKey` defaults to `DAYTONA_API_KEY`; `DAYTONA_V2_API_URL` selects another API endpoint; `target` names the region of new sandboxes.

## Moving from 0.8

- The `apiUrl` option is gone. Use `DAYTONA_V2_API_URL`.
- Build the box image again on v2, or use the copy Daytona imported from your v0 snapshot.
- Sandbox IDs from v0 do not carry over.
- v2 caps a sandbox lifetime at 86400 seconds unless your organization allows more, so keep `lifetimeMs` within it.
- The API key needs `write:sandboxes`, `delete:sandboxes` and, for checkpoints, `write:images`.

## The box image

Build it once per CLI Bridge pin from the repository root:

```sh
DAYTONA_API_KEY=... pnpm build:sandbox-image --target daytona
```

The script prints `DAYTONA_SNAPSHOT=<name>`; that is the image name, `BOX_TEMPLATE_NAME` from `@tangle-network/agent-provider-cli-bridge/sandbox`, the default.
Pass `snapshot` to use another build, or `workspace.environment` on one create.
`pnpm build:sandbox-image --target daytona --base-image <image>` builds the same box on another base layer; the pinned Bridge and harness installs are unchanged.

## Checkpoints

Every environment exposes `checkpoint()` and `fork(ref)`: a checkpoint names a Daytona image of the running sandbox's filesystem (`tangle-ckpt-…` unless you pass `name`), and `fork` creates a new environment from it, reusing the source profile and dropping what the image already carries (repository, git ref, environment, image).

## What a create honors

| Field | Daytona |
| --- | --- |
| `profile`, `backend` | the Bridge in the box materializes the profile for the selected harness |
| `workspace.repoUrl`, `gitRef`, `cwd` (repository base) | cloned and resolved under `/home/node/workspace` |
| `workspace.environment` | the image name |
| `env`, `metadata`, `name` | `env`, `labels`, `name` |
| `egress` | `open`; `strict` as `allowDomains` plus the Router host; `blocked` as `blockAll` |
| `signal` | an abort settles `create` at once; a sandbox that arrives later is deleted |

Every other field (`workspace.image`, `resources`, `secrets`, `idempotencyKey`, the durable `workspace.snapshot`/`workspace.checkpoint` refs, provider options and the rest) is refused with an `EnvironmentProviderError` that names it, before any Daytona call.
Each sandbox carries the run tag label and a lifetime timeout that deletes it; it is private, its port is reached with a signed preview link that lasts as long as the lifetime, and it has no idle timeout.

## Proof

`pnpm --filter @tangle-network/agent-provider-daytona test:live` runs `runLiveProfileConformance` from `@tangle-network/agent-provider-testkit`.
Without `DAYTONA_API_KEY` and `TANGLE_API_KEY` it reports `no credential: <NAME>` and proves nothing.
