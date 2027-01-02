# @tangle-network/harness-sessions

One reader for every coding-agent harness's native session.

Each harness persists its session in its own store: Claude Code and Pi append JSONL, Codex appends a rollout JSONL, and OpenCode writes SQLite.
This package declares each store's layout once and parses each format into one normalized `HarnessSession`.
The session holds the messages, the tool calls with their inputs and results, every model call with the model that served it and its usage, and the error the session ended with.

```bash
npm install @tangle-network/harness-sessions
```

## Where this fits

- The catalog serves `STORES` and `SessionFormatId` for capture consumers. The sidecar's harness session contract (agent-container `packages/cli-agent-registry`) currently mirrors these declarations; its native-version adoption remains a separate consumer change.
- The capture path reads captures through `listCapture` / `readCapture`.
- Discovery's trace gate, agent-eval, agent-record and the blog read sessions only through this package.
- It reads native stores with Node built-ins, including `node:sqlite` for OpenCode.

## Formats

| Harness | Format | Store under HOME | Served model from | Usage |
|---|---|---|---|---|
| `claude-code` | `claude-code.projects-jsonl` | `.claude/projects/*/{id}.jsonl`, subagents at `*/{id}/subagents/**/*.jsonl` | provider response (`message.model`) | per response, counted once per `message.id` |
| `codex` | `codex.rollout-jsonl` | `rollout-*-{id}.jsonl` under `sessions/` and `archived_sessions/` of every Codex home (below) | turn context (the configured model) | per response (`last_token_usage`); session total from `total_token_usage` |
| `opencode` | `opencode.sqlite` | `.local/share/opencode/opencode.db` (shared by every session) | session record (`providerID/modelID`) | per step (`step-finish`) |
| `pi` | `pi.session-jsonl` | `.pi/agent/sessions/**/*_{id}.jsonl` | session record (`provider/model`) | per assistant message |
| `prime` | `prime.session-jsonl` | `.prime-provider/prime-agent-dirs/**/sessions/*.jsonl` | session record (`provider/model`) | per assistant message |
| `kimi-code` | `kimi.session-dir` | `.kimi-code/sessions/wd_<hash>/{id}/agents/main/wire.jsonl`; retained `.kimi/sessions/*/{id}/wire.jsonl` and child wires | requested model recorded separately; served identity unknown | per step, excluding mirrored and wrapped child events |
| `factory-droids` | `factory.session-jsonl` | `.factory/sessions/*/{id}.jsonl` plus settings | configured model in settings (`turn-context`) | session total in settings |
| `nanocode` | `nanocode.session-jsonl` | `.nanocode/sessions/{id}.jsonl` | reported response model, when present | per response |
| `exo` | `exo.thread-dir` | `.exo/exoharness/agents/*/conversations/{id}/events/*.json` | response usage record | per response |

NanoCode stores operations as repeated revisions in a JSONL journal. The reader accepts Codex-backed journals via `readerFor('nanocode')` or `readSessionInput('nanocode', { text })`. It records when each step first appears in a saved revision. A completed checkpoint may retain the last response’s usage without its served model. Missing revisions mark the capture as truncated. Counts from a partial journal cover only the observed responses. Standalone replies match requests in the active or retiring operation. A reused call ID from a different turn cannot complete an older request.

NanoCode may exit with code 1 after a provider failure and leave the recorded turn open. Use the process outcome to determine whether the run failed. The reader preserves any explicit failed operation it finds, but the journal alone cannot reliably tell you why the process ended.

Exo groups resumed sessions by thread. The reader reads the event files in a native capture, leaving configuration and artifacts out. To read a fetched page, pass the JSON output of `exo thread events <agent> <thread>` as `readSessionInput('exo', { text })`. Pass an array of decoded events or pages as `{ records }` to combine overlapping pages. Events are ordered by UUID and duplicates are counted once. A mixed thread or conflicting copy of an event is rejected. The requested model on the turn selects the prompt token convention. When a page has positive cache counters and omits the turn configuration, the uncached input count for that response remains unknown.

