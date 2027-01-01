import type { UsageRow, UsageWire } from './usage-row.js'

/**
 * The tokens one record adds to a run's spend. `input` is the provider's whole prompt count, cache reads and
 * writes included, and `output` its whole completion count, reasoning included; `cacheRead`, `cacheWrite`
 * and `reasoning` classify a part of those totals and never add to them. A counter the record does not
 * report is `null`, never a zero that claims the harness measured none.
 */
export interface HarnessUsage {
  input: number | null
  output: number | null
  cacheRead: number | null
  cacheWrite: number | null
  reasoning: number | null
  costUsd: number | null
}

/** A record is its harness's usage carrier and its numbers cannot be read or contradict each other. */
export class UsageDecodeError extends Error {
  override name = 'UsageDecodeError'
  /** The message without the wire prefix, so a caller can name the record in its own words. */
  readonly detail: string
  readonly wire: UsageWire
  constructor(wire: UsageWire, detail: string) {
    super(`${wire}: ${detail}`)
    this.wire = wire
    this.detail = detail
  }
}

function describe(value: unknown): string {
  if (value === null) return 'null'
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (typeof value === 'string') return JSON.stringify(value)
  if (Array.isArray(value)) return 'an array'
  return typeof value
}

/** What one stream (one session or process) has already counted. One state per stream; `decodeUsage` updates it. */
export interface UsageState {
  /** Per-call ids already counted, and each response's last snapshot for `per-response-dedup`. */
  readonly calls: Map<string, HarnessUsage | null>
  /** The previous running totals for `cumulative` and `thread-total-with-baseline` rows. */
  totals: HarnessUsage | null
  /** The stream's own session id, once a Codex rollout has named it. */
  session: string | null
  /** Set while a forked Codex rollout replays its parent's records: the child's id that ends the prefix. */
  inheritedUntil: string | null
  /**
   * What a Claude stream has counted since its last `result`, and whether a subagent's responses are part of it.
   * `null` once a `result` settles the turn; a stream that ends with it set was cut off, and its counts are a floor.
   */
  turn: { counted: HarnessUsage; subagents: boolean } | null
  /** The response each Claude conversation (the main one, or a subagent's by its tool call) has open. */
  readonly open: Map<string, string>
}

export function usageState(): UsageState {
  return { calls: new Map(), totals: null, session: null, inheritedUntil: null, turn: null, open: new Map() }
}

/**
 * Decode one raw record with one harness's usage row. Returns the usage the record adds, or `null` when the
 * record is not the row's carrier, repeats what was counted, or reports a thread total with no baseline.
 * A named harness reads with its own row only; nothing here falls through to another row.
 * Throws `UsageDecodeError` when the record is the carrier and its counters are invalid.
 */
export function decodeUsage(row: UsageRow, record: unknown, state: UsageState): { usage: HarnessUsage | null; state: UsageState } {
  const plan = COMPILED.get(row) ?? compile(row)
  const inner = unwrap(record)
  const readings = inner === null ? null : WIRES[row.wire](inner, plan, state)
  return { usage: readings === null || readings.length === 0 ? null : account(row, readings, state), state }
}

type Fields = Omit<HarnessUsage, 'costUsd'>
const FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning', 'costUsd'] as const satisfies readonly (keyof HarnessUsage)[]

interface Reading {
  usage: HarnessUsage
  id?: string
  /** The last request's counters beside a thread total. */
  last?: HarnessUsage | null
  /** A response of a Claude subagent. */
  subagent?: boolean
  /** A Claude turn's total: `all` counts its subagents, `main` leaves them out. */
  ends?: 'all' | 'main'
}

type Path = readonly { key: string; each: boolean }[]
interface Plan {
  row: UsageRow
  path: Path
  dedup: Path | null
  cost: Path | null
}

const COMPILED = new WeakMap<UsageRow, Plan>()

function parsePath(path: string): Path {
  return path.split('.').map((segment) => (segment.endsWith('[]') ? { key: segment.slice(0, -2), each: true } : { key: segment, each: false }))
}

