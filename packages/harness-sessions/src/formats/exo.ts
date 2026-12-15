import { isRecord } from '@tangle-network/agent-core'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { SessionBuilder, count, str, textOf, usageOrNull, type BuildMode } from '../builder.js'
import type { Part, ReadOptions, SessionEnding, SessionRef } from '../schema.js'
import { SessionParseError, isMissing, type SourceStats } from '../source.js'
import { EVIDENCE, LOCATE_READS, STORES, mapLimit, mtimeMs, storeGlob, walkFiles } from '../stores.js'
import { foldedReader } from './fold.js'

const FORMAT = 'exo.thread-dir' as const
const STORE = STORES[FORMAT]
type Row = Record<string, unknown>
type Event = Row & { id: string; data: Row }

function usageOf(row: Row, requestedModel: string | null) {
  const prompt = count(row.prompt_tokens)
  const cacheRead = count(row.prompt_cached_tokens)
  const cacheWrite = count(row.prompt_cache_creation_tokens)
  // Exo selects the wire by requested model. The response may report a
  // different name. Without routing evidence, mixed cache counts are ambiguous.
  const cached = (cacheRead ?? 0) + (cacheWrite ?? 0)
  const included = requestedModel === null && cached > 0 ? null
    : /^claude/iu.test(requestedModel ?? '') ? 0 : cached
  return usageOrNull({
    input: prompt === null || included === null || included > prompt ? null : prompt - included,
    output: count(row.completion_tokens),
    reasoning: count(row.completion_reasoning_tokens),
    cacheRead, cacheWrite,
  })
}

