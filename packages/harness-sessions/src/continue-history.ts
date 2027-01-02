import { createHash } from 'node:crypto'
import { looksLikeCredential } from '@tangle-network/agent-interface'
import type { PortableContextMessagePlan } from '@tangle-network/agent-interface'
import type { SessionMessage, SessionToolCall } from './schema.js'
import type { ContinueCount, ContinueCounts, ContinueHarness } from './continue-types.js'

export type HistoryPart =
  | { type: 'text'; text: string }
  | { type: 'call'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'result'; id: string; text: string; isError: boolean }

export interface HistoryMessage {
  id: string
  role: 'user' | 'assistant'
  at: string | null
  parts: HistoryPart[]
}

function count(reason: string): ContinueCount { return { whole: 0, changed: 0, leftOut: 0, reason } }

export function historyCounts(): ContinueCounts {
  return {
    messages: count('Counts describe the selected parts of each source message.'),
    toolCalls: count('Paired calls with JSON object inputs use native tool records.'),
    toolResults: count('Paired textual results use native tool records.'),
    reasoning: count('Private reasoning stays in the source.'),
    images: count('Image materialization is unavailable.'),
    attachments: count('Other attachments stay in the source.'),
    subagents: count('Child sessions stay in the source.'),
    backgroundWork: count('Only recorded background failures are countable.'),
    goal: count('Goal materialization is unavailable.'),
    profileParts: count('Profile fields stay local until the target supports them.'),
  }
}

function account(count: ContinueCount, outcome: 'whole' | 'changed' | 'leftOut', reason?: string) {
  count[outcome]++
  if (reason && !count.reason.includes(reason)) count.reason += ' ' + reason
}

