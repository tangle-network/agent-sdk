export type SessionFormatId = (typeof import('./catalog.js').SESSION_FORMAT_IDS)[number]

export interface NativeSessionStore {
  root: string
  files: readonly string[]
  write: 'jsonl-append' | 'json-rewrite' | 'sqlite-wal'
  shared: boolean
  format: SessionFormatId
  globs?: { session: string; children?: string }
}

export interface SessionEvidenceSources {
  servedModel: 'provider-response' | 'session-record' | 'turn-context' | 'none'
  usage: 'per-response' | 'cumulative' | 'session-total'
  endingError: 'session-record' | 'none'
}

/**
 * One response's tokens, or a sum of them. `output` is every completion token, reasoning included; `reasoning` is the
 * part of `output` spent reasoning and is never added to it. A reader whose harness records the two apart adds them.
 */
export interface TokenUsage {
  input: number | null
  output: number | null
  reasoning: number | null
  cacheRead: number | null
  cacheWrite: number | null
}

export interface SessionError {
  kind: string
  message: string
  httpStatus: number | null
  at: string | null
}

export type Part =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string; redacted: boolean }
  | { type: 'tool-call'; toolCallId: string }
  | { type: 'tool-result'; toolCallId: string }
  | { type: 'attachment'; mediaType: string; ref: string }

export interface SessionMessage {
  id: string
  role: 'system' | 'user' | 'assistant' | 'tool'
  actor: 'human' | 'agent' | 'subagent-spawn' | 'injected' | 'tool-result'
  at: string | null
  modelCallId: string | null
  parts: Part[]
  /** What a harness-injected system message is, in the harness's words: Claude Code's attachment type, such as `instructions`. */
  source?: string
  /** True when the session header proves this message replays parent prehistory, not this session's own work. */
  inherited?: boolean
}

export interface SessionToolCall {
  id: string
  /** The native fork copied this call from its parent. */
  inherited?: boolean
  name: string
  input: unknown
  inputText: string | null
  result: {
    output: unknown
    text: string | null
    isError: boolean
    /** Present only when the harness reports this call's own process exit. */
    exitCode?: number
    at: string | null
    details: unknown
  } | null
  status: 'completed' | 'error' | 'pending' | 'interrupted'
  startedAt: string | null
  endedAt: string | null
  messageId: string
}

export interface ModelCall {
  id: string
  /** The native fork copied this completion from its parent. */
  inherited?: boolean
  at: string | null
  provider: string | null
  servedModel: string | null
  requestedModel: string | null
  /** The reasoning effort this call asked for, as the harness wrote it (`high`, `xhigh`); absent when its record names none. */
  reasoningEffort?: string
  usage: TokenUsage | null
  costUsd: number | null
  stopReason: string | null
  error: SessionError | null
  /** Source inventory already observed when this response first appeared; never backfilled. */
  toolDefinitionSnapshotId?: string
}

export interface SessionToolDefinition {
  name: string
  description?: string
  inputSchema: Record<string, unknown>
}

/** A recorded tool inventory, kept once even when many responses use it. */
export interface SessionToolDefinitionSnapshot {
  id: string
  at: string | null
  source: string
  definitions: SessionToolDefinition[]
  /** False when the source declares tools but one or more definitions cannot be read. */
  complete: boolean
}

export interface SessionEnding {
  status: 'completed' | 'error' | 'aborted' | 'open'
  error: SessionError | null
  at: string | null
}

export interface SessionIntegrity {
  sourceFiles: Array<{ path: string; sha256: string; bytes: number }>
  unparsedRecords: number
  truncated: boolean
  gaps: string[]
}

/** One explicitly closed native turn. The model-call interval is half-open. */
export interface NativeTurnReceipt {
  id: string
  firstModelCall: number
  endModelCall: number
  ending: SessionEnding
  /** Totals over this closed turn. Each incomplete token class stays null. */
  usage: TokenUsage | null
}

/**
 * Fork provenance a session's own header records (Prime `parentSession`): the session continues
 * another recorded session file. The reference is read as identity evidence only; this reader
 * never dereferences the path.
 */
export interface SessionForkProvenance {
  /** The parent's native session ID, derived from the recorded `parentSession` reference (its file stem or plain ID). */
  parentNativeSessionId: string
  /** The verbatim `parentSession` value from the header. */
  parentSession: string
  /** The recursion depth recorded on this session's header; 0 is the top conversation level. */
  rlmDepth: number
  /** True when the fork stayed at the conversation level (`rlmDepth` 0): a user fork, not a delegated child. */
  userFork: boolean
  /** The forked session header's own creation timestamp; inherited prehistory carries earlier timestamps. */
  createdAt: string | null
  /** Length of the linked native prefix recorded strictly before the fork's creation. */
  inheritedEntries: number
}

/**
 * What a session's own records counted, in the harness's terms; nothing here is inferred. `records` keys
 * each native record or content block by kind as the harness names it (each fold documents its keys), so a
 * consumer can reproduce a per-record count exactly while the messages count per response.
 */