function compile(row: UsageRow): Plan {
  const plan = { row, path: parsePath(row.path), dedup: row.dedupKey ? parsePath(row.dedupKey) : null, cost: row.costPath ? parsePath(row.costPath) : null }
  COMPILED.set(row, plan)
  return plan
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function select(value: unknown, path: Path): unknown[] {
  let current: unknown[] = [value]
  for (const { key, each } of path) {
    const next: unknown[] = []
    for (const item of current) {
      const child = isRecord(item) ? item[key] : undefined
      if (each) { if (Array.isArray(child)) next.push(...child) } else if (child !== undefined) next.push(child)
    }
    current = next
  }
  return current
}

function at(value: unknown, path: Path): unknown {
  return select(value, path)[0]
}

function dotted(value: unknown, path: string): unknown {
  let current = value
  for (const key of path.split('.')) current = isRecord(current) ? current[key] : undefined
  return current
}

/** Strip transport envelopes: a Sandbox or sidecar `raw` event, a JSON-RPC notification's params, a response's result. */
function unwrap(record: unknown): Record<string, unknown> | null {
  let current = record
  for (let depth = 0; depth < 4 && isRecord(current); depth += 1) {
    if (current.type === 'raw' && isRecord(current.event)) current = current.event
    else if (current.type === 'raw' && isRecord(current.data)) current = current.data
    else if (typeof current.method === 'string' && isRecord(current.params)) current = current.params
    else if (typeof current.jsonrpc === 'string' && isRecord(current.result)) current = current.result
    else return current
  }
  return isRecord(current) ? current : null
}

/** A counter's wire names, first present wins; dotted names reach nested objects. */
interface Names {
  input: readonly string[]
  output: readonly string[]
  cacheRead: readonly string[]
  cacheWrite: readonly string[]
  reasoning: readonly string[]
  /** The wire reports reasoning beside the completion count rather than inside it. */
  reasoningApart?: boolean
  /** cacheRead <= input and reasoning <= output must hold on the wire's own counters. */
  subsets?: boolean
  /** An absent counter did not change since the response's previous frame. */
  absentIsZero?: boolean
  /** OTLP JSON carries 64-bit integers as decimal strings. */
  decimalStrings?: boolean
}

const CLAUDE: Names = { input: ['input_tokens'], output: ['output_tokens'], cacheRead: ['cache_read_input_tokens'], cacheWrite: ['cache_creation_input_tokens'], reasoning: ['output_tokens_details.thinking_tokens'] }
/** `result.model_usage_since_last_result`, by model. */
const CLAUDE_MODEL: Names = { input: ['inputTokens'], output: ['outputTokens'], cacheRead: ['cacheReadInputTokens'], cacheWrite: ['cacheCreationInputTokens'], reasoning: ['thinkingTokens'] }
const CODEX_SNAKE: Names = { input: ['input_tokens'], output: ['output_tokens'], cacheRead: ['cached_input_tokens'], cacheWrite: ['cache_write_input_tokens'], reasoning: ['reasoning_output_tokens'], subsets: true }
const CODEX_CAMEL: Names = { input: ['inputTokens'], output: ['outputTokens'], cacheRead: ['cachedInputTokens'], cacheWrite: ['cacheWriteInputTokens'], reasoning: ['reasoningOutputTokens'], subsets: true }
const OPENCODE: Names = { input: ['input'], output: ['output'], cacheRead: ['cache.read'], cacheWrite: ['cache.write'], reasoning: ['reasoning'], reasoningApart: true }
const PI: Names = { input: ['input'], output: ['output'], cacheRead: ['cacheRead'], cacheWrite: ['cacheWrite'], reasoning: ['reasoning'] }
// Grok names two of ACP's counters differently.
const ACP: Names = { input: ['inputTokens'], output: ['outputTokens'], cacheRead: ['cachedReadTokens'], cacheWrite: ['cachedWriteTokens', 'cacheCreationTokens'], reasoning: ['thoughtTokens', 'reasoningTokens'] }
const DSH: Names = { input: ['uncachedInputTokens'], output: ['outputTokens'], cacheRead: ['cacheReadTokens'], cacheWrite: ['cacheWriteTokens'], reasoning: [] }
// nanocode's spans carry Codex's counter names (cached_input_tokens, reasoning_output_tokens) as OTLP decimal strings.
const OTEL: Names = { ...CODEX_SNAKE, decimalStrings: true }

function counter(source: Record<string, unknown>, names: readonly string[], spec: Names, wire: UsageWire): number | null {
  for (const name of names) {
    const value = dotted(source, name)
    if (value === undefined || value === null) continue
    const number = spec.decimalStrings && typeof value === 'string' && /^\d+$/u.test(value) ? Number(value) : value
    if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 0) {
      throw new UsageDecodeError(wire, `usage.${name} must be a non-negative safe integer, received ${describe(value)}`)
    }
    return number
  }
  return spec.absentIsZero && names.length > 0 ? 0 : null
}

