/**
 * Where each harness reports token usage, and how its counters add up. A harness row names one key of
 * `USAGE_ROWS` (its `events.usage`); `decodeUsage` reads every record with that row and nothing else.
 */

/** The native record a row reads; each has one normaliser in decode-usage.ts. */
export type UsageWire =
  | 'claude-assistant'
  | 'claude-usage-delta'
  | 'codex-turn-completed'
  | 'codex-thread-token-usage'
  | 'codex-rollout-token-count'
  | 'opencode-step-finish'
  | 'acp-usage'
  | 'acp-chunk-meta'
  | 'acp-usage-update'
  | 'dsh-projection-cache'
  | 'nanocode-otel-span'
  | 'pi-message'

/**
 * How one record's counters relate to the spend:
 * - `per-call`: each record is one call's spend; with a `dedupKey`, a repeated key is dropped.
 * - `per-response-dedup`: a response is reported as growing snapshots under one key; each record adds its
 *   difference from that key's previous snapshot, so a response counts once.
 * - `cumulative`: running totals; a record adds its difference from the previous record, and a total
 *   below the previous one starts a new run (a new process). The first record adds all of its totals, so a
 *   caller that resumes a session decodes the store once before the turn and discards that result.
 * - `thread-total-with-baseline`: a thread's lifetime totals beside the last request's counters. The first
 *   record's baseline is `total - last`, so a resumed thread's history is never charged; each later record
 *   must advance by exactly its `last` (an unchanged total is a replay and adds nothing).
 */
export type UsageAccounting = 'per-call' | 'cumulative' | 'thread-total-with-baseline' | 'per-response-dedup'

/** A file a harness keeps usage in outside its transcript, relative to HOME unless `homeEnv` is set. */
export interface UsageStore {
  /** Relative to HOME; when `homeEnv` is set, its first segment is the harness home that variable replaces. */
  root: string
  files: readonly string[]
  homeEnv?: string
  write: 'json-rewrite' | 'jsonl-append'
}

export interface UsageRow {
  wire: UsageWire
  source: 'stream' | 'store' | 'otel' | 'acp'
  /** Dotted path from the unwrapped record to the counters; `[]` after a segment selects each array item. */
  path: string
  /** Whether the record's input count already contains its cache reads and writes. */
  inputIncludesCache: boolean
  accounting: UsageAccounting
  /** Dotted path from the unwrapped record (or, for `[]` paths, from each selected item) to the call or response id. */
  dedupKey?: string
  /** Dotted path from the unwrapped record to a USD cost, accounted like the counters. */
  costPath?: string
  store?: UsageStore
}

function row<const R extends UsageRow>(value: R): R {
  return value
}

