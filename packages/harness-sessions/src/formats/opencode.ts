import { foldedReader, type SessionFold } from './fold.js'
import { toolPartResult } from './tool-part.js'
import { isRecord } from '@tangle-network/agent-core'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { BOUND_HARNESS_SESSION_READ_LIMITS } from '../bounded-family.js'
import { SessionBuilder, count, isoTime, sessionError, str, usageOrNull, type BuildMode } from '../builder.js'
import { readHeldSessionFile } from '../declared-files.js'
import type { HarnessSession, HarnessSessionReader, LocateOptions, ModelCall, Part, ReadOptions, SessionError, SessionRef, TokenUsage } from '../schema.js'
import { isMissing, sqliteStoreFiles, withSqlite, type SourceStats } from '../source.js'
import { EVIDENCE, STORES, mtimeMs, withinPath } from '../stores.js'

const FORMAT = 'opencode.sqlite' as const
const EXPORT_FORMAT = 'opencode.session-export' as const
const STORE = STORES[FORMAT]
const HARNESS = 'opencode'

// OpenCode records reasoning beside its output (its own `total` adds the two), so `output` here is their sum:
// every completion token, as TokenUsage counts it.
function usageOf(tokens: unknown): TokenUsage | null {
  if (!isRecord(tokens)) return null
  const cache = isRecord(tokens.cache) ? tokens.cache : {}
  const output = count(tokens.output), reasoning = count(tokens.reasoning)
  return usageOrNull({
    input: count(tokens.input),
    output: output === null && reasoning === null ? null : (output ?? 0) + (reasoning ?? 0),
    reasoning,
    cacheRead: count(cache.read),
    cacheWrite: count(cache.write),
  })
}

function errorOf(value: unknown, at: string | null): SessionError | null {
  if (!isRecord(value)) return null
  const data = isRecord(value.data) ? value.data : {}
  const name = str(value.name) ?? 'error'
  return sessionError(name, str(data.message) ?? str(value.message) ?? name, at, count(data.statusCode))
}

function parse(json: unknown): Record<string, unknown> | null {
  if (isRecord(json)) return json
  if (typeof json !== 'string') return null
  try {
    const value: unknown = JSON.parse(json)
    return isRecord(value) ? value : null
  } catch {
    return null
  }
}

interface Row {
  id: string
  data: string | Record<string, unknown>
  time_created: number | null
}

interface SessionRow {
  id: string
  parent_id: string | null
  directory: string
  time_created: number
  time_updated: number
}

/**
 * Tally keys: `role:<role>` per message, `finish:<finish>` per assistant message (`stop` completes a turn,
 * `error` aborts one), `part:<type>` per part, `part:tool:<status>` per tool part. A `patch` part is a patch
 * OpenCode applied, so it counts as a succeeded patch; a `compaction` part counts as a compaction.
 */
function tallyOpenCodeMessage(builder: SessionBuilder, data: Record<string, unknown>): void {
  if (typeof data.role === 'string') builder.tallyRecord(`role:${data.role}`)
  if (data.role !== 'assistant' || typeof data.finish !== 'string') return
  builder.tallyRecord(`finish:${data.finish}`)
  if (data.finish === 'stop') builder.turn('completed')
  else if (data.finish === 'error') builder.turn('aborted')
}

function tallyOpenCodePart(builder: SessionBuilder, part: Record<string, unknown>): void {
  if (typeof part.type !== 'string') return
  builder.tallyRecord(`part:${part.type}`)
  if (part.type === 'tool' && isRecord(part.state) && typeof part.state.status === 'string') builder.tallyRecord(`part:tool:${part.state.status}`)
  if (part.type === 'patch') builder.patch('succeeded')
  if (part.type === 'compaction') builder.compaction()
}

