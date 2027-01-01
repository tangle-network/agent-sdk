// Offline scoring for synthetic runs. The answer key is kept outside the harness workspace.
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { continueTargets as programs } from '../src/continue-types.ts'
import { continuePairSupport } from '../src/continue-support.ts'
import pairData from '../src/continue-pair-data.json' with { type: 'json' }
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

async function observations(keyPath, logPath) {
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
  return rows
}

async function compare(keyPath, logPath) {
  const rows = await observations(keyPath, logPath)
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

// This projection uses only continue observations. The aggregate is safe to put
// in the package: no answers, tool payloads, fixture facts or session IDs.
function receiptFidelity(row, source, target) {
  const counts = row.receipt?.counts
  const transfer = row.receipt?.transfer
  if (!counts || transfer?.status !== 'accepted' || transfer.source?.sessionId !== row.sourceSessionId ||
    transfer.source.provider !== source || transfer.destination?.runner !== target ||
    !transfer.sessionId || transfer.sessionId !== transfer.destination.sessionId) return null
  const { messages, toolCalls, toolResults } = counts
  if (![messages, toolCalls, toolResults].every(kind => kind && ['whole', 'changed', 'leftOut'].every(
    field => Number.isSafeInteger(kind[field]) && kind[field] >= 0))) return null
  if (messages.whole + messages.changed === 0) return null
  if (toolCalls.whole + toolCalls.changed === 0 && toolResults.whole + toolResults.changed === 0) {
    return toolCalls.leftOut > 0 && toolResults.leftOut > 0 ? 'words only' : null
  }
  if (toolCalls.leftOut || toolResults.leftOut) return null
  if (row.receipt.method === 'interactive-first-message') {
    return toolCalls.changed > 0 && toolCalls.changed === toolResults.changed && !toolCalls.whole && !toolResults.whole ?
      'calls as text' : null
  }
  return toolCalls.whole > 0 && toolCalls.whole === toolResults.whole && !toolCalls.changed && !toolResults.changed ?
    'whole' : null
}

function summarizePairs(rows) {
  const pairs = []
  const rank = ['not possible', 'words only', 'calls as text', 'whole']
  for (const source of programs) {
    for (const target of programs) {
      const pair = { source, target, fidelity: null, scored: 0, failed: 0 }
      for (const kind of ['short', 'many-tool-calls']) {
        const row = rows.get([kind, source, target, 'continue'].join('/'))
        if (!row?.fixtureId || !row.runId || !row.sourceSessionId || row.terminal === false && target === 'kimi-code') continue
        let fidelity = null
        if (row.state === 'failed') {
          pair.failed++
          if (row.outcome === 'unsupported' && Number.isInteger(row.exitCode) && row.exitCode !== 0 &&
            (target !== 'kimi-code' || row.terminal === true)) fidelity = 'not possible'
        } else if (row.state === 'scored') {
          pair.scored++
          fidelity = receiptFidelity(row, source, target)
        }
        if (fidelity && (pair.fidelity === null || rank.indexOf(fidelity) < rank.indexOf(pair.fidelity))) pair.fidelity = fidelity
      }
      if (pair.scored || pair.failed) pairs.push(pair)
    }
  }
  return pairs
}

const labels = { 'claude-code': 'Claude Code', codex: 'Codex', opencode: 'OpenCode', pi: 'Pi', 'kimi-code': 'Kimi Code', grok: 'Grok' }
const start = '<!-- BEGIN score-continue table -->'
const end = '<!-- END score-continue table -->'
function renderTable() {
  const writers = programs.map(id => {
    const writer = id === 'claude-code' ? 'claude' : id === 'kimi-code' ? 'kimi' : id
    return '[' + labels[id] + '](src/continue-' + writer + '.ts)'
  })
  const markdownRow = cells => '| ' + cells.join(' | ') + ' |'
  const lines = [start, '**All ' + programs.length ** 2 + ' pairs await real-program verification.**', '',
    markdownRow(['From ↓ / On →', ...writers]), markdownRow(Array(programs.length + 1).fill('---'))]
  for (const source of programs) {
    const reader = source === 'kimi-code' ? 'kimi' : source
    const cells = programs.map(target => continuePairSupport(source, target, { terminal: true }).fidelity)
    lines.push(markdownRow(['[' + labels[source] + '](src/formats/' + reader + '.ts)', ...cells]))
  }
  const scored = pairData.reduce((n, row) => n + row.scored, 0)
  const failed = pairData.reduce((n, row) => n + row.failed, 0)
  lines.push('', 'Recorded ordinary-session continue observations: ' + scored + ' scored, ' + failed + ' failed.', end)
  return lines.join('\n')
}

async function table(mode) {
  const block = renderTable()
  if (!mode) { console.log(block); return }
  const path = fileURLToPath(new URL('../README.md', import.meta.url))
  const before = await readFile(path, 'utf8')
  const begin = before.indexOf(start)
  const last = before.indexOf(end)
  if (begin < 0 || last < begin || begin !== before.lastIndexOf(start) || last !== before.lastIndexOf(end)) {
    throw new Error('Expected one marked scorer table in README.md')
  }
  const after = before.slice(0, begin) + block + before.slice(last + end.length)
  if (mode === '--check' && before !== after) throw new Error('Stale scorer table. Run score-continue.mjs table --write')
  if (mode === '--write' && before !== after) await writeFile(path, after)
}

const [command, first, second, ...extra] = process.argv.slice(2)
if (extra.length) throw new Error('Unexpected extra arguments')
if (command === 'fixture' && first) await makeFixture(first, second)
else if (command === 'compare' && first && second) await compare(first, second)
else if (command === 'pair-data' && first && second) {
  const data = summarizePairs(await observations(first, second))
  const path = fileURLToPath(new URL('../src/continue-pair-data.json', import.meta.url))
  const temporary = path + '.' + randomUUID()
  try {
    await writeFile(temporary, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' })
    await rename(temporary, path)
  } finally { await rm(temporary, { force: true }) }
} else if (command === 'table' && !second && [undefined, '--write', '--check'].includes(first)) await table(first)
else throw new Error('Run score-continue.mjs fixture <new-dir> [session-kind], compare or pair-data <keys.json> <single-run.jsonl>, or table [--write|--check]')