A HOME can hold several Codex homes, and `codexReader.locate` reads all of them (`codexHomes(home)` lists them):

- `.codex` and each sibling `.codex-<name>`;
- each acct account home, `.config/agent-accounts/codex/<account>`;
- `home` itself when it is a Codex home by its path (`isCodexHome`), such as a fleet seat's `codex` directory passed as a store root;
- for this process's own HOME only, `$CODEX_HOME` and `$ACCT_CONFIG/codex/<account>` in place of the default accounts directory. Another HOME, such as an archived host's store root or a capture, is read by its layout alone.

Homes that resolve to one directory count once. A session copied into several homes (`acct move`) is one ref, its largest copy. A lookup by id takes the rollout whose name ends in the id; when no name does, it reads the `session_meta` of each rollout modified since the id's UUIDv7 time.

`listReaders()` and the exported catalog own the complete installed format inventory.

Prime marks its session headers with `rlmDepth` (`isPrimeSessionHeader`); a marked session keeps its recorded ID, cwd and `parentSession`-proven parent wherever its file is copied or renamed, while an unmarked recording keeps its store-filename identity. A header that records a `parentSession` fork also surfaces `fork` provenance on the session and summary, and marks the prehistory it replayed from its parent per message (`inherited`); the reference itself is never dereferenced.

Kimi uses the full `session_<uuid>` directory as its native ID, not the agent directory `main`. `kimiReader.stores` (also `KIMI_STORES` from the catalog entry) declares both layouts; the existing `STORES['kimi.session-dir']` remains the legacy declaration for consumers that still run that producer. A store's optional `globs` overrides the reader's default file globs, including when reading a v2 capture whose payload names are flat. No state or configuration sidecar is needed to read the current wire.

The current flat wire records prompts and loop steps alongside appended message snapshots, usage mirrors and a token-counting context summary. The fold takes prompt input and loop content/tools/step usage once; it preserves separately recorded injected user context. `llm.request` supplies `requestedModel`, without promoting configured or usage labels into served identity. Explicit native endings map completed to completed, cancelled/prompt-aborted to aborted, and failed/blocked to error; an assistant-looking prefix stays open. A later matching prompt ending preserves the turn's structured error. Unknown ending reasons stay open with an integrity gap. Recorded step counters of zero remain zero, while absent usage remains unknown. The retained fixture proves the completed and prefix cases; failure/abort mappings follow the official producer schema and await real failure captures. Nonzero accounting and new-format child-agent discovery remain unproved.

## Child execution evidence

Kimi records a child `agent_id` and `parent_tool_call_id` on each wrapped `SubagentEvent`, and writes the child's own wire under the parent's `subagents/<agent_id>/` directory. `kimiReader.locate(home, { nativeSessionId: parentId })` returns the parent and these child refs. A child-ID lookup selects that child. The reader keeps wrapped child events out of the parent's messages and usage; read each returned child ref for its own recorded work. `kimiRefForFile` preserves the same parent binding when a child wire is read directly. A missing child wire remains missing execution evidence, even when its ID appears in the parent.

Pi's session-header `parentSession` is fork/clone/handoff lineage; it does not prove a delegated subagent. The native reader does not turn it or conversation-entry `parentId` into subagent execution. Extension workflow execution remains a separate recorded source. Factory Droid also needs an explicit producer-recorded parent/child binding before this reader can expose delegated children. Neither reader guesses relationships from a tool name, working directory, timing, or current project.

A bounded local capture inspection on 2026-10-25 found explicit Kimi child events and separate child wires. Its Pi and Factory Droid samples contained no explicit subagent binding: the latest 20 files per harness held 7,724 and 245 records respectively; an additional size-stratified selection read seven Pi files (8,229 records) and 20 Factory files (252 records). These are sample limits, not a claim that every producer version lacks the metadata. The remaining Pi/Factory child coverage is unknown. Closing it requires a retained parent/child capture with an explicit source binding, followed by a reader-to-OTLP integration proof; the graph-corpus integrating owner owns that follow-up.

