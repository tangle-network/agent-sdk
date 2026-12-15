// These are recordings of the pinned CLIs talking to the local scripted peer.
// See fixtures/{exo,nanocode}/README.md for provenance and exact upstream ids.
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  listCapture, readerFor, readSessionInput, summarizeSessionInput, toChatMessages,
  type RawEvidenceArchiveManifestV2,
} from '../src/index.js'

const digest = (raw: string) => createHash('sha256').update(raw).digest('hex')
const fixtures = join(import.meta.dirname, 'fixtures')

it('reconstructs the Exo CLI page from overlapping batches, a resumed thread and a failed command', async () => {
  const root = join(fixtures, 'exo')
  const thread = '01a2796b-4283-73a2-8451-817b8773ca71'
  const agent = '01a2796b-427f-7760-b23d-24e93abfb233'
  const files = readdirSync(join(root, 'events')).sort().map(file => {
    const path = join('events', file)
    const bytes = readFileSync(join(root, path), 'utf8')
    const storePath = `.exo/exoharness/agents/${agent}/conversations/${thread}/events/${file}`
    return { path, store: '.exo', storePath, sizeBytes: Buffer.byteLength(bytes), sha256: digest(bytes), truncated: false, method: 'atomic-file' as const }
  })
  const events = files.flatMap(({ path }) => {
    const event = JSON.parse(readFileSync(join(root, path), 'utf8'))
    return event.events ?? [event]
  })
  const text = JSON.stringify({ events, cursor: events.at(-1).id }, null, 2) + '\n'
  // Exact stdout from exo thread events, captured independently of the store.
  expect(digest(text)).toBe('adc911a414819c11c666abec9d1ddd6337905d10ae39aca7335f5197be707ca3')
  const page = readSessionInput('exo', { text })
  const replay = readSessionInput('exo', { records: [...events.slice(0, 17), ...events.slice(0, 32), ...events] })
  const archive: RawEvidenceArchiveManifestV2 = {
    schema: 'tangle.raw-evidence-archive.v2',
    nativeSessions: [{
      harness: 'exo', nativeSessionId: thread, executionId: thread, attempt: 1, format: 'exo.thread-dir',
      files: files.reverse(), copy: 'settled', capturedAt: events.at(-1).created_at, complete: true, missingReasons: [],
      process: { pid: null, exitedAt: null, exitCode: 0, signal: null },
    }],
  }
  const listing = await listCapture(root, archive)
  expect(listing.missing).toEqual([])
  const session = await readerFor('exo').read(listing.sessions[0]!.ref, { corruption: 'strict' })
  expect(session.integrity).toMatchObject({ unparsedRecords: 0, truncated: false, gaps: [] })
  expect(session.integrity.sourceFiles).toHaveLength(24)
  for (const copy of [page, replay]) expect({ ...copy, integrity: session.integrity }).toEqual(session)
  expect(session.nativeSessionId).toBe(thread)
  expect(session.turnReceipts?.map(turn => [turn.firstModelCall, turn.endModelCall, turn.ending.status]))
    .toEqual([[0, 2, 'completed'], [2, 4, 'completed'], [4, 5, 'completed']])
  expect(session.usage).toEqual({ input: 5815, output: 665, cacheRead: 700, cacheWrite: null, reasoning: 15 })
  expect(session.modelCalls.every(c => c.requestedModel === 'tangle/canary-echo' && c.servedModel === 'traceproof-scripted-model')).toBe(true)
  // Without turn_work, the returned model alone cannot identify the prompt counter convention.
  const unrouted = readSessionInput('exo', { records: events.filter(e => e.data.event_type !== 'exo.runtime.turn_work') })
  expect(unrouted.usage).toEqual({ ...session.usage, input: null })
  expect(unrouted.modelCalls.every(c => c.requestedModel === null && c.usage?.input === null)).toBe(true)
  expect(session.toolCalls.map(tool => [tool.name, tool.status, tool.result?.exitCode, tool.result?.text])).toEqual([
    ['shell', 'completed', 0, 'EXO-76e723a6a4d0-RESULT'],
    ['shell', 'error', 6, 'expected nonzero exit'],
  ])
  expect(toChatMessages(session).map(m => m.role)).toEqual([
    'user', 'assistant', 'tool', 'assistant', 'user', 'assistant', 'tool', 'assistant', 'user', 'assistant',
  ])
  const live = readSessionInput('exo', { records: events.slice(0, events.findIndex(e => e.data.type === 'tool_result')) })
  expect(live.toolCalls.map(tool => tool.status)).toEqual(['pending'])
  expect(live.ending.status).toBe('open')
  expect(summarizeSessionInput('exo', { text }).toolCalls).toBe(2)
})

