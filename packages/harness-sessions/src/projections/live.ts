import { createHash } from 'node:crypto'
import { constants, closeSync, fstatSync, openSync, readSync, readdirSync, statSync } from 'node:fs'
import type { Dirent, Stats } from 'node:fs'
import { homedir, hostname } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { CLAUDE_CODE_STORES, CODEX_HOME_RULE, codexHomes } from '../stores.js'
import { isMissing } from '../source.js'
import { initialFacts, observe, row, type Facts, type NativeHarness } from './live-records.js'

export interface LiveStore { harness: NativeHarness; root: string }
export interface LiveOptions {
  stores?: readonly LiveStore[]
  since?: number
  now?: number
  place?: string
  /** Session IDs known to the caller, with their current process state. */
  processes?: ReadonlyMap<string, { alive: boolean; observedAt: string; openArgv?: readonly string[] }>
}
export interface AttentionItem {
  schema: 'attention/0'
  id: string
  place: string
  source: 'native-session'
  harness: NativeHarness
  nativeSessionId: string
  parentId: string | null
  waitsOn: { kind: 'owner' } | { kind: 'supervisor'; id: string } | null
  project: string
  cwd: string | null
  title: string | null
  state: Facts['state']
  reason: Facts['reason']
  since: string
  lastHumanAt: string | null
  lastAgentAt: string | null
  summary: string
  actions: Array<{ kind: 'open'; argv: string[] }>
  evidence: { path: string; at: string }
}
interface Entry {
  facts: Facts
  dev: number
  ino: number
  size: number
  mtime: number
  ctime: number
  offset: number
  boundary: string
}
export type LiveCache = Map<string, Entry>
const hot: LiveCache = new Map()
const BLOCK = 128 * 1024

