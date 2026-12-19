// Proof only (never on a branch): decodeUsage against agent-runtime's harness-usage.ts decoders over the
// package's recorded Claude Code and Codex records. Runtime's two decoders are copied verbatim from
// tangle-network/agent-runtime@fdd5799543e39c24ff8505d89c9a53f000bb9ad7 src/runtime/harness-usage.ts:61-91,147-207
// (ValidationError -> Error, recordValue inlined).
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { USAGE_ROWS, decodeUsage, usageState } from '../dist/index.js'

const plainRecord = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : undefined)
const describe = (v) => (v === null ? 'null' : typeof v)
function naturalNumber(value, field, label) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error(`${label}: usage.${field} must be a non-negative safe integer, received ${describe(value)}`)
  return value
}
// --- agent-runtime harness-usage.ts (verbatim logic) ---
function parseCodexUsageRecord(usage, label) {
  const record = plainRecord(usage)
  if (record === undefined) throw new Error(`${label}: usage must be an object`)
  const inputTokens = naturalNumber(record.input_tokens, 'input_tokens', label)
  const cachedInputTokens = naturalNumber(record.cached_input_tokens, 'cached_input_tokens', label)
  const outputTokens = naturalNumber(record.output_tokens, 'output_tokens', label)
  const reasoningOutputTokens = naturalNumber(record.reasoning_output_tokens, 'reasoning_output_tokens', label)
  const cacheWriteInputTokens = record.cache_write_input_tokens === undefined ? undefined : naturalNumber(record.cache_write_input_tokens, 'cache_write_input_tokens', label)
  if (cachedInputTokens > inputTokens) throw new Error(`${label}: cached_input_tokens exceeds input_tokens`)
  if (reasoningOutputTokens > outputTokens) throw new Error(`${label}: reasoning_output_tokens exceeds output_tokens`)
  return { inputTokens, cachedInputTokens, outputTokens, reasoningOutputTokens, ...(cacheWriteInputTokens === undefined ? {} : { cacheWriteInputTokens }) }
}
function decodeCodexTurnUsage(event) {
  if (String(event.type ?? '') !== 'raw') return undefined
  const envelope = plainRecord(event.data)
  const data = envelope?.type === 'raw' && plainRecord(envelope.event) !== undefined ? plainRecord(envelope.event) : envelope
  if (data === undefined || data.type !== 'turn.completed' || data.usage === undefined) return undefined
  const r = parseCodexUsageRecord(data.usage, 'codex turn.completed')
  return { harness: 'codex', input: r.inputTokens, output: r.outputTokens, cachedInput: r.cachedInputTokens, reasoningOutput: r.reasoningOutputTokens, ...(r.cacheWriteInputTokens === undefined ? {} : { cacheWriteInput: r.cacheWriteInputTokens }) }
}
function decodeClaudeAssistantUsage(event) {
  if (String(event.type ?? '') !== 'raw') return undefined
  const envelope = plainRecord(event.data)
  const data = envelope?.type === 'raw' && plainRecord(envelope.event) !== undefined ? plainRecord(envelope.event) : envelope
  if (data?.type !== 'assistant.usage') return undefined
  if (typeof data.message_id !== 'string' || data.message_id.length === 0) throw new Error('claude assistant.usage: missing response identity')
  const usage = plainRecord(data.usage)
  if (!usage) throw new Error('claude assistant.usage: usage must be an object')
  const fresh = naturalNumber(usage.input_tokens, 'input_tokens', 'claude assistant.usage')
  const cachedInput = naturalNumber(usage.cache_read_input_tokens, 'cache_read_input_tokens', 'claude assistant.usage')
  const cacheWriteInput = naturalNumber(usage.cache_creation_input_tokens, 'cache_creation_input_tokens', 'claude assistant.usage')
  const output = naturalNumber(usage.output_tokens, 'output_tokens', 'claude assistant.usage')
  return { harness: 'claude-code', input: fresh + cachedInput + cacheWriteInput, output, cachedInput, cacheWriteInput }
}
// --- end agent-runtime ---

