import { constants, type Stats } from 'node:fs'
import { open, readdir, stat } from 'node:fs/promises'
import { availableParallelism, homedir, hostname } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import { CLAUDE_CODE_STORES, CODEX_HOME_RULE, codexHomes, mapLimit, LOCATE_READS } from '../stores.js'
import { isMissing } from '../source.js'
import { CodexHistory } from './live-codex-index.js'
import { row, type Facts, type NativeHarness } from './live-records.js'
import { fleetSupervisor } from './live-input.js'
import { nativeIdentity, readLog, type Entry, type LogFile } from './live-file.js'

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
export type LiveCache = Map<string, Entry>
const hot: LiveCache = new Map()


async function defaultStores(): Promise<LiveStore[]> {
  const home = homedir()
  const stores: LiveStore[] = CLAUDE_CODE_STORES.map(s => ({ harness: 'claude-code', root: join(home, s.root) }))
  if (process.env.CLAUDE_CONFIG_DIR) stores.push({ harness: 'claude-code', root: join(process.env.CLAUDE_CONFIG_DIR, 'projects') })
  for (const dir of await codexHomes(home)) {
    for (const name of CODEX_HOME_RULE.sessionDirs) stores.push({ harness: 'codex', root: join(dir, name) })
  }
  return stores
}
function optionalMetadata(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException)?.code
  return isMissing(error) || code === 'EACCES' || code === 'EPERM' || code === 'ELOOP'
}

/** Claude's native process records bind the session UUID to its named tmux
 * pane. A resumed lane can have this binding even with no launch turn in its log. */