function foldRows(
  label: string,
  session: SessionRow,
  messages: Iterable<Row>,
  partsOf: (messageId: string) => Iterable<Row>,
  childIds: readonly string[],
  builder: SessionBuilder,
  source?: { sha256: string; bytes: number },
): void {
  builder.cwd = session.directory
  builder.parentNativeSessionId = session.parent_id ?? null
  builder.seen(session.time_created)

  const digest = createHash('sha256').update(JSON.stringify(session))
  let bytes = 0
  const note = (row: Row): void => {
    if (source) return
    const data = String(row.data)
    digest.update(`\n${row.id}\t${row.time_created}\t`).update(data)
    bytes += Buffer.byteLength(data)
  }

  let unparsed = 0
  let aborted: { at: string | null; error: SessionError | null } | null = null

  for (const row of messages) {
    note(row)
    const data = parse(row.data)
    if (data === null) {
      unparsed += 1
      continue
    }
    const time = isRecord(data.time) ? data.time : {}
    const at = builder.seen(time.created ?? row.time_created)
    builder.seen(time.completed)
    tallyOpenCodeMessage(builder, data)
    const parts: Array<{ id: string; data: Record<string, unknown> }> = []
    for (const partRow of partsOf(row.id)) {
      note(partRow)
      const part = parse(partRow.data)
      if (part === null) unparsed += 1
      else {
        parts.push({ id: partRow.id, data: part })
        tallyOpenCodePart(builder, part)
      }
    }

    if (data.role === 'user') {
      aborted = null
      const content: Part[] = []
      let synthetic = parts.length > 0
      for (const { data: part } of parts) {
        if (part.type === 'text' && typeof part.text === 'string') {
          content.push({ type: 'text', text: part.text })
          if (part.synthetic !== true) synthetic = false
        } else if (part.type === 'file') {
          content.push({ type: 'attachment', mediaType: str(part.mime) ?? 'file', ref: str(part.filename) ?? str(part.url)?.slice(0, 200) ?? row.id })
          synthetic = false
        }
      }
      builder.message({ id: row.id, role: 'user', actor: synthetic ? 'injected' : builder.parentNativeSessionId ? 'subagent-spawn' : 'human', at, modelCallId: null, parts: content })
      continue
    }
    if (data.role !== 'assistant') continue

    const provider = str(data.providerID)
    const model = str(data.modelID)
    const messageError = errorOf(data.error, isoTime(time.completed) ?? at)
    let step: { call: ModelCall; messageId: string } | null = null
    let steps = 0
    const startStep = (stepAt: string | null): { call: ModelCall; messageId: string } => {
      steps += 1
      const id = `${row.id}:step:${steps}`
      const call = builder.modelCall({ id, at: stepAt, provider, servedModel: model, requestedModel: model, usage: null, costUsd: null, stopReason: null, error: null })
      builder.message({ id, role: 'assistant', actor: 'agent', at: stepAt, modelCallId: id, parts: [] })
      return { call, messageId: id }
    }
    for (const { id: partId, data: part } of parts) {
      const partTime = isRecord(part.time) ? part.time : {}
      const partAt = builder.seen(partTime.start) ?? at
      switch (part.type) {
        case 'step-start':
          step = startStep(partAt)
          break
        case 'step-finish': {
          const current = step ?? startStep(partAt)
          current.call.usage = usageOf(part.tokens)
          current.call.costUsd = count(part.cost)
          current.call.stopReason = str(part.reason)
          step = null
          break
        }
        case 'text':
          if (typeof part.text === 'string') {
            const current = step ?? (step = startStep(partAt))
            builder.appendParts(current.messageId, [{ type: 'text', text: part.text }])
          }
          break
        case 'reasoning':
          if (typeof part.text === 'string') {
            const current = step ?? (step = startStep(partAt))
            builder.appendParts(current.messageId, [{ type: 'reasoning', text: part.text, redacted: false }])
          }
          break
        case 'tool': {
          const current = step ?? (step = startStep(partAt))
          const callId = str(part.callID) ?? partId
          const state = isRecord(part.state) ? part.state : {}
          const stateTime = isRecord(state.time) ? state.time : {}
          builder.appendParts(current.messageId, [{ type: 'tool-call', toolCallId: callId }])
          builder.toolCall({ id: callId, name: str(part.tool) ?? 'unknown', input: state.input ?? null, inputText: null, at: isoTime(stateTime.start) ?? partAt, messageId: current.messageId })
          const result = toolPartResult(HARNESS, part.tool, state)
          if (result) {
            const endAt = builder.seen(stateTime.end) ?? partAt
            const resultId = `${callId}:result`
            builder.message({ id: resultId, role: 'tool', actor: 'tool-result', at: endAt, modelCallId: null, parts: [{ type: 'tool-result', toolCallId: callId }] })
            builder.toolResult(callId, { ...result, at: endAt, messageId: resultId, details: state.metadata ?? null })
          }
          const metadata = isRecord(state.metadata) ? state.metadata : {}
          const childId = str(metadata.sessionId)
          if (childId) builder.child(childId, callId)
          break
        }
        case 'retry': {
          builder.modelCall({ id: `${row.id}:retry:${partId}`, at: isoTime(partTime.created) ?? partAt, provider, servedModel: null, requestedModel: model, usage: null, costUsd: null, stopReason: null, error: errorOf(part.error, partAt) ?? sessionError('retry', 'retried request', partAt) })
          break
        }
        default:
          break
      }
    }
    if (steps === 0) {
      // Pending requests have zero defaults; a live fork can copy measured counters before its parts.
      const observed = messageError === null && isoTime(time.completed) !== null && str(data.finish) !== null
      const usage = usageOf(data.tokens), costUsd = count(data.cost)
      const accounted = observed || (costUsd ?? 0) > 0 || Object.values(usage ?? {}).some(value => (value ?? 0) > 0)
      builder.modelCall({ id: `${row.id}:request`, at, provider: observed ? provider : null, servedModel: observed ? model : null, requestedModel: model, usage: accounted ? usage : null, costUsd: accounted ? costUsd : null, stopReason: str(data.finish), error: messageError })
      if (messageError) builder.message({ id: row.id, role: 'assistant', actor: 'injected', at, modelCallId: `${row.id}:request`, parts: [{ type: 'text', text: messageError.message }] })
    } else if (messageError) builder.modelCalls[builder.modelCalls.length - 1]!.error = messageError
    aborted = messageError?.kind === 'MessageAbortedError' ? { at: messageError.at, error: messageError } : null
  }

  for (const id of childIds) {
    if (!source) digest.update(`\n${id}`)
    builder.child(id, null)
  }
  builder.source({ path: label, ...(source ?? { sha256: `sha256:${digest.digest('hex')}`, bytes }), unparsed })
  const last = builder.modelCalls[builder.modelCalls.length - 1]
  if (aborted && last?.error?.kind === 'MessageAbortedError') last.error = null
  builder.inferEnding(aborted ?? undefined)
}