function costOf(value: unknown, wire: UsageWire): number | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new UsageDecodeError(wire, `cost must be a non-negative number, received ${describe(value)}`)
  return value
}

function sum(...values: (number | null)[]): number | null {
  if (values[0] === null) return null
  const total = values.reduce<number>((acc, value) => acc + (value ?? 0), 0)
  return Number.isSafeInteger(total) ? total : null
}

/** Read one counters object into the inclusive convention. */
function read(source: unknown, spec: Names, plan: Plan, cost: number | null = null): HarnessUsage {
  const wire = plan.row.wire
  if (!isRecord(source)) throw new UsageDecodeError(wire, `usage must be an object, received ${describe(source)}`)
  const fields: Fields = {
    input: counter(source, spec.input, spec, wire),
    output: counter(source, spec.output, spec, wire),
    cacheRead: counter(source, spec.cacheRead, spec, wire),
    cacheWrite: counter(source, spec.cacheWrite, spec, wire),
    reasoning: counter(source, spec.reasoning, spec, wire),
  }
  if (spec.subsets) {
    if (fields.input !== null && fields.cacheRead !== null && fields.cacheRead > fields.input) throw new UsageDecodeError(wire, `${spec.cacheRead[0]} exceeds ${spec.input[0]}`)
    if (fields.output !== null && fields.reasoning !== null && fields.reasoning > fields.output) throw new UsageDecodeError(wire, `${spec.reasoning[0]} exceeds ${spec.output[0]}`)
  }
  return {
    ...fields,
    input: plan.row.inputIncludesCache ? fields.input : sum(fields.input, fields.cacheRead, fields.cacheWrite),
    output: spec.reasoningApart ? sum(fields.output, fields.reasoning) : fields.output,
    costUsd: cost,
  }
}

function idAt(value: unknown, path: Path | null): string | undefined {
  if (path === null) return undefined
  const id = at(value, path)
  return typeof id === 'string' && id.length > 0 ? id : undefined
}

type Decoder = (record: Record<string, unknown>, plan: Plan, state: UsageState) => Reading[] | null

const one = (reading: Reading): Reading[] => [reading]

