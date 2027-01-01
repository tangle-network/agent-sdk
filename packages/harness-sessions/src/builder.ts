import { isRecord } from '@tangle-network/agent-core'
import type {
  HarnessSession,
  ModelCall,
  NativeTurnReceipt,
  SessionTally,
  Part,
  SessionEnding,
  SessionError,
  SessionForkProvenance,
  SessionFormatId,
  SessionMessage,
  SessionSummary,
  SessionToolCall,
  SessionToolDefinitionSnapshot,
  TokenUsage,
} from './schema.js'
import { HARNESS_SESSION_SCHEMA } from './schema.js'
import type { SourceStats } from './source.js'
import type { HarnessUsage } from './usage/decode-usage.js'

export type BuildMode = 'full' | 'summary'

export function isoTime(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) {
    const ms = Date.parse(value)
    return Number.isNaN(ms) ? null : new Date(ms).toISOString()
  }
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return new Date(value < 1e12 ? value * 1000 : value).toISOString()
  }
  return null
}

export const str = (value: unknown): string | null => (typeof value === 'string' ? value : null)

export function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

export function argumentsOf(raw: unknown): { input: unknown; inputText: string | null } {
  if (typeof raw !== 'string') return { input: raw ?? null, inputText: null }
  try {
    return { input: JSON.parse(raw), inputText: raw }
  } catch {
    return { input: raw, inputText: raw }
  }
}

export function textOf(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return null
  const texts: string[] = []
  for (const block of value) {
    if (isRecord(block) && typeof block.text === 'string') texts.push(block.text)
  }
  return texts.length > 0 ? texts.join('\n') : null
}

export function httpStatusIn(text: string | null | undefined): number | null {
  if (!text) return null
  const match = /\b(?:status(?: code)?|HTTP)[^\d]{0,4}([1-5]\d\d)\b/iu.exec(text) ?? /^([45]\d\d)\b/u.exec(text.trim())
  return match ? Number(match[1]) : null
}

const usageKeys = ['input', 'output', 'reasoning', 'cacheRead', 'cacheWrite'] as const

function addUsage(total: TokenUsage, usage: TokenUsage): void {
  for (const key of usageKeys) {
    const value = usage[key]
    if (value !== null) total[key] = (total[key] ?? 0) + value
  }
}

export function usageOrNull(usage: TokenUsage): TokenUsage | null {
  return usage.input === null && usage.output === null && usage.reasoning === null
    && usage.cacheRead === null && usage.cacheWrite === null
    ? null
    : usage
}

/** Decoded usage in a session's terms, where `input` leaves out the cache reads and writes. */
export function sessionUsage(usage: HarnessUsage): TokenUsage | null {
  const { input, output, reasoning, cacheRead, cacheWrite } = usage
  return usageOrNull({ input: input === null ? null : input - (cacheRead ?? 0) - (cacheWrite ?? 0), output, reasoning, cacheRead, cacheWrite })
}

export function servedModelKey(call: Pick<ModelCall, 'provider' | 'servedModel'>): string | null {
  if (call.servedModel === null) return null
  return call.provider === null ? call.servedModel : `${call.provider}/${call.servedModel}`
}

export class SessionBuilder {
  readonly full: boolean
  nativeSessionId: string
  parentNativeSessionId: string | null
  cwd: string | null = null
  private startedAt: string | null = null
  private endedAt: string | null = null
  private readonly messages: SessionMessage[] = []
  private readonly messageById = new Map<string, SessionMessage>()
  private readonly toolCalls = new Map<string, SessionToolCall>()
  private readonly toolCallIds = new Set<string>()
  private readonly openToolCalls = new Set<string>()
  private lastRole: SessionMessage['role'] | null = null
  private inputsSinceLastCall = 0
  private toolCallCount = 0
  private replies = 0
  readonly modelCalls: ModelCall[] = []
  private readonly turnReceipts: NativeTurnReceipt[] = []
  private readonly tallied: SessionTally = { records: {}, turns: { started: 0, completed: 0, aborted: 0 }, compactions: 0, patches: { attempts: 0, succeeded: 0, failed: 0 }, backgroundFailures: 0 }
  private readonly modelCallById = new Map<string, ModelCall>()
  private readonly toolDefinitionSnapshots: SessionToolDefinitionSnapshot[] = []
  private readonly children: HarnessSession['children'] = []
  private readonly gaps: string[] = []
  private readonly sources: Array<{ path: string; sha256: string; bytes: number }> = []
  private unparsed = 0
  private truncated = false
  private sessionUsage: TokenUsage | null | undefined
  private ending: SessionEnding = { status: 'open', error: null, at: null }
  private forkProvenance: SessionForkProvenance | null = null