For a producer or retained reader with an already attested file inventory, `readBoundHarnessSessions` verifies the exact native root and recorded children through caller-supplied bounded `read`, strict `parse` and `validatePath` callbacks. Optional `nativeSessionIds` binds every observed native conversation across retries; the reader requires all of them and rejects ambiguous roots or cyclic parentage. It checks file digests, byte counts, unique paths, parent attribution, parse integrity and the shared `BOUND_HARNESS_SESSION_READ_LIMITS`. It refuses credential-shaped paths before reading. The path validator is awaited before any read, including asynchronous host confinement checks. The host owns filesystem confinement and must honor the supplied abort signal in its validation and read callbacks; this operation does not discover an ambient HOME, attest an inventory or grant access to files. Runtime's existing entrypoint supplies its archive path policy, abortable read and validation error identity.

`locateDeclaredSessionFiles` reuses the sidecar's Linux descriptor-relative inventory for an opened HOME and caller-selected store declarations. It returns held regular-file handles for the declared writer UID; callers close them and own redaction. `readHeldSessionFile` reads bounded bytes from an already-held regular file, checks cancellation and unchanged identity/size/timestamps, and leaves the handle open. `completeLinePrefix` accepts those bytes or a held handle without modifying the source. The entry bound applies per store. Absent optional stores are skipped; unreadable, linked or capped stores remain explicit gaps. Inventory requires Linux `/proc/self/fd`; it does not attest an ambient HOME or secure a path opened by the caller.

## Use

```ts
import { readerFor, listCapture, nativeStoreSessions, toChatMessages, toOtlpSpans, toTurns } from '@tangle-network/harness-sessions'

// Sessions in a HOME, through the harness's declared store
const reader = readerFor('pi')
for (const ref of await reader.locate('/home/agent')) {
  const summary = await reader.summarize(ref) // constant memory; a 537 MB rollout reads in ~200 MB RSS
  const session = await reader.read(ref)      // full fidelity: nothing is truncated
}

// A copied or live SQLite store, optionally restricted to a recorded session
const refs = await nativeStoreSessions(storePath, { nativeSessionId })
for (const ref of refs) await readerFor(ref.harness).read(ref)

// Sessions in a capture (provider retention layout today, raw-evidence archive v2 when given)
const { sessions, missing } = await listCapture(captureDir)
```

The SDK and `harness-sessions read <file>` select OpenCode, Hermes and OpenClaw by database schema. NanoClaw uses the inbound and outbound databases in its session directory. A session reference lists its database files and any existing SQLite sidecars. A foreign schema or an absent session ID returns an empty list. Pass `harness` to resolve a database with more than one native schema.

Hermes can store a failed turn as an assistant row with `display_kind = 'failed_turn'`. The reader retains that notice as an injected system message and marks the ending as an error until the next turn begins. A later reply can complete the same session. When present, `display_metadata.error` supplies the diagnostic. Older stores can omit both fields. A message that merely quotes the notice is still an ordinary reply.

For a bounded JSON payload from `opencode export`, use `readOpenCodeSessionExport(text, { nativeSessionId, label })`. It verifies session, message and part ownership and records the exported bytes' digest. Its model authority is OpenCode's turn context. The capture owner enumerates and supplies each session in the native family.

A retained capture can declare `opencode.session-export` and use the same `listCapture` and `readCapture` APIs. Its virtual store is `evidence/opencode`, with `{id}.json` for the root and exports under `{id}/` for its children.

Projections trim; the reader never does:

- `toChatMessages(session)`: agent-eval's chat-with-tools messages.
- `toOtlpSpans(session)`: contract spans (`@tangle-network/agent-trace-contract`), one LLM span per model call and one TOOL span per tool call.
- `toTurns(session)`: the blog's turns, with the model, usage and error of each assistant turn.

### Recorded command exits