// Exo writes a response as one messages event followed by tool_requested events.
// The tool_call blocks in messages are another copy of the same requests.
function project(builder: SessionBuilder, events: Iterable<Event>): void {
  const responseMessages = new Map<string, string>()
  const used = new Set<string>()
  const pending = new Map<string, string[]>()
  const unique = (name: string, event: string): string => {
    let id = name
    while (used.has(id)) id += ':' + event
    used.add(id)
    return id
  }
  let turn: { id: string; first: number; requestedModel: string | null; completed: boolean; error: SessionEnding['error'] } | undefined
  for (const e of events) {
    const { data, id } = e
    const tid = str(e.turn_id)
    const at = builder.seen(e.created_at)
    const responseId = str(data.response_id)
    if (data.type === 'turn_started' && tid) {
      if (turn) builder.gap(`turn ${turn.id} has no recorded end`)
      turn = { id: tid, first: builder.modelCalls.length, requestedModel: null, completed: false, error: null }
      builder.end({ status: 'open', error: null, at: null })
    } else if (data.type === 'custom' && data.event_type === 'exo.runtime.turn_work' && turn && turn.id === tid) {
      const config = isRecord(data.payload) ? data.payload.agent_config : null
      turn.requestedModel = isRecord(config) ? str(config.model) || null : null
    } else if (data.type === 'custom' && data.event_type === 'exo.runtime.turn_completed' && turn && turn.id === tid) {
      turn.completed = true
    } else if (data.type === 'error' && typeof data.message === 'string') {
      const error = { kind: 'error', message: data.message, at, httpStatus: null }
      if (turn && turn.id === tid) turn.error = error
      builder.end({ status: 'error', at, error })
    } else if (data.type === 'turn_ended' && tid) {
      if (!turn || turn.id !== tid) {
        builder.gap(`turn ${tid} has no recorded start`)
        continue
      }
      // Ending a session, closing a sandbox or a failed tool does not decide a turn.
      const ending: SessionEnding = turn.error
        ? { status: 'error', at, error: turn.error }
        : turn.completed ? { status: 'completed', at, error: null } : { status: 'open', at: null, error: null }
      builder.closeNativeTurn(tid, turn.first, ending)
      builder.end(ending)
      turn = undefined
    } else if (data.type === 'messages' && Array.isArray(data.messages)) {
      const usage = isRecord(data.usage) ? data.usage : {}
      const callId = responseId ?? id
      if ((responseId || data.usage) && !builder.getModelCall(callId)) {
        const requestedModel = turn && turn.id === tid ? turn.requestedModel : null
        builder.modelCall({
          id: callId, at, provider: null, servedModel: str(usage.model) || null, requestedModel,
          usage: usageOf(usage, requestedModel), costUsd: count(usage.cost_usd), stopReason: null, error: null,
        })
      }
      for (const [i, message] of data.messages.entries()) {
        if (!isRecord(message) || (message.role !== 'user' && message.role !== 'assistant')) continue
        const assistant = message.role === 'assistant'
        const messageId = `${id}:${i}`
        const content = message.content
        const text = typeof content === 'string' ? content
          : Array.isArray(content) ? textOf(content.filter(block => isRecord(block) && block.type === 'text')) : null
        const parts: Part[] = text ? [{ type: 'text', text }] : []
        if (assistant && responseId) responseMessages.set(responseId, messageId)
        if (text || (assistant && responseId)) builder.message({
          id: messageId, role: message.role, at, actor: assistant ? 'agent' : 'human',
          modelCallId: assistant && builder.getModelCall(callId) ? callId : null, parts,
        })
      }
    } else if ((data.type === 'tool_requested' || data.type === 'tool_result') && typeof data.tool_call_id === 'string') {
      // A model may reuse an id. Match replies in execution order in this turn alone.
      const rawId = data.tool_call_id
      const key = JSON.stringify([e.session_id, tid, rawId])
      if (data.type === 'tool_requested' && isRecord(data.request)) {
        const toolCallId = unique(rawId, id)
        const queue = pending.get(key) ?? []
        queue.push(toolCallId)
        pending.set(key, queue)
        const messageId = responseId && responseMessages.get(responseId)
        const part: Part = { type: 'tool-call', toolCallId }
        builder.toolCall({
          id: toolCallId, name: str(data.request.function_name) ?? 'unknown', input: data.request.arguments ?? null,
          inputText: null, at, messageId: messageId || id,
        })
        if (messageId) builder.appendParts(messageId, [part])
        else builder.message({ id, at, role: 'assistant', actor: 'agent', modelCallId: responseId, parts: [part] })
      } else if (data.type === 'tool_result') {
        const toolCallId = pending.get(key)?.shift() ?? unique(rawId, id)
        const output = data.result
        if (output == null) {
          builder.gap(`tool result ${toolCallId} has no recorded output`)
          continue
        }
        const row = isRecord(output) ? output : {}
        const exitCode = typeof row.exit_code === 'number' && Number.isSafeInteger(row.exit_code) ? row.exit_code : undefined
        const isError = (exitCode !== undefined && exitCode !== 0) || row.error != null || row.is_error === true || row.isError === true
        if (row.exit_code !== undefined && exitCode === undefined) {
          builder.gap(`tool result ${toolCallId} has an invalid exit code`)
          if (!isError) continue
        }
        const text = [str(row.stdout), str(row.stderr)].filter(Boolean).join('\n') || textOf(output) || str(row.error)
        builder.toolResult(toolCallId, { at, output, text, isError, exitCode, messageId: id })
        builder.message({ id, at, role: 'tool', actor: 'tool-result', modelCallId: null, parts: [{ type: 'tool-result', toolCallId }] })
      }
    }
  }
}

/** Batch ranges may overlap and thread pages may replay in arbitrary file order. */
function thread(ref: SessionRef, mode: BuildMode, strict: boolean, inferId = false) {
  const builder = new SessionBuilder('exo', FORMAT, EVIDENCE[FORMAT].servedModel, mode, ref.nativeSessionId)
  const byId = new Map<string, Event>()
  let threadId = inferId ? null : ref.nativeSessionId
  const add = (row: unknown, path: string, line: number) => {
    if (!isRecord(row) || typeof row.id !== 'string' || typeof row.thread_id !== 'string' || !isRecord(row.data)) {
      if (strict) throw new SessionParseError(path, line, 'expected an Exo thread event')
      builder.gap(`${path}: invalid Exo event ${line}`)
      return
    }
    threadId ??= row.thread_id
    if (row.thread_id !== threadId) throw new SessionParseError(path, line, 'Exo event belongs to a different thread')
    const previous = byId.get(row.id)
    if (previous && !isDeepStrictEqual(previous, row)) throw new SessionParseError(path, line, 'conflicting copies of an Exo event')
    byId.set(row.id, row as Event)
  }
  return {
    observe(value: unknown, path: string) {
      if (isRecord(value) && Array.isArray(value.events)) {
        for (const [i, event] of value.events.entries()) add(event, path, i + 1)
      } else add(value, path, 1)
    },
    builder,
    finish() {
      if (threadId) builder.nativeSessionId = threadId
      if (!byId.size) builder.gap('no Exo events recorded')
      if (ref.truncated) builder.markTruncated('Exo event copy is incomplete')
      // Exo orders by UUIDv7, including events sharing a millisecond.
      project(builder, [...byId.keys()].sort().map(id => byId.get(id)!))
      return builder
    },
  }
}

