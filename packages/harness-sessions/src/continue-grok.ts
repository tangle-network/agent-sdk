import { readdir, rm, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { isMissing } from './source.js'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { isDeepStrictEqual } from 'node:util'
import { isRecord } from '@tangle-network/agent-core'
import type { HistoryMessage } from './continue-history.js'

function grokUpdates(history: HistoryMessage[], sessionId: string) {
  const updates = []
  for (const message of history) {
    const timestamp = Math.floor(Date.parse(message.at ?? new Date().toISOString()) / 1000)
    if (!Number.isSafeInteger(timestamp) || timestamp < 0) throw new Error('Invalid source timestamp for Grok')
    const envelope = (update: object) => ({ timestamp, method: 'session/update', params: { sessionId, update } })
    // Grok otherwise coalesces consecutive messages of one role. A hostTurn chunk
    // flushes the previous message without inserting text into model history.
    if (updates.length) updates.push(envelope({ sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: '' }, _meta: { hostTurn: true } }))
    for (const part of message.parts) {
      if (part.type === 'text') {
        updates.push(envelope({ sessionUpdate: message.role === 'user' ? 'user_message_chunk' : 'agent_message_chunk',
          content: part }))
      } else if (part.type === 'call') {
        updates.push(envelope({ sessionUpdate: 'tool_call', toolCallId: part.id, title: part.name,
          kind: 'other', status: 'in_progress', rawInput: part.input }))
      } else {
        const text = part.isError ? 'Error: ' + part.text : part.text
        updates.push(envelope({ sessionUpdate: 'tool_call_update', toolCallId: part.id,
          status: part.isError ? 'failed' : 'completed',
          content: [{ type: 'content', content: { type: 'text', text } }] }))
      }
    }
  }
  return updates
}

export function planGrokHistory(home: string, configDir: string, cwd: string, sessionId: string,
  history: HistoryMessage[], model?: string) {
  const updates = grokUpdates(history, sessionId)
  return (signal: AbortSignal) => writeGrokHistory(home, configDir, cwd, sessionId, updates, signal, model)
}

async function sessionDirectories(configDir: string, sessionId: string) {
  const sessions = join(configDir, 'sessions')
  const buckets = await readdir(sessions, { withFileTypes: true }).catch(error => {
    if (isMissing(error)) return []
    throw error
  })
  const paths: string[] = []
  for (const bucket of buckets) {
    if (!bucket.isDirectory()) continue
    const path = join(sessions, bucket.name, sessionId)
    try { await lstat(path); paths.push(path) } catch (error) { if (!isMissing(error)) throw error }
  }
  return paths
}

async function writeGrokHistory(home: string, configDir: string, cwd: string, sessionId: string,
  updates: ReturnType<typeof grokUpdates>, signal: AbortSignal, model?: string) {
  if ((await sessionDirectories(configDir, sessionId)).length) throw new Error('Grok session already exists')
  let attempted = false
  let complete = false
  const child = spawn('grok', ['agent', 'stdio'], { cwd, signal, killSignal: 'SIGKILL', stdio: ['pipe', 'pipe', 'ignore'],
    env: { PATH: process.env.PATH, HOME: home, GROK_HOME: configDir, GROK_DISABLE_AUTOUPDATER: '1' } })
  const closed = new Promise<void>(resolve => child.once('close', () => resolve()))
  let failure: Error | undefined
  child.once('error', () => { failure = new Error('Could not start grok agent stdio. Check that grok is on PATH') })
  child.stdin.on('error', () => { failure ??= new Error('Grok closed its import input'); child.kill() })
  const reader = createInterface({ input: child.stdout })
  const lines = reader[Symbol.asyncIterator]()
  let sequence = 0
  const send = (packet: object) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...packet }) + '\n')
  async function rpc(method: string, params: object): Promise<Record<string, unknown>> {
    if (failure) throw failure
    const id = ++sequence
    const timeout = setTimeout(() => { failure = new Error('Grok timed out during ' + method); child.kill('SIGKILL') }, 30_000)
    try {
      send({ id, method, params })
      for (;;) {
        const line = await lines.next()
        if (line.done) throw failure ?? new Error('Grok exited during ' + method)
        let message: unknown
        try { message = JSON.parse(line.value) } catch { throw new Error('Grok returned malformed JSON') }
        if (!isRecord(message) || message.jsonrpc !== '2.0') throw new Error('Invalid Grok ACP response')
        if (message.method !== undefined) {
          if (message.id !== undefined) send({ id: message.id, error: { code: -32601, message: 'Unsupported client method' } })
          continue
        }
        if (message.id !== id || message.error || !isRecord(message.result)) {
          throw new Error('Grok did not acknowledge ' + method + '. Use a Grok build supporting native session import')
        }
        return message.result
      }
    } finally { clearTimeout(timeout) }
  }
  try {
    const init = await rpc('initialize', { protocolVersion: 1, clientCapabilities: {} })
    const state = isRecord(init._meta) ? init._meta.modelState : undefined
    const selected = model ?? (isRecord(state) ? state.currentModelId : undefined)
    if (typeof selected !== 'string' || !selected.trim()) throw new Error('Grok supplied no default model. Repeat with --model')
    const now = new Date().toISOString()
    const summary = { info: { id: sessionId, cwd }, created_at: now, updated_at: now, current_model_id: selected,
      session_summary: 'Continued session', num_messages: updates.length }
    const target = { sessionId, cwd }
    attempted = true
    const result = await rpc('_x.ai/session/import', { ...target, state: { summary }, updates })
    if (result.imported === false) attempted = false
    if (result.imported !== true) throw new Error('Grok did not create the requested session')
    for (let offset = 0; offset < updates.length; offset += 64) {
      const page = await rpc('_x.ai/session/updates', { ...target, offset, limit: 64 })
      if (page.totalCount !== updates.length || !isDeepStrictEqual(page.updates, updates.slice(offset, offset + 64))) {
        throw new Error('Grok import readback differs for session ' + sessionId)
      }
    }
    signal.throwIfAborted()
    complete = true
  } finally {
    reader.close()
    child.stdin.end()
    child.kill()
    const timeout = setTimeout(() => child.kill('SIGKILL'), 2000)
    try { await closed } finally { clearTimeout(timeout) }
    // Import can persist a partial directory before replying; stop the writer first.
    if (attempted && (!complete || signal.aborted)) {
      for (const path of await sessionDirectories(configDir, sessionId)) await rm(path, { recursive: true, force: true })
    }
    signal.throwIfAborted()
  }
}