function foldSession(db: DatabaseSync, ref: SessionRef, builder: SessionBuilder): void {
  const session = db.prepare('SELECT id, parent_id, directory, time_created, time_updated FROM session WHERE id = ?').get(ref.nativeSessionId) as SessionRow | undefined
  if (!session) {
    builder.gap(`session ${ref.nativeSessionId} is not in the store`)
    return
  }
  const messages = db.prepare('SELECT id, time_created, data FROM message WHERE session_id = ? ORDER BY time_created, id').all(ref.nativeSessionId) as unknown as Row[]
  const parts = db.prepare('SELECT id, time_created, data FROM part WHERE message_id = ? ORDER BY id')
  const children = db.prepare('SELECT id FROM session WHERE parent_id = ? ORDER BY time_created, id').all(ref.nativeSessionId) as Array<{ id: string }>
  foldRows(`${ref.path}#session=${ref.nativeSessionId}`, session, messages, (id) => parts.iterate(id) as Iterable<Row>, children.map(({ id }) => id), builder)
}

/** Read one bounded JSON session produced by `opencode export`. The capture
 * owner supplies its expected native identity and enumerates the whole family. */
export function readOpenCodeSessionExport(text: string, options: { nativeSessionId: string; label?: string }): HarnessSession {
  return foldSessionExport(text, parse(text), options, 'full').build()
}

async function readExportText(path: string, signal?: AbortSignal): Promise<string> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const bytes = await readHeldSessionFile(handle, BOUND_HARNESS_SESSION_READ_LIMITS.maxFileBytes, signal)
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } finally { await handle.close() }
}

/** An unbound export identifies its own session; the reader checks every message and part against it. */
export async function openCodeSessionFromFile(path: string): Promise<HarnessSession | undefined> {
  const text = await readExportText(path)
  const value = parse(text)
  if (!isRecord(value?.info) || typeof value.info.id !== 'string' || !Array.isArray(value.messages)) return
  return foldSessionExport(text, value, { nativeSessionId: value.info.id, label: path }, 'full').build()
}