A command can keep running after the model receives its initial output. On a complete
top-level Codex rollout, `codexReader.commandOutcomes?.(ref, commands)` looks up the
process exits independently. Supply a map from unique call ID to the exact displayed
command from that session. Omit reused IDs. The reader compares literal arguments and
returns only the exit code, start and completion times, and source line for each match.
It skips ambiguous completions, mismatched commands and unsupported shell syntax.

Match the returned `sha256` and `bytes` to the retained file before using results.
A missing capability, null lookup or missing ID leaves the outcome unknown. A malformed
record can reject the read. Regular session reads and model-visible replies are unchanged.

### Recorded tool definitions

When Claude Code records `prompt_snapshot.tools[*].schema`, the session retains the actual
names, descriptions and `input_schema` objects in `toolDefinitionSnapshots`. Each model
response names the inventory already observed when it first appeared through
`toolDefinitionSnapshotId`. A later snapshot never supplies definitions to an earlier
response, and a newer snapshot without definitions clears that binding. Malformed or
duplicate definitions mark their snapshot incomplete without inventing a schema from a call.
Inventories are stored once; responses reference them, including when many responses share
the same definitions. Other formats with no recorded definitions leave these optional fields absent.

These are chronological observations, not a session-wide union of available tools. A trainer
format that accepts one static tool inventory for a whole conversation must check that every
response used that same complete inventory; it cannot apply the latest schema to earlier turns.

For callers that are not JavaScript:

```bash
harness-sessions read <file|home|capture> [--harness h] [--session id] [--summary] [--json]
```

## Rules the readers keep

- The served model comes only from the provider response or the session record, never from the profile or the request. A failed request has no served model; `requestedModel` says which model it was sent to.
- `usage` is `null` when the harness recorded none; it is never reported as zero. `input` excludes cache reads and cache writes, which have their own fields.
- A session with zero model calls is not the trace of a turn.
- `locate(home, { cwd })` keeps a session whose recorded cwd is `cwd` or lies under it on a path boundary (`withinPath`): `/w/agent` matches `/w/agent/sub`, never `/w/agent-dev-container`. Every store is resolved against the `home` given; only the Codex environment overrides above depend on the process.
- An unparsable record is counted in `integrity.unparsedRecords` and never stops a read (`corruption: 'strict'` throws instead). A record cut off at the end of a live copy is reported as a torn tail, not as corruption.
- Kimi discovery refuses a selected wire path that is a symlink, directory or special file; an unrelated native ID remains absent. JSONL reads recheck the opened descriptor as a regular file with `O_NOFOLLOW` and `O_NONBLOCK`, including after a located path is replaced. Platforms without these flags refuse the read. This protects the final file component, not ancestor-directory confinement; existing Codex home-directory aliases and SQLite's separate symlink policy remain unchanged. Kimi refs retain recorded context companion inventory.
- `ending.status` is `completed`, `error`, `aborted` or `open`. `open` means the records stop mid-turn: the turn was still running or the process died. Context a harness records after the answer, such as Claude Code's prompt snapshot, does not reopen a turn.
- An OpenCode store is opened read-only where it lies, with no copy: SQLite never writes the store or its write-ahead log. With a log present it reads the log's committed rows and keeps only its own shared-memory index (`-shm`) current; without one the store is opened immutable and nothing is created beside it. A store SQLite cannot open in place (a log with no `-shm` in a directory it cannot write, such as a capture on read-only storage, or any store under Node before 22.15, whose `node:sqlite` takes no URI file names) is read from a private copy. `integrity.sourceFiles` names the session as `<store>#session=<id>` with a digest of the rows read for it.

## Tests

The baseline fixtures are sessions that the real harness CLIs wrote while talking to the trace-proof scripted model; the tests assert that script. The Kimi child fixture retains complete existing parent and child wire records with all content removed, IDs pseudonymized, and source hashes, record counts, redaction version and token counters recorded in `test/fixtures/kimi/provenance.json`. Its integration test exercises discovery, full/summary reads, in-memory input and contract-span projection, preserving parent and child usage separately. The current Kimi fixture in `test/fixtures/kimi2/` retains all 33 actual records through agent-eval's share pipeline and content minimization, with provenance alongside it. Its real-file integration covers both store layouts, direct-file CLI identity, v2 capture joins, projections, and incomplete prefixes without invoking a native harness or model.
The proof against the readers this package replaces is a comparison over stored sessions, recorded with each release.

