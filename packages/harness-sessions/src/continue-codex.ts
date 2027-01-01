import { basename, isAbsolute, join, relative, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { isDeepStrictEqual } from 'node:util'
import { publishSessionFile } from './continue-file.js'
import { glob, lstat, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { isRecord } from '@tangle-network/agent-core'
import { parse, stringify } from 'smol-toml'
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

async function readSettings(directory: string, signal: AbortSignal) {
  const config = join(directory, 'config.toml')
  const entry = await lstat(config).catch(error => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (!entry) return undefined
  const path = await realpath(config)
  if (basename(path).toLowerCase() === 'auth.json' || !(await stat(path)).isFile()) {
    throw new Error('Codex needs a regular configuration file')
  }
  const text = await readFile(path, { encoding: 'utf8', signal })
  try {
    const config = parse(text)
    // Keep the selected model and session settings in the staging home. An
    // import opens a thread, which also initializes configured extensions.
    delete config.mcp_servers
    delete config.plugins
    delete config.hooks
    delete config.notify
    return stringify(config)
  } catch { throw new Error('Could not read Codex configuration for the import') }
}

/** The server can create a thread before it identifies it to the caller. Keep even
 * that state in a disposable home, then publish only its acknowledged rollout. */
export async function planCodexHistory(configDir: string, cwd: string, history: HistoryMessage[], signal: AbortSignal, model?: string) {
  const items = codexHistoryItems(history)
  const settings = await readSettings(configDir, signal)
  return async () => {
    const home = await mkdtemp(join(tmpdir(), 'codex-import-'))
    let rollout: { sessionId: string; path: string; content: Buffer }
    try {
      if (settings !== undefined) await writeFile(join(home, 'config.toml'), settings, { flag: 'wx', mode: 0o600, signal })
      signal.throwIfAborted()
      const { sessionId, path } = await inject(home, cwd, items, signal, model)
      const store = await realpath(join(home, 'sessions'))
      const paths: string[] = []
      if (path) paths.push(relative(store, await realpath(path)))
      else for await (const file of glob('*/*/*/rollout-*-' + sessionId + '.jsonl', { cwd: store })) paths.push(file)
      if (paths.length !== 1 || isAbsolute(paths[0]) || paths[0].split(sep).includes('..') ||
          !paths[0].endsWith('.jsonl')) throw new Error('Codex did not persist the imported rollout')
      const content = await readFile(join(store, paths[0]))
      let index = 0
      for (const line of content.toString('utf8').trimEnd().split('\n')) {
        const row = JSON.parse(line)
        const item = items[index]
        if (item && row.type === 'response_item' && row.payload &&
            Object.entries(item).every(([key, value]) => isDeepStrictEqual(row.payload[key], value))) index++
      }
      if (index !== items.length) throw new Error('Codex did not persist the complete native history')
      rollout = { sessionId, path: paths[0], content }
    } finally { await rm(home, { recursive: true, force: true }) }
    await publishSessionFile(join(configDir, 'sessions', rollout.path), rollout.content, signal)
    return rollout.sessionId
  }
}

async function inject(home: string, cwd: string, items: object[], signal: AbortSignal, model?: string) {
  const env = { HOME: home, CODEX_HOME: home, PATH: process.env.PATH }
  const child = spawn('codex', ['app-server', '--listen', 'stdio://'], {
    cwd, env, signal, killSignal: 'SIGKILL', stdio: ['pipe', 'pipe', 'ignore'],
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
  try {
    await rpc('initialize', { clientInfo: { name: 'harness-sessions', version: '1' } })
    send({ method: 'initialized', params: {} })
    const effective = await rpc('config/read', { cwd, includeLayers: false })
    if (!isRecord(effective.config)) throw new Error('Codex did not return the workspace configuration')
    const servers = effective.config.mcp_servers
    if (servers != null && !isRecord(servers)) throw new Error('Invalid Codex workspace server configuration')
    const config = servers && {
      mcp_servers: Object.fromEntries(Object.keys(servers).map(name => [name, { enabled: false }])),
    }
    const { thread } = await rpc('thread/start', { cwd, model, ephemeral: false, config })
    if (!thread || typeof thread !== 'object' || !('id' in thread) || typeof thread.id !== 'string' ||
      !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(thread.id)) throw new Error('Codex did not identify the new thread')
    for (let start = 0; start < items.length; start += 64) {
      await rpc('thread/inject_items', { threadId: thread.id, items: items.slice(start, start + 64) })
    }
    return { sessionId: thread.id, path: 'path' in thread && typeof thread.path === 'string' ? thread.path : undefined }
  } finally {
    lines.close()
    child.stdin.end()
    child.kill()
    const kill = setTimeout(() => child.kill('SIGKILL'), 2_000)
    try { await finished } finally { clearTimeout(kill) }
  }
}