  constructor(
    readonly harness: string,
    readonly format: SessionFormatId,
    readonly modelSource: HarnessSession['modelSource'],
    mode: BuildMode,
    nativeSessionId: string,
    parentNativeSessionId: string | null = null,
  ) {
    this.full = mode === 'full'
    this.nativeSessionId = nativeSessionId
    this.parentNativeSessionId = parentNativeSessionId
  }

  seen(value: unknown): string | null {
    const at = isoTime(value)
    if (at === null) return null
    if (!this.forkProvenance?.createdAt && (this.startedAt === null || at < this.startedAt)) this.startedAt = at
    if (this.endedAt === null || at > this.endedAt) this.endedAt = at
    return at
  }

  message(message: SessionMessage): SessionMessage {
    if (!message.inherited) {
      if (message.role === 'assistant' && message.actor === 'agent') this.replies += 1
      if (message.role === 'user' && (message.actor === 'human' || message.actor === 'subagent-spawn')) this.inputsSinceLastCall += 1
      // Context a harness records (a prompt snapshot, a reminder) is not a turn of the conversation.
      // Claude Code writes its prompt snapshot after a turn's answer; the turn has still ended.
      if (!(message.role === 'system' && message.actor === 'injected')) this.lastRole = message.role
    }
    if (this.full) {
      this.messages.push(message)
      this.messageById.set(message.id, message)
    }
    return message
  }

  appendParts(messageId: string, parts: Part[]): void {
    if (!this.full) return
    const message = this.messageById.get(messageId)
    if (message) message.parts.push(...parts)
  }

  setToolInput(id: string, inputText: string): void {
    const call = this.toolCalls.get(id)
    if (!call) return
    call.inputText = inputText
    call.input = argumentsOf(inputText).input
  }

  hasMessage(messageId: string): boolean {
    return this.messageById.has(messageId)
  }

  toolCall(call: { id: string; name: string; input: unknown; inputText: string | null; at: string | null; messageId: string; inherited?: boolean }): void {
    if (this.toolCallIds.has(call.id)) return
    this.toolCallIds.add(call.id)
    if (!call.inherited) {
      this.openToolCalls.add(call.id)
      this.toolCallCount += 1
    }
    if (!this.full) return
    this.toolCalls.set(call.id, {
      id: call.id,
      ...(call.inherited ? { inherited: true } : {}),
      name: call.name,
      input: call.input,
      inputText: call.inputText,
      result: null,
      status: 'pending',
      startedAt: call.at,
      endedAt: null,
      messageId: call.messageId,
    })
  }

  toolResult(id: string, result: { output: unknown; text: string | null; isError: boolean; exitCode?: number; at: string | null; name?: string; messageId: string; details?: unknown; inherited?: boolean }): void {
    if (!this.toolCallIds.has(id)) {
      this.toolCall({ id, name: result.name ?? 'unknown', input: null, inputText: null, at: result.at, messageId: result.messageId, inherited: result.inherited })
      this.gap(`tool result ${id} has no recorded call`)
    }
    this.openToolCalls.delete(id)
    if (!this.full) return
    const call = this.toolCalls.get(id)
    if (!call) return
    call.result = {
      output: result.output, text: result.text, isError: result.isError, at: result.at, details: result.details ?? null,
      ...(result.exitCode === undefined ? {} : { exitCode: result.exitCode }),
    }
    call.status = result.isError ? 'error' : 'completed'
    call.endedAt = result.at
  }