### Live attention

`harness-sessions live --json --since 2h` prints one JSON array of
`attention/0` items from local Claude Code projects and Codex rollout stores.
The duration accepts seconds, minutes, hours or days and filters by file
modification time, including appends to older rollouts. The CLI stores reduced
facts and complete-line offsets in a private per-user cache under
`$XDG_CACHE_HOME/harness-sessions` (default `~/.cache/harness-sessions`).

`await liveSessions({ now, since, place, stores, processes })` returns the same
items and caches offsets in memory. All options are optional. Times are Unix
milliseconds. Each store supplies a `harness` and its directory `root`
(Claude projects or Codex sessions). A process map keyed by native session ID
can supply `{ alive, observedAt, openArgv? }` from the caller's own observations.
A dead process ends an outstanding wait. Only a known live terminal has an
open action. A completed child reports to its parent. The JSONL stores alone
cannot establish that a process remains alive.

A completed main turn that ends on a statement is `idle` with reason
`turn-ended`. An unanswered question addressed to the recipient or a recorded
permission request produces `needs-you`. A completed child reports to its
parent. Quoted questions in reports, code blocks and section headings do not
open a wait.

The oldest pending input supplies the summary and wait time. An asynchronous
acceptance receipt keeps the input pending while the agent continues working.
A native answer identifies its call and question index. A typed free-form reply
can close a single outstanding input. A Fleet inbox read can close it when the
delivered body answers the question. A notification alone leaves the input
pending. A rejected input or the end of its turn closes outstanding requests.

Both `needs-you` and `idle / turn-ended` carry the known recipient in
`waitsOn`. Filter on `state === "needs-you"` for direct asks. Group idle turn
endings separately to show whose turn comes next. A native child names
the parent session. For a Fleet launch, the native launch prompt records the
operator's status destination, including when Fleet starts the SDK directly.
Older operator briefs explicitly name the sender
and use that operator's work directory. Claude Code also records the session UUID,
user-assigned lane name and operator tmux pane in its native process metadata.
A waiting lane names the operator. An operator's native session names its
corresponding Fleet lane item, where Fleet handles further escalation. An
interactive main session with a recorded user prompt waits on the owner.
A session with no wait or no identified recipient returns `null`.

On a cold read, a compatible Codex history index locates the most recent turn.
The reader checks the turn ID at its recorded byte offset and replays the
native log from that boundary. Timestamps carried from an earlier turn use the
native index's event time. Missing or stale indexes fall back to JSONL.
Small Claude workflow children replay in one forward pass when a tail probe
finds no completion. Directory metadata reads overlap the next level of
discovery. On macOS, the standalone live CLI defaults its libuv pool to 32
threads for these metadata reads. An explicit `UV_THREADPOOL_SIZE` takes
precedence. Large independent cold reads can use up to six local worker threads. Warm
reads continue at the last complete newline.

### Continue a Claude Code session in Codex

Previously, a caller using the session readers had to translate the history,
create a Codex thread and assemble its resume command. Now the caller can use
`const next = await continueSession({ source, on: { harness: 'codex', cwd } })`
and launch the command in `next.resume`. Keep the source open until Codex answers.

### Preview a continued session

`harness-sessions continue <session-id-or-file> --on codex --dry-run` shows
which messages and parts the destination could represent. Use `--json` for
the receipt. The preview supports Claude Code, Codex, OpenCode, Pi, Kimi Code and Grok destinations.
It reads local history without opening a target program or contacting a model.

```ts
import { continueSession } from '@tangle-network/harness-sessions'

const preview = await continueSession({
  source: session,
  on: { harness: 'codex', cwd: process.cwd() },
  dryRun: true,
})
console.log(preview.receipt.planned.toolResults)
```

