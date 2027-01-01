import { join } from 'node:path'
import { glob } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { HistoryMessage } from './continue-history.js'

export function codexHistoryItems(history: HistoryMessage[]) {
  const items: object[] = []
  for (const message of history) {
    let content: { type: string; text: string }[] = []
    const flush = () => {
      if (content.length) items.push({ type: 'message', role: message.role, content })
      content = []
    }
    for (const part of message.parts) {
      if (part.type === 'text') {
        content.push({ type: message.role === 'assistant' ? 'output_text' : 'input_text', text: part.text })
      } else {
        flush()
        if (part.type === 'call') {
          items.push({ type: 'function_call', call_id: part.id, name: part.name, arguments: JSON.stringify(part.input) })
        } else {
          items.push({ type: 'function_call_output', call_id: part.id, output: part.isError ? 'Error: ' + part.text : part.text })
        }
      }
    }
    flush()
  }
  return items
}

/** Allocate and inject through the app-server used by Codex. Never starts a model turn. */
export async function writeCodexHistory<T>(
  home: string, configDir: string, cwd: string, history: HistoryMessage[], model: string | undefined,
  beforeWrite: (id: string) => () => T,
): Promise<{ sessionId: string; transfer: T }> {
  const env: NodeJS.ProcessEnv = { HOME: home, PATH: process.env.PATH }
  if (configDir !== join(home, '.codex')) env.CODEX_HOME = configDir
  const child = spawn('codex', ['app-server', '--listen', 'stdio://'], {
    cwd, env, stdio: ['pipe', 'pipe', 'ignore'],
  })
  const finished = new Promise<void>(resolve => child.once('close', () => resolve()))
  let failure: Error | undefined
  let pending: { id: number; resolve(result: Record<string, unknown>): void; reject(error: Error): void } | undefined
  const fail = (error: Error) => { failure = error; pending?.reject(error) }
  child.once('error', () => fail(new Error('Could not start codex app-server')))
  child.once('exit', () => fail(new Error('Codex exited before acknowledging native history')))
  child.stdin.on('error', () => fail(new Error('Codex input closed')))
  const lines = createInterface({ input: child.stdout })
  const send = (value: object) => child.stdin.write(JSON.stringify(value) + '\n')
  lines.on('line', (line: string) => {
    try {
      const msg = JSON.parse(line)
      if (msg.method && msg.id !== undefined) {
        send({ id: msg.id, error: { code: -32601, message: 'No interactive request during history import' } })
      } else if (pending && msg.id === pending.id) {
        if (msg.error || !msg.result || typeof msg.result !== 'object') fail(new Error('Codex rejected the native history request'))
        else pending.resolve(msg.result)
      }
    } catch { fail(new Error('Invalid Codex app-server response')) }
  })
  let sequence = 0
  async function rpc(method: string, params: object) {
    if (failure) throw failure
    const id = ++sequence
    const timer = setTimeout(() => fail(new Error('Codex timed out during ' + method)), 30_000)
    try {
      return await new Promise<Record<string, unknown>>((resolve, reject) => {
        pending = { id, resolve, reject }
        send({ id, method, params })
      })
    } finally { clearTimeout(timer); pending = undefined }
  }
  let allocated: { id: string; path?: string } | undefined
  try {
    await rpc('initialize', { clientInfo: { name: 'harness-sessions', version: '1' } })
    send({ method: 'initialized', params: {} })
    const { thread } = await rpc('thread/start', { cwd, model, approvalPolicy: 'never', sandbox: 'read-only', ephemeral: false })
    if (!thread || typeof thread !== 'object' || !('id' in thread) || typeof thread.id !== 'string' ||
      !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(thread.id)) throw new Error('Codex did not identify the new thread')
    allocated = { id: thread.id, path: 'path' in thread && typeof thread.path === 'string' ? thread.path : undefined }
    const prepared = beforeWrite(thread.id)
    await rpc('thread/inject_items', { threadId: thread.id, items: codexHistoryItems(history) })
    return { sessionId: thread.id, transfer: prepared() }
  } catch (error) {
    if (!allocated) throw error
    const store = join(configDir, 'sessions')
    let path = allocated.path
    if (!path) {
      try {
        for await (const file of glob('*/*/*/rollout-*-' + allocated.id + '.jsonl', { cwd: store })) {
          path = join(store, file)
          break
        }
      } catch { /* The app-server may have allocated the ID without persisting a rollout. */ }
    }
    const location = path || ('session store ' + store + ' (rollout path unconfirmed)')
    throw new Error('Codex continuation failed after allocating ' + allocated.id + ' at ' + location, { cause: error })
  } finally {
    lines.close()
    child.stdin.end()
    child.kill()
    const kill = setTimeout(() => child.kill('SIGKILL'), 2_000)
    try { await finished } finally { clearTimeout(kill) }
  }
}
