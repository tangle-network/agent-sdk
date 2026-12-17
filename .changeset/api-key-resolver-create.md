---
"@tangle-network/agent-provider-tangle": patch
---

An explicit `credentialSource: "api-key"` profile created with a `modelCredentials` resolver now calls that resolver and sends the selected `{ apiKeyEnv, baseUrl }` as the create's `backend.model`, with its proxy bindings. Before this change the resolver ran only for subscription profiles, so an api-key create went out without the caller's credential and the Sandbox applied its own key's managed allow-list (`MODEL_NOT_ALLOWED`). The create carries only stored-secret references, never a key value.
