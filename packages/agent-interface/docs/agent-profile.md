# Write an AgentProfile

An `AgentProfile` is one JSON object that holds a whole agent. When the agent starts, its harness (the program that runs it: Claude Code, Codex, OpenCode and others) receives each part in the harness's own form. A skill becomes a skill file, a check becomes a hook, a helper becomes a subagent.

So the prompt stays short: it says who the agent is. Everything else has a field of its own, and each thing is written once. The task you give it and when it runs are not part of the profile.

## A whole agent

```json
{
  "name": "bug-fixer",
  "description": "Reproduces a reported bug, fixes it and leaves the test that would have caught it.",
  "harness": "claude-code",
  "prompt": {
    "appendSystemPrompt": "You fix bugs that other people reported. You believe a bug once you have seen it fail."
  },
  "resources": {
    "skills": [
      {
        "kind": "inline",
        "name": "reproduce-first",
        "content": "---\nname: reproduce-first\ndescription: Turn a bug report into a failing test. Open it before you change code for a reported bug.\n---\n\n1. Write the report as one test that fails.\n2. Run it ten times with `repeat.sh`, which is in this skill's folder. If it fails only sometimes, find out why first.\n3. Fix the cause, then run it ten times again.\n"
      }
    ],
    "files": [
      {
        "path": ".claude/skills/reproduce-first/repeat.sh",
        "executable": true,
        "resource": {
          "kind": "inline",
          "name": "reproduce-first/repeat.sh",
          "content": "#!/bin/sh\nfailed=0\nfor i in 1 2 3 4 5 6 7 8 9 10; do \"$@\" >/dev/null 2>&1 || failed=$((failed + 1)); done\necho \"$failed of 10 runs failed\"\n"
        }
      }
    ]
  },
  "hooks": {
    "Stop": [
      { "command": "grep -q '\"stop_hook_active\": *true' || npm test >&2 || exit 2", "timeoutMs": 300000 }
    ]
  },
  "subagents": {
    "doubter": {
      "description": "Tries to break a finished fix. Call it before you report.",
      "prompt": "You get a diff and the bug it claims to fix. Find an input that still fails, and show the command that proves it."
    }
  },
  "mcp": {
    "deepwiki": { "transport": "http", "url": "https://mcp.deepwiki.com/mcp" }
  }
}
```

The hook runs the tests when the agent wants to finish. If they fail, exit code 2 sends it back to work with their output, once.

Check a profile before you start anything. The first call finds a field that doesn't exist. The second names every part this harness can't take, and needs no network:

```ts
agentProfileSchema.parse(profile); // @tangle-network/agent-interface
validateProfileForCreate(profile, "claude-code"); // @tangle-network/sandbox/profile-create-verdict
```

## Which field

| You want | Field | What the harness does with it |
|---|---|---|
| To say who it is | `prompt.appendSystemPrompt`. On `codex`, `prompt.instructions` | Adds it to its own system prompt |
| Rules for every task | `prompt.instructions`, a list | Reads them every turn, from its `CLAUDE.md` or `AGENTS.md`. Every harness takes them |
| To teach it how to do something | `resources.skills` | Shows the agent each skill's name and description. The agent opens the one it needs. Refused by `exo` and `nanocode` |
| A script or page for a skill | `resources.files`, with `resource.name` and the end of `path` both `<skill>/<file>` | Puts it beside that skill's `SKILL.md`, in its own skills folder |
| A check that always runs | `hooks`, under the harness's own event names | [Depends on how the agent is started](#hooks) |
| A helper it can call | `subagents` | Offers it to the agent by its description. Refused by `amp`, `exo`, `hermes`, `nanocode`, `openclaw`, `pi` and `prime` |
| A tool from outside | `mcp` | Connects to the server. Refused by `amp`, `nanoclaw` and `nanocode` |
| A connected account | `connections` | Receives it as MCP servers |
| Data to work with | `resources.files` | Finds each file at its `path` |
| Limits | `"tools": { "websearch": false }`, `"permissions": { "edit": "deny" }` | Runs without that tool. `allow` and `ask` work too, for a permission |

A refused part stops the start with an error that names it. With `resources.failOnError: false` the agent starts without that part.

The table was read from `@tangle-network/agent-profile-materialize` 1.1.671 on 26 December 2026. `validateProfileForCreate` has today's answer. A product built on profiles may take fewer parts than the harness does. Its own page says which.

### Hooks

A turn is a prompt that a program sends. The harness's own terminal is where a person types.

- **In a turn**, `claude-code`, `factory-droids`, `goose`, `grok`, `github-copilot` and `qwen-code` run hooks. `gemini` runs only `BeforeAgent`, `AfterAgent`, `BeforeModel`, `AfterModel`, `BeforeToolSelection` and `PreCompress`.
- **Only in their own terminal**: `codex` and `cursor`. In a turn they refuse a profile that has hooks.
- **Nowhere**: `opencode` and every other harness.

A hook runs outside the tool permissions. In agent-runtime, an agent that another agent hires is refused if it carries hooks, MCP servers or connections, unless the owner of the run allowed them.

## Three mistakes

**A skill pasted into the prompt.** The agent carries all of it on every turn, and nothing says when it applies.

```diff
- "prompt": { "instructions": ["# Reproduce first\n1. Write the report as one test that fails.\n2. ..."] }
+ "resources": { "skills": [{ "kind": "inline", "name": "reproduce-first",
+   "content": "---\nname: reproduce-first\ndescription: Turn a bug report into a failing test. Open it before ...\n---\n..." }] }
```

Always write the `description`. It is all the agent sees until it opens the skill. Don't repeat the steps in the prompt.

**A check written as a request.** An agent can forget a sentence. It can't skip a hook.

```diff
- "prompt": { "instructions": ["Always run the tests before you finish."] }
+ "hooks": { "Stop": [{ "command": "grep -q '\"stop_hook_active\": *true' || npm test >&2 || exit 2" }] }
```

Where the harness takes no hooks, let the script that starts the agent run the check after the turn.

**A helper described in the prompt.** One agent then plays both parts, and the reviewer already believes the author.

```diff
- "prompt": { "instructions": ["When you are done, act as a skeptical reviewer."] }
+ "subagents": { "doubter": { "description": "Tries to break a finished fix.", "prompt": "Find an input that still fails." } }
```

## See what landed

After the first turn, run this on the agent's computer, in its working directory, to list the skills and helpers it was given:

```sh
find . ~ -maxdepth 5 \( -path '*/skills/*/SKILL.md' -o -path '*/agents/*' \)
```

A file there was offered to the agent. Its tool calls show whether it opened it.
