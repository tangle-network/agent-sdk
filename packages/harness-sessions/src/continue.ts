import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { readFile } from 'node:fs/promises'
import type { PortableContextMessagePlan, PortableContextPartPlan } from '@tangle-network/agent-interface'
import { continueSource } from './continue-source.js'
import { continueTargets, type ContinueCount, type ContinueCounts, type ContinuedSession,
  type ContinuePreview, type ContinueSessionOptions } from './continue-types.js'
import type { Part } from './schema.js'

function count(reason: string, leftOut = 0): ContinueCount {
  return { whole: 0, changed: 0, leftOut, reason }
}

function kindOf(part: Exclude<Part, { type: 'text' }>) {
  switch (part.type) {
    case 'tool-call': return 'toolCalls'
    case 'tool-result': return 'toolResults'
    case 'reasoning': return 'reasoning'
    case 'attachment': return part.mediaType.startsWith('image/') ? 'images' : 'attachments'
  }
}

async function profilePartCount(file?: string): Promise<number> {
  if (file === undefined) return 0
  const text = await readFile(file, 'utf8')
  let value: unknown
  try { value = JSON.parse(text) } catch { throw new Error('The profile must be a JSON object') }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('The profile must be a JSON object')
  return Object.keys(value).length
}

export function continueSession(options: ContinueSessionOptions & { dryRun: true }): Promise<ContinuePreview>
export function continueSession(options: ContinueSessionOptions & { dryRun?: false }): Promise<ContinuedSession>
export function continueSession(options: ContinueSessionOptions): Promise<ContinuePreview | ContinuedSession>
export async function continueSession(options: ContinueSessionOptions): Promise<ContinuePreview | ContinuedSession> {
  const { harness } = options.on
  if (!continueTargets.includes(harness)) throw new Error('Choose one of ' + continueTargets.join(', '))
  if (!options.dryRun) throw new Error('Native writing is pending qualification. Run harness-sessions continue <session> --on ' + harness + ' --dry-run')
  if (harness !== 'codex' && harness !== 'claude-code') throw new Error('This target has no import plan yet. Run harness-sessions continue <session> --on codex --dry-run')
  const session = await continueSource(options.source)
  const end = options.from === undefined ? session.messages.length - 1 : session.messages.findIndex(message => message.id === options.from)
  if (end < 0) throw new Error(options.from === undefined ? 'Source has no messages' : 'Selected source message was not found')
  const messages = session.messages.slice(0, end + 1)
  const counts: ContinueCounts = {
    messages: count('Native user and assistant text can be represented. Mixed messages count as changed.'),
    toolCalls: count('Tool call import awaits native qualification.'),
    toolResults: count('Tool result import awaits native qualification.'),
    reasoning: count('Private reasoning stays in the source.'),
    images: count('Image import awaits native qualification.'),
    attachments: count('Other attachments stay in the source.'),
    subagents: count('Child sessions stay in the source.', options.from === undefined ? session.children.length :
      session.children.filter(child => messages.some(message => message.parts.some(part =>
        part.type === 'tool-call' && part.toolCallId === child.toolCallId))).length),
    backgroundWork: count('Active background work stays in the source. Only recorded failures are countable.',
      options.from === undefined ? session.tally.backgroundFailures : 0),
    goal: count('Goal materialization awaits native qualification.', options.goal ? 1 : 0),
    profileParts: count('Profile fields stay local until the target supports them.', await profilePartCount(options.on.profile)),
  }
  const decisions = messages.map((message): PortableContextMessagePlan => {
    const natural = message.actor !== 'injected' && (message.role === 'user' || message.role === 'assistant')
    const parts = message.parts.map((part, partIndex): PortableContextPartPlan => {
      if (part.type === 'text' && natural && part.text.length > 0) return { partIndex, action: 'include' }
      if (part.type === 'text') return { partIndex, action: 'omit', reason: 'Empty or harness-generated text.' }
      const kind = kindOf(part)
      counts[kind].leftOut++
      return { partIndex, action: 'omit', reason: counts[kind].reason }
    })
    if (!parts.some(part => part.action === 'include')) {
      counts.messages.leftOut++
      return { messageId: message.id, action: 'omit', parts, reason: 'No selected content for the destination.' }
    }
    if (parts.every(part => part.action === 'include')) counts.messages.whole++
    else counts.messages.changed++
    return { messageId: message.id, action: 'include', parts }
  })
  if (!counts.messages.whole && !counts.messages.changed) throw new Error('Source has no transferable conversation text at this boundary')
  return { harness, sessionId: null, resume: [], receipt: {
    status: 'dry-run', operation: options.fork ? 'fork' : 'continue',
    destination: { harness, model: options.on.model, cwd: resolve(options.on.cwd ?? session.cwd ?? process.cwd()),
      home: resolve(options.on.home ?? homedir()) },
    sourceSessionId: session.nativeSessionId, from: messages[end].id, messages: decisions, planned: counts,
  } }
}