const WIRES: Record<UsageWire, Decoder> = {
  'claude-assistant': (record, plan, state) => {
    if (record.type === 'result') return claudeTurnTotal(record, plan)
    const parent = typeof record.parent_tool_use_id === 'string' ? record.parent_tool_use_id : ''
    const event = record.type === 'stream_event' && isRecord(record.event) ? record.event : null
    if (event?.type === 'message_delta') {
      if (event.usage === undefined) return null
      const id = typeof record.api_message_id === 'string' ? record.api_message_id : state.open.get(parent)
      if (id === undefined) throw new UsageDecodeError('claude-assistant', 'missing response identity')
      return one({ usage: read(event.usage, CLAUDE, plan), id, subagent: parent !== '' })
    }
    const carrier = event?.type === 'message_start' ? event : record.type === 'assistant' ? record : null
    if (carrier === null) return null
    const usage = at(carrier, plan.path)
    if (usage === undefined) return null
    const id = idAt(carrier, plan.dedup)
    if (id === undefined) throw new UsageDecodeError('claude-assistant', 'missing response identity')
    if (event !== null) state.open.set(parent, id)
    return one({ usage: read(usage, CLAUDE, plan), id, subagent: parent !== '' })
  },
  'claude-usage-delta': (record, plan) => {
    if (record.type !== 'assistant.usage') return null
    if (typeof record.message_id !== 'string' || record.message_id.length === 0) throw new UsageDecodeError('claude-usage-delta', 'missing response identity')
    const usage = at(record, plan.path)
    if (isRecord(usage) && usage.error !== undefined) throw new UsageDecodeError('claude-usage-delta', String(usage.error))
    return one({ usage: read(usage, { ...CLAUDE, absentIsZero: true }, plan) })
  },
  'codex-turn-completed': (record, plan) => {
    if (record.type !== 'turn.completed') return null
    const usage = at(record, plan.path)
    return usage === undefined ? null : one({ usage: read(usage, CODEX_SNAKE, plan) })
  },
  'codex-thread-token-usage': (record, plan) => {
    const tokenUsage = at(record, plan.path)
    if (!isRecord(tokenUsage) || (tokenUsage.total === undefined && tokenUsage.last === undefined)) return null
    return threadReading(tokenUsage.total, tokenUsage.last, CODEX_CAMEL, plan)
  },
  'codex-rollout-token-count': (record, plan, state) => {
    const payload = isRecord(record.payload) ? record.payload : {}
    if (record.type === 'session_meta') {
      if (state.session === null && typeof payload.id === 'string') {
        state.session = payload.id
        if (typeof payload.forked_from_id === 'string') state.inheritedUntil = payload.id
      }
      return null
    }
    if (record.type !== 'event_msg') return null
    // A forked child's file starts with its parent's records; its own spend starts at its own task_started.
    if (payload.type === 'task_started' && state.inheritedUntil !== null && typeof payload.turn_id === 'string' && payload.turn_id >= state.inheritedUntil) {
      state.inheritedUntil = null
      return null
    }
    if (payload.type !== 'token_count') return null
    const info = at(record, plan.path)
    if (!isRecord(info)) return null
    const readings = threadReading(info.total_token_usage, info.last_token_usage, CODEX_SNAKE, plan)
    if (state.inheritedUntil !== null) {
      const first = readings?.[0]
      if (first !== undefined && first.last !== undefined) state.totals = first.usage
      return null
    }
    return readings
  },
  'opencode-step-finish': (record, plan) => {
    const part = at(record, plan.path.slice(0, -1))
    if (!isRecord(part) || part.type !== 'step-finish') return null
    const tokens = at(record, plan.path)
    const cost = plan.cost === null ? null : costOf(at(record, plan.cost), plan.row.wire)
    const usage = tokens === undefined
      ? { input: null, output: null, cacheRead: null, cacheWrite: null, reasoning: null, costUsd: cost }
      : read(tokens, OPENCODE, plan, cost)
    return one({ usage, id: idAt(record, plan.dedup) })
  },
  'acp-usage': (record, plan) => {
    if (typeof record.stopReason !== 'string') return null
    const usage = at(record, plan.path)
    return isRecord(usage) ? one({ usage: read(usage, ACP, plan) }) : null
  },
  'acp-chunk-meta': (record, plan) => {
    if (!isRecord(record.update) || record.update.sessionUpdate !== 'agent_message_chunk') return null
    const usage = at(record, plan.path)
    return isRecord(usage) ? one({ usage: read(usage, ACP, plan) }) : null
  },
  'acp-usage-update': (record, plan) => {
    const update = at(record, plan.path)
    if (!isRecord(update) || update.sessionUpdate !== 'usage_update') return null
    const cost = isRecord(update.cost) && update.cost.currency === 'USD' && plan.cost !== null ? costOf(at(record, plan.cost), plan.row.wire) : null
    return one({ usage: { input: null, output: null, cacheRead: null, cacheWrite: null, reasoning: null, costUsd: cost } })
  },
  'dsh-projection-cache': (record, plan) => {
    const totals = at(record, plan.path)
    return isRecord(totals) ? one({ usage: read(totals, DSH, plan) }) : null
  },
  'nanocode-otel-span': (record, plan) => {
    const readings: Reading[] = []
    for (const span of select(record, plan.path)) {
      if (!isRecord(span) || !Array.isArray(span.attributes)) continue
      const attributes: Record<string, unknown> = {}
      for (const entry of span.attributes) {
        if (isRecord(entry) && typeof entry.key === 'string' && isRecord(entry.value)) {
          attributes[entry.key] = entry.value.intValue ?? entry.value.stringValue ?? entry.value.doubleValue
        }
      }
      if (attributes.input_tokens === undefined || attributes.output_tokens === undefined) continue
      if ((attributes.status ?? 'completed') !== 'completed') continue
      readings.push({ usage: read(attributes, OTEL, plan), id: idAt(span, plan.dedup) })
    }
    return readings.length > 0 ? readings : null
  },
  'pi-message': (record, plan) => {
    if (record.type !== (plan.row.source === 'store' ? 'message' : 'message_end')) return null
    if (!isRecord(record.message) || record.message.role !== 'assistant') return null
    const usage = at(record, plan.path)
    return isRecord(usage) ? one({ usage: read(usage, PI, plan, plan.cost === null ? null : costOf(at(record, plan.cost), plan.row.wire)) }) : null
  },
}

/**
 * A `result`'s total for the turn it ends. `model_usage_since_last_result` counts every model call, subagents'
 * and interrupted ones included. An older CLI has only `usage`, the main conversation's responses, which reads
 * zero after an interrupt. `modelUsage` is not read: it restores a resumed session's earlier turns.
 */