The source may also be an already read `HarnessSession`. Omit it when
`CODEX_THREAD_ID` or `CLAUDE_CODE_SESSION_ID` identifies the caller.
`--from <message-id>` includes that message as the last one in the preview.
`--fork` marks the operation as a fork. A dry run has a null session ID and an
empty resume command. Both paths prepare the same native history. Preview reports
per-kind counts, any blockers, and the plan and selected-history digests. With the
same source and destination, the written receipt carries the same digests. Its
transfer metadata summarizes message membership with `transferredMessageCount`
and `omittedMessageCount`. Receipt size is independent of transcript length.

A local write to Claude Code creates its project JSONL. A write to Codex
starts its app-server in a temporary home, injects history and verifies the rollout
before publishing it in the selected Codex store. Paired tool
calls with object arguments and textual results are written in each target's
tool format. Plain text arguments are wrapped in an `input` field. The receipt
counts that conversion and rewritten tool identifiers as changes. The command prints the resume command after the receipt.
Programmatic callers can launch the returned argv directly. The caller owns
the source session and can end it once the new session has answered.

The filter checks common key formats; check before you continue.
If a preview reports `requiresAcceptance`, inspect its counts before writing.
Use `--accept-loss` to accept the displayed losses, or pass `acceptedBy: 'policy'`
when a caller is acting under an owner's rule. A write requiring acceptance
stops before creating the target session unless the caller supplies it.
A receipt records `acceptedBy: null` when nobody supplied an answer.

Build the workspace and put Codex and OpenCode on PATH. Then `pnpm --filter @tangle-network/harness-sessions test:continue-native`
exercises long transcripts, reopening a published Codex thread and retrying failed
native writes in fresh destination homes. This integration command requires both programs.

### What continues between harnesses

Rows identify the source reader.
Columns identify the destination writer. The cells describe ordinary conversation
text and completed tool calls with object arguments and textual results, with a
terminal available. Same-harness cells use the SDK to create a new session.

<!-- BEGIN score-continue table -->
**All 36 pairs await real-program verification.**

| From ↓ / On → | [Claude Code](src/continue-claude.ts) | [Codex](src/continue-codex.ts) | [OpenCode](src/continue-opencode.ts) | [Pi](src/continue-pi.ts) | [Kimi Code](src/continue-kimi.ts) | [Grok](src/continue-grok.ts) |
| --- | --- | --- | --- | --- | --- | --- |
| [Claude Code](src/formats/claude-code.ts) | whole | whole | whole | whole | calls as text | whole |
| [Codex](src/formats/codex.ts) | whole | whole | whole | whole | calls as text | whole |
| [OpenCode](src/formats/opencode.ts) | whole | whole | whole | whole | calls as text | whole |
| [Pi](src/formats/pi.ts) | whole | whole | whole | whole | calls as text | whole |
| [Kimi Code](src/formats/kimi.ts) | whole | whole | whole | whole | calls as text | whole |
| [Grok](src/formats/grok.ts) | whole | whole | whole | whole | calls as text | whole |

Recorded ordinary-session continue observations: 0 scored, 0 failed.
<!-- END score-continue table -->

The offline scorer generates this table. To regenerate the checked-in Markdown
from its aggregate data, run `node scripts/score-continue.mjs table --write`
in the package directory. Use `table --check` to detect a stale copy.

**whole** means the writer has native records for the selected text, calls and
results. **calls as text** means the destination gets a readable record of the
calls and results. **words only** means only conversation text can travel.
**not possible** means the destination cannot create a continued session in
the caller's environment. Without a terminal, every Kimi Code destination
cell is **not possible**. Its dry run is still available.

Use `continuePairSupport(source, target, { terminal })` for the cell's
`fidelity` and separate `qualification`. Show source-only pairs as unverified.
Use the dry-run receipt for the actual selection, including changes to message
boundaries or errors, unsupported images, open calls and omissions. A later
transfer can only read what the source stored as native records. [Pair lookup](src/continue-support.ts)
and [selection rules](src/continue-history.ts).

