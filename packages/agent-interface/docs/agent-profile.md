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
    "instructions": ["You fix bugs that other people reported. You believe a bug once you have seen it fail."]
  },
  "resources": {
    "skills": [
      {
        "kind": "inline",
        "name": "reproduce-reported-bug",
        "content": "---\nname: reproduce-reported-bug\ndescription: Turn a bug report into a failing test. Open it before you change code for a reported bug.\n---\n\n1. Write the report as one test that fails.\n2. From the project root, run `.claude/skills/reproduce-reported-bug/repeat.sh npm test` to repeat the project's test command ten times. If it fails only sometimes, find out why first.\n3. Fix the cause, then run it ten times again.\n"
      }
    ],
    "files": [
      {
        "path": ".claude/skills/reproduce-reported-bug/repeat.sh",
        "executable": true,
        "resource": {
          "kind": "inline",
          "name": "reproduce-reported-bug/repeat.sh",
          "content": "#!/bin/sh\nif [ \"$#\" -eq 0 ]; then\n  echo \"usage: repeat.sh command [args...]\" >&2\n  exit 2\nfi\nfailed=0\nfor i in 1 2 3 4 5 6 7 8 9 10; do \"$@\" >/dev/null 2>&1 || failed=$((failed + 1)); done\necho \"$failed of 10 runs failed\"\n[ \"$failed\" -eq 0 ]\n"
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

`deepwiki` is a public service that answers questions about open-source code. What the agent asks goes to it, so leave it out where the work is private.

Save the JSON above as `profile.json` in your working directory. Parse it against the profile schema, then check whether the sandbox would admit it for Claude Code. The preflight runs locally and returns an error on refusal. A successful verdict can include a profile whose optional parts the harness will omit.

```ts
import { readFileSync } from "node:fs";
import { agentProfileSchema } from "@tangle-network/agent-interface/profile-schema";
import { validateProfileForCreate } from "@tangle-network/sandbox/profile-create-verdict";

const profile = agentProfileSchema.parse(JSON.parse(readFileSync("profile.json", "utf8")));
const verdict = validateProfileForCreate(profile, "claude-code");
if (!verdict.ok) throw verdict.error;
```

## Which field

| You want | Field | What the harness does with it |
|---|---|---|
| To say who it is, and rules for every task | `prompt.instructions`, a list | Gives them to the agent in every turn, [from a file or at launch](#instructions) |
| To add to the harness's own system prompt | `prompt.appendSystemPrompt` | Keeps its prompt and puts this text after it. Use it only on `claude-code`, `opencode`, `pi` and `prime` |
| To teach it how to do something | `resources.skills` | [Lists the skills](#skills) for the agent, which opens the one it needs |
| A script or page for a skill | `resources.files`, with `resource.name` and the end of `path` both `<skill>/<file>` | Puts it beside that skill's `SKILL.md`, in its own skills folder |
| A check that always runs | `hooks`, under the harness's own event names | [Depends on how the agent is started](#hooks) |
| A helper it can call | `subagents` | Offers it to the agent by its description |
| A tool from outside | `mcp` | Connects to the server |
| A connected account | `connections` | Receives it as MCP servers |
| Data to work with | `resources.files` | Finds each file at its `path` |
| Limits | `"permissions": { "edit": "deny" }`; `allow` and `ask` are the other values | Keeps the agent from it |

Write who the agent is in `prompt.instructions`, whatever the harness. The schema refuses `appendSystemPrompt` when `seats` names a harness other than those four, and so may the program that starts the agent, even where the sandbox takes it.

### What a harness takes

Not every harness takes every part, and a new version can take more. So ask the packages. Install `@tangle-network/agent-profile-materialize` for the second one. The sandbox carries its own copy, so where the two differ, `validateProfileForCreate` decides.

```ts
import { harnessSystemPromptIntents } from "@tangle-network/agent-interface/harness-capabilities";
import { HARNESS_CONFIG_ROWS } from "@tangle-network/agent-profile-materialize";

harnessSystemPromptIntents("codex").append; // false: use instructions there
HARNESS_CONFIG_ROWS.pi.subagents; // { refused: "why" }
HARNESS_CONFIG_ROWS.codex.subagents; // how they are delivered
```

Each row except `acp` has `contextFile`, `skills`, `commands`, `hooks`, `mcp` and `subagents`. For a whole profile, permissions included, ask `validateProfileForCreate`, as above. It gives the answer of the `@tangle-network/sandbox` version you installed, so update that package before you rely on a refusal. A product built on profiles may take fewer parts than the harness does. Its own page says which.

A refused part stops the start with an error that names it. With `resources.failOnError: false` an unsupported part is left out instead. The start can still fail for another reason, such as a profile over the size limit.

### Instructions

In a turn, `prompt.instructions` reaches the agent in one of two ways:

- **As text at launch, with no file**: `claude-code`, `codex` and `exo`. A `CLAUDE.md` or `AGENTS.md` already in the project stays as it is.
- **From the file its row names in `contextFile.path`**, such as `GEMINI.md` or `AGENTS.md`: every other harness.

### Skills

Until the agent opens a skill, it knows only what the harness lists: the name, and usually the `description`.

| Harness | Shows of the `description` | If the `description` isn't valid YAML | How we know |
|---|---|---|---|
| `codex` | **Nothing**, only name and path | Skill is listed | Ran it |
| `claude-code`, `gemini`, `opencode`, `qwen-code` | All of it | Skill is listed | Ran them |
| `github-copilot`, `goose`, `pi`, `prime` | All of it | **Skill is missing** | Ran them |
| `kimi-code` | 250 characters | **Skill is missing** | Ran it |
| `factory-droids` | 200 characters | Skill is listed | Ran it |
| `deepseek-harness` | 500 characters | **Skill is missing** | Its source |
| `grok` | 400 bytes | Skill is listed | Its source |
| `hermes` | 60 characters | Skill is listed | Its source |
| `openclaw` | All of it, less when there are many skills | Skill is listed | Its source |
| `amp` | All of it | Not known | Its documentation |
| `cursor`, `nanoclaw` | Not known | Not known | |

So the name must say when to use the skill: `reproduce-reported-bug`, not `reproduce`. Say it again in the first words of the `description`. If the description holds a colon followed by a space, put it in double quotes. Without them it isn't valid YAML.

"Ran it" means we read what the harness sent to a stand-in for its model, on 27 December 2026. Codex was 0.180.0; it [stopped showing descriptions in 0.176.0](https://learn.chatgpt.com/docs/build-skills).

### Hooks

A turn is a prompt that a program sends. The harness's own terminal is where a person types.

The `hooks` of the harness's [row](#what-a-harness-takes) say where they run:

- **`refused`**: nowhere.
- **`headless.refused`**: only in its own terminal. A turn refuses a profile that has hooks.
- **`inTurns`**: a turn runs only these events. The terminal runs all of `events`.
- **None of these**: every event in `events` runs in both.

A hook runs outside the tool permissions. In agent-runtime, an agent that another agent hires is refused if it carries hooks, MCP servers or connections, unless the owner of the run allowed them.

## Three mistakes

**A skill pasted into the prompt.** The agent carries all of it on every turn, and nothing says when it applies.

```diff
- "prompt": { "instructions": ["# Reproduce first\n1. Write the report as one test that fails.\n2. ..."] }
+ "resources": { "skills": [{ "kind": "inline", "name": "reproduce-reported-bug",
+   "content": "---\nname: reproduce-reported-bug\ndescription: Turn a bug report into a failing test. Open it before ...\n---\n..." }] }
```

The name and the `description` are [all the agent sees](#skills) until it opens the skill. Don't repeat the steps in the prompt.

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

The list shows what landed. The agent's tool calls show what it opened.