const fixtures = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'test', 'fixtures')
const lines = (file) => readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
const zero = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 })
const add = (t, u) => { for (const k of Object.keys(t)) t[k] += u?.[k] ?? 0 }
const fromRuntime = (u) => ({ input: u.input, output: u.output, cacheRead: u.cachedInput ?? 0, cacheWrite: u.cacheWriteInput ?? 0, reasoning: u.reasoningOutput ?? 0 })
const rows = []
const refusals = []
const pending = []
let failed = 0
function compare(name, ours, runtime) {
  const same = Object.keys(ours).every((k) => ours[k] === runtime[k])
  if (!same) failed += 1
  rows.push(`| ${name} | ${JSON.stringify(ours)} | ${JSON.stringify(runtime)} | ${same ? 'same' : 'DIFFERENT'} |`)
}

// Claude: the package's projects records. Runtime reads the sidecar's assistant.usage frame, which the sidecar
// emits once per changed snapshot of a response id; ours reads the native records with the claude-projects-jsonl row.
for (const name of readdirSync(join(fixtures, 'claude-code')).sort()) {
  const records = lines(join(fixtures, 'claude-code', name))
  const ours = zero(), runtime = zero(), framed = zero()
  const state = usageState(), frameState = usageState()
  const lastById = new Map()
  const skip = new Set()
  for (const record of records) {
    const mine = decodeUsage(USAGE_ROWS['claude-projects-jsonl'], record, state).usage
    pending.push([record.message?.id, mine])
    const message = record.type === 'assistant' ? record.message : undefined
    if (!message?.usage || typeof message.id !== 'string') continue
    const key = JSON.stringify(message.usage)
    if (lastById.get(message.id) === key) continue
    lastById.set(message.id, key)
    const frame = { type: 'raw', data: { type: 'assistant.usage', message_id: message.id, usage: message.usage } }
    let decoded
    try { decoded = decodeClaudeAssistantUsage(frame) } catch (error) {
      refusals.push(`claude-code/${name} ${message.id}: Runtime refuses (${error.message}); decodeUsage reads ${JSON.stringify(decodeUsage(USAGE_ROWS['claude-projects-jsonl'], record, usageState()).usage)}`)
      skip.add(message.id)
      continue
    }
    add(runtime, fromRuntime(decoded))
    add(framed, decodeUsage(USAGE_ROWS['claude-usage-delta'], frame, frameState).usage)
  }
  for (const [id, usage] of pending.splice(0)) if (!skip.has(id)) add(ours, usage)
  ours.reasoning = runtime.reasoning = framed.reasoning = 0 // Runtime does not read thinking_tokens
  compare(`claude-code/${name} (projects row)`, ours, runtime)
  compare(`claude-code/${name} (assistant.usage frame)`, framed, runtime)
}

// Codex: each rollout's token_count. Runtime reads turn.completed; codex exec reports the same counters there,
// so each token_count's last_token_usage is framed as turn.completed for Runtime and for the codex-exec-jsonl row.
for (const name of readdirSync(join(fixtures, 'codex')).sort()) {
  const records = lines(join(fixtures, 'codex', name))
  const ours = zero(), runtime = zero(), exec = zero()
  const state = usageState(), execState = usageState()
  let lastTotal = ''
  for (const record of records) {
    add(ours, decodeUsage(USAGE_ROWS['codex-rollout-jsonl'], record, state).usage)
    const info = record.type === 'event_msg' && record.payload?.type === 'token_count' ? record.payload.info : undefined
    if (!info?.last_token_usage) continue
    const total = JSON.stringify(info.total_token_usage)
    if (total === lastTotal) continue
    lastTotal = total
    const frame = { type: 'raw', data: { type: 'turn.completed', usage: info.last_token_usage } }
    add(runtime, fromRuntime(decodeCodexTurnUsage(frame)))
    add(exec, decodeUsage(USAGE_ROWS['codex-exec-jsonl'], frame, execState).usage)
  }
  compare(`codex/${name.slice(0, 40)}… (rollout row)`, ours, runtime)
  compare(`codex/${name.slice(0, 40)}… (turn.completed)`, exec, runtime)
}

console.log('| records | decodeUsage | agent-runtime harness-usage.ts | |\n|---|---|---|---|')
console.log(rows.join('\n'))
if (refusals.length) console.log(`\nResponses Runtime's decoder refuses (excluded from both totals above):\n${refusals.map((r) => `- ${r}`).join('\n')}`)
if (failed) { console.error(`${failed} comparison(s) differ`); process.exit(1) }