### OpenCode with Claude Code or Codex

Use an OpenCode session ID or a JSON file saved by `opencode export` as
the source for either destination. Use `--on opencode` for the reverse
direction. Choose an explicit `--model provider/model` for OpenCode. Run
`opencode models` to list the choices available to your account. The preview
names the destination or asks you to choose one before a session is created.
OpenCode imports into a temporary database in the selected workspace context.
After it acknowledges the session, the SDK copies its project, session, messages
and parts into the destination database in one SQLite transaction.

OpenCode 1.19.6 decodes each imported message and part. Its tool part keeps
the selected call ID, name and input together with either the completed output
or the error. The SDK therefore folds a separate result message into the
assistant's tool part and reports the message as changed. This format is
supported by the upstream source. Qualification of these tool records in
a resumed OpenCode process is pending. [Import command](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/cli/cmd/import.ts)
and [tool schema](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/schema/src/v1/session.ts).

### Pi

Use `--on pi` to write a Pi v3 JSONL session. The returned command opens
its absolute path with `pi --session`. Each message points to the previous
entry. Assistant tool calls retain their IDs and arguments. Each result
gets a separate entry with the call ID, tool name and error flag. Imported
assistant records use the label `imported` and zero usage for the local
conversion. Set `--model` to choose the model for the next turn.