export function foldExoInput(
  ref: SessionRef, mode: BuildMode, stats: SourceStats,
  data: string | readonly unknown[], strict: boolean, inferId: boolean,
): SessionBuilder {
  const fold = thread(ref, mode, strict, inferId)
  if (typeof data === 'string') {
    let page: unknown
    try { page = JSON.parse(data) }
    catch {
      if (strict) throw new SessionParseError(ref.path, 1, 'malformed Exo page')
      stats.unparsed += 1
      fold.builder.markTruncated('unreadable Exo page')
    }
    if (!stats.unparsed) fold.observe(page, ref.path)
  } else {
    for (const event of data) fold.observe(event, ref.path)
  }
  fold.builder.source(stats)
  return fold.finish()
}

async function foldFiles(ref: SessionRef, mode: BuildMode, opts: ReadOptions) {
  const strict = opts.corruption === 'strict'
  const fold = thread(ref, mode, strict)
  for (let i = 0; i < ref.files.length; i += LOCATE_READS) {
    const batch = await Promise.all(ref.files.slice(i, i + LOCATE_READS).map(async path => {
      opts.signal?.throwIfAborted()
      try {
        const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
        try {
          if (!(await file.stat()).isFile()) throw new Error('Expected a regular Exo event file')
          return { path, bytes: await file.readFile({ signal: opts.signal }) }
        } finally { await file.close() }
      } catch (error) {
        if (isMissing(error) && !strict) return { path, bytes: null }
        throw error
      }
    }))
    for (const { path, bytes } of batch) {
      if (!bytes) {
        fold.builder.markTruncated(`missing Exo event file ${path}`)
        continue
      }
      const source = { path, bytes: bytes.length, sha256: 'sha256:' + createHash('sha256').update(bytes).digest('hex') }
      let parsed: unknown
      try { parsed = JSON.parse(bytes.toString('utf8')) }
      catch {
        if (strict) throw new SessionParseError(path, 1, 'malformed Exo event file')
        fold.builder.source({ ...source, unparsed: 1 })
        fold.builder.markTruncated(`unreadable Exo event file ${path}`)
        continue
      }
      fold.builder.source(source)
      fold.observe(parsed, path)
    }
  }
  return fold.finish()
}

export const exoReader = foldedReader({ harness: 'exo', aliases: [], format: FORMAT }, async (home, opts) => {
  const root = join(home, STORE.root)
  const match = storeGlob(STORE.files[0], opts.nativeSessionId)
  const files = await walkFiles(root, undefined, rel => match.test(rel))
  const refs = new Map<string, { files: string[]; mtimeMs: number }>()
  const times = await mapLimit(files, LOCATE_READS, rel => mtimeMs(join(root, rel)))
  for (const [i, rel] of files.entries()) {
    const path = join(root, rel)
    const parent = dirname(dirname(path))
    const ref = refs.get(parent) ?? { files: [] as string[], mtimeMs: 0 }
    ref.files.push(path)
    ref.mtimeMs = Math.max(ref.mtimeMs, times[i]!)
    refs.set(parent, ref)
  }
  return [...refs.entries()].filter(([, ref]) => !opts.sinceMs || ref.mtimeMs >= opts.sinceMs)
    .map(([parent, ref]) => ({
      harness: 'exo', format: FORMAT, nativeSessionId: basename(parent), home, cwd: null, parentNativeSessionId: null,
      path: ref.files[0]!, ...ref,
    })).sort((a, b) => b.mtimeMs - a.mtimeMs)
}, foldFiles)