const keySuffix = /(?:secret|token|secret[_-]?access[_-]?key)$/i
const assignment = /(?:password|api[_-]?key|authorization|secret|token|secret[_-]?access[_-]?key)\s*["']?\s*[:=]\s*\S/i
const address = /\/\/[^/\s:@?#]*:[^/\s@?#]+@/
const keyPrefix = /\b(?:xoxb-|npm_|AIza|eyJ)/

function privateText(text: string): boolean {
  return looksLikeCredential(text) || assignment.test(text) || address.test(text) || keyPrefix.test(text)
}

function privateContent(value: unknown): boolean {
  if (typeof value === 'string') return privateText(value)
  if (Array.isArray(value)) return value.some(privateContent)
  return !!value && typeof value === 'object' && Object.entries(value).some(([key, child]) =>
    /^(?:authorization|cookie|password|api[_-]?key|signature|thinking|encrypted_content)$/i.test(key) ||
    keySuffix.test(key) || privateText(key) || privateContent(child))
}

// Reserve every already-portable spelling before assigning replacements so an
// existing call cannot be mistaken for another call's generated identifier.
function portableIdentifiers(values: string[], prefix: string) {
  const ids = new Map<string, string>()
  const used = new Set<string>()
  const pending = new Set<string>()
  for (const value of values) {
    if (value.length > 0 && value.length <= 64 && !/[^A-Za-z0-9_-]/u.test(value)) {
      ids.set(value, value)
      used.add(value)
    } else pending.add(value)
  }
  for (const value of [...pending].sort()) {
    const base = prefix + createHash('sha256').update(value, 'utf16le').digest('hex').slice(0, 32)
    let id = base
    for (let suffix = 1; used.has(id); suffix++) id = base + '_' + suffix
    ids.set(value, id)
    used.add(id)
  }
  return ids
}

function nativePair(call: SessionToolCall, id: string, name: string) {
  if (!call.result) return null
  const wrapped = typeof call.input === 'string'
  const input = wrapped ? { input: call.input } : call.input
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const output = call.result.output
  const plain = typeof output === 'string'
  const onlyText = Array.isArray(output) && output.every(block => block?.type === 'text' && typeof block.text === 'string')
  const text = plain ? output : onlyText ? output.map(block => block.text).join('\n') : call.result.text
  if (text === null || privateContent([call.name, call.id, input, text])) return null
  return {
    call: { type: 'call' as const, id, name, input: input as Record<string, unknown> },
    result: { type: 'result' as const, id, text, isError: call.result.isError },
    callChanged: wrapped || id !== call.id || name !== call.name,
    resultChanged: !plain || id !== call.id,
  }
}

/** The selected boundary must itself contain the result: a later result never leaks into a fork. */
export function selectHistory(messages: SessionMessage[], calls: SessionToolCall[], counts: ContinueCounts, harness: ContinueHarness) {
  const resultIds = new Set(messages.flatMap(message => message.parts.flatMap(part =>
    message.role === 'tool' && part.type === 'tool-result' ? [part.toolCallId] : [])))
  const completed = calls.filter(call => resultIds.has(call.id))
  const ids = portableIdentifiers(completed.map(call => call.id), 'call_')
  const names = portableIdentifiers(completed.map(call => call.name), 'tool_')
  const pairs = new Map(completed.map(call => [call.id, nativePair(call, ids.get(call.id)!,
    harness === 'kimi-code' ? call.name : names.get(call.name)!)]))
  if (harness === 'opencode') counts.messages.reason += ' Result messages are folded into their native tool part.'
  if (harness === 'grok') counts.toolResults.reason += ' Failed results carry an error prefix in model history.'
  const active = new Set<string>()
  const history: HistoryMessage[] = []
  const decisions: PortableContextMessagePlan[] = []

  for (const message of messages) {
    const parts: HistoryPart[] = []
    const decision: PortableContextMessagePlan = { messageId: message.id, action: 'include', parts: [] }
    let changed = false
    for (const [partIndex, part] of message.parts.entries()) {
      let selected: HistoryPart | undefined
      let reason = 'Empty or harness-generated text.'
      if (part.type === 'text') {
        if (message.actor !== 'injected' && (message.role === 'user' || message.role === 'assistant') && part.text.length) {
          if (privateContent(part.text)) reason = 'Credential-bearing text stays in the source.'
          else selected = part
        }
      } else if (part.type === 'tool-call' || part.type === 'tool-result') {
        const pair = pairs.get(part.toolCallId)
        const isCall = part.type === 'tool-call'
        const kind = isCall ? counts.toolCalls : counts.toolResults
        const resultChanged = pair?.resultChanged || (pair?.result.isError && (harness === 'codex' || harness === 'grok'))
        if (isCall && message.role === 'assistant' && pair && !active.has(part.toolCallId)) {
          active.add(part.toolCallId)
          selected = pair.call
          if (pair.callChanged) changed = true
        } else if (!isCall && message.role === 'tool' && pair && active.delete(part.toolCallId)) {
          selected = pair.result
          if (resultChanged || harness === 'opencode') changed = true
        }
        reason = 'Incomplete, private or unrepresentable tool data stays in the source.'
        const transformed = isCall ? pair?.callChanged : resultChanged
        account(kind, !selected ? 'leftOut' : transformed ? 'changed' : 'whole', !selected ? reason :
          transformed ? 'Tool references, input or result were adapted to the destination format.' : undefined)
      } else {
        const kind = part.type === 'reasoning' ? counts.reasoning : part.mediaType.startsWith('image/') ? counts.images : counts.attachments
        kind.leftOut++
        reason = kind.reason
      }
      if (selected) {
        parts.push(selected)
        decision.parts.push({ partIndex, action: 'include' })
      } else {
        decision.parts.push({ partIndex, action: 'omit', reason })
      }
    }
    if (!parts.length) {
      decision.action = 'omit'
      decision.reason = 'No selected content for the destination.'
      counts.messages.leftOut++
    } else {
      if (harness === 'pi' && parts.length > 1 && parts.every(part => part.type === 'result')) {
        changed = true
        if (!counts.messages.reason.includes('one entry per result')) counts.messages.reason += ' Pi stores one entry per result.'
      }
      account(counts.messages, changed || parts.length !== message.parts.length ? 'changed' : 'whole')
      history.push({ id: message.id, role: message.role === 'assistant' ? 'assistant' : 'user', at: message.at, parts })
    }
    decisions.push(decision)
  }
  if (active.size) throw new Error('Tool sequence is incomplete at this message boundary')
  if (!history.length) throw new Error('Source has no transferable conversation at this boundary')
  return { history, decisions }
}
