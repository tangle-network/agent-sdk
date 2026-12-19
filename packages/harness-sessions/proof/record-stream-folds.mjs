// Proof only (never on a branch). 1) OpenCode: every session in the package's recorded store
// (test/fixtures/opencode/opencode.db) is read by the store reader and, from the same rows dumped as
// message and part records, by readSessionInput('opencode'); the two sessions must match.
// 2) Codex: the raw exec events of a Sandbox run Runtime recorded (agent-runtime
// tests/fixtures/codex-session-events.json) and agent-eval's codex-exec-0.144.1.jsonl, folded.
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { opencodeReader, opencodeSessionsInStore, readSessionInput } from '../dist/index.js'

const here = (name) => fileURLToPath(new URL(name, import.meta.url))
let failed = 0

const store = here('../test/fixtures/opencode/opencode.db')
const db = new DatabaseSync(store, { readOnly: true })
const refs = await opencodeSessionsInStore(store, null)
const comparable = (s) => ({
  nativeSessionId: s.nativeSessionId,
  parentNativeSessionId: s.parentNativeSessionId,
  messages: s.messages.map((m) => ({ id: m.id, role: m.role, actor: m.actor, parts: m.parts })),
  toolCalls: s.toolCalls.map((t) => ({ id: t.id, name: t.name, status: t.status, isError: t.result?.isError ?? null, exitCode: t.result?.exitCode ?? null })),
  modelCalls: s.modelCalls.map((c) => ({ id: c.id, usage: c.usage, costUsd: c.costUsd, stopReason: c.stopReason, error: c.error?.kind ?? null })),
  ending: s.ending.status,
})
console.log('| OpenCode session | messages | tool calls | model calls | ending | store reader = record fold |\n|---|---|---|---|---|---|')
for (const ref of refs) {
  const fromStore = await opencodeReader.read(ref)
  const records = []
  for (const m of db.prepare('SELECT id, data FROM message WHERE session_id = ? ORDER BY time_created, id').all(ref.nativeSessionId)) {
    records.push({ ...JSON.parse(m.data), id: m.id, sessionID: ref.nativeSessionId })
    for (const p of db.prepare('SELECT id, data FROM part WHERE message_id = ? ORDER BY id').all(m.id)) {
      records.push({ ...JSON.parse(p.data), id: p.id, messageID: m.id, sessionID: ref.nativeSessionId })
    }
  }
  const fromRecords = readSessionInput('opencode', { records }, { nativeSessionId: ref.nativeSessionId, parentNativeSessionId: ref.parentNativeSessionId })
  const a = JSON.stringify(comparable(fromStore)), b = JSON.stringify(comparable(fromRecords))
  if (a !== b) failed += 1
  console.log(`| ${ref.nativeSessionId} | ${fromStore.messages.length} | ${fromStore.toolCalls.length} | ${fromStore.modelCalls.length} | ${fromStore.ending.status} | ${a === b ? 'same' : 'DIFFERENT'} |`)
  if (a !== b) console.log('store  ', a.slice(0, 2000), '\nrecords', b.slice(0, 2000))
}

for (const name of ['runtime-codex-exec-raw.jsonl', 'agent-eval-codex-exec-0.144.1.jsonl']) {
  const s = readSessionInput('codex', { text: readFileSync(here(name), 'utf8') })
  console.log(`\n${name}: session ${s.nativeSessionId}, ending ${s.ending.status}, model calls ${s.modelCalls.length}, usage ${JSON.stringify(s.modelCalls.map((c) => c.usage))}`)
  console.log(`  final text: ${JSON.stringify([...s.messages].reverse().find((m) => m.role === 'assistant' && m.parts.some((p) => p.type === 'text'))?.parts.filter((p) => p.type === 'text').map((p) => p.text).join('') ?? null)}`)
  for (const t of s.toolCalls) console.log(`  tool ${t.id} ${t.name} ${t.status}${t.result?.exitCode === undefined ? '' : ` exit ${t.result.exitCode}`}`)
}
if (failed) { console.error(`${failed} OpenCode session(s) differ`); process.exit(1) }
