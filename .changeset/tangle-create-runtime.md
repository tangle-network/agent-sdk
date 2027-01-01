---
"@tangle-network/agent-provider-tangle": patch
---

A caller can name the sandbox runtime at creation: `provider.create({ profile, providerOptions: { runtime: "firecracker" } })`. `"docker"` and `"firecracker"` are accepted and sent to Sandbox unchanged; without the option the account's default or the platform chooses, as before.