The SDK uses Pi's per-workspace directory by default. It honors
`PI_CODING_AGENT_DIR` and `PI_CODING_AGENT_SESSION_DIR` when no destination
home is specified. A returned session file can also be used as a source.
Real-program qualification is pending. [Pi session format](https://github.com/earendil-works/pi/blob/cd32f7725fdbddbaecdff5b1e68491563394e0ca/packages/coding-agent/docs/session-format.md)
and [resume command](https://github.com/earendil-works/pi/blob/cd32f7725fdbddbaecdff5b1e68491563394e0ca/packages/coding-agent/docs/sessions.md).

### Kimi Code

`harness-sessions continue <session> --on kimi-code --dry-run` previews an
interactive first-message import. Kimi Code 2.7.2's `kimi import-sessions`
scans recent Claude Code and Codex sessions in a terminal and creates a
session with one user message. Its command accepts no single-file argument.
Its converter represents tool records as text and archives its inputs.
[Import command](https://github.com/MoonshotAI/kimi-code/blob/56145f849caa305d42acd09b67fb65d11146f887/apps/kimi-code/src/session-import/command.ts) and
[conversion format](https://github.com/MoonshotAI/kimi-code/blob/56145f849caa305d42acd09b67fb65d11146f887/packages/session-import/README.md).

After reviewing the preview, repeat the command with `--accept-loss` in a
terminal. Select the import in Kimi and close its import screen when it
finishes. The SDK starts Kimi in a fresh, private home with an empty Codex
store, a new Kimi store and one staged Claude Code session. Both explicit
scan paths and Kimi's default paths resolve inside that home. The staged
session contains a pointer and a readable `history.txt` with the selected conversation and tool outcomes.
The receipt counts these as changed. Before returning `kimi --session <id>`,
the SDK checks the session index, the pointer in the saved user message and
the contents of Kimi's copy of the file. The JSON receipt includes its path
as `historyFile` and its method as `interactive-first-message`. Both preview
and write receipts identify the scan as `importScope: "one-session-isolated-home"`.
The resume command reuses that private home and the selected workspace.
The home persists under `continue-homes/<uuid>` in the chosen Kimi store.
Its Kimi configuration starts empty. The importer removes the staged source
after verifying the imported copy. [Kimi source discovery](https://github.com/MoonshotAI/kimi-code/blob/56145f849caa305d42acd09b67fb65d11146f887/apps/kimi-code/src/session-import/run-import.ts).

Headless callers can preview this target. Writing requires terminal input
and output for Kimi's importer. Opening and answering from this session in
the real program still awaits qualification. [Kimi session management](https://github.com/MoonshotAI/kimi-code/blob/56145f849caa305d42acd09b67fb65d11146f887/docs/en/guides/sessions.md).

### Grok

Use `--on grok` with a Grok Build version that implements the ACP session
import extension. The SDK passes selected message chunks, tool calls and
results to `grok agent stdio`. Grok rebuilds model history from the stored
updates on load. A failed tool result also carries an error prefix in model
history. The SDK compares every stored update with the submitted updates
before returning `grok --resume <id>`. An unsupported import method or a
readback mismatch fails the operation. Real-program qualification is pending.
[Grok import handler](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-shell/src/extensions/session_state.rs) and
[model-history reconstruction](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-shell/src/session/storage/mod.rs).

### Compare with plain resume

Run the following from the package directory to create a disposable synthetic
fixture and, after collecting the observations, print the comparison table.

```sh
node scripts/score-continue.mjs fixture /tmp/continue-example
node scripts/score-continue.mjs compare /tmp/continue-example/key.json observations.jsonl
```

Give the source program only the fixture workspace. Ask it to read
`inventory.txt` and retain its ten facts and next filename. Keep the key with
the recorder. Remove the inventory before any control or destination turn.
From the same source checkpoint, collect plain resume, the current method,
and continue. Give each the same question: state the ten facts and carry out
the next read and report its confirmation. The question contains neither the facts nor the filename.

Each JSON line describes one answering turn. Supply `runId`, `fixtureId`,
`sourceSessionId`, `source`, `target`, `kind` (`resume`, `current`, or
`continue`), `exitCode`, the actual `finalAnswer`, and the observed next tool
action. The action's `operation` is `read`, its `path` is fixture-relative,
and its `callId`, `resultId` and `output` come from the actual linked call
and result. Record this object as `observedToolAction`. Include `firstMs` and
`writeMs` when measured. Record a failed turn with an `error` field.

The scorer matches each fact once in the final answer. The next step needs
the correct read and the confirmation in both tool output and answer. Only
observations of the same identified source session get a percentage of the
plain-resume ceiling. An older recorder's aggregate `count` is labeled
`reported`. Missing evidence appears as `?` and failed turns stay visible.

The table covers every ordered pair of the six harnesses for each session
kind: `short`, `long`, `many-tool-calls`, `with-image` and
`interrupted-tool-call`. Pass the kind as the optional last argument to
`fixture` when creating its answer key. The recorder must still obtain the
corresponding session from the source program. A kind label on a key does
not establish that a run occurred.

For one comparison across kinds, supply a JSON array of the fixture keys and
a JSONL file for one run. Each observation identifies its fixture. Include
`checkpointId` when a source session has multiple checkpoints. The scorer
compares matching recorded run, fixture, source session and checkpoint IDs.
It prints reported counts from older recorders separately from scored answers.
Include the SDK's `receipt.counts` on an observation for per-kind changed
and omitted counts. A missing or incomplete receipt produces `?` in the
corresponding column. An unobserved pair stays in the table as `missing`.

After collecting a full campaign, run the following in the package directory.
The first command replaces the published aggregate with the selected campaign's
ordinary-session observations. Review that change alongside the generated table.

```sh
node scripts/score-continue.mjs pair-data keys.json observations.jsonl
node scripts/score-continue.mjs table --write
node scripts/score-continue.mjs table --check
```

The aggregate includes identified `short` and `many-tool-calls` continue runs.
An accepted receipt on a scored answer can lower a pair's expected fidelity.
An unobserved pair uses its source-level expectation. A failed run contributes
to the failure count. Record an unsupported destination as `outcome: "unsupported"`
with its nonzero exit code. For Kimi Code, record `terminal: true` to identify
an interactive refusal. These refusals yield **not possible** in the campaign table. Neither a fact score nor a write receipt qualifies a pair.
The SDK lookup and the table read the same [scorer data](src/continue-pair-data.json).
