import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readSync, type Stats } from 'node:fs'
import { basename } from 'node:path'
import { isMissing } from '../source.js'
import { CodexHistory } from './live-codex-index.js'
import { initialFacts, observe, observeIndexedLine, row, type Facts, type NativeHarness } from './live-records.js'

export interface Entry {
  facts: Facts
  dev: number
  ino: number
  size: number
  mtime: number
  ctime: number
  offset: number
  boundary: string
}
export interface LogFile { path: string; root: string; harness: NativeHarness; supervisor?: string | undefined }
export function nativeIdentity(file: LogFile) {
  const child = file.harness === 'claude-code' && file.path.includes('/subagents/')
  const name = basename(file.path, '.jsonl')
  const id = child ? name.replace(/^agent-/u, '') : file.harness === 'codex' ? name.match(/[\da-f-]{36}$/iu)?.[0] ?? name : name
  return { child, id }
}
const BLOCK = 128 * 1024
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

// Native rollouts number each complete record. An ignored compaction can
// span megabytes. Skip it only when a probe finds the next numbered header.
const PROBE_BYTES = 16 * 1024
const ordinalHeader = /^\{"timestamp":"[^"]+","ordinal":(\d+),/u
const recordHeader = Buffer.from('\n{"timestamp":"')
function nextOrdinal(fd: number, from: number, end: number, wanted: number): number | undefined {
  let low = from - 1
  let high = end
  let step = PROBE_BYTES
  let bounded = false
  while (low < high) {
    const pos = bounded ? low + Math.floor((high - low) / 2) : Math.min(low + step, high - 1)
    const buf = read(fd, pos, Math.min(PROBE_BYTES, end - pos))
    const nl = buf.indexOf(recordHeader)
    if (nl !== -1) {
      const match = ordinalHeader.exec(buf.toString('latin1', nl + 1, nl + 100))
      if (!match) return
      const ordinal = Number(match[1])
      if (ordinal === wanted) return pos + nl + 1
      if (ordinal < wanted) return
      high = pos
      bounded = true
    } else {
      low = pos + Math.max(1, buf.length - recordHeader.length)
      step *= 2
    }
    if (bounded && high - low <= PROBE_BYTES) break
  }
  // Search around the last probe. A probe in a second large record
  // can miss the boundary entirely; never advance in that case.
  const pos = Math.max(from - 1, Math.min(low, high) - PROBE_BYTES)
  const buf = read(fd, pos, Math.min(3 * PROBE_BYTES, end - pos))
  for (let nl = buf.indexOf(recordHeader); nl !== -1; nl = buf.indexOf(recordHeader, nl + 1)) {
    if (ordinalHeader.exec(buf.toString('latin1', nl + 1, nl + 100))?.[1] === String(wanted)) return pos + nl + 1
  }
}

// Older unnumbered compactions still use the sequential discard path.
const compactionHeader = /^\{"timestamp":"[^"]+",(?:"ordinal":(\d+),)?"type":"compacted"/u

function applyRange(fd: number, start: number, end: number, f: Facts, harness: NativeHarness, id: string, indexed = false) {
  let parts: Buffer[] = []
  let discard = false
  let offset = start
  const buf = Buffer.allocUnsafe(Math.min(end - start, 512 * 1024))
  for (let pos = start; pos < end;) {
    const n = readSync(fd, buf, 0, Math.min(buf.length, end - pos), pos)
    if (!n) break
    const chunk = buf.subarray(0, n)
    let left = 0
    for (let nl = chunk.indexOf(10); nl >= 0; nl = chunk.indexOf(10, left)) {
      if (!discard) {
        const part = chunk.subarray(left, nl)
        const bytes = parts.length ? Buffer.concat([...parts, part]) : part
        if (indexed) observeIndexedLine(f, bytes, id)
        else observe(f, harness, decode(bytes), id)
      }
      parts = []
      discard = false
      left = nl + 1
      offset = pos + left
    }
    if (!discard && left < n) {
      const tail = chunk.subarray(left)
      const compaction = indexed && !parts.length && compactionHeader.exec(tail.toString('latin1', 0, 128))
      if (compaction) {
        if (compaction[1] && end - pos - n > PROBE_BYTES * 4) {
          const next = nextOrdinal(fd, pos + n, end, Number(compaction[1]) + 1)
          if (next !== undefined) {
            pos = offset = next
            continue
          }
        }
        discard = true
      } else parts.push(Buffer.from(tail))
    }
    pos += n
  }
  return offset
}
function boundary(fd: number, offset: number): string {
  const n = Math.min(32, offset)
  return createHash('sha256').update(read(fd, offset - n, n)).digest('hex')
}
/** The launch attribution lives near the beginning and survives every turn. */
function launchFacts(fd: number, size: number, f: Facts, harness: NativeHarness, id: string) {
  const first = initialFacts(f.child)
  let ended = false
  let parts: Buffer[] = []
  for (let start = 0; start < size && !ended; start += BLOCK) {
    const buf = read(fd, start, Math.min(size - start, BLOCK))
    let left = 0
    for (let nl = buf.indexOf(10); nl >= 0; nl = buf.indexOf(10, left)) {
      const part = buf.subarray(left, nl)
      const record = decode(parts.length ? Buffer.concat([...parts, part]) : part)
      parts = []
      observe(first, harness, record, id)
      left = nl + 1
      if (first.lastHumanAt || first.lastAgentAt || first.child) { ended = true; break }
    }
    if (left < buf.length) parts.push(buf.subarray(left))
  }
  f.child = first.child
  f.parentId = first.parentId
  f.forkAt = first.forkAt
  f.cwd = first.cwd
  f.supervisor = first.supervisor
}

