import { codexInjectedUserText } from './codex-records.js'
import { isRecord } from '@tangle-network/agent-core'
import { basename } from 'node:path'
import {
  SessionBuilder,
  argumentsOf,
  count,
  sessionError,
  str,
  textOf,
  usageOrNull,
  type BuildMode,
} from '../builder.js'
import type { HarnessSessionReader, LocateOptions, ModelCall, Part, ReadOptions, SessionRef, TokenUsage } from '../schema.js'
import { fileRecords, isMissing, type RecordSource, type SourceStats } from '../source.js'
import { foldedReader, runFold, type SessionFold } from './fold.js'
import { CODEX_HOME_RULE, CODEX_STORES, EVIDENCE, LOCATE_READS, STORES, codexHomes, mapLimit, storeGlob, walkFiles, withinPath } from '../stores.js'
import { codexCommandOutcomes } from './codex-commands.js'
import { headRecord } from './head.js'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'

const FORMAT = 'codex.rollout-jsonl' as const
const STORE = STORES[FORMAT]
const HARNESS = 'codex'
const ID_IN_NAME = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/u

function usageOf(value: unknown): TokenUsage | null {
  if (!isRecord(value)) return null
  const input = count(value.input_tokens)
  const cached = count(value.cached_input_tokens)
  return usageOrNull({
    input: input === null ? null : Math.max(0, input - (cached ?? 0)),
    output: count(value.output_tokens),
    reasoning: count(value.reasoning_output_tokens),
    cacheRead: cached,
    cacheWrite: count(value.cache_write_input_tokens),
  })
}

function signature(value: unknown): string {
  return isRecord(value)
    ? ['input_tokens', 'cached_input_tokens', 'output_tokens', 'reasoning_output_tokens', 'total_tokens'].map((k) => String(value[k] ?? '')).join(',')
    : ''
}

function addTotals(a: TokenUsage | null, b: TokenUsage | null): TokenUsage | null {
  if (a === null) return b
  if (b === null) return a
  const sum = (x: number | null, y: number | null): number | null => (x === null && y === null ? null : (x ?? 0) + (y ?? 0))
  return { input: sum(a.input, b.input), output: sum(a.output, b.output), reasoning: sum(a.reasoning, b.reasoning), cacheRead: sum(a.cacheRead, b.cacheRead), cacheWrite: sum(a.cacheWrite, b.cacheWrite) }
}


function contentParts(content: unknown): Part[] {
  const parts: Part[] = []
  if (!Array.isArray(content)) return parts
  for (const item of content) {
    if (!isRecord(item)) continue
    if ((item.type === 'input_text' || item.type === 'output_text' || item.type === 'text') && typeof item.text === 'string') {
      parts.push({ type: 'text', text: item.text })
    } else if (item.type === 'input_image') {
      parts.push({ type: 'attachment', mediaType: 'image', ref: typeof item.image_url === 'string' && !item.image_url.startsWith('data:') ? item.image_url : 'inline' })
    }
  }
  return parts
}

const PROCESS_EXIT = /^Process exited with code (-?\d+)\s*$/mu

function processExitCode(text: string): number | undefined {
  const header = text.split(/^Output:/mu, 1)[0] ?? ''
  const match = PROCESS_EXIT.exec(header)
  const code = match ? Number(match[1]) : undefined
  return Number.isSafeInteger(code) ? code : undefined
}

function jsonExitFailed(value: unknown, depth = 0): boolean {
  if (depth > 4) return false
  if (Array.isArray(value)) return value.some((v) => jsonExitFailed(v, depth + 1))
  if (!isRecord(value)) return false
  if (typeof value.exit_code === 'number' && value.exit_code !== 0) return true
  return Object.values(value).some((v) => jsonExitFailed(v, depth + 1))
}

function codeModeFailed(output: unknown): boolean {
  if (!Array.isArray(output)) return false
  return output.some((item, i) => {
    const text = isRecord(item) && typeof item.text === 'string' ? item.text : ''
    if (i === 0 && /^Script failed\b/u.test(text)) return true
    if (!text.includes('exit_code')) return false
    try {
      return jsonExitFailed(JSON.parse(text))
    } catch {
      return false
    }
  })
}