export interface SessionTally {
  records: Record<string, number>
  turns: { started: number; completed: number; aborted: number }
  compactions: number
  patches: { attempts: number; succeeded: number; failed: number }
  /** Background work the harness reported failing: a task notification that timed out or exited nonzero. */
  backgroundFailures: number
}

export interface HarnessSession {
  schema: 'tangle.harness-session.v1'
  harness: string
  format: SessionFormatId
  nativeSessionId: string
  parentNativeSessionId: string | null
  cwd: string | null
  startedAt: string | null
  endedAt: string | null
  messages: SessionMessage[]
  toolCalls: SessionToolCall[]
  modelCalls: ModelCall[]
  /** Absent when this native format/capture did not record actual tool definitions. */
  toolDefinitionSnapshots?: SessionToolDefinitionSnapshot[]
  servedModels: Record<string, number>
  modelSource: SessionEvidenceSources['servedModel']
  usage: TokenUsage | null
  ending: SessionEnding
  turnReceipts?: NativeTurnReceipt[]
  tally: SessionTally
  /** Present when the session header itself proves this session continues another recorded session. */
  fork?: SessionForkProvenance
  children: Array<{ nativeSessionId: string; toolCallId: string | null }>
  integrity: SessionIntegrity
}

export interface SessionSummary {
  harness: string
  format: SessionFormatId
  nativeSessionId: string
  parentNativeSessionId: string | null
  modelCalls: number
  replies: number
  toolCalls: number
  servedModels: Record<string, number>
  lastServedModel: string | null
  modelSource: HarnessSession['modelSource']
  usage: TokenUsage | null
  ending: SessionEnding
  turnReceipts?: NativeTurnReceipt[]
  tally: SessionTally
  fork?: SessionForkProvenance
  unparsedRecords: number
  bytes: number
  truncated: boolean
  startedAt: string | null
  endedAt: string | null
}

export interface SessionRef {
  harness: string
  format: SessionFormatId
  nativeSessionId: string
  path: string
  files: readonly string[]
  home: string | null
  cwd: string | null
  mtimeMs: number
  parentNativeSessionId: string | null
  truncated?: boolean
}

export interface LocateOptions {
  nativeSessionId?: string
  cwd?: string
  sinceMs?: number
}

export interface ReadOptions {
  signal?: AbortSignal
  corruption?: 'recover' | 'strict'
}

/** A native process completion, independent of the tool output returned to the model. */
export interface NativeCommandOutcome {
  /** One-based location in the hashed source. */
  line: number
  startedAtMs: number
  completedAtMs: number
  exitCode: number
}

export interface HarnessSessionReader {
  harness: string
  aliases: readonly string[]
  formats: readonly SessionFormatId[]
  stores: readonly NativeSessionStore[]
  globs: { session: string; children?: string }
  evidence: SessionEvidenceSources
  /** Resolve a single native transcript file without enumerating a home directory. */
  refForFile?(path: string): SessionRef
  /** Recognize and enumerate this harness's native SQLite store. */
  sqlite?: {
    matches(hasColumn: (table: string, column: string) => boolean, path: string): boolean
    sessions(path: string, options: LocateOptions): Promise<SessionRef[]>
  }
  /**
   * Look up explicitly requested, unambiguous call IDs and rendered commands in a single native file.
   * Bind the returned source digest and size to the retained copy before using its outcomes.
   * Missing IDs and null results give no evidence of a process exit.
   */
  commandOutcomes?(
    ref: SessionRef,
    commands: ReadonlyMap<string, string>,
    opts?: Pick<ReadOptions, 'signal'>,
  ): Promise<{ sha256: string; bytes: number; outcomes: ReadonlyMap<string, NativeCommandOutcome> } | null>
  locate(home: string, opts?: LocateOptions): Promise<SessionRef[]>
  read(ref: SessionRef, opts?: ReadOptions): Promise<HarnessSession>
  summarize(ref: SessionRef, opts?: Pick<ReadOptions, 'signal'>): Promise<SessionSummary>
}

export interface NativeSessionCopy {
  harness: string
  format: SessionFormatId
  executionId: string
  attempt: number
  nativeSessionId: string
  copy: 'snapshot' | 'settled'
  capturedAt: string
  process: { pid: number | null; exitedAt: string | null; exitCode: number | null; signal: string | null }
  files: Array<{
    path: string
    store: string
    storePath?: string
    sizeBytes: number
    sha256: string
    method: 'byte-prefix' | 'atomic-file' | 'sqlite-backup'
    truncated: boolean
  }>
  complete: boolean
  missingReasons: string[]
}

export interface RawEvidenceArchiveManifestV2 {
  schema: 'tangle.raw-evidence-archive.v2'
  nativeSessions: NativeSessionCopy[]
}

export const HARNESS_SESSION_SCHEMA = 'tangle.harness-session.v1' as const