/** A completed Claude turn closes the preceding tool lifetimes. Its latest
 * human input can be much older, particularly in a supervisor's mailbox lane.
 * Find that timestamp independently of the range whose state must be replayed. */
function claudeStart(fd: number, size: number, facts: Facts, id: string): number {
  let start: number | undefined
  let terminal: Facts['reason'] = null
  let reachedPreviousState = false
  for (const line of reverseLines(fd, size)) {
    if (line.start + line.bytes.length === size) continue
    if (reachedPreviousState && facts.summary &&
        !line.bytes.includes('"user"') && !line.bytes.includes('"queued_command"')) continue
    const probe = initialFacts(facts.child)
    observe(probe, 'claude-code', decode(line.bytes), id)
    facts.lastHumanAt ??= probe.lastHumanAt
    facts.lastAgentAt ??= probe.lastAgentAt
    if (!facts.summary && probe.summary) facts.summary = probe.summary
    if (probe.since && !reachedPreviousState) {
      if (start === undefined) {
        if (['turn-ended', 'question', 'limit', 'error'].includes(probe.reason ?? '')) {
          start = line.start
          terminal = probe.reason
        }
      } else if (probe.reason === terminal) {
        // Repeated completions keep the original transition time.
        start = line.start
      } else reachedPreviousState = true
    }
    if (reachedPreviousState && (facts.child || facts.lastHumanAt) && facts.summary) break
  }
  return start ?? 0
}

/** Many workflow children have one unfinished turn. Looking for an older
 * terminal in a short log can otherwise decode that log twice. The tail is
 * only a cost hint. On a miss, replay every record from the beginning. */
function preferForward(fd: number, size: number, harness: NativeHarness, child: boolean): boolean {
  if (harness !== 'claude-code') return false
  if (size <= BLOCK) return true
  if (!child || size > 16 * 1024 * 1024) return false
  const tail = read(fd, size - BLOCK, BLOCK)
  return !tail.includes('"end_turn"') && !tail.includes('"stop_sequence"') &&
    !tail.includes('"<synthetic>"') && !tail.includes('"api_error"')
}

function load(fd: number, s: Stats, old: Entry | undefined, harness: NativeHarness, id: string, child: boolean, root: string, history: CodexHistory, supervisor?: string): Entry {
  let facts = initialFacts(child)
  let start = 0
  let indexed = false
  if (old && old.dev === s.dev && old.ino === s.ino && s.size > old.size && boundary(fd, old.offset) === old.boundary) {
    facts = structuredClone(old.facts)
    start = old.offset
  } else if (preferForward(fd, s.size, harness, child)) {
    // Short logs and native workflow children commonly have just one turn.
    // A forward replay reads them once and recovers every launch field.
    facts.supervisor = supervisor ?? null
  } else {
    launchFacts(fd, s.size, facts, harness, id)
    facts.supervisor = supervisor ?? facts.supervisor
    if (harness === 'codex' && s.size > BLOCK) {
      start = history.seed(root, id, s.size, facts, (pos, turn) => {
        const buf = read(fd, pos, Math.min(s.size - pos, BLOCK))
        const nl = buf.indexOf(10)
        if (nl < 0) return false
        const r = decode(buf.subarray(0, nl))
        return r.type === 'event_msg' && row(r.payload).type === 'task_started' && row(r.payload).turn_id === turn
      })
      indexed = start !== 0
    }
    if (harness === 'claude-code') start = claudeStart(fd, s.size, facts, id)
    // Start at the newest genuine input with enough history for all displayed fields.
    // On first observation only, look further back if a long turn spans many blocks.
    const found = { ...initialFacts(facts.child), forkAt: facts.forkAt, cwd: facts.cwd }
    let haveHuman = facts.child
    for (const line of harness === 'codex' && !start && s.size > BLOCK ? reverseLines(fd, s.size) : []) {
      if (line.start + line.bytes.length === s.size) continue // uncommitted last line
      found.lastHumanAt = null
      const record = decode(line.bytes)
      observe(found, harness, record, id)
      haveHuman ||= found.lastHumanAt !== null
      if (haveHuman && found.summary && (found.cwd || facts.cwd) && line.start <= s.size - BLOCK &&
          (record.type === 'event_msg' && row(record.payload).type === 'task_started')) {
        start = line.start
        break
      }
    }
  }
  const offset = applyRange(fd, start, s.size, facts, harness, id, indexed)
  return { facts, offset, dev: s.dev, ino: s.ino, size: s.size, mtime: s.mtimeMs, ctime: s.ctimeMs, boundary: boundary(fd, offset) }
}

export function readLog(file: LogFile, old: Entry | undefined, history: CodexHistory): Entry | undefined {
  try {
    const fd = openSync(file.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const s = fstatSync(fd)
      if (!s.isFile()) return
      const { id, child } = nativeIdentity(file)
      return load(fd, s, old, file.harness, id, child, file.root, history, file.supervisor)
    } finally { closeSync(fd) }
  } catch (error) { if (!isMissing(error)) throw error }
}