function outputOf(output: unknown, tool: { name: string; input: string }): { output: unknown; text: string | null; isError: boolean; exitCode?: number } {
  if (typeof output === 'string') {
    const exitCode = tool.name === 'exec_command' || tool.name === 'write_stdin' ? processExitCode(output) : undefined
    return { output, text: output, isError: exitCode !== undefined && exitCode !== 0, exitCode }
  }
  if (isRecord(output)) {
    const content = output.content ?? output.output
    return { output, text: textOf(content) ?? (typeof content === 'string' ? content : null), isError: output.success === false }
  }
  // Code mode can run several processes. A child's exit does not belong to the wrapper.
  const isError = tool.name === 'exec' && tool.input.includes('exec_command') && codeModeFailed(output)
  return { output: output ?? null, text: textOf(output), isError }
}

const MODEL_OUTPUT = new Set(['message', 'reasoning'])

/**
 * Tally keys for the session's own records (a fork's inherited prefix is not counted): `record:<type>`, and
 * `<type>:<payload.type>` for `event_msg` and `response_item`, and `item:<type>` for an exec item event.
 * Turns: `task_started` / `turn.started` start one, `task_complete` / `turn.completed` complete one,
 * `turn_aborted` / `turn.failed` abort one. A `compacted` record is a compaction. A `patch_apply_end` event
 * or a completed exec `file_change` item is a patch, with its outcome when the record states one.
 */
function tallyCodexRecord(builder: SessionBuilder, record: Record<string, unknown>, payload: Record<string, unknown>): void {
  const type = typeof record.type === 'string' ? record.type : 'unknown'
  builder.tallyRecord(`record:${type}`)
  const payloadType = typeof payload.type === 'string' ? payload.type : null
  if ((type === 'event_msg' || type === 'response_item') && payloadType !== null) builder.tallyRecord(`${type}:${payloadType}`)
  const item = isRecord(record.item) ? record.item : null
  if (item && typeof item.type === 'string') builder.tallyRecord(`item:${item.type}`)
  const event = type === 'event_msg' ? payloadType : type
  if (event === 'task_started' || event === 'turn.started') builder.turn('started')
  else if (event === 'task_complete' || event === 'turn.completed') builder.turn('completed')
  else if (event === 'turn_aborted' || event === 'turn.failed') builder.turn('aborted')
  if (type === 'compacted') builder.compaction()
  if (event === 'patch_apply_end') builder.patch(typeof payload.success === 'boolean' ? (payload.success ? 'succeeded' : 'failed') : null)
  if (type === 'item.completed' && item?.type === 'file_change') builder.patch(item.status === 'completed' ? 'succeeded' : item.status === 'failed' ? 'failed' : null)
}

/** `codex exec --json` tool items, named as the same calls are in a rollout so one session reads one vocabulary. */
const EXEC_TOOLS: Record<string, { name(item: Record<string, unknown>): string; input(item: Record<string, unknown>): unknown }> = {
  command_execution: { name: () => 'exec_command', input: (item) => ({ cmd: item.command ?? null }) },
  file_change: { name: () => 'apply_patch', input: (item) => ({ changes: item.changes ?? null }) },
  mcp_tool_call: { name: (item) => `mcp__${str(item.server) ?? 'unknown'}__${str(item.tool) ?? 'unknown'}`, input: (item) => item.arguments ?? null },
  web_search: { name: () => 'web_search', input: (item) => ({ query: item.query ?? null }) },
  collab_tool_call: { name: (item) => str(item.tool) ?? 'collab_tool_call', input: (item) => item.arguments ?? item.prompt ?? null },
}

