# @tangle-network/harness-sessions

## 1.0.40

### Patch Changes

- 5125b71: Read the token usage of a running Pi session. `USAGE_ROWS['pi-json']` decodes the events of `pi --mode rpc` and `pi --mode json`, and counts each response once although Pi repeats its usage in up to five records. `USAGE_ROWS['pi-session-jsonl']` decodes the entries Pi and Prime store, and the session readers now use it. A stored entry whose counters are invalid has a null `usage`.

## 1.0.39

### Patch Changes

- 4e4a69f: `ModelCall.reasoningEffort` holds the reasoning effort Claude Code and Codex recorded for a call, and the OTLP projection writes it as `gen_ai.request.reasoning_effort`. A call whose record names none has neither.

## 1.0.38

### Patch Changes

- 9e871e4: Keep a Claude response's input count when its last usage record reports output tokens alone.

## 1.0.37

### Patch Changes

- 491af00: Count a Claude Code stream's output tokens from its final counts. `claude-stream-json` read them from `assistant` records, which carry only what a response opened with, so a reply of 901 tokens counted as 2. It now also reads `message_delta` and the turn's `result`, which covers subagents and interrupted responses. A turn whose total cannot be told raises `UsageDecodeError`, and `UsageState.turn` stays set when a stream ends inside a turn. A stream capture read as a session holds the same totals. Pass every record of the stream to `decodeUsage`; a caller that passes only `assistant` records gets what it got before.

## 1.0.36

### Patch Changes

- 8fb3d19: Claude Code sessions: a `claude -p` stream's `result` record now decides the session ending (an `is_error` result or an `error_*` subtype ends it in error, a success closes a session the records leave open), and each system record is tallied as `system:<subtype>`, so hook records such as `stop_hook_summary` can be counted.

## 1.0.35

### Patch Changes

- 26adc85: Read nanocode's cached input and reasoning tokens from its OTEL spans (cached_input_tokens, reasoning_output_tokens).

## 1.0.34

### Patch Changes

- 86e2cf3: `HarnessSession` and `SessionSummary` carry `tally`: what the session's own records counted, in the harness's terms. `records` keys each native record or content block by kind (Claude `record:<type>` and `content:<block>`, Kimi `role:`, `message:` and `content:`, OpenCode `role:`, `finish:`, `part:` and `part:tool:<status>`, Codex `record:`, `event_msg:`, `response_item:` and `item:`), so a consumer reproduces a per-record count exactly; `turns` (started, completed, aborted), `compactions`, `patches` (attempts, succeeded, failed) and `backgroundFailures` (a Kimi task notification that timed out or exited nonzero) come from the same records.

## 1.0.33

### Patch Changes

- 21513cf: `readSessionInput` and `summarizeSessionInput` read two more record streams: Codex's `codex exec --json` events (`thread.started`, `item.started`/`item.completed` with command, file change, MCP, web search and collaboration items named as the same calls are in a rollout, `turn.completed` usage, `turn.failed` and `error`), and OpenCode records (`opencode run --format json` lines, exported `{info, parts}` messages, and bare message and part records), folded by the same row logic as the OpenCode store.

## 1.0.32

### Patch Changes

- 92c6dda: `UsageDecodeError` names the wire field and the value it received (`usage.input_tokens must be a non-negative safe integer, received "5"`, `cached_input_tokens exceeds input_tokens`) and carries `wire` and `detail`, so a caller can report the record in its own words.

## 1.0.31

### Patch Changes

- ea1e817: Add one token-usage decoder for every harness: `USAGE_ROWS` declares where each harness reports usage (stream, store, OTel export or ACP), whether its input count includes the cache and how its records add up, and `decodeUsage(row, record, state)` returns the usage one raw record adds, with the per-response dedup for Claude, the cached/reasoning subset invariants and thread-total baseline and replay check for Codex, OpenCode `step_finish`, ACP prompt usage, `_meta.usage` and `usage_update`, DeepSeek Harness's projection-cache totals and nanocode's trace spans. `STORE_USAGE` names the row for each declared store; `STORES` stays the single store declaration.

## 1.0.30

### Patch Changes

- 5de4bbb: Report unanswered native questions and permissions to their recipient. Completed statements return to idle and identify whose turn comes next. Live reads use native turn offsets and bounded parallel reads for large cold stores. Small, unfinished Claude workflow children replay in one forward pass. The macOS live CLI overlaps filesystem metadata reads across the configured discovery batch.

## 1.0.29

