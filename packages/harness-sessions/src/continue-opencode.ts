import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { HistoryMessage, HistoryPart } from './continue-history.js'

const execute = promisify(execFile)

export function openCodeModel(model: string) {
  const slash = model.indexOf('/')
  if (slash < 1 || slash === model.length - 1) throw new Error('OpenCode needs --model provider/model')
  return { providerID: model.slice(0, slash), modelID: model.slice(slash + 1) }
}

// OpenCode v1 messages bind a completed tool's input and output to one assistant part.
function exportDocument(history: HistoryMessage[], sessionID: string, cwd: string, model: string) {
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

export async function writeOpenCodeHistory(
  env: Record<string, string>, cwd: string, sessionID: string, history: HistoryMessage[], model: string,
) {
  const document = exportDocument(history, sessionID, cwd, model)
  const directory = await mkdtemp(join(tmpdir(), 'opencode-import-'))
  try {
    const file = join(directory, 'session.json')
    await writeFile(file, JSON.stringify(document), { flag: 'wx', mode: 0o600 })
    const { stdout, stderr } = await execute('opencode', ['import', file], {
      cwd, env: { PATH: process.env.PATH, ...env, OPENCODE_DISABLE_AUTOUPDATE: '1' },
      timeout: 60_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024,
    }).catch(() => { throw new Error('OpenCode import failed for ' + sessionID + ' under ' + env.XDG_DATA_HOME) })
    if (!(stdout + '\n' + stderr).split(/\r?\n/u).some(line => line.trim() === 'Imported session: ' + sessionID)) {
      throw new Error('OpenCode did not acknowledge ' + sessionID + ' under ' + env.XDG_DATA_HOME)
    }
  } finally { await rm(directory, { recursive: true, force: true }) }
}