export function createFold(ref: SessionRef, mode: BuildMode, stats: SourceStats): SessionFold {
  const builder = new SessionBuilder(HARNESS, FORMAT, EVIDENCE[FORMAT].servedModel, mode, ref.nativeSessionId, ref.parentNativeSessionId)
  let provider: string | null = null
  let model: string | null = null
  let effort: string | null = null
  let open: ModelCall | null = null
  let openMessage: string | null = null
  let calls = 0
  let lastTotalSignature = ''
  let lastTotal: TokenUsage | null = null
  let lastTotalRaw: Record<string, unknown> | null = null
  let committedTotal: TokenUsage | null = null
  let aborted: { at: string | null; reason: string } | null = null
  let sawMeta = false
  let compacted = 0
  let forked = false
  let inherited = false
  let inheritedRecords = 0
  const foreignThreads = new Set<string>()
  const tools = new Map<string, { name: string; input: string }>()
  // `codex exec --json` reports a turn's end itself; a rollout leaves it to inferEnding.
  let execTurn: { status: 'completed' | 'failed'; at: string | null } | null = null

  const openCall = (at: string | null): ModelCall => {
    if (open) return open
    calls += 1
    open = builder.modelCall({ id: `${builder.nativeSessionId}:response:${calls}`, at, provider, servedModel: model, requestedModel: model, ...(effort === null ? {} : { reasoningEffort: effort }), usage: null, costUsd: null, stopReason: null, error: null })
    openMessage = null
    return open
  }
  const assistantMessage = (at: string | null, call: ModelCall, parts: Part[]): void => {
    if (openMessage === null) {
      openMessage = `${call.id}:message`
      builder.message({ id: openMessage, role: 'assistant', actor: 'agent', at, modelCallId: call.id, parts })
    } else {
      builder.appendParts(openMessage, parts)
    }
  }

  /** One `codex exec --json` item. Tools take the names the same call has in a rollout. */
  const execItem = (event: string, item: Record<string, unknown>, at: string | null): void => {
    const type = str(item.type)
    const id = str(item.id) ?? `${builder.nativeSessionId}:item:${stats.line}`
    if (type === 'agent_message' || type === 'reasoning') {
      if (event !== 'item.completed') return
      const text = str(item.text) ?? ''
      assistantMessage(at, openCall(at), [type === 'agent_message' ? { type: 'text', text } : { type: 'reasoning', text, redacted: false }])
      return
    }
    const tool = type === null ? undefined : EXEC_TOOLS[type]
    if (tool === undefined) return
    if (!tools.has(id)) {
      const name = tool.name(item)
      const call = openCall(at)
      assistantMessage(at, call, [{ type: 'tool-call', toolCallId: id }])
      tools.set(id, { name, input: '' })
      builder.toolCall({ id, name, input: tool.input(item), inputText: null, at, messageId: openMessage! })
    }
    if (event !== 'item.completed') return
    open = null
    const exitCode = count(item.exit_code)
    const failed = item.status === 'failed' || item.status === 'declined' || isRecord(item.error) || (exitCode !== null && exitCode !== 0)
    const output = str(item.aggregated_output)
    const resultId = `${id}:output`
    builder.message({ id: resultId, role: 'tool', actor: 'tool-result', at, modelCallId: null, parts: [{ type: 'tool-result', toolCallId: id }] })
    builder.toolResult(id, { output: item.aggregated_output ?? item.result ?? item.error ?? null, text: output, isError: failed, ...(exitCode === null ? {} : { exitCode }), at, messageId: resultId })
  }

  const observe = (record: Record<string, unknown>): void => {
    const payload = isRecord(record.payload) ? record.payload : {}
    if (inherited) {
      const turnId = str(payload.turn_id)
      if (record.type === 'event_msg' && payload.type === 'task_started' && turnId !== null && turnId >= builder.nativeSessionId) {
        inherited = false
      } else {
        inheritedRecords += 1
        if (record.type === 'response_item' && payload.type === 'message') {
          const role = str(payload.role)
          builder.message({ id: str(payload.id) ?? `${builder.nativeSessionId}:inherited:${inheritedRecords}`, role: role === 'assistant' ? 'assistant' : role === 'user' ? 'user' : 'system', actor: 'injected', at: null, modelCallId: null, parts: contentParts(payload.content) })
        }
        return
      }
    }
    const at = builder.seen(record.timestamp)
    tallyCodexRecord(builder, record, payload)
    switch (record.type) {
      case 'session_meta': {
        if (sawMeta) {
          if (forked) inherited = true
          break
        }
        sawMeta = true
        const id = str(payload.id)
        if (id && id !== builder.nativeSessionId) builder.nativeSessionId = id
        builder.cwd = str(payload.cwd)
        provider = str(payload.model_provider)
        forked = typeof payload.forked_from_id === 'string'
        const source = isRecord(payload.source) ? payload.source : {}
        const spawn = isRecord(source.subagent) && isRecord(source.subagent.thread_spawn) ? source.subagent.thread_spawn : {}
        const parent = str(payload.parent_thread_id) ?? str(spawn.parent_thread_id) ?? str(payload.forked_from_id)
        if (parent) builder.parentNativeSessionId = parent
        break
      }
      case 'turn_context': {
        model = str(payload.model) ?? model
        effort = str(payload.effort) ?? effort
        break
      }
      case 'compacted': {
        compacted += 1
        break
      }
      case 'response_item': {
        const kind = str(payload.type) ?? ''
        if (kind === 'agent_message') {
          open = null
          builder.message({ id: str(payload.id) ?? `${builder.nativeSessionId}:${stats.line}`, role: 'user', actor: 'subagent-spawn', at, modelCallId: null, parts: contentParts(payload.content) })
        } else if (kind === 'message') {
          const role = str(payload.role)
          const parts = contentParts(payload.content)
          if (role === 'assistant') {
            assistantMessage(at, openCall(at), parts)
          } else if (role === 'user') {
            open = null
            const text = parts.find((p) => p.type === 'text')
            const injected = text?.type === 'text' && codexInjectedUserText(text.text)
            builder.message({ id: str(payload.id) ?? `${builder.nativeSessionId}:${stats.line}`, role: 'user', actor: injected ? 'injected' : ref.parentNativeSessionId || builder.parentNativeSessionId ? 'subagent-spawn' : 'human', at, modelCallId: null, parts })
          } else {
            builder.message({ id: str(payload.id) ?? `${builder.nativeSessionId}:${stats.line}`, role: 'system', actor: 'injected', at, modelCallId: null, parts })
          }
        } else if (kind === 'reasoning') {
          const summary = Array.isArray(payload.summary) ? payload.summary : []
          const text = summary.map((s) => (isRecord(s) && typeof s.text === 'string' ? s.text : '')).filter(Boolean).join('\n')
          const content = textOf(payload.content)
          const visible = content ?? text
          assistantMessage(at, openCall(at), [{ type: 'reasoning', text: visible, redacted: visible.length === 0 && payload.encrypted_content != null }])
        } else if (kind.endsWith('_call') && !MODEL_OUTPUT.has(kind)) {
          const callId = str(payload.call_id) ?? str(payload.id) ?? `${builder.nativeSessionId}:call:${stats.line}`
          const name = str(payload.name) ?? kind.replace(/_call$/u, '')
          const raw = kind === 'function_call' ? payload.arguments : kind === 'custom_tool_call' ? payload.input : (payload.action ?? payload.arguments ?? payload.input)
          const call = openCall(at)
          assistantMessage(at, call, [{ type: 'tool-call', toolCallId: callId }])
          tools.set(callId, { name, input: typeof raw === 'string' ? raw : '' })
          const args = kind === 'custom_tool_call' && typeof raw === 'string'
            ? { input: raw, inputText: raw } : argumentsOf(raw)
          builder.toolCall({ id: callId, name, ...args, at, messageId: openMessage! })
          if (kind === 'web_search_call') builder.toolResult(callId, { output: payload.action ?? null, text: null, isError: payload.status === 'failed', at, messageId: openMessage! })
        } else if (kind.endsWith('_call_output')) {
          const callId = str(payload.call_id) ?? ''
          const result = outputOf(payload.output, tools.get(callId) ?? { name: '', input: '' })
          const id = `${callId}:output`
          builder.message({ id, role: 'tool', actor: 'tool-result', at, modelCallId: null, parts: [{ type: 'tool-result', toolCallId: callId }] })
          builder.toolResult(callId, { ...result, at, messageId: id })
        }
        break
      }
      case 'event_msg': {
        const kind = str(payload.type)
        if (kind === 'item_completed') {
          const thread = str(payload.thread_id)
          if (thread && thread !== builder.nativeSessionId && !foreignThreads.has(thread)) {
            foreignThreads.add(thread)
            builder.child(thread, null)
          }
        } else if (kind === 'token_count') {
          const info = isRecord(payload.info) ? payload.info : null
          if (info === null) break
          const totalSignature = signature(info.total_token_usage)
          if (totalSignature !== '' && totalSignature === lastTotalSignature) break
          if (isRecord(info.total_token_usage)) {
            const raw = info.total_token_usage
            if (lastTotalRaw && count(raw.total_tokens) !== null && count(lastTotalRaw.total_tokens) !== null && (raw.total_tokens as number) < (lastTotalRaw.total_tokens as number)) {
              committedTotal = addTotals(committedTotal, lastTotal)
            }
            lastTotalRaw = raw
            lastTotal = usageOf(raw)
            lastTotalSignature = totalSignature
          }
          const usage = usageOf(info.last_token_usage)
          if (usage === null) break
          const call = openCall(at)
          call.usage = usage
          open = null
        } else if (kind === 'error') {
          const message = str(payload.message) ?? 'error'
          const call = openCall(at)
          call.error = sessionError('error', message, at, httpStatusOf(payload))
          open = null
        } else if (kind === 'stream_error') {
          calls += 1
          builder.modelCall({ id: `${builder.nativeSessionId}:response:${calls}`, at, provider, servedModel: model, requestedModel: model, usage: null, costUsd: null, stopReason: null, error: sessionError('stream_error', str(payload.message) ?? 'stream error', at, httpStatusOf(payload)) })
        } else if (kind === 'turn_aborted') {
          aborted = { at, reason: str(payload.reason) ?? 'aborted' }
          open = null
        } else if (kind === 'task_started') {
          aborted = null
          open = null
        } else if (kind === 'task_complete') {
          aborted = null
          open = null
          if (isRecord(payload.error)) {
            const failure = payload.error
            calls += 1
            builder.modelCall({ id: `${builder.nativeSessionId}:response:${calls}`, at, provider, servedModel: null, requestedModel: model, usage: null, costUsd: null, stopReason: null, error: sessionError(str(failure.codex_error_info) ?? 'error', str(failure.message) ?? 'error', at, httpStatusOf(failure)) })
          }
        }
        break
      }
      case 'thread.started': {
        const id = str(record.thread_id)
        if (id && !sawMeta && id !== builder.nativeSessionId) builder.nativeSessionId = id
        break
      }
      case 'turn.started':
        open = null
        execTurn = null
        break
      case 'item.started':
      case 'item.updated':
      case 'item.completed':
        if (isRecord(record.item)) execItem(String(record.type), record.item, at)
        break
      case 'turn.completed': {
        const usage = usageOf(record.usage)
        if (usage !== null) openCall(at).usage = usage
        open = null
        execTurn = { status: 'completed', at }
        break
      }
      case 'turn.failed':
      case 'error': {
        const failure = isRecord(record.error) ? record.error : record
        openCall(at).error = sessionError(String(record.type), str(failure.message) ?? 'error', at, httpStatusOf(failure))
        open = null
        execTurn = { status: 'failed', at }
        break
      }
      default:
        break
    }
  }

  const finish = (): SessionBuilder => {

    builder.source(stats)
    if (compacted > 0) builder.gap(`${compacted} compaction records replaced earlier context`)
    if (inheritedRecords > 0) builder.gap(`${inheritedRecords} records replay the history of the session this one was forked from`)
    if (foreignThreads.size > 0) builder.gap(`${foreignThreads.size} child threads logged their items in this rollout; they are not read as this session`)
    const total = addTotals(committedTotal, lastTotal)
    if (total !== null) builder.setSessionUsage(total)
    const last = builder.modelCalls[builder.modelCalls.length - 1]
    builder.inferEnding(aborted && !last?.error ? { at: aborted.at, error: sessionError('turn_aborted', aborted.reason, aborted.at, null) } : undefined)
    if (execTurn?.status === 'completed' && builder.endingStatus !== 'error') builder.end({ status: 'completed', error: null, at: execTurn.at })
    return builder
  }
  return { builder, observe, finish }
}