### Patch Changes

- d21c89a: Identify the owner or parent session that can resolve a native attention wait.

## 1.0.28

### Patch Changes

- 5c797c2: Surface pending Codex input questions while the active turn continues background work.

## 1.0.27

### Patch Changes

- 48313ec: Read live attention state from local Claude Code and Codex sessions using `liveSessions()` or `harness-sessions live --json --since 2h`.

## 1.0.26

### Patch Changes

- 7955dce: Look up recorded Codex process completions by session, call ID and command, including commands that finish after the turn closes. Keep the native exit separate from the tool response the model saw.

## 1.0.25

### Patch Changes

- 9d72e45: Preserve Hermes failed-turn notices as system messages and exclude them from model replies and call totals. A later turn can reopen and complete the same session.
- 3f1173d: Report that NanoCode may omit provider errors from its journal. An explicit failed operation still supplies error details when present.

## 1.0.24

### Patch Changes

- cc22822: Read native Exo threads and NanoCode journals. Replaying a capture keeps each tool request and its outcome together across resumed turns.

## 1.0.23

### Patch Changes

- be7ec9f: OpenCode session history now marks failed and interrupted shell commands as errors, even when the shell tool reports completion. SQLite, exported sessions and Sandbox events preserve the output and any numeric exit code.
- Updated dependencies [fe74535]
  - @tangle-network/agent-core@1.0.6

## 1.0.22

### Patch Changes

