# Tangle Sandbox MCP

Run shell commands and coding agents in a remote Linux workspace with a lifetime USD cap. The server speaks MCP over stdio. Supply a funded Tangle API key through the MCP host's secret environment as `TANGLE_API_KEY`.

Configure the host to launch `npx -y @tangle-network/sandbox-mcp`. Call `sandbox_create` with a UUID requestId and the amount the user authorized as maxSpendUsd. Choose a coding agent at creation to enable `sandbox_run_agent`. All six tools take maxSpendUsd. The platform meters sandbox compute and Tangle Router calls against the cap. Deletion remains available after exhaustion.

Follow the [sandbox skill](skills/tangle-sandbox/SKILL.md) to write a file, run a command, read a result and delete the workspace. Every sandbox has a separate cap.