async function claudeSupervisors(stores: readonly LiveStore[]) {
  const supervisors = new Map<string, string>()
  for (const root of new Set(stores.filter(s => s.harness === 'claude-code' && basename(s.root) === 'projects')
    .map(s => join(dirname(s.root), 'sessions')))) {
    let files
    try { files = await readdir(root, { withFileTypes: true }) } catch (error) { if (optionalMetadata(error)) continue; throw error }
    await mapLimit(files.filter(f => f.isFile() && /^\d+\.json$/u.test(f.name)), LOCATE_READS, async file => {
      try {
        const fd = await open(join(root, file.name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
        let r
        try {
          const metadata = await fd.stat()
          if (!metadata.isFile() || metadata.size > 128 * 1024) return
          r = row(JSON.parse(await fd.readFile('utf8')))
        } finally { await fd.close() }
        const op = typeof r.tmux === 'string' && /^(op-[\w.-]+):@\d+\.%\d+$/u.exec(r.tmux)?.[1]
        if (op && typeof r.sessionId === 'string' && typeof r.name === 'string' && r.nameSource === 'user' &&
          /^[\w.-]+$/u.test(r.name)) supervisors.set(r.sessionId, fleetSupervisor(op, r.name))
      } catch (error) { if (!(error instanceof SyntaxError) && !optionalMetadata(error)) throw error }
    })
  }
  return supervisors
}
async function recentFiles(stores: readonly LiveStore[], since: number) {
  let dirs = stores.map(store => ({ store, dir: resolve(store.root), depth: 0 }))
  const inspect = (files: { store: LiveStore; path: string }[]) => mapLimit(files, LOCATE_READS, async file => {
    try {
      const s = await stat(file.path)
      if (s.mtimeMs >= since) return { ...file.store, path: file.path, s }
    } catch (error) { if (!isMissing(error)) throw error }
    return null
  })
  const recent: (LogFile & { s: Stats })[] = []
  let pending: ReturnType<typeof inspect> = Promise.resolve([])
  while (dirs.length) {
    const next: typeof dirs = []
    const files: { store: LiveStore; path: string }[] = []
    const listing = mapLimit(dirs, LOCATE_READS, async ({ store, dir, depth }) => {
      try {
        for (const e of await readdir(dir, { withFileTypes: true })) {
          const path = join(dir, e.name)
          if (e.isDirectory()) {
            if (store.harness === 'claude-code' && depth === 2 && e.name !== 'subagents') continue
            if (store.harness === 'claude-code' && depth === 1 && !/^[\da-f-]{36}$/iu.test(e.name)) continue
            next.push({ store, dir: path, depth: depth + 1 })
          } else if (e.isFile() && e.name.endsWith('.jsonl') &&
            (store.harness === 'codex' ? e.name.startsWith('rollout-') : depth === 1 || depth >= 3)) files.push({ store, path })
        }
      } catch (error) { if (!isMissing(error)) throw error }
    })
    // Stat the preceding level while listing this one. Advance both bounded
    // batches together so a deep tree cannot queue unbounded filesystem work.
    const [listed, inspected] = await Promise.allSettled([listing, pending] as const)
    if (listed.status === 'rejected') throw listed.reason
    if (inspected.status === 'rejected') throw inspected.reason
    for (const file of inspected.value) if (file) recent.push(file)
    pending = inspect(files)
    dirs = next
  }
  for (const file of await pending) if (file) recent.push(file)
  return recent
}
/** Workers own their file descriptors and SQLite handles. Each exits after a
 * cold batch and returns only the same reduced facts as the serial reader. */
function readBatch(files: LogFile[], history: CodexHistory): Promise<[string, Entry][]> {
  let w: Worker
  try { w = new Worker(new URL('./live-worker.js', import.meta.url), { workerData: files }) } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ERR_ACCESS_DENIED' && code !== 'ERR_WORKER_INIT_FAILED') throw error
    // A caller may allow file reads while disabling worker threads.
    const entries: [string, Entry][] = []
    for (const file of files) {
      const entry = readLog(file, undefined, history)
      if (entry) entries.push([file.path, entry])
    }
    return Promise.resolve(entries)
  }
  return new Promise((resolve, reject) => {
    let entries: [string, Entry][] | undefined
    w.once('message', value => { entries = value })
    w.once('error', reject)
    w.once('exit', code => {
      if (code === 0 && entries) resolve(entries)
      else reject(new Error('Native log reader exited without a complete batch (code ' + code + ')'))
    })
  })
}

async function readRecent(stores: readonly LiveStore[], since: number, cache: LiveCache, workerLimit: number, registrations?: Promise<Map<string, string>>) {
  const [recent, supervisors] = await Promise.all([recentFiles(stores, since), registrations])
  const files = recent.map(f => ({ ...f, supervisor: supervisors?.get(nativeIdentity(f).id) }))
  const history = new CodexHistory()
  try {
    // Opening workers for incremental appends costs more than reading them.
    // Distribute only large, uncached files, keeping the caller thread busy
    // with the other stores while the independent cold reads run.
    const large = files.filter(f => f.s.size >= 1024 * 1024 && !cache.has(f.path))
      .sort((a, b) => b.s.size - a.s.size)
    const n = large.length >= 4 ? Math.min(workerLimit, large.length) : 0
    const batches = Array.from({ length: n }, (): LogFile[] => [])
    const delegated = new Set<string>()
    for (let i = 0; n && i < large.length; i++) {
      const { path, root, harness, supervisor } = large[i]!
      if (delegated.has(path)) continue
      batches[i % n]!.push({ path, root, harness, supervisor })
      delegated.add(path)
    }
    const workers = Promise.allSettled(batches.map(async batch => readBatch(batch, history)))
    const entries = new Map<string, Entry>()
    try {
      for (const file of files) {
        if (delegated.has(file.path) || entries.has(file.path)) continue
        const old = cache.get(file.path)
        const s = file.s
        const entry = old && old.dev === s.dev && old.ino === s.ino && old.size === s.size &&
          old.mtime === s.mtimeMs && old.ctime === s.ctimeMs ? old : readLog(file, old, history)
        if (entry) entries.set(file.path, entry)
      }
    } finally {
      for (const batch of await workers) {
        if (batch.status === 'rejected') throw batch.reason
        for (const [path, entry] of batch.value) entries.set(path, entry)
      }
    }
    return { files, entries }
  } finally { history.close() }
}
export async function projectLiveSessions(options: LiveOptions, cache: LiveCache): Promise<AttentionItem[]> {
  const now = options.now ?? Date.now()
  const since = options.since ?? now - 7200000
  const place = options.place ?? (process.platform === 'darwin' ? 'mac' : hostname().toLowerCase())
  const result = new Map<string, AttentionItem>()
  const seen = new Set<string>()
  const stores = options.stores ?? await defaultStores()
  // Codex date directories are usually ready before Claude's project and
  // subagent directories. Their independent discovery and replay can overlap.
  const slots = Math.min(6, Math.max(0, availableParallelism() - 1))
  const codexSlots = Math.ceil(slots * 2 / 3)
  const registrations = claudeSupervisors(stores)
  const [codex, claude] = await Promise.allSettled([
    readRecent(stores.filter(s => s.harness === 'codex'), since, cache, codexSlots),
    readRecent(stores.filter(s => s.harness === 'claude-code'), since, cache, slots - codexSlots, registrations),
  ] as const)
  if (codex.status === 'rejected') throw codex.reason
  if (claude.status === 'rejected') throw claude.reason
  const files = [...codex.value.files, ...claude.value.files]
  const entries = new Map([...codex.value.entries, ...claude.value.entries])
  for (const store of files) {
    const path = store.path
    if (seen.has(path)) continue
    const entry = entries.get(path)
    if (!entry || entry.mtime < since) continue
    seen.add(path)
    cache.set(path, entry)
    const { child, id } = nativeIdentity(store)
    const f = entry.facts
    f.supervisor = store.supervisor ?? f.supervisor
    const at = f.evidenceAt ?? new Date(entry.mtime).toISOString()
    const pending = f.pendingQuestions[0]
    const processInfo = options.processes?.get(id)
    const gone = processInfo?.alive === false && !['limited', 'failed', 'done'].includes(f.state)
    const recent = !f.since && now - entry.mtime < 30000
    const prefix = [place, 'native-session', store.harness].join(':')
    const parent = child ? path.split('/subagents/')[0]!.split('/').at(-1) : f.parentId
    const parentId = parent ? prefix + ':' + parent : null
    const state = gone ? 'idle' : pending ? 'needs-you' : recent ? 'working' : f.state
    let waitsOn: AttentionItem['waitsOn'] = null
    if (state === 'needs-you' || (state === 'idle' && !gone && f.reason === 'turn-ended')) {
      if (parentId) waitsOn = { kind: 'supervisor', id: parentId }
      else if (f.supervisor) waitsOn = { kind: 'supervisor', id: f.supervisor.endsWith(':operator') ? place + ':fleet-lane:' + f.supervisor : f.supervisor }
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
    if (!prior || entry.mtime > entries.get(prior.evidence.path)!.mtime) result.set(item.id, item)
  }
  for (const path of cache.keys()) if (!seen.has(path)) cache.delete(path)
  return [...result.values()].sort((a, b) => a.id.localeCompare(b.id))
}
export function liveSessions(options: LiveOptions = {}): Promise<AttentionItem[]> {
  return projectLiveSessions(options, hot)
}