- 76c31b5: A Claude Code session whose last record after the answer is a prompt snapshot now reads as ended. Claude Code 2.1.346 writes the snapshot with the tool inventory after the first answer of a session; the reader took that system message for the last turn of the conversation and reported `ending.status: "open"` although the model call had ended with `end_turn`. An injected system message no longer decides the ending. A consumer that waits for a turn to end (the Bridge's terminal observer reports `waiting-for-input` from it) saw the first turn of a session as still running.

## 1.0.21

### Patch Changes

- ad690de: Show the process exit code for a Codex command when its header reports one. Leave the code absent for a running command or a wrapper that can run several processes.
- 672f978: Allow a single native transcript to use the full 16 MiB family read budget. Reject a file before reading it when its declared size exceeds the remaining budget.

## 1.0.20

### Patch Changes

- d22295d: Read OpenCode session exports from the shared native capture archive.

## 1.0.19

### Patch Changes

- b9b94a1: Read protected OpenCode session exports with the same message, tool and usage semantics as the SQLite reader.

## 1.0.18

### Patch Changes

- OpenCode `output` counts reasoning, as OpenCode's own `total` does, so `reasoning` is a part of `output` for every reader. `TokenUsage` states the convention. A consumer that added OpenCode's `reasoning` to `output` now counts it once.

## 1.0.17

### Patch Changes

- A marked Prime recording keeps its native session ID and parent when copied or renamed. The file, catalog and in-memory readers use the recorded header. Older unmarked recordings retain their established identity.
- Prime fork summaries and OTLP distinguish the fork’s own execution from its parent’s replayed history. Original calls and results remain available with their native IDs. The OTLP root records whether the fork continued at the operator level or spawned a child.

## 1.0.16

### Patch Changes

- ea2b004: Detect relocated native SQLite databases by their schema and select exact sessions through the SDK and CLI. Read OpenCode, Hermes, OpenClaw and NanoClaw from their own stores, including active WAL files. Direct Prime and Grok files retain their harness identity.

## 1.0.15

### Patch Changes

- 1bd0e21: Retain Kimi’s closed native turns and their usage when another prompt opens in the same session.

## 1.0.14

### Patch Changes

- 0ba4bbe: Include Kimi Code helpers and their own model calls when reading a native session or its archived copy. Preserve the link to the tool call that started each helper.

## 1.0.13

### Patch Changes

- 5ccce63: Preserve Claude Code's actual prompt snapshot tool definitions and bind each model response to the inventory observed before it. Retain schema changes as separate source snapshots; never backfill earlier responses from later definitions. Formats without recorded tool schemas remain explicitly unknown.
  
  Verify every explicitly bound native conversation across retries through the shared family reader, and reject cyclic parentage instead of silently ignoring an already visited session.
- 7ff5981: Share the existing bounded native-session family verifier with execution hosts, preserving native identities, child attribution, integrity and capture bounds. Reuse descriptor-held native-store inventory and complete-line copying from the sidecar capture path, with caller-owned store declarations, writer identity and entry bounds. Share bounded stable reads of caller-held regular files, with cancellation and caller-owned handle lifetime, so producers and retained readers use the same byte snapshot for prefix selection and copying.

## 1.0.12

### Patch Changes

- 0dee898: Keep unfinished OpenCode requests distinct from observed model responses. Preserve requested model identity and positive recorded usage or cost, while leaving unobserved default-zero accounting unknown.

## 1.0.11

### Patch Changes

- c704bdd: A read whose `signal` aborts before the session file is streamed (for example a deadline that fires while the file opens) now rejects with the `AbortError` only. Before, the file stream created on the aborted signal also emitted an `'error'` event with no listener, which crashed the process.

## 1.0.10

### Patch Changes

- e78a70b: `listCapture` no longer parses a retention `raw-manifest.json` whole: it streams only the fields a listing reads (`nativeSessions`, `source.backendType`, `source.nativeSessionId`, `source.attempts[].{nativeSessionIds, executionId, ordinal}`), so a manifest past V8's string limit (production evidence: 1.27 GB) lists its sessions instead of failing as `Invalid string length`. One session's unreadable manifest now lands in `missing` as `manifest_unreadable` instead of sinking the capture's whole listing.
  
  Closes #534.
- 153b178: The store tables declare every root the pinned CLIs write: claude-code gains the XDG layout (`.config/claude/projects`) beside the classic `.claude/projects`, and its reader locates both; codex declares the flat `archived_sessions` store its readers already walked, so catalog-keyed captures, probes and keepers stop treating archived rollouts as undeclared.
  
  Closes #553. Closes #556.

## 1.0.9

### Patch Changes

- Read what Claude Code put in the model context from its attachment records (`rendered`, and the prompt snapshot's system prompt) as injected system messages naming their `source`, and a message sent while a turn ran (`queued_command`) as a prompt. The chat projection includes that context as system messages, as it does Codex's developer messages; `toChatMessages(session, { system: false })` leaves it out.

## 1.0.8

### Minor Changes

- dd71570: Read a settled Sandbox result's events into a `HarnessSession`, so every harness that ran in a Sandbox gets the chat and OTLP projections.

## 1.0.7

### Patch Changes

- 64af127: Read Hermes, Prime, and OpenClaw native session stores.

## 1.0.6

### Patch Changes

- c7e3c2f: Read NanoClaw v2 session folders from inbound.db and outbound.db.

## 1.0.5

### Patch Changes

- e544750: Read Grok tool output from tool_call_update content and count each agent message as a model call.

## 1.0.4

### Patch Changes

- ef9dcd6: Read Grok session/update envelopes from updates.jsonl.

## 1.0.3

### Patch Changes

- c353fbe: Recognize grok as a harness and read its session directory.

## 1.0.2

### Patch Changes

- 35a02ee: Select every descendant of a recorded OpenCode native root regardless of SQLite update order. Preserve missing-root diagnostics and exclude independent roots.

## 1.0.1

### Patch Changes

- Updated dependencies [85a6694]
  - @tangle-network/agent-core@1.0.0

## 1.0.0

### Major Changes

- 1e75516: Release 1.0.0 with the same API as 0.4.0 and 0.4.1; no code changes. From here a breaking change is a major release, and a caret range (`^1.0.0`) takes every later compatible release, so a consumer no longer needs a release of its own for each minor of this package.

### Patch Changes

- Updated dependencies [67b07b2]
  - @tangle-network/agent-trace-contract@2.2.0

## 0.4.1

### Patch Changes

- 835fa6d: Refuse selected Kimi session paths that are links, directories or special files instead of reporting absent conversation. Recheck the opened JSONL descriptor without following its final link or blocking on a FIFO, including when a previously located file is replaced before read. Preserve exact native-ID selection and context companion inventory.

## 0.4.0

### Minor Changes

- d08fd3f: Read current Kimi flat session wires alongside retained legacy sessions through the existing reader, CLI and capture APIs. Preserve the full native session ID, count loop messages, tools and usage once, keep requested models separate from unproven served identity, and require an explicit native ending. Store-specific reader globs let capture consumers select the recorded layout.

### Patch Changes

- Updated dependencies [31aaa09]
  - @tangle-network/agent-core@0.15.0

## 0.3.0

### Minor Changes

- Move to the new breaking release of a dependency. This is a minor release, so `^0.x` consumers stay on the previous line until they move.
  
  - `@tangle-network/harness-sessions` depends on the breaking release of `@tangle-network/agent-core`.

### Patch Changes

- Updated dependencies [dffc705]
  - @tangle-network/agent-core@0.14.0

## 0.2.1

### Patch Changes

- 1b27839: Discover Kimi's recorded child wire files with exact native parent IDs, preserve direct-file child binding, and exclude wrapped child events from parent usage. Prove the read-to-OTLP path with redacted real captures and document explicit Pi and Factory Droid child-evidence limits.

## 0.2.0

### Minor Changes

- Move to the new breaking release of a dependency. This is a minor release, so `^0.x` consumers stay on the previous line until they move.
  
  - `@tangle-network/harness-sessions` depends on the breaking release of `@tangle-network/agent-core`.

### Patch Changes

- c3c9372: Use `isRecord` from `@tangle-network/agent-core` instead of a private copy.
- Updated dependencies [7611296]
  - @tangle-network/agent-core@0.13.0

## 0.1.7

### Patch Changes

- c925203: Codex `exec_command` (and `write_stdin`, and code-mode `exec` calls that run `tools.exec_command`) now take their span status from the recorded exit code instead of always reading as completed.

## 0.1.6

### Patch Changes

- d901d1d: `readSessionInput` takes `firstLine`: the file line its input starts on, when the input continues a longer file. A record without an id of its own is named by its line, so records appended since a previous read keep the ids a read of the whole file gives them, without padding the input with one entry per earlier line.

## 0.1.5

### Patch Changes

- b187cd5: `locate` reads each session file's head in 64 KB steps, with no digest, 32 files at a time. It used to stream and SHA-256 a megabyte of every file, one file after another: locating this Mac's 4,300 Claude Code sessions spent 7.3 s that way. Results are unchanged.

## 0.1.4

### Patch Changes

- 765b724: `codexReader.locate` finds every Codex session a HOME holds. It read only `~/.codex/sessions`, so archived rollouts (`archived_sessions/`), sibling homes such as `~/.codex-lane`, and acct account homes (`~/.config/agent-accounts/codex/<account>`) were invisible: 702 archived and 182 account-home sessions on one host. It now reads `sessions/` and `archived_sessions/` of every Codex home by the trace archive's rule, exported as `CODEX_HOME_RULE`, `isCodexHome(dir)` and `codexHomes(home)`: `.codex` and each `.codex-<name>`, each account home, the HOME itself when it is a Codex home (a fleet seat's `codex` passed as a store root), and, for the process's own HOME only, `$CODEX_HOME` and `$ACCT_CONFIG`. Homes that resolve to one directory count once, and a session copied into several homes is one ref, its largest copy. A lookup by id whose file name lacks the id reads the `session_meta` of each rollout modified since the id's UUIDv7 time.
  
  Every reader's `cwd` filter now matches on a path boundary (`withinPath`, exported): `/w/agent` no longer matches `/w/agent-dev-container`, which `startsWith` did.
- d5fe0a8: The OpenCode reader opens the SQLite store read-only where it lies instead of copying it. It copied the whole store (13 GB on one host) to the temp directory before reading it, and `traces --all` failed with ENOSPC after 235 s. A store with a write-ahead log is opened `mode=ro`, so a read sees the rows a running OpenCode has committed to the log and never writes the store or the log; a store without one is opened `immutable=1`, so nothing is created beside it. Only a store SQLite cannot open in place (a log with no `-shm` on read-only storage, or Node before 22.15) is still read from a private copy. An OpenCode session's `integrity.sourceFiles` entry is now `<store>#session=<id>` with a digest of the session's rows, not a digest of the whole store file.

## 0.1.3

### Patch Changes

- b693b67: A Claude Code transcript that repeats a record it already wrote (a resumed subagent writes its whole prefix again with the same `uuid` and timestamp) is read once. The copies produced duplicate messages and duplicate model calls, so two spans shared one identity and `traces facts` rejected the session.

## 0.1.2

### Patch Changes

- 41d992d: Claude Code user records the harness wrote (`<local-command-caveat>`, `<local-command-stdout>`, `<task-notification>`, interrupt markers, `sdk-cli` entries) are now actor `injected` instead of `human`, and a typed slash command's text is the command (`/effort`, `/model opus`) rather than its `<command-name>` wrapper. The rules are exported as `claudeRecordIsMachine` and `claudeTypedPromptText` so consumers such as traces share one owner.

## 0.1.1

### Patch Changes

- 1b49150: Publish through the release workflow (trusted publishing). Version 0.1.0 is already on npm.