export async function fold(ref: SessionRef, mode: BuildMode, options: ReadOptions, source: RecordSource = fileRecords(ref.path, { strict: options.corruption === 'strict', signal: options.signal })): Promise<SessionBuilder> {
  return runFold(createFold(ref, mode, source.stats), source)
}

function httpStatusOf(payload: Record<string, unknown>): number | null {
  const info = payload.codex_error_info
  if (isRecord(info)) {
    for (const value of Object.values(info)) {
      if (isRecord(value)) {
        const status = count(value.http_status_code)
        if (status !== null) return status
      }
    }
  }
  return null
}

const ROLLOUT = storeGlob(CODEX_HOME_RULE.rollout)
const UUID_V7 = /^([0-9a-f]{8})-([0-9a-f]{4})-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu

async function rollouts(home: string): Promise<string[]> {
  const files: string[] = []
  for (const codexHome of await codexHomes(home)) {
    for (const dir of CODEX_HOME_RULE.sessionDirs) {
      const root = join(codexHome, dir)
      for (const rel of await walkFiles(root)) if (ROLLOUT.test(basename(rel))) files.push(join(root, rel))
    }
  }
  return files
}

function uuidV7Ms(id: string): number {
  const match = UUID_V7.exec(id)
  return match ? Number.parseInt(`${match[1]}${match[2]}`, 16) : 0
}

