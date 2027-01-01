---
"@tangle-network/agent-core": patch
"@tangle-network/agent-provider-boat": patch
"@tangle-network/agent-provider-cli-bridge": patch
"@tangle-network/agent-provider-computesdk": patch
"@tangle-network/agent-provider-e2b": patch
"@tangle-network/agent-provider-tangle": patch
"@tangle-network/agent-provider-testkit": patch
---

Upgrade the non-Daytona provider SDKs to current releases: e2b 2.68.0, @boatdev/sdk 1.17.0, computesdk 4.2.9 with @computesdk/e2b 1.7.108 and @computesdk/docker 1.2.99, @tangle-network/sandbox 1.0.1140, @modelcontextprotocol/sdk 1.32.3, undici 8.14.1, and @tangle-network/agent-profile-materialize 1.1.671. E2B file reads omit `format` so they stay text under 2.68's stricter check. The Tangle sandbox peer floor stays `>=1.0.913`.
