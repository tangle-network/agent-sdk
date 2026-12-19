---
"@tangle-network/agent-interface": patch
"@tangle-network/agent-provider-tangle": patch
---

`HarnessType` gains `github-copilot`, `qwen-code`, `deepseek-harness` and `goose`, appended after the existing ids, each with its display name (GitHub Copilot CLI, Qwen Code, DeepSeek Harness, goose). Existing ids are unchanged.

The Tangle provider refuses a profile whose harness the Sandbox cannot host with `TangleHarnessNotHostableError` (`code: "harness_not_hostable"`, a caller failure), before the profile is handed to the Sandbox. The hostable set is checked against the Sandbox SDK's profile type in both directions.