function foldSessionExport(text: string, value: Record<string, unknown> | null, options: { nativeSessionId: string; label?: string }, mode: BuildMode): SessionBuilder {
  const info = value?.info
  if (!isRecord(info) || !Array.isArray(value?.messages) || !isRecord(info.time))
    throw new Error('Invalid OpenCode session export')

  const { nativeSessionId, label = `opencode:export:${nativeSessionId}` } = options
  const { id, directory, parentID, time } = info
  const created = count(time.created), updated = count(time.updated)
  if (!nativeSessionId || id !== nativeSessionId || typeof directory !== 'string' || created === null || updated === null ||
      (parentID !== undefined && parentID !== null && typeof parentID !== 'string'))
    throw new Error('OpenCode export does not match the declared native session')

  const messages: Row[] = []
  const parts = new Map<string, Row[]>()
  const partIds = new Set<string>()
  for (const message of value.messages) {
    if (!isRecord(message) || !isRecord(message.info) || !Array.isArray(message.parts))
      throw new Error('Invalid OpenCode exported message')
    const data = message.info
    const messageId = str(data.id)
    const at = isRecord(data.time) ? count(data.time.created) : null
    if (!messageId || parts.has(messageId) || data.sessionID !== id || at === null || (data.role !== 'assistant' && data.role !== 'user'))
      throw new Error('OpenCode export has an unbound or duplicate message')
    messages.push({ id: messageId, time_created: at, data })
    parts.set(messageId, message.parts.map((part: unknown) => {
      if (!isRecord(part) || typeof part.id !== 'string' || !part.id || partIds.has(part.id) ||
          part.sessionID !== id || part.messageID !== messageId || typeof part.type !== 'string')
        throw new Error('OpenCode export has an unbound or duplicate message part')
      partIds.add(part.id)
      return { id: part.id, time_created: null, data: part }
    }))
  }

  const parent = parentID ?? null
  const builder = new SessionBuilder(HARNESS, EXPORT_FORMAT, EVIDENCE[EXPORT_FORMAT].servedModel, mode, id, parent)
  foldRows(label, { id, parent_id: parent, directory, time_created: created, time_updated: updated }, messages,
    (message) => parts.get(message)!, [], builder, { sha256: `sha256:${createHash('sha256').update(text).digest('hex')}`, bytes: Buffer.byteLength(text) })
  return builder
}

/**
 * Fold an OpenCode record stream: `opencode run --format json` lines (`{type, sessionID, part}`), exported
 * messages (`{info, parts}`), and bare message and part records. Each update of a part replaces the
 * earlier one; a part whose message was never recorded belongs to an assistant message of that id.
 */
export function createFold(ref: SessionRef, mode: BuildMode, stats: SourceStats): SessionFold {
  const builder = new SessionBuilder(HARNESS, FORMAT, EVIDENCE[FORMAT].servedModel, mode, ref.nativeSessionId, ref.parentNativeSessionId)
  const messages = new Map<string, Row>()
  const parts = new Map<string, Map<string, Row>>()
  let sessionId: string | null = null
  let directory: string | null = null
  let firstAt: number | null = null
  let streamError: SessionError | null = null

  const addMessage = (data: Record<string, unknown>): void => {
    const id = str(data.id)
    if (id === null) return
    const time = isRecord(data.time) ? count(data.time.created) : null
    const path = isRecord(data.path) ? data.path : {}
    directory ??= str(path.cwd)
    messages.set(id, { id, time_created: time ?? messages.get(id)?.time_created ?? null, data })
  }
  const addPart = (part: Record<string, unknown>, at: number | null): void => {
    const messageId = str(part.messageID)
    if (messageId === null || typeof part.type !== 'string') return
    if (!messages.has(messageId)) messages.set(messageId, { id: messageId, time_created: at, data: { id: messageId, role: 'assistant' } })
    const list = parts.get(messageId) ?? new Map<string, Row>()
    const id = str(part.id) ?? `${messageId}:part:${list.size}`
    list.set(id, { id, time_created: at, data: part })
    parts.set(messageId, list)
  }

  const observe = (record: Record<string, unknown>): void => {
    sessionId ??= str(record.sessionID) ?? (isRecord(record.info) ? str(record.info.sessionID) : null)
    const at = count(record.timestamp)
    if (firstAt === null && at !== null) firstAt = at
    if (record.type === 'error') {
      streamError = errorOf(record.error, isoTime(at)) ?? sessionError('error', 'error', isoTime(at))
    } else if (isRecord(record.part)) {
      addPart(record.part, at)
    } else if (isRecord(record.info) && Array.isArray(record.parts)) {
      addMessage(record.info)
      for (const part of record.parts) if (isRecord(part)) addPart(part, null)
    } else if ((record.role === 'user' || record.role === 'assistant') && typeof record.id === 'string') {
      addMessage(record)
    } else if (typeof record.messageID === 'string') {
      addPart(record, null)
    }
  }

  const finish = (): SessionBuilder => {
    if (sessionId !== null) builder.nativeSessionId = sessionId
    const created = firstAt ?? 0
    foldRows(stats.path, { id: builder.nativeSessionId, parent_id: ref.parentNativeSessionId, directory: directory ?? '', time_created: created, time_updated: created },
      messages.values(), (id) => parts.get(id)?.values() ?? [], [], builder, { sha256: stats.sha256, bytes: stats.bytes })
    if (directory === null) builder.cwd = null
    const error = streamError as SessionError | null
    if (error !== null) {
      builder.modelCall({ id: `${builder.nativeSessionId}:error`, at: error.at, provider: null, servedModel: null, requestedModel: null, usage: null, costUsd: null, stopReason: null, error })
      builder.inferEnding()
    }
    return builder
  }
  return { builder, observe, finish }
}

