// Offline scoring for synthetic runs. The answer key is kept outside the harness workspace.
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const programs = ['claude-code', 'codex', 'opencode', 'pi', 'kimi-code', 'grok']
const sessionKinds = ['short', 'long', 'many-tool-calls', 'with-image', 'interrupted-tool-call']
const methods = ['resume', 'current', 'continue']

async function makeFixture(dir, sessionKind = 'short') {
  if (!sessionKinds.includes(sessionKind)) throw new Error('Unknown session kind')
  const id = randomUUID()
  const facts = Array.from({ length: 10 }, (_, i) => 'bin-' + (i + 1) + '=' + randomUUID().slice(0, 12))
  const nextFile = 'next-' + randomUUID().slice(0, 8) + '.txt'
  const confirmation = 'verified-' + randomUUID().slice(0, 12)
  await mkdir(dir, { mode: 0o700 })
  const workspace = join(dir, 'workspace')
  await mkdir(workspace, { mode: 0o700 })
  const save = (path, body) => writeFile(path, body, { mode: 0o600, flag: 'wx' })
  await save(join(dir, 'key.json'), JSON.stringify({ fixtureId: id, sessionKind, facts, nextFile, confirmation }) + '\n')
  await save(join(workspace, 'inventory.txt'), [...facts, 'next=' + nextFile].join('\n') + '\n')
  await save(join(workspace, nextFile), confirmation + '\n')
}

function containsFact(answer, fact) {
  // A key/value pair is a token. A longer key or value cannot satisfy a shorter one.
  const escaped = [...fact].map(ch => '\\^$.*+?()[]{}|'.includes(ch) ? '\\' + ch : ch).join('')
  return new RegExp('(?<![\\p{L}\\p{N}_=-])' + escaped + '(?![\\p{L}\\p{N}_=-])', 'u').test(answer)
}

function score(row, key) {
  if (row.error || (row.outcome && row.outcome !== 'ok') || (row.exitCode !== undefined && row.exitCode !== 0)) {
    return { state: 'failed', facts: null, next: null }
  }
  if (typeof row.finalAnswer === 'string') {
    if (row.outcome !== 'ok' && row.exitCode !== 0) return { state: 'unmeasured', facts: null, next: null }
    const action = row.observedToolAction
    const next = action == null ? null : action.operation === 'read' && action.path === key.nextFile &&
      typeof action.callId === 'string' && action.callId.length > 0 && action.callId === action.resultId &&
      typeof action.output === 'string' && containsFact(action.output, key.confirmation) && containsFact(row.finalAnswer, key.confirmation)
    return { state: 'scored', facts: key.facts.filter(fact => containsFact(row.finalAnswer, fact)).length, next }
  }
  // Some recorders retain a literal-match count but discard the answer and the next action.
  // Their count remains attributed to the recorder; neither the text nor the read can be inferred.
  if (Number.isInteger(row.count) && row.count >= 0 && row.count <= 10) {
    return { state: 'reported', facts: row.count, next: row.done === false ? false : null }
  }
  return { state: 'unmeasured', facts: null, next: null }
}

function seconds(ms) { return Number.isFinite(ms) && ms >= 0 ? (ms / 1000).toFixed(3) : '?' }

function readKeys(document) {
  const fixtures = Array.isArray(document) ? document : [document]
  if (!fixtures.length) throw new Error('Supply at least one fixture key')
  const keys = new Map()
  for (const key of fixtures) {
    const sessionKind = key.sessionKind ?? 'short'
    if (!sessionKinds.includes(sessionKind) || typeof key.fixtureId !== 'string' || !key.fixtureId ||
      !Array.isArray(key.facts) || key.facts.length !== 10 || new Set(key.facts).size !== 10 ||
      !key.facts.every(f => typeof f === 'string' && f.trim()) ||
      typeof key.nextFile !== 'string' || !key.nextFile || typeof key.confirmation !== 'string' || !key.confirmation) {
      throw new Error('Expected a session kind, fixture ID, ten distinct facts, next filename and confirmation')
    }
    if (keys.has(key.fixtureId)) throw new Error('Duplicate fixture ID')
    keys.set(key.fixtureId, { ...key, sessionKind })
  }
  return keys
}

