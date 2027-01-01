---
"@tangle-network/agent-provider-daytona": minor
---

Move `@tangle-network/agent-provider-daytona` from `@daytonaio/sdk` 0.x to `@daytona/sdk` 2.x and call `daytona.v2`. Daytona shuts down v0 containers on 7 January 2027; a package bump alone stays on v0.

Create maps the bridge `lifetimeMs` (default 2 hours) to a v2 lifetime timeout with `onTimeout: "delete"`, and disables idle expiry so a sandbox does not die at the platform 300 s default. Checkpoints capture a named v2 image. `scripts/build-sandbox-image.mjs --target daytona` builds that image with the v2 SDK. v0 sandbox IDs and preview URLs do not carry over; rebuild the box image on v2. Node remains `>=22.19.0`.