async function refsOf(files: readonly string[], home: string, opts: LocateOptions): Promise<Array<{ ref: SessionRef; bytes: number }>> {
  const found = await mapLimit(files, LOCATE_READS, async (path): Promise<{ ref: SessionRef; bytes: number } | null> => {
    let info
    try {
      info = await stat(path)
    } catch (error) {
      if (isMissing(error)) return null
      throw error
    }
    if (opts.sinceMs && info.mtimeMs < opts.sinceMs) return null
    const meta = await headRecord(path, (r) => r.type === 'session_meta', 4)
    const payload = meta && isRecord(meta.payload) ? meta.payload : {}
    const cwd = str(payload.cwd)
    if (opts.cwd && (cwd === null || !withinPath(cwd, opts.cwd))) return null
    const source = isRecord(payload.source) ? payload.source : {}
    const spawn = isRecord(source.subagent) && isRecord(source.subagent.thread_spawn) ? source.subagent.thread_spawn : {}
    return {
      bytes: info.size,
      ref: {
        harness: HARNESS,
        format: FORMAT,
        nativeSessionId: str(payload.id) ?? ID_IN_NAME.exec(path)?.[1] ?? basename(path, '.jsonl'),
        path,
        files: [path],
        home,
        cwd,
        mtimeMs: info.mtimeMs,
        parentNativeSessionId: str(payload.parent_thread_id) ?? str(spawn.parent_thread_id),
      },
    }
  })
  return found.filter((entry): entry is { ref: SessionRef; bytes: number } => entry !== null)
}

