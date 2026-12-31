---
"@tangle-network/agent-provider-tangle": patch
---

A turn's profile can name every harness that your installed `@tangle-network/sandbox` hosts. Before, the provider kept its own list and refused GitHub Copilot CLI, Qwen Code, DeepSeek Harness and goose, which Sandbox 1.0.1138 added. A Sandbox package that cannot host Gemini CLI (before 1.0.1138) now gets the refusal `harness_not_hostable` from the provider.