export const USAGE_ROWS = {
  /**
   * `claude -p --output-format stream-json`. An `assistant` record carries the usage its response opened with, so
   * its output count is a few tokens whatever was written. The final counts are on the response's `message_delta`
   * (with `--include-partial-messages`) and, for the whole turn and its subagents, on the `result` that ends it:
   * pass every record of the stream. Until a turn's `result`, its counts are a floor (`UsageState.turn`).
   */
  'claude-stream-json': row({ wire: 'claude-assistant', source: 'stream', path: 'message.usage', inputIncludesCache: false, accounting: 'per-response-dedup', dedupKey: 'message.id' }),
  /** `assistant` records as Claude Code writes them to its projects store, once each response's counts are final. */
  'claude-projects-jsonl': row({ wire: 'claude-assistant', source: 'store', path: 'message.usage', inputIncludesCache: false, accounting: 'per-response-dedup', dedupKey: 'message.id' }),
  /** The sidecar's `assistant.usage` frame: the counters that changed since its response's previous snapshot. */
  'claude-usage-delta': row({ wire: 'claude-usage-delta', source: 'stream', path: 'usage', inputIncludesCache: false, accounting: 'per-call' }),
  /** `codex exec --json`: `turn.completed.usage`, one turn's counters. */
  'codex-exec-jsonl': row({ wire: 'codex-turn-completed', source: 'stream', path: 'usage', inputIncludesCache: true, accounting: 'per-call' }),
  /** `codex app-server`: `thread/tokenUsage/updated`, thread totals beside the last request. */
  'codex-app-server': row({ wire: 'codex-thread-token-usage', source: 'stream', path: 'tokenUsage', inputIncludesCache: true, accounting: 'thread-total-with-baseline' }),
  /** A Codex rollout's `token_count` events; a forked child's inherited prefix is skipped. */
  'codex-rollout-jsonl': row({ wire: 'codex-rollout-token-count', source: 'store', path: 'payload.info', inputIncludesCache: true, accounting: 'thread-total-with-baseline' }),
  /** `opencode run --format json`: a `step_finish` record per model call. */
  'opencode-json': row({ wire: 'opencode-step-finish', source: 'stream', path: 'part.tokens', inputIncludesCache: false, accounting: 'per-call', dedupKey: 'part.id', costPath: 'part.cost' }),
  /** `opencode serve` events: `message.part.updated` carrying the `step-finish` part. */
  'opencode-http': row({ wire: 'opencode-step-finish', source: 'stream', path: 'properties.part.tokens', inputIncludesCache: false, accounting: 'per-call', dedupKey: 'properties.part.id', costPath: 'properties.part.cost' }),
  /** A `step-finish` part as OpenCode stores it (its database or a session export). */
  'opencode-store': row({ wire: 'opencode-step-finish', source: 'store', path: 'tokens', inputIncludesCache: false, accounting: 'per-call', dedupKey: 'id', costPath: 'cost' }),
  /**
   * Pi's events, `pi --mode rpc` and `pi --mode json` alike. Pi restates one response's usage in its `message_start`,
   * `message_update`, `message_end`, `turn_end` and `agent_end` records, and names no id it always has. Exactly one
   * `message_end` ends every response, a failed or interrupted one included, so that record alone is counted.
   */
  'pi-json': row({ wire: 'pi-message', source: 'stream', path: 'message.usage', inputIncludesCache: false, accounting: 'per-call', costPath: 'message.usage.cost.total' }),
  /** A `message` entry as Pi, and Prime on Pi's format, store it: one per response. */
  'pi-session-jsonl': row({ wire: 'pi-message', source: 'store', path: 'message.usage', inputIncludesCache: false, accounting: 'per-call', costPath: 'message.usage.cost.total' }),
  /** ACP `session/prompt` result with `usage` (one prompt's counters). */
  'acp-prompt-result': row({ wire: 'acp-usage', source: 'acp', path: 'usage', inputIncludesCache: true, accounting: 'per-call' }),
  /** ACP `session/prompt` result whose `usage` totals every prompt the process answered. */
  'acp-prompt-result-cumulative': row({ wire: 'acp-usage', source: 'acp', path: 'usage', inputIncludesCache: true, accounting: 'cumulative' }),
  /** ACP `session/prompt` result with `_meta.usage`. */
  'acp-prompt-meta': row({ wire: 'acp-usage', source: 'acp', path: '_meta.usage', inputIncludesCache: true, accounting: 'per-call' }),
  /** ACP `agent_message_chunk` update with `_meta.usage`, one per model call. */
  'acp-chunk-meta': row({ wire: 'acp-chunk-meta', source: 'acp', path: 'update._meta.usage', inputIncludesCache: true, accounting: 'per-call' }),
  /** ACP `usage_update`: context occupancy and the session's running cost; it carries no token counts. */
  'acp-usage-update': row({ wire: 'acp-usage-update', source: 'acp', path: 'update', inputIncludesCache: true, accounting: 'cumulative', costPath: 'update.cost.amount' }),
  /** DeepSeek Harness's projection cache: the session's running totals, rewritten as a turn ends. */
  'dsh-projection-cache': row({
    wire: 'dsh-projection-cache', source: 'store', path: 'record.rows.tokenUsage.val.totals', inputIncludesCache: false, accounting: 'cumulative',
    store: { root: '.dsh/storages/session_projcache/sessions', files: ['{id}.json'], homeEnv: 'DSH_HOME', write: 'json-rewrite' },
  }),
  /** nanocode's OpenTelemetry trace export, one directory per process; each completed model call is a span. */
  'nanocode-otel-traces': row({
    wire: 'nanocode-otel-span', source: 'otel', path: 'resourceSpans[].scopeSpans[].spans[]', inputIncludesCache: true, accounting: 'per-call', dedupKey: 'spanId',
    store: { root: '.nanocode/log/otel', files: ['*-{pid}/traces.jsonl'], homeEnv: 'NANOCODE_HOME', write: 'jsonl-append' },
  }),
} as const satisfies Record<string, UsageRow>

export type UsageRowKey = keyof typeof USAGE_ROWS
