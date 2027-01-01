// Offline scoring for synthetic runs. The answer key is kept outside the harness workspace.
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const programs = ['claude-code', 'codex', 'opencode']
const methods = ['resume', 'current', 'continue']

async function makeFixture(dir) {
  const id = randomUUID()
  const facts = Array.from({ length: 10 }, (_, i) => 'bin-' + (i + 1) + '=' + randomUUID().slice(0, 12))
  const nextFile = 'next-' + randomUUID().slice(0, 8) + '.txt'
  const confirmation = 'verified-' + randomUUID().slice(0, 12)
  await mkdir(dir, { mode: 0o700 })
  const workspace = join(dir, 'workspace')
  await mkdir(workspace, { mode: 0o700 })
  const save = (path, body) => writeFile(path, body, { mode: 0o600, flag: 'wx' })
  await save(join(dir, 'key.json'), JSON.stringify({ fixtureId: id, facts, nextFile, confirmation }) + '\n')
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
      typeof action.output === 'string' && action.output.includes(key.confirmation) && row.finalAnswer.includes(key.confirmation)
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

async function compare(keyPath, logPath) {
  const key = JSON.parse(await readFile(keyPath, 'utf8'))
  if (!key.fixtureId || !Array.isArray(key.facts) || key.facts.length !== 10 || new Set(key.facts).size !== 10 ||
    !key.facts.every(f => typeof f === 'string' && f.trim().length > 0) || !key.nextFile || !key.confirmation) {
    throw new Error('Expected a fixture ID, ten distinct facts, the next filename and its confirmation')
  }
  const rows = new Map()
  let runId
  for (const line of (await readFile(logPath, 'utf8')).split(/\r?\n/u)) {
    if (!line.trim()) continue
    const row = JSON.parse(line)
    if (row.event || !row.source) continue
    if (row.fixtureId && row.fixtureId !== key.fixtureId) throw new Error('Evidence belongs to another fixture')
    if (row.runId && runId && runId !== row.runId) throw new Error('Supply one run per input file')
    runId ??= row.runId
    const canonical = name => name === 'claude' ? 'claude-code' : name
    const target = canonical(row.target ?? row.harness)
    const source = canonical(row.source)
    const method = row.kind ?? (row.error && target !== source ? 'continue' : undefined)
    if (!programs.includes(source) || !programs.includes(target) || !methods.includes(method)) continue
    const id = [source, target, method].join('/')
    if (rows.has(id)) throw new Error('Duplicate observation for ' + id)
    rows.set(id, { ...row, ...score(row, key) })
  }
  console.log('Source\tTarget\tMethod\tState\tFacts / 10\tNext read\t% of resume\tMeets 95% and next step\tWrite s\tFirst word s')
  for (const source of programs) {
    const ceiling = rows.get([source, source, 'resume'].join('/'))
    for (const target of programs) {
      for (const method of source === target ? ['resume'] : ['current', 'continue']) {
        const row = rows.get([source, target, method].join('/'))
        const paired = ceiling?.sourceSessionId && row?.sourceSessionId === ceiling.sourceSessionId && row.sourceIdPreserved !== false
        const percent = paired && ceiling.facts > 0 && row?.facts != null ? (100 * row.facts / ceiling.facts).toFixed(1) : '?'
        const next = row?.next == null ? '?' : row.next ? 'yes' : 'no'
        const passes = percent === '?' ? '?' : row.facts < 0.95 * ceiling.facts || next === 'no' ? 'no' : next
        console.log([source, target, method, row?.state ?? 'missing', row?.facts ?? '?', next, percent, passes,
          seconds(row?.writeMs), seconds(row?.firstMs)].join('\t'))
      }
    }
  }
}

const [command, first, second] = process.argv.slice(2)
if (command === 'fixture' && first && !second) await makeFixture(first)
else if (command === 'compare' && first && second) await compare(first, second)
else throw new Error('Run score-continue.mjs fixture <new-dir> or compare <key.json> <single-run.jsonl>')
