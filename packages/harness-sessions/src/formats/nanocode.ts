import { isRecord } from '@tangle-network/agent-core'
import { basename, join } from 'node:path'
import { SessionBuilder, argumentsOf, count, str, textOf, usageOrNull, type BuildMode } from '../builder.js'
import type { Part, SessionEnding, SessionRef } from '../schema.js'
import { fileRecords, SessionParseError, type SourceStats } from '../source.js'
import { BOUND_HARNESS_SESSION_READ_LIMITS } from '../bounded-family.js'
import { EVIDENCE, LOCATE_READS, STORES, mapLimit, mtimeMs, storeGlob, walkFiles } from '../stores.js'
import { foldedReader, runFold, type SessionFold } from './fold.js'

const FORMAT = 'nanocode.session-jsonl' as const
const STORE = STORES[FORMAT]
type Row = Record<string, unknown>
const obj = (value: unknown): Row => isRecord(value) ? value : {}
const keyPattern = /^b3:[0-9a-f]{64}$/u
const parse = (value: string): unknown => {
  try { return JSON.parse(value) } catch { return undefined }
}

/** Holds and acquisitions are objects. Revisions are [header, state, ...inline payloads]. */
export function nanocodeRevision([head, state, ...inline]: unknown[]): Row | undefined {
  if (isRecord(head) && Array.isArray(head.records) && isRecord(state)) return { head, state, inline }
  return undefined
}

function usageOf(value: unknown) {
  const row = obj(value)
  const input = count(row.input_tokens)
  const details = obj(row.input_tokens_details)
  const cacheRead = count(row.cached_input_tokens ?? details.cached_tokens)
  const cacheWrite = count(row.cache_write_input_tokens ?? details.cache_write_tokens)
  return usageOrNull({
    input: input === null ? null : Math.max(0, input - (cacheRead ?? 0) - (cacheWrite ?? 0)),
    output: count(row.output_tokens), cacheRead, cacheWrite,
    reasoning: count(row.reasoning_output_tokens ?? obj(row.output_tokens_details).reasoning_tokens),
  })
}

/** Values are inline, JSON prefixed by '=', or pooled by key. '%' lists chunk names. */
class Pool {
  private values = new Map<string, unknown>()

  load(records: unknown[], inline: unknown[]): string[] {
    const written: string[] = []
    let next = 0
    for (const record of records) {
      if (!isRecord(record) || typeof record.key !== 'string') continue
      this.values.set(record.key, typeof record.value === 'string' ? record.value : inline[next++])
      if (keyPattern.test(record.key)) written.push(record.key)
    }
    return written
  }

  field(value: unknown): unknown {
    if (typeof value !== 'string') return value
    if (value.startsWith('=')) return parse(value.slice(1))
    if (!keyPattern.test(value)) return value
    const stored = this.values.get(value)
    if (typeof stored !== 'string') return stored
    if (!stored.startsWith('%')) return parse(stored)
    const parts: string[] = []
    let total = 0
    for (let i = 1; i < stored.length; i += 64) {
      const part = this.values.get('c:' + stored.slice(i, i + 64))
      if (typeof part !== 'string') return undefined
      total += part.length
      // Never expand a chunk list into an unbounded in-memory record.
      if (total > BOUND_HARNESS_SESSION_READ_LIMITS.maxFileBytes) return undefined
      parts.push(part)
    }
    return parse(parts.join(''))
  }
}

type Operation = {
  id: string
  first: number
  models: Map<number, string>
  tools: Map<string, string>
  waiting: Map<string, string[]>
}

