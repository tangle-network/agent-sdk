---
"@tangle-network/harness-sessions": patch
---

OpenCode session history now marks failed and interrupted shell commands as errors, even when the shell tool reports completion. SQLite, exported sessions and Sandbox events preserve the output and any numeric exit code.
