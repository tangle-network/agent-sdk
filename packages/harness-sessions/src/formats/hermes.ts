import { foldedReader } from './fold.js'
import { basename, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { SessionBuilder, count, httpStatusIn, str, usageOrNull, type BuildMode } from '../builder.js'
import type { HarnessSessionReader, SessionEnding, SessionRef } from '../schema.js'
import { sqliteStoreFiles, withSqlite } from '../source.js'
import { EVIDENCE, STORES, mtimeMs, walkFiles } from '../stores.js'

const FORMAT = 'hermes.state-sqlite' as const
const STORE = STORES[FORMAT]
const HARNESS = 'hermes'

function callsOf(raw: unknown): { id: string; name: string; input: unknown }[] {
  let value = raw
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw) } catch { return [] }
  }
  if (!Array.isArray(value)) return []
  return value.flatMap((call) => {
    if (!call || typeof call !== 'object') return []
    const row = call as { id?: unknown; name?: unknown; arguments?: unknown; function?: { name?: unknown; arguments?: unknown } }
    const fn = row.function
    const id = str(row.id)
    const name = str(row.name) ?? str(fn?.name)
    if (!id || !name) return []
    return [{ id, name, input: row.arguments ?? fn?.arguments ?? null }]
  })
}

function failedTurnDetail(metadata: string | null): string | null {
  if (!metadata) return null
  try { return str(JSON.parse(metadata)?.error) || null } catch { return null }
}

function readDb(db: DatabaseSync, sessionId: string, builder: SessionBuilder): void {
  const session = db.prepare('SELECT model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, started_at FROM sessions WHERE id = ?').get(sessionId) as { model: string | null; input_tokens: number | null; output_tokens: number | null; cache_read_tokens: number | null; cache_write_tokens: number | null; started_at: number | null } | undefined
  const at = session ? builder.seen(session.started_at ? session.started_at * 1000 : null) : null
  const usage = session ? usageOrNull({ input: count(session.input_tokens), output: count(session.output_tokens), reasoning: null, cacheRead: count(session.cache_read_tokens), cacheWrite: count(session.cache_write_tokens) }) : null
  const model = session ? str(session.model) : null
  // Older stores predate Hermes' display-only failed_turn marker.
  const columns = new Set(db.prepare('PRAGMA table_info(messages)').all().map(column => column.name))
  const displayKind = columns.has('display_kind') ? 'display_kind' : 'NULL AS display_kind'
  const metadata = columns.has('display_metadata') ? 'display_metadata' : 'NULL AS display_metadata'
  const rows = db.prepare(`
    SELECT id, role, content, tool_call_id, tool_calls, timestamp, ${displayKind}, ${metadata}
    FROM messages WHERE session_id = ? ORDER BY id
  `).all(sessionId) as {
    id: number; role: string; content: string | null; tool_call_id: string | null; tool_calls: string | null
    display_kind: string | null; display_metadata: string | null; timestamp: number | null
  }[]
  let ending: SessionEnding | undefined
  let calls = 0
  for (const row of rows) {
    const when = builder.seen(row.timestamp ? row.timestamp * 1000 : null)
    const id = String(row.id)
    // A partial capture can end after the next input or after a tool reply.
    // Neither closes a turn, even if the preceding assistant row included text.
    if (row.role === 'user' || row.role === 'tool') ending = { status: 'open', at: null, error: null }
    if (row.role === 'user' && row.content) builder.message({ id, role: 'user', actor: 'human', at: when, modelCallId: null, parts: [{ type: 'text', text: row.content }] })
    if (row.role === 'assistant') {
      if (row.display_kind === 'failed_turn') {
        const notice = row.content ?? ''
        const detail = failedTurnDetail(row.display_metadata)
        builder.message({
          id, role: 'system', actor: 'injected', source: row.display_kind, at: when, modelCallId: null,
          parts: [{ type: 'text', text: notice }],
        })
        const error = { kind: row.display_kind, message: detail ?? notice, at: when, httpStatus: httpStatusIn(detail) }
        ending = { status: 'error', at: when, error }
        continue
      }
      ending = undefined
      const modelCallId = `${sessionId}:${calls}`
      builder.modelCall({ id: modelCallId, at: when ?? at, provider: null, servedModel: model, requestedModel: model, usage: calls === 0 ? usage : null, costUsd: null, stopReason: null, error: null })
      calls += 1
      for (const call of callsOf(row.tool_calls)) builder.toolCall({ id: call.id, name: call.name, input: call.input, inputText: null, at: when, messageId: id })
      if (row.content) builder.message({ id, role: 'assistant', actor: 'agent', at: when, modelCallId, parts: [{ type: 'text', text: row.content }] })
    }
    if (row.role === 'tool' && row.tool_call_id) builder.toolResult(row.tool_call_id, { output: row.content, text: row.content, isError: false, at: when, messageId: id })
  }
  if (calls === 0) builder.setSessionUsage(usage)
  if (ending) builder.end(ending)
  else builder.inferEnding()
}

async function fold(ref: SessionRef, mode: BuildMode): Promise<SessionBuilder> {
  const builder = new SessionBuilder(HARNESS, FORMAT, EVIDENCE[FORMAT].servedModel, mode, ref.nativeSessionId, ref.parentNativeSessionId)
  await withSqlite(ref.path, (db) => readDb(db, ref.nativeSessionId, builder))
  return builder
}

async function sessionRefs(path: string, nativeSessionId?: string): Promise<SessionRef[]> {
  const [mtime, files] = await Promise.all([mtimeMs(path), sqliteStoreFiles(path)])
  return withSqlite(path, db => {
    const rows = nativeSessionId === undefined ? db.prepare('SELECT id FROM sessions').all() : db.prepare('SELECT id FROM sessions WHERE id = ?').all(nativeSessionId)
    return rows.map(row => ({ harness: HARNESS, format: FORMAT, nativeSessionId: String(row.id), path, files, home: null, cwd: null, mtimeMs: mtime, parentNativeSessionId: null }))
  })
}

export function hermesSessionsInStore(path: string, nativeSessionId?: string): Promise<SessionRef[]> {
  return sessionRefs(path, nativeSessionId).catch(() => [])
}

export const hermesReader: HarnessSessionReader = foldedReader({ harness: HARNESS, aliases: [], format: FORMAT,
  sqlite: {
    matches: has => has('sessions', 'input_tokens') && has('sessions', 'started_at') && has('messages', 'tool_calls') && has('messages', 'session_id'),
    sessions: (path, opts) => sessionRefs(path, opts.nativeSessionId),
  },
}, async (home, opts) => {
  const root = join(home, STORE.root)
  const refs: SessionRef[] = []
  for (const rel of await walkFiles(root)) {
    if (basename(rel) !== 'state.db') continue
    const path = join(root, rel)
    for (const ref of await hermesSessionsInStore(path, opts.nativeSessionId)) refs.push({ ...ref, home })
  }
  return refs
}, fold)