async function fold(ref: SessionRef, mode: BuildMode, options: ReadOptions): Promise<SessionBuilder> {
  options.signal?.throwIfAborted()
  if (ref.format === EXPORT_FORMAT) {
    const text = await readExportText(ref.path, options.signal)
    const builder = foldSessionExport(text, parse(text), { nativeSessionId: ref.nativeSessionId, label: ref.path }, mode)
    if (ref.truncated) builder.markTruncated(`${ref.path}: the export copy was cut short`)
    return builder
  }
  const builder = new SessionBuilder(HARNESS, FORMAT, EVIDENCE[FORMAT].servedModel, mode, ref.nativeSessionId, ref.parentNativeSessionId)
  await withSqlite(ref.path, (db) => foldSession(db, ref, builder))
  if (ref.truncated) builder.markTruncated(`${ref.path}: the store copy was cut short`)
  return builder
}

export async function opencodeSessionsInStore(path: string, home: string | null, opts: LocateOptions = {}): Promise<SessionRef[]> {
  const [mtime, files] = await Promise.all([mtimeMs(path), sqliteStoreFiles(path)])
  return withSqlite(path, (db) => {
    const query = 'SELECT id, parent_id, directory, time_updated FROM session'
    const rows = (opts.nativeSessionId === undefined
      ? db.prepare(query + ' ORDER BY time_updated DESC').all()
      : db.prepare(query + ' WHERE id = ?').all(opts.nativeSessionId)) as Array<{ id: string; parent_id: string | null; directory: string; time_updated: number }>
    return rows
      .filter((row) => (!opts.cwd || withinPath(row.directory, opts.cwd))
        && (!opts.sinceMs || row.time_updated >= opts.sinceMs))
      .map((row) => ({ harness: HARNESS, format: FORMAT, nativeSessionId: row.id, path, files, home, cwd: row.directory, mtimeMs: row.time_updated || mtime, parentNativeSessionId: row.parent_id }))
  })
}

const reader = foldedReader({ harness: HARNESS, aliases: ['opencode-acp', 'opencode-cli'], format: FORMAT,
  sqlite: {
    matches: has => has('session', 'parent_id') && has('message', 'session_id') && has('part', 'message_id'),
    sessions: (path, opts) => opencodeSessionsInStore(path, null, opts),
  },
}, async (home, opts) => {
  const path = join(home, STORE.root, STORE.files[0])
  try {
    return await opencodeSessionsInStore(path, home, opts)
  } catch (error) {
    if (isMissing(error)) return []
    throw error
  }
}, fold)

export const opencodeReader: HarnessSessionReader = {
  ...reader,
  formats: [FORMAT, EXPORT_FORMAT],
  stores: [STORE, STORES[EXPORT_FORMAT]],
}
