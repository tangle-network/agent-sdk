import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import type { HistoryMessage, HistoryPart } from './continue-history.js'

const execute = promisify(execFile)

export function openCodeModel(model: string) {
  const slash = model.indexOf('/')
  if (slash < 1 || slash === model.length - 1) throw new Error('OpenCode needs --model provider/model')
  return { providerID: model.slice(0, slash), modelID: model.slice(slash + 1) }
}

// OpenCode v1 messages bind a completed tool's input and output to one assistant part.
export function openCodeDocument(history: HistoryMessage[], sessionID: string, cwd: string, model: string) {
  const route = openCodeModel(model)
  const results = new Map<string, { part: Extract<HistoryPart, { type: 'result' }>; at: string | null }>()
  for (const message of history) {
    for (const part of message.parts) {
      if (part.type !== 'result') continue
      if (results.has(part.id)) throw new Error('Duplicate OpenCode tool result ID')
      results.set(part.id, { part, at: message.at })
    }
  }

  const messages = []
  let parentID: string | undefined
  let updated = 0
  const sessionKey = sessionID.slice(4)
  for (const [index, message] of history.entries()) {
    const content = message.parts.filter(part => part.type !== 'result')
    if (!content.length) continue
    const stamp = Date.parse(message.at ?? '')
    const created = Math.max(updated, Number.isFinite(stamp) ? stamp : updated || Date.now())
    updated = created
    const suffix = sessionKey + index.toString(16).padStart(8, '0')
    const id = 'msg_' + suffix
    const parts = content.map((part, i) => {
      const base = { id: 'prt_' + suffix + i.toString(16).padStart(8, '0'), messageID: id, sessionID }
      if (part.type === 'text') return { ...base, ...part }
      const result = results.get(part.id)
      if (!result) throw new Error('OpenCode tool call has no selected result')
      results.delete(part.id)
      const ended = Date.parse(result.at ?? '')
      const time = { start: created, end: Number.isFinite(ended) ? Math.max(created, ended) : created }
      const state = result.part.isError
        ? { status: 'error', input: part.input, error: result.part.text, time }
        : { status: 'completed', input: part.input, output: result.part.text, title: part.name, metadata: {}, time }
      return { ...base, type: 'tool', tool: part.name, callID: part.id, state }
    })
    const base = { id, sessionID, role: message.role, agent: 'build' }
    if (message.role === 'user') {
      messages.push({ info: { ...base, model: route, time: { created } }, parts })
      parentID = id
    } else {
      if (!parentID) throw new Error('OpenCode needs a user message before the first assistant message')
      messages.push({ info: { ...base, ...route, parentID, mode: 'build', path: { cwd, root: cwd },
        time: { created, completed: created }, finish: content.some(part => part.type === 'call') ? 'tool-calls' : 'stop',
        cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } }, parts })
    }
  }
  if (results.size || !messages.length) throw new Error('OpenCode needs a complete, nonempty history')
  return {
    info: { id: sessionID, slug: 'continued', projectID: 'global', directory: cwd,
      title: 'Continued session', version: '1.19.6', agent: 'build', model: { id: route.modelID, providerID: route.providerID },
      time: { created: messages[0].info.time.created, updated } },
    messages,
  }
}

export function planOpenCodeHistory(
  env: Record<string, string>, cwd: string, sessionID: string, history: HistoryMessage[], model: string,
) {
  const document = openCodeDocument(history, sessionID, cwd, model)
  const content = JSON.stringify(document)
  const messages = document.messages.length
  const parts = document.messages.reduce((total, message) => total + message.parts.length, 0)
  return (signal: AbortSignal) => importDocument(env, cwd, sessionID, content, messages, parts, signal)
}

async function importDocument(env: Record<string, string>, cwd: string, sessionID: string, content: string,
  messages: number, parts: number, signal: AbortSignal) {
  const { DatabaseSync } = await import('node:sqlite')
  const cli = async (args: string[], database?: string) => {
    signal.throwIfAborted()
    const running = execute('opencode', args, {
      cwd, env: { PATH: process.env.PATH, ...env, OPENCODE_DISABLE_AUTOUPDATE: '1', ...(database && { OPENCODE_DB: database }) },
      timeout: 60_000, signal, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024,
    })
    const closed = new Promise<void>(resolve => running.child.once('close', () => resolve()))
    try { return await running } catch { throw new Error('OpenCode could not complete ' + args[0]) }
    finally { await closed }
  }
  const directory = await mkdtemp(join(tmpdir(), 'opencode-import-'))
  let destination: InstanceType<typeof DatabaseSync> | undefined
  try {
    const staged = join(directory, 'stage.db')
    if ((await cli(['db', 'path'], staged)).stdout.trim() !== staged) throw new Error('OpenCode needs isolated database support')
    const file = join(directory, 'session.json')
    await writeFile(file, content, { flag: 'wx', mode: 0o600 })
    const { stdout, stderr } = await cli(['import', file], staged)
    if (!(stdout + '\n' + stderr).split(/\r?\n/u).some(line => line.trim() === 'Imported session: ' + sessionID)) {
      throw new Error('OpenCode did not acknowledge the staged import')
    }

    // Let the same binary create/migrate the selected store. The importer itself
    // commits one row at a time, so publish its native rows in one SQLite transaction.
    const target = (await cli(['db', 'path'])).stdout.trim()
    if (!isAbsolute(target) || target === staged) throw new Error('OpenCode needs a persistent destination database')
    await cli(['db', 'SELECT 1'])
    destination = new DatabaseSync(target)
    destination.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; BEGIN IMMEDIATE')
    const source = new DatabaseSync(staged, { readOnly: true })
    try {
      for (const [table, predicate, expected] of [
        ['project', 'id IN (SELECT project_id FROM session WHERE id=?)', 1],
        ['session', 'id=?', 1], ['message', 'session_id=?', messages], ['part', 'session_id=?', parts],
      ] as const) {
        const columns = source.prepare('PRAGMA table_info(' + table + ')').all().map(row => String(row.name))
        const names = columns.map(name => '"' + name.replaceAll('"', '""') + '"').join(',')
        const insert = destination.prepare('INSERT INTO ' + table + '(' + names + ') VALUES (' +
          columns.map(() => '?').join(',') + ')' + (table === 'project' ? ' ON CONFLICT(id) DO NOTHING' : ''))
        let count = 0
        for (const row of source.prepare('SELECT * FROM ' + table + ' WHERE ' + predicate).iterate(sessionID)) {
          insert.run(...columns.map(name => row[name]))
          count++
        }
        if (count !== expected) throw new Error('Incomplete OpenCode import in ' + table)
      }
    } finally { source.close() }
    await rm(directory, { recursive: true, force: true })
    signal.throwIfAborted()
    destination.exec('COMMIT')
  } catch (error) {
    await rm(directory, { recursive: true, force: true })
    throw error
  } finally {
    // Closing an uncommitted SQLite transaction rolls back all four tables.
    destination?.close()
  }
}