function claudeTurnTotal(record: Record<string, unknown>, plan: Plan): Reading[] | null {
  const id = typeof record.uuid === 'string' ? record.uuid : undefined
  const models = isRecord(record.model_usage_since_last_result) ? Object.values(record.model_usage_since_last_result) : []
  if (models.length > 0) {
    const total = models.reduce<HarnessUsage | null>((sofar, model) => plus(sofar, read(model, CLAUDE_MODEL, plan)), null)
    return one({ usage: total!, id, ends: 'all' })
  }
  return isRecord(record.usage) ? one({ usage: read(record.usage, CLAUDE, plan), id, ends: 'main' }) : null
}

function threadReading(total: unknown, last: unknown, spec: Names, plan: Plan): Reading[] | null {
  const lastUsage = isRecord(last) ? read(last, spec, plan) : null
  if (!isRecord(total)) return lastUsage === null ? null : one({ usage: lastUsage })
  return one({ usage: read(total, spec, plan), last: lastUsage })
}

function minus(current: HarnessUsage, previous: HarnessUsage | null): { delta: HarnessUsage; regressed: boolean } {
  const delta = { ...current }
  let regressed = false
  if (previous === null) return { delta, regressed }
  for (const field of FIELDS) {
    const now = current[field], before = previous[field]
    if (now === null || before === null) continue
    delta[field] = now - before
    if (delta[field]! < 0) regressed = true
  }
  return { delta, regressed }
}

function plus(a: HarnessUsage | null, b: HarnessUsage): HarnessUsage {
  if (a === null) return b
  const out = { ...a }
  for (const field of FIELDS) out[field] = a[field] === null ? b[field] : b[field] === null ? a[field] : a[field]! + b[field]!
  return out
}

/** `usage` with each counter it does not report taken from the response's previous snapshot. */
function filled(usage: HarnessUsage, previous: HarnessUsage | null): HarnessUsage {
  const out = { ...usage }
  for (const field of FIELDS) out[field] ??= previous?.[field] ?? null
  return out
}

function unchanged(usage: HarnessUsage): boolean {
  return FIELDS.every((field) => usage[field] === null || usage[field] === 0)
}

function agrees(delta: HarnessUsage, last: HarnessUsage): boolean {
  return FIELDS.every((field) => delta[field] === null || last[field] === null || delta[field] === last[field])
}

function account(row: UsageRow, readings: Reading[], state: UsageState): HarnessUsage | null {
  switch (row.accounting) {
    case 'per-call': {
      let total: HarnessUsage | null = null
      for (const { usage, id } of readings) {
        if (id !== undefined) {
          if (state.calls.has(id)) continue
          state.calls.set(id, null)
        }
        total = plus(total, usage)
      }
      return total
    }
    case 'per-response-dedup': {
      const { usage, id, subagent = false, ends } = readings[0]!
      if (ends !== undefined) {
        if (id !== undefined && state.calls.has(id)) return null
        if (id !== undefined) state.calls.set(id, null)
        const turn = state.turn
        state.turn = null
        if (ends === 'main' && turn?.subagents) throw new UsageDecodeError(row.wire, "the turn's total leaves out its subagents, whose responses carry no final counts")
        const { delta, regressed } = minus(usage, turn?.counted ?? null)
        if (regressed) throw new UsageDecodeError(row.wire, "the turn's total is below the responses it ends")
        return unchanged(delta) ? null : delta
      }
      const previous = state.calls.get(id!) ?? null
      // A counter a later record leaves out stands as the response last reported it: nothing was added, not unknown.
      const reported = filled(usage, previous)
      const { delta, regressed } = minus(reported, previous)
      if (regressed) throw new UsageDecodeError(row.wire, `usage decreased within response ${id}`)
      state.calls.set(id!, reported)
      state.turn = { counted: plus(state.turn?.counted ?? null, delta), subagents: subagent || (state.turn?.subagents ?? false) }
      return unchanged(delta) ? null : delta
    }
    case 'cumulative': {
      const { usage } = readings[0]!
      const { delta, regressed } = minus(usage, state.totals)
      state.totals = usage
      if (regressed) return usage
      return unchanged(delta) ? null : delta
    }
    case 'thread-total-with-baseline': {
      const { usage, last } = readings[0]!
      if (last === undefined) return usage
      const previous = state.totals ?? (last === null ? null : minus(usage, last).delta)
      state.totals = usage
      if (previous === null) return null
      const { delta, regressed } = minus(usage, previous)
      // Totals that fall restart the thread's count (a compaction or a new thread): the last request is the spend.
      if (regressed) return last
      if (unchanged(delta)) return null
      if (last !== null && !agrees(delta, last)) throw new UsageDecodeError(row.wire, 'thread total advanced by other than its last request')
      return delta
    }
  }
}