/** Fold append-only revisions as observations. Never append checkpoint history as new text. */
export function nanocodeFold(ref: SessionRef, mode: BuildMode, stats: SourceStats, inferId = false): SessionFold {
  const builder = new SessionBuilder('nanocode', FORMAT, EVIDENCE[FORMAT].servedModel, mode, ref.nativeSessionId)
  const pool = new Pool()
  const open = new Map<string, Operation>()
  const closed = new Set<string>()
  const assigned = new Set<string>()
  const finished = new Set<string>()
  const consumed = new Set<string>()
  let sessionId = inferId ? null : ref.nativeSessionId
  let revision = 0
  const emitted = new Set<string>()
  let at: string | null = null
  let model: string | null = null

  function start(id: string, data: Row): Operation {
    const current = open.get(id)
    if (current) return current
    const op: Operation = { id, first: builder.modelCalls.length, models: new Map(), tools: new Map(), waiting: new Map() }
    open.set(id, op)
    builder.end({ status: 'open', error: null, at: null })
    const input = obj(pool.field(data.input))
    const text = str(input.instruction)
    if (text) builder.message({ id, at, role: 'user', actor: 'human', parts: [{ type: 'text', text }], modelCallId: null })
    return op
  }

  function modelStep(op: Operation, index: number, response: Row) {
    if (op.models.has(index)) return
    const id = `${op.id}:model-${index}`
    op.models.set(index, id)
    builder.modelCall({
      id, at, requestedModel: model, servedModel: str(response.reported_model), provider: null,
      usage: usageOf(response.usage), costUsd: null, stopReason: null, error: null,
    })
    const parts: Part[] = []
    for (const key of Array.isArray(response.output_records) ? response.output_records : []) {
      const output = obj(pool.field(key))
      if (output.type === 'message' && output.role === 'assistant') {
        const text = textOf(output.content)
        if (text) parts.push({ type: 'text', text })
        if (typeof key === 'string') consumed.add(key)
      }
    }
    if (parts.length) {
      emitted.add(id)
      builder.message({ id, at, role: 'assistant', actor: 'agent', modelCallId: id, parts })
    }
  }

  function complete(id: string, output: unknown, success?: boolean) {
    if (finished.has(id)) return
    const text = Array.isArray(output) && output.every(part => isRecord(part) && typeof part.text === 'string')
      ? output.map(part => part.text).join('') : textOf(output)
    const failed = text?.startsWith('Script failed') || success === false
    if (success === undefined && !failed && !text?.startsWith('Script completed')) {
      builder.gap(`tool ${id} has no recorded outcome`)
      return
    }
    finished.add(id)
    const messageId = `${id}:result`
    builder.toolResult(id, { output, text, isError: !!failed, at, messageId })
    builder.message({ id: messageId, at, role: 'tool', actor: 'tool-result', modelCallId: null, parts: [{ type: 'tool-result', toolCallId: id }] })
  }

  function toolStep(op: Operation, key: string, step: Row) {
    const call = obj(pool.field(step.input))
    if (typeof call.call_id !== 'string' || typeof call.name !== 'string') {
      builder.gap(`unreadable tool step ${op.id}/${key}`)
      return
    }
    let id = op.tools.get(key)
    if (!id) {
      id = call.call_id
      let n = 1
      while (assigned.has(id)) id = `${call.call_id}#${++n}`
      assigned.add(id)
      op.tools.set(key, id)
      const fifo = op.waiting.get(call.call_id) ?? []
      fifo.push(id)
      op.waiting.set(call.call_id, fifo)
      const modelCallId = op.models.get(Number(/^tool-(\d+)-/u.exec(key)?.[1])) ?? null
      const messageId = modelCallId ?? `${op.id}:${key}`
      const input = call.kind === 'function' ? argumentsOf(call.input) : { input: { input: call.input }, inputText: null }
      builder.toolCall({ id, name: call.name, ...input, at, messageId })
      const part: Part = { type: 'tool-call', toolCallId: id }
      if (emitted.has(messageId)) builder.appendParts(messageId, [part])
      else {
        emitted.add(messageId)
        builder.message({ id: messageId, at, role: 'assistant', actor: 'agent', modelCallId, parts: [part] })
      }
    }
    const result = obj(pool.field(obj(step.status).completed))
    if (Array.isArray(result.response_items)) {
      const answer = result.response_items.find(item => isRecord(item) && item.call_id === call.call_id)
      if (answer && typeof result.success === 'boolean') complete(id, answer.output, result.success)
    }
  }

  function finishOperation(op: Operation, data: Row) {
    const status = obj(data.status)
    let ending: SessionEnding
    if (isRecord(status.completed)) {
      const output = obj(pool.field(status.completed.output))
      const checkpoint = obj(pool.field(status.completed.checkpoint))
      const context = obj(obj(checkpoint.head).context_usage)
      const count = data.retired_model_calls
      // A final response can retire in the same write as the checkpoint, with
      // no separate step. Only use its last-response counters when unestimated.
      if (typeof count === 'number' && count > 0 && !op.models.has(count) && output.final_record) {
        modelStep(op, count, { usage: context.is_estimate === false ? context.usage : undefined, output_records: [output.final_record] })
      }
      if (typeof count === 'number' && count > op.models.size) builder.gap(`operation ${op.id} lacks model steps`)
      if (typeof output.final_record === 'string' && !consumed.has(output.final_record)) {
        const final = obj(pool.field(output.final_record))
        const text = textOf(final.content)
        if (text && final.role === 'assistant') {
          builder.message({
            id: `${op.id}:final`, at, role: 'assistant', actor: 'agent',
            modelCallId: op.models.get(Number(count)) ?? null, parts: [{ type: 'text', text }],
          })
        } else builder.gap(`operation ${op.id} has no readable final record`)
      }
      ending = { status: 'completed', error: null, at }
    } else if (isRecord(status.failed)) {
      const message = str(status.failed.error) ?? 'Native operation failed'
      ending = { status: 'error', at, error: { message, kind: 'error', httpStatus: null, at } }
    } else if (isRecord(status.cancelled)) {
      ending = { status: 'aborted', error: null, at }
    } else return
    builder.closeNativeTurn(op.id, op.first, ending)
    builder.end(ending)
    closed.add(op.id)
    open.delete(op.id)
  }

  function observe(row: Row) {
    const { head, state, inline } = row
    if (!isRecord(head) || !isRecord(state) || !Array.isArray(inline) || !Array.isArray(head.records)) return
    const written = pool.load(head.records, inline)
    if (!isRecord(state.nanocode_session) || !isRecord(state.nanocode_durable_state)) return
    const meta = state.nanocode_session
    const id = str(meta.session_id)
    if (!id || head.state_id !== id || typeof head.revision !== 'number') {
      builder.gap(`invalid session revision at line ${stats.line}`)
      return
    }
    const lineage = obj(meta.lineage)
    sessionId ??= str(lineage.root_session_id) ?? id
    if (id !== sessionId) {
      if (lineage.parent_session_id === sessionId) {
        builder.child(id, null)
        return
      }
      if (lineage.root_session_id === sessionId) return
      throw new SessionParseError(stats.path, stats.line, 'NanoCode revision belongs to a different session')
    }
    if (head.revision <= revision) return
    if (head.revision !== revision + 1) builder.markTruncated(`missing revisions before ${head.revision}`)
    revision = head.revision
    builder.nativeSessionId = id
    builder.parentNativeSessionId = str(lineage.parent_session_id) ?? ref.parentNativeSessionId
    builder.cwd = str(meta.workspace)
    builder.seen(meta.created_at_ms)
    at = builder.seen(meta.updated_at_ms)
    model = str(meta.model)
    const records = written.map(key => obj(pool.field(key)))
    const replies = records.filter(record => record.type === 'custom_tool_call_output' || record.type === 'function_call_output')
    const active = obj(state.nanocode_durable_state.operations)
    const groups = [active, ...records.map(record => obj(record.operations))]
    // A model may reuse a call id on resume. The standalone output lacks
    // an operation id, but its write carries the active or retiring operation.
    // Missing retirement revisions must never leave a prior turn in the queue.
    const scope = new Set(groups.flatMap(group => Object.keys(group)))
    function reply(record: Row): boolean {
      if (typeof record.call_id !== 'string') return false
      let queue: string[] | undefined
      for (const key of scope) {
        const calls = open.get(key)?.waiting.get(record.call_id)
        if (!calls?.length) continue
        if (queue) return false
        queue = calls
      }
      const tool = queue?.shift()
      if (!tool) return false
      complete(tool, record.output)
      return true
    }
    // A single write can answer previous calls and open new ones.
    const early = replies.filter(record => !reply(record))
    for (const [key, data] of Object.entries(active)) {
      if (!isRecord(data) || closed.has(key)) continue
      const op = start(key, data)
      const steps = Object.entries(obj(data.steps))
      for (const [name, step] of steps) {
        if (!isRecord(step) || step.kind !== 'model_call') continue
        const done = obj(pool.field(obj(step.status).completed))
        const sequence = /^model-(\d+)$/u.exec(name)
        if (sequence && isRecord(done.response)) modelStep(op, Number(sequence[1]), done.response)
      }
      for (const [name, step] of steps) {
        if (isRecord(step) && step.kind === 'tool_call') toolStep(op, name, step)
      }
    }
    for (const answer of early) if (!reply(answer)) builder.gap(`tool result ${answer.call_id} has no unique recorded request`)
    for (const group of groups) {
      for (const [key, operation] of Object.entries(group)) {
        if (!isRecord(operation) || closed.has(key) || !isRecord(operation.status)) continue
        finishOperation(start(key, operation), operation)
      }
    }
  }

  return { builder, observe, finish() {
    if (!revision) builder.gap('no NanoCode session revisions recorded')
    if (ref.truncated) builder.markTruncated('NanoCode session copy is incomplete')
    builder.source(stats)
    return builder
  } }
}

export function nanocodeRefForFile(path: string): SessionRef {
  return {
    harness: 'nanocode', format: FORMAT, nativeSessionId: basename(path, '.jsonl'), path,
    files: [path], home: null, cwd: null, mtimeMs: 0, parentNativeSessionId: null,
  }
}

export const nanocodeReader = foldedReader({ harness: 'nanocode', aliases: [], format: FORMAT, refForFile: nanocodeRefForFile }, async (home, opts) => {
  const root = join(home, STORE.root)
  const pattern = storeGlob(STORE.files[0], opts.nativeSessionId)
  const files = await walkFiles(root, undefined, rel => pattern.test(rel))
  const refs = await mapLimit(files, LOCATE_READS, async rel => {
    const path = join(root, rel)
    return { ...nanocodeRefForFile(path), home, mtimeMs: await mtimeMs(path) }
  })
  return refs.filter(ref => !opts.sinceMs || ref.mtimeMs >= opts.sinceMs).sort((a, b) => b.mtimeMs - a.mtimeMs)
}, (ref, mode, opts) => {
  const records = fileRecords(ref.path, { strict: opts.corruption === 'strict', signal: opts.signal, envelope: nanocodeRevision })
  return runFold(nanocodeFold(ref, mode, records.stats), records)
})