async function defaultStores(): Promise<LiveStore[]> {
  const home = homedir()
  const stores: LiveStore[] = CLAUDE_CODE_STORES.map(s => ({ harness: 'claude-code', root: join(home, s.root) }))
  if (process.env.CLAUDE_CONFIG_DIR) stores.push({ harness: 'claude-code', root: join(process.env.CLAUDE_CONFIG_DIR, 'projects') })
  for (const dir of await codexHomes(home)) {
    for (const name of CODEX_HOME_RULE.sessionDirs) stores.push({ harness: 'codex', root: join(dir, name) })
  }
  return stores
}
function entries(dir: string): Dirent[] {
  try { return readdirSync(dir, { withFileTypes: true }) }
  catch (error) { if (isMissing(error)) return []; throw error }
}
function* sessionFiles(store: LiveStore, dir = resolve(store.root), depth = 0): Generator<string> {
  for (const e of entries(dir)) {
    const path = join(dir, e.name)
    if (e.isDirectory()) {
      if (store.harness === 'claude-code' && depth === 2 && e.name !== 'subagents') continue
      if (store.harness === 'claude-code' && depth === 1 && !/^[\da-f-]{36}$/iu.test(e.name)) continue
      yield* sessionFiles(store, path, depth + 1)
    } else if (e.isFile() && e.name.endsWith('.jsonl') &&
      (store.harness === 'codex' ? e.name.startsWith('rollout-') : depth === 1 || depth >= 3)) yield path
  }
}
function read(fd: number, start: number, length: number): Buffer {
  const buf = Buffer.allocUnsafe(length)
  let n = 0
  while (n < length) {
    const count = readSync(fd, buf, n, length - n, start + n)
    if (!count) break
    n += count
  }
  return buf.subarray(0, n)
}
function decode(bytes: Buffer): Record<string, unknown> {
  try { return row(JSON.parse(bytes.toString('utf8'))) } catch { return {} }
}
/** Reverse complete lines, including the entire record across block boundaries. */
function* reverseLines(fd: number, end: number): Generator<{ start: number; bytes: Buffer }> {
  let pieces: Buffer[] = []
  let pos = end
  while (pos > 0) {
    const start = Math.max(0, pos - BLOCK)
    const buf = read(fd, start, pos - start)
    let right = buf.length
    while (right > 0) {
      const lf = buf.lastIndexOf(10, right - 1)
      if (lf < 0) break
      const part = buf.subarray(lf + 1, right)
      yield { start: start + lf + 1, bytes: pieces.length ? Buffer.concat([part, ...pieces.reverse()]) : part }
      pieces = []
      right = lf
    }
    pieces.push(buf.subarray(0, right))
    pos = start
  }
  yield { start: 0, bytes: Buffer.concat(pieces.reverse()) }
}
function applyRange(fd: number, start: number, end: number, f: Facts, harness: NativeHarness, id: string) {
  let parts: Buffer[] = []
  let offset = start
  for (let pos = start; pos < end;) {
    const buf = read(fd, pos, Math.min(BLOCK, end - pos))
    if (!buf.length) break
    let left = 0
    for (let nl = buf.indexOf(10); nl >= 0; nl = buf.indexOf(10, left)) {
      const part = buf.subarray(left, nl)
      const record = decode(parts.length ? Buffer.concat([...parts, part]) : part)
      observe(f, harness, record, id)
      parts = []
      left = nl + 1
      offset = pos + left
    }
    if (left < buf.length) parts.push(buf.subarray(left))
    pos += buf.length
  }
  return offset
}
function boundary(fd: number, offset: number): string {
  const n = Math.min(32, offset)
  return createHash('sha256').update(read(fd, offset - n, n)).digest('hex')
}
function load(fd: number, s: Stats, old: Entry | undefined, harness: NativeHarness, id: string, child: boolean): Entry {
  let facts = initialFacts(child)
  let start = 0
  if (old && old.dev === s.dev && old.ino === s.ino && s.size > old.size && boundary(fd, old.offset) === old.boundary) {
    facts = structuredClone(old.facts)
    start = old.offset
  } else {
    // The header identifies child rollouts even when the latest prompt is far from byte zero.
    const head = read(fd, 0, Math.min(s.size, BLOCK))
    const nl = head.indexOf(10)
    if (nl >= 0) observe(facts, harness, decode(head.subarray(0, nl)), id)
    // Start at the newest genuine input with enough history for all displayed fields.
    // On first observation only, look further back if a long turn spans many blocks.
    const found = { ...initialFacts(facts.child), forkAt: facts.forkAt, cwd: facts.cwd }
    let haveHuman = facts.child
    for (const line of s.size > BLOCK ? reverseLines(fd, s.size) : []) {
      if (line.start + line.bytes.length === s.size) continue // uncommitted last line
      found.lastHumanAt = null
      const record = decode(line.bytes)
      observe(found, harness, record, id)
      haveHuman ||= found.lastHumanAt !== null
      if (haveHuman && found.summary && (found.cwd || facts.cwd) && line.start <= s.size - BLOCK &&
          (harness === 'codex'
            ? record.type === 'event_msg' && row(record.payload).type === 'task_started'
            : found.child || found.lastHumanAt)) {
        start = line.start
        break
      }
    }
  }
  const offset = applyRange(fd, start, s.size, facts, harness, id)
  return { facts, offset, dev: s.dev, ino: s.ino, size: s.size, mtime: s.mtimeMs, ctime: s.ctimeMs, boundary: boundary(fd, offset) }
}
export async function projectLiveSessions(options: LiveOptions, cache: LiveCache): Promise<AttentionItem[]> {
  const now = options.now ?? Date.now()
  const since = options.since ?? now - 7200000
  const place = options.place ?? (process.platform === 'darwin' ? 'mac' : hostname().toLowerCase())
  const result = new Map<string, AttentionItem>()
  const seen = new Set<string>()
  for (const store of options.stores ?? await defaultStores()) {
    for (const path of sessionFiles(store)) {
      try {
        let s = statSync(path)
        if (s.mtimeMs < since || seen.has(path)) continue
        seen.add(path)
        const child = store.harness === 'claude-code' && path.includes('/subagents/')
        const name = basename(path, '.jsonl')
        const id = child ? name.replace(/^agent-/u, '') : store.harness === 'codex' ? name.match(/[\da-f-]{36}$/iu)?.[0] ?? name : name
        let entry = cache.get(path)
        if (!entry || entry.dev !== s.dev || entry.ino !== s.ino || entry.size !== s.size || entry.mtime !== s.mtimeMs || entry.ctime !== s.ctimeMs) {
          const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
          try {
            s = fstatSync(fd)
            if (!s.isFile()) continue
            entry = load(fd, s, entry, store.harness, id, child)
            cache.set(path, entry)
          } finally { closeSync(fd) }
        }
        const f = entry.facts
        const at = f.evidenceAt ?? new Date(s.mtimeMs).toISOString()
        const pending = f.pendingQuestions[0]
        const processInfo = options.processes?.get(id)
        const gone = processInfo?.alive === false && !['limited', 'failed', 'done'].includes(f.state)
        const recent = !f.since && now - s.mtimeMs < 30000
        const prefix = [place, 'native-session', store.harness].join(':')
        const parent = child ? path.split('/subagents/')[0]!.split('/').at(-1) : f.parentId
        const parentId = parent ? prefix + ':' + parent : null
        const state = gone ? 'idle' : pending ? 'needs-you' : recent ? 'working' : f.state
        let waitsOn: AttentionItem['waitsOn'] = null
        if (state === 'needs-you') {
          if (parentId) waitsOn = { kind: 'supervisor', id: parentId }
          else if (!f.child && f.lastHumanAt) waitsOn = { kind: 'owner' }
        }
        const item: AttentionItem = {
          schema: 'attention/0', id: prefix + ':' + id, place, source: 'native-session',
          harness: store.harness, nativeSessionId: id,
          parentId, waitsOn,
          cwd: f.cwd, project: f.cwd ? basename(f.cwd) : '', title: null,
          state,
          reason: gone ? 'stopped' : pending ? 'question' : f.reason,
          since: gone ? processInfo.observedAt : pending?.at ?? f.since ?? at, lastHumanAt: f.lastHumanAt, lastAgentAt: f.lastAgentAt, summary: !gone && pending ? pending.text : f.summary,
          actions: processInfo?.alive && processInfo.openArgv?.length ? [{ kind: 'open', argv: [...processInfo.openArgv] }] : [],
          evidence: { path, at: gone ? processInfo.observedAt : pending?.at ?? at },
        }
        const prior = result.get(item.id)
        if (!prior || s.mtimeMs > cache.get(prior.evidence.path)!.mtime) result.set(item.id, item)
      } catch (error) { if (!isMissing(error)) throw error }
    }
  }
  for (const path of cache.keys()) if (!seen.has(path)) cache.delete(path)
  return [...result.values()].sort((a, b) => a.id.localeCompare(b.id))
}
export function liveSessions(options: LiveOptions = {}): Promise<AttentionItem[]> {
  return projectLiveSessions(options, hot)
}