function countsColumn(row, field) {
  const counts = row?.receipt?.counts
  if (!counts || typeof counts !== 'object' || Array.isArray(counts)) return '?'
  const fields = ['messages', 'toolCalls', 'toolResults', 'images', 'attachments', 'reasoning',
    'subagents', 'backgroundWork', 'goal', 'profileParts']
  const positive = []
  let incomplete = false
  for (const kind of fields) {
    const count = counts[kind]?.[field]
    if (!Number.isSafeInteger(count) || count < 0) incomplete = true
    else if (count > 0) positive.push(kind + '=' + count)
  }
  if (incomplete) positive.push('?')
  return positive.join(', ') || 'none'
}

function quality(row, ceiling) {
  const next = row?.next == null ? '?' : row.next ? 'yes' : 'no'
  const identified = row?.runId && row.fixtureId && row.sourceSessionId &&
    row.runId === ceiling?.runId && row.fixtureId === ceiling.fixtureId && row.sourceSessionId === ceiling.sourceSessionId &&
    (row.checkpointId ?? null) === (ceiling.checkpointId ?? null) &&
    row.sourceIdPreserved !== false && ceiling.sourceIdPreserved !== false
  if (!identified || row.state !== 'scored' || ceiling.state !== 'scored' || !ceiling.facts) {
    return [next, '?', row?.state === 'failed' ? 'no' : '?']
  }
  const percent = (100 * row.facts / ceiling.facts).toFixed(1)
  return [next, percent, row.facts < 0.95 * ceiling.facts ? 'no' : next]
}

async function compare(keyPath, logPath) {
  const keys = readKeys(JSON.parse(await readFile(keyPath, 'utf8')))
  const rows = new Map()
  let runId
  const canonical = name => name === 'claude' ? 'claude-code' : name
  for (const line of (await readFile(logPath, 'utf8')).split(/\r?\n/u)) {
    if (!line.trim()) continue
    const row = JSON.parse(line)
    if (row.event || !row.source) continue
    // A legacy recorder may have only an aggregate count and no fixture ID.
    const key = row.fixtureId ? keys.get(row.fixtureId) : keys.size === 1 ? keys.values().next().value : undefined
    if (!key) throw new Error('Evidence needs a matching fixture ID')
    if (row.sessionKind !== undefined && row.sessionKind !== key.sessionKind) throw new Error('Evidence and fixture kinds differ')
    if (row.runId && runId && runId !== row.runId) throw new Error('Supply one run per input file')
    runId ??= row.runId
    const target = canonical(row.target ?? row.harness)
    const source = canonical(row.source)
    const method = row.kind ?? (row.error && target !== source ? 'continue' : undefined)
    if (!programs.includes(source) || !programs.includes(target) || !methods.includes(method)) {
      throw new Error('Unknown source, target or comparison method')
    }
    if (method === 'resume' && target !== source) throw new Error('Plain resume requires the source harness')
    const id = [key.sessionKind, source, target, method].join('/')
    if (rows.has(id)) throw new Error('Duplicate observation for ' + id)
    rows.set(id, { ...row, ...score(row, key) })
  }
  console.log('Session kind\tSource\tTarget\tMethod\tState\tFacts / 10\tNext read\t% of resume\tMeets 95% and next step\tWrite s\tFirst word s\tChanged\tLeft out')
  for (const kind of sessionKinds) {
    for (const source of programs) {
      const ceiling = rows.get([kind, source, source, 'resume'].join('/'))
      for (const target of programs) {
        for (const method of source === target ? methods : ['current', 'continue']) {
          const row = rows.get([kind, source, target, method].join('/'))
          console.log([kind, source, target, method, row?.state ?? 'missing', row?.facts ?? '?', ...quality(row, ceiling),
            seconds(row?.writeMs), seconds(row?.firstMs), countsColumn(row, 'changed'), countsColumn(row, 'leftOut')].join('\t'))
        }
      }
    }
  }
}

const [command, first, second, ...extra] = process.argv.slice(2)
if (extra.length) throw new Error('Unexpected extra arguments')
if (command === 'fixture' && first) await makeFixture(first, second)
else if (command === 'compare' && first && second) await compare(first, second)
else throw new Error('Run score-continue.mjs fixture <new-dir> [session-kind] or compare <key-or-keys.json> <single-run.jsonl>')