async function locate(home: string, opts: LocateOptions): Promise<SessionRef[]> {
  const files = await rollouts(home)
  const id = opts.nativeSessionId
  let found: Array<{ ref: SessionRef; bytes: number }>
  if (id === undefined) {
    found = await refsOf(files, home, opts)
  } else {
    const named = storeGlob(CODEX_HOME_RULE.named, id)
    const byName = files.filter((path) => named.test(basename(path)))
    found = byName.length > 0
      ? await refsOf(byName, home, opts)
      : (await refsOf(files, home, { ...opts, sinceMs: Math.max(opts.sinceMs ?? 0, uuidV7Ms(id)) })).filter((r) => r.ref.nativeSessionId === id)
  }
  const largest = new Map<string, { ref: SessionRef; bytes: number }>()
  for (const copy of found) {
    const kept = largest.get(copy.ref.nativeSessionId)
    if (!kept || copy.bytes > kept.bytes || (copy.bytes === kept.bytes && copy.ref.mtimeMs > kept.ref.mtimeMs)) largest.set(copy.ref.nativeSessionId, copy)
  }
  return [...largest.values()].map((c) => c.ref).sort((a, b) => b.mtimeMs - a.mtimeMs)
}

export const codexReader: HarnessSessionReader = {
  ...foldedReader({ harness: HARNESS, refForFile: codexRefForFile, aliases: ['codex-acp', 'codex-cli'], format: FORMAT, stores: CODEX_STORES }, locate, fold),
  commandOutcomes: codexCommandOutcomes,
}

export function codexRefForFile(path: string): SessionRef {
  return {
    harness: HARNESS,
    format: FORMAT,
    nativeSessionId: ID_IN_NAME.exec(path)?.[1] ?? basename(path, '.jsonl'),
    path,
    files: [path],
    home: null,
    cwd: null,
    mtimeMs: 0,
    parentNativeSessionId: null,
  }
}
