---
"@tangle-network/agent-interface": patch
---

One table says which reasoning levels each coding agent and each model takes. `harnessEfforts` holds the control, the exact token per level and the CLI version it was read from; `modelEffortRules` and `findModelEfforts` hold the levels each vendor documents for Claude, GPT, Gemini, GLM, Kimi, DeepSeek, Qwen, Grok and MiniMax; `reasoningCell(harness, effort, model)` joins them: whether the pair takes the level, the token the process receives, and the level the model runs at.

- `reasoningEffortsFor(harness, { id })` offers only the levels both the agent and the model take. Without an `id` it answers as before.
- `nativeReasoningControl` now names tokens for amp, factory-droids, grok, github-copilot, hermes, nanocode, goose and deepseek-harness. They answered `null`, so a caller that forwarded the portable level sent `ultracode`, which amp, droid and copilot refuse and goose ignores.
- kimi-code answers Kimi 2.6.3's `thinking.effort` values (`off`, `low` to `max`, or `on` for a model without levels) in place of `--thinking` and `--no-thinking`, flags it no longer has.
- codex answers `max` in place of `ultra` for a model that is not OpenAI's: Codex runs `ultra` as `medium` for a model outside its own catalog.
- `harnessHonorsEffort` is false for gemini, qwen-code, cursor, exo and cli-base, whose launchers drive no effort control, and true for amp, factory-droids and hermes. `harnessReasoningEfforts` answers `["none"]` for an agent that takes no level.
- `ProfileKbModel.nativeEfforts` is gone; the model table owns those mappings.