it('keeps two parallel NanoCode requests through step completion, retirement and replay', async () => {
  const harness = readerFor('nanocode')
  const id = '01a2796d-8ad9-7000-9ad0-7be99b5c1d50'
  const path = join(fixtures, 'nanocode', id + '.jsonl')
  const text = readFileSync(path, 'utf8')
  expect(digest(text)).toBe('c91822681ade4ed50b45b26da9ce7e8848a1065ecee85fb26df0f4dbfa512ce5')
  const rows = text.trimEnd().split('\n')
  const pending = readSessionInput('nanocode', { text: rows[0]! })
  expect(pending.toolCalls.map(call => call.status)).toEqual(['pending', 'pending'])
  const complete = readSessionInput('nanocode', { text: rows.slice(0, 2).join('\n') })
  expect(complete.toolCalls.map(call => call.status)).toEqual(['completed', 'completed'])
  expect(complete.ending.status).toBe('open')
  const ref = harness.refForFile!(path)
  const session = await harness.read(ref, { corruption: 'strict' })
  expect(session.nativeSessionId).toBe(id)
  expect(session.integrity.truncated).toBe(true) // Selected revisions, deliberately not the complete journal.
  expect(session.integrity.unparsedRecords).toBe(0)
  expect(session.modelCalls.map(c => [c.servedModel, c.requestedModel])).toEqual([
    ['traceproof-scripted-model', 'tangle/canary-echo'], [null, 'tangle/canary-echo'],
  ])
  expect(session.usage).toEqual({ input: 1907, output: 267, reasoning: 7, cacheRead: 300, cacheWrite: 0 })
  expect(session.turnReceipts?.map(t => t.ending.status)).toEqual(['completed'])
  expect(session.toolCalls.map(call => [call.id, call.result?.text?.split('\n').at(-1)]).sort()).toEqual([
    ['call_0c2fcd0a686c4306b75cbe92', 'NC-f87cdc4b4d9b-3-RESULT'],
    ['call_a3661b3c8e4249d2af71fb10', 'NC-f87cdc4b4d9b-2-RESULT'],
  ])
  const replay = readSessionInput('nanocode', { records: [...rows, ...rows].map(line => JSON.parse(line)) })
  expect({ ...replay, integrity: session.integrity }).toEqual(session)
  const chat = toChatMessages(session)
  expect(chat.map(m => m.role)).toEqual(['user', 'assistant', 'tool', 'tool', 'assistant'])
  expect(chat[1]?.tool_calls).toHaveLength(2)
  expect(chat.at(-1)?.content).toBe('Both later markers checked.')
  expect((await harness.summarize(ref)).usage).toEqual(session.usage)
})

it('does not apply a later NanoCode failure to a parallel command with the same wire id', async () => {
  const path = join(fixtures, 'nanocode', '01a27985-b77f-7000-b0bd-6d1c7f8e5f9c.jsonl')
  expect(digest(readFileSync(path, 'utf8'))).toBe('09a61698430a1953f15606cc9d441ba244c0b8dad86f6de5aba4f7806818ccf5')
  const harness = readerFor('nanocode')
  const session = await harness.read(harness.refForFile!(path), { corruption: 'strict' })
  expect(session.integrity.truncated).toBe(true)
  expect(session.toolCalls.map(call => call.status)).toEqual(['pending', 'pending'])
  expect(session.integrity.gaps).toContain('tool result call_c502eede011d830a8c8859fd has no unique recorded request')
})