  modelCall(call: ModelCall): ModelCall {
    if (!call.inherited) this.inputsSinceLastCall = 0
    this.modelCalls.push(call)
    this.modelCallById.set(call.id, call)
    return call
  }

  getModelCall(id: string): ModelCall | undefined {
    return this.modelCallById.get(id)
  }

  toolDefinitionSnapshot(snapshot: SessionToolDefinitionSnapshot): void {
    if (this.full) this.toolDefinitionSnapshots.push(snapshot)
  }

  child(nativeSessionId: string, toolCallId: string | null): void {
    if (this.children.some((c) => c.nativeSessionId === nativeSessionId)) return
    this.children.push({ nativeSessionId, toolCallId })
  }

  gap(text: string): void {
    if (this.gaps.length < 200) this.gaps.push(text)
  }

  source(stats: SourceStats | { path: string; sha256: string; bytes: number; unparsed?: number; tornTail?: boolean; unparsedLines?: number[] }): void {
    this.sources.push({ path: stats.path, sha256: stats.sha256, bytes: stats.bytes })
    this.unparsed += stats.unparsed ?? 0
    for (const line of stats.unparsedLines ?? []) this.gap(`${stats.path}: line ${line} is not a JSON record`)
    if (stats.tornTail) {
      this.truncated = true
      this.gap(`${stats.path}: last record was still being written when the copy was taken`)
    }
  }

  markTruncated(reason: string): void {
    this.truncated = true
    this.gap(reason)
  }

  closeNativeTurn(id: string, firstModelCall: number, ending: SessionEnding): void {
    const calls = this.modelCalls.slice(firstModelCall)
    const total: TokenUsage = { input: null, output: null, reasoning: null, cacheRead: null, cacheWrite: null }
    // A missing step counter stays unknown even if another step reported that class.
    for (const key of usageKeys) {
      if (!calls.length) continue
      let sum: number | null = 0
      for (const call of calls) {
        const value = call.usage?.[key]
        if (value == null) {
          sum = null
          break
        }
        sum += value
      }
      total[key] = sum
    }
    this.turnReceipts.push({ id, firstModelCall, endModelCall: this.modelCalls.length, ending, usage: usageOrNull(total) })
  }

  setSessionUsage(usage: TokenUsage | null): void {
    this.sessionUsage = usage
  }

  /** Recorded by the fold when the session header proves a parent session; mutations before finish() are kept. */
  fork(fork: SessionForkProvenance): void {
    this.forkProvenance = fork
    if (fork.createdAt) this.startedAt = fork.createdAt
  }

  /** Count one native record or content block of `kind` (see SessionTally). */
  tallyRecord(kind: string): void {
    this.tallied.records[kind] = (this.tallied.records[kind] ?? 0) + 1
  }

  turn(phase: keyof SessionTally['turns']): void {
    this.tallied.turns[phase] += 1
  }

  compaction(): void {
    this.tallied.compactions += 1
  }

  /** One patch the harness applied; `null` when the record does not say whether it succeeded. */
  patch(outcome: 'succeeded' | 'failed' | null): void {
    this.tallied.patches.attempts += 1
    if (outcome !== null) this.tallied.patches[outcome] += 1
  }

  backgroundFailure(): void {
    this.tallied.backgroundFailures += 1
  }

  end(ending: SessionEnding): void {
    this.ending = ending
  }

  inferEnding(aborted?: { at: string | null; error: SessionError | null }): void {
    if (aborted) {
      const error = aborted.error ?? this.modelCalls.at(-1)?.error ?? null
      this.ending = { status: error ? 'error' : 'aborted', error, at: aborted.at ?? error?.at ?? null }
      return
    }
    const last = this.ownedModelCalls().at(-1)
    if (last?.error && this.inputsSinceLastCall === 0) {
      this.ending = { status: 'error', error: last.error, at: last.error.at ?? last.at }
      return
    }
    if (last && this.openToolCalls.size === 0 && this.lastRole === 'assistant') {
      this.ending = { status: 'completed', error: null, at: this.endedAt }
      return
    }
    this.ending = { status: 'open', error: null, at: null }
  }

  get endingStatus(): SessionEnding['status'] {
    return this.ending.status
  }

  /** Keep replay visible in full conversations and out of the fork's execution totals. */
  private ownedModelCalls(): ModelCall[] {
    return this.forkProvenance ? this.modelCalls.filter((call) => !call.inherited) : this.modelCalls
  }

  private usage(): TokenUsage | null {
    if (this.sessionUsage !== undefined) return this.sessionUsage
    const total: TokenUsage = { input: null, output: null, reasoning: null, cacheRead: null, cacheWrite: null }
    for (const call of this.modelCalls) if (!call.inherited && call.usage) addUsage(total, call.usage)
    return usageOrNull(total)
  }

  private servedModels(): Record<string, number> {
    const models: Record<string, number> = {}
    for (const call of this.modelCalls) {
      if (call.inherited) continue
      const key = servedModelKey(call)
      if (key !== null) models[key] = (models[key] ?? 0) + 1
    }
    return models
  }

  build(): HarnessSession {
    const toolCalls = [...this.toolCalls.values()]
    for (const call of toolCalls) {
      if (call.status === 'pending' && this.ending.status !== 'open') call.status = 'interrupted'
    }
    return {
      schema: HARNESS_SESSION_SCHEMA,
      harness: this.harness,
      format: this.format,
      nativeSessionId: this.nativeSessionId,
      parentNativeSessionId: this.parentNativeSessionId,
      cwd: this.cwd,
      startedAt: this.startedAt,
      endedAt: this.endedAt,
      messages: this.messages,
      toolCalls,
      modelCalls: this.modelCalls,
      ...(this.toolDefinitionSnapshots.length ? { toolDefinitionSnapshots: this.toolDefinitionSnapshots } : {}),
      servedModels: this.servedModels(),
      modelSource: this.modelSource,
      usage: this.usage(),
      ending: this.ending,
      ...(this.turnReceipts.length ? { turnReceipts: this.turnReceipts } : {}),
      tally: this.tallied,
      ...(this.forkProvenance ? { fork: this.forkProvenance } : {}),
      children: this.children,
      integrity: {
        sourceFiles: this.sources,
        unparsedRecords: this.unparsed,
        truncated: this.truncated,
        gaps: this.gaps,
      },
    }
  }

  summary(): SessionSummary {
    const owned = this.ownedModelCalls()
    return {
      harness: this.harness,
      format: this.format,
      nativeSessionId: this.nativeSessionId,
      parentNativeSessionId: this.parentNativeSessionId,
      modelCalls: owned.length,
      replies: this.replies,
      toolCalls: this.toolCallCount,
      servedModels: this.servedModels(),
      lastServedModel: [...owned].reverse().map(servedModelKey).find((key) => key !== null) ?? null,
      modelSource: this.modelSource,
      usage: this.usage(),
      ending: this.ending,
      ...(this.turnReceipts.length ? { turnReceipts: this.turnReceipts } : {}),
      tally: this.tallied,
      ...(this.forkProvenance ? { fork: this.forkProvenance } : {}),
      unparsedRecords: this.unparsed,
      bytes: this.sources.reduce((sum, s) => sum + s.bytes, 0),
      truncated: this.truncated,
      startedAt: this.startedAt,
      endedAt: this.endedAt,
    }
  }
}

export function sessionError(kind: string, message: string | null | undefined, at: string | null, httpStatus?: number | null): SessionError {
  const text = message ?? ''
  return { kind, message: text, httpStatus: httpStatus ?? httpStatusIn(text), at }
}
