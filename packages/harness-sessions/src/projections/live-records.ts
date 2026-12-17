import { stripVTControlCharacters } from 'node:util'
import { claudeRecordIsMachine, claudeTypedPromptText } from '../formats/claude-records.js'
import { codexInjectedUserText } from '../formats/codex-records.js'

import { asksRecipient, deliveredBodies, doorbell, inboxRead, launchSupervisor } from './live-input.js'

export type NativeHarness = 'claude-code' | 'codex'
type Row = Record<string, unknown>
export function row(value: unknown): Row {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}
}
function content(value: unknown): string {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return ''
  return value.map(part => row(part).text).filter(t => typeof t === 'string').join('\n')
}
function clean(value: string): string {
  return stripVTControlCharacters(value.replace(/(?:\x1b\]|\x9d)[\s\S]*?(?:\x07|\x1b\\|\x9c|$)/gu, ''))
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/gu, '').trim()
}
export interface Facts {
  cwd: string | null
  child: boolean
  parentId: string | null
  supervisor: string | null
  inboxIds: string[]
  inboxCalls: { id: string; selected: boolean }[]
  forkAt: string | null
  summary: string
  question: boolean
  lastHumanAt: string | null
  lastAgentAt: string | null
  state: 'working' | 'idle' | 'needs-you' | 'limited' | 'failed' | 'done'
  reason: 'permission' | 'question' | 'turn-ended' | 'limit' | 'error' | 'stopped' | null
  since: string | null
  evidenceAt: string | null
  pendingQuestions: { callId: string; index: number; text: string; at: string; options: string[] }[]
  approvals: string[]
}
export function initialFacts(child: boolean): Facts {
  return { child, parentId: null, supervisor: null, inboxIds: [], inboxCalls: [], forkAt: null, cwd: null, summary: '', question: false, lastHumanAt: null, lastAgentAt: null,
    state: 'idle', reason: null, since: null, evidenceAt: null, pendingQuestions: [], approvals: [] }
}
function enter(f: Facts, at: string, state: Facts['state'], reason: Facts['reason'] = null) {
  if (f.state !== state || f.reason !== reason || !f.since) f.since = at
  f.state = state
  f.reason = reason
  f.evidenceAt = at
}
function agent(f: Facts, at: string, value: string) {
  const line = clean(value).split(/\r?\n/u).at(-1)?.trim()
  f.lastAgentAt = at
  if (!line) { f.question = false; return }
  f.summary = Array.from(line).slice(0, 200).join('')
  f.question = asksRecipient(value, f.child || f.supervisor !== null)
}
function end(f: Facts, at: string) {
  f.pendingQuestions = []
  f.approvals = []
  if (f.question) enter(f, at, 'needs-you', 'question')
  else enter(f, at, f.child ? 'done' : 'idle', 'turn-ended')
}
function active(f: Facts, at: string) {
  if (f.approvals.length === 0) enter(f, at, 'working')
}
function failed(f: Facts, at: string, detail: unknown) {
  f.approvals = []
  f.pendingQuestions = []
  const limit = /\b429\b|(?:usage|rate|seat)[ _-]?limit|quota|too many requests|hit your limit/iu.test(JSON.stringify(detail))
  enter(f, at, limit ? 'limited' : 'failed', limit ? 'limit' : 'error')
}
function answered(f: Facts, at: string, value: string, typed: boolean) {
  const normalized = value.trim().toLowerCase()
  const matching = f.pendingQuestions.filter(q => q.options.some(o => normalized === o.toLowerCase()))
  // With multiple concurrent prompts a free-form reply cannot identify all of them.
  if (matching.length === 1) f.pendingQuestions = f.pendingQuestions.filter(q => q !== matching[0])
  else if (f.pendingQuestions.length === 1 && (typed && !/^\/goal\b/u.test(normalized) || /^(?:[^.!?]{1,65}[:,]\s+)?(?:yes|no|confirmed|approved?|authoriz(?:e|ed)|proceed|deny|denied|declin(?:e|ed)|go ahead|use|choose)\b/iu.test(normalized))) f.pendingQuestions = []
  f.question = false
  active(f, at)
}
function input(f: Facts, at: string, value: string, machine: boolean) {
  const bell = doorbell.exec(value)?.[1]
  if (bell) {
    if ((f.pendingQuestions.length || f.question) && !f.inboxIds.includes(bell)) f.inboxIds.push(bell)
    return
  }
  const reply = /^\s*<send_user_message_question_reply>([\s\S]+?)<\/send_user_message_question_reply>\s*$/u.exec(value)
  if (reply) {
    try {
      const answers: unknown = JSON.parse(reply[1]!)
      if (!Array.isArray(answers)) return
      for (const answer of answers) {
        if (typeof row(answer).answer !== 'string') continue
        const itemId = row(answer).questionItemId
        if (typeof itemId !== 'string') continue
        const ids: unknown = JSON.parse(itemId)
        if (!Array.isArray(ids) || typeof ids[1] !== 'string' || !Number.isInteger(ids[2])) continue
        f.pendingQuestions = f.pendingQuestions.filter(q => q.callId !== ids[1] || q.index !== ids[2])
        if (!f.child) f.lastHumanAt = at
        f.question = false
        active(f, at)
      }
    } catch { /* Incomplete or unrecognized answer envelope. */ }
  } else if (!machine && !relay.test(value)) {
    if (!f.lastHumanAt) f.supervisor ??= launchSupervisor(value)
    if (!f.child) f.lastHumanAt = at
    answered(f, at, value, true)
  }
}
function trackInbox(f: Facts, call: string, cmd: unknown) {
  if ((f.pendingQuestions.length || f.question) && typeof cmd === 'string' && inboxRead.test(cmd) && !f.inboxCalls.some(c => c.id === call)) {
    f.inboxCalls.push({ id: call, selected: /\[\s*\.id\s*,\s*\.body\s*\]\s*\|\s*@tsv/u.test(cmd) })
  }
}
function inboxOutput(f: Facts, at: string, call: unknown, output: unknown) {
  const read = f.inboxCalls.find(c => c.id === call)
  if (!read) return
  f.inboxCalls = f.inboxCalls.filter(c => c !== read)
  for (const receipt of deliveredBodies(output, f.inboxIds, read.selected)) {
    answered(f, at, receipt.body, false)
    f.inboxIds = f.inboxIds.filter(id => id !== receipt.id)
  }
}
const relay = /^\s*(?:<teammate-message\b|<subagent_notification\b|\[inter.session message\]|Message Type: (?:MESSAGE|FINAL_ANSWER))/iu
function claude(f: Facts, r: Row, at: string) {
  if (!f.child && r.isSidechain === true) return
  if (typeof r.cwd === 'string') f.cwd = r.cwd
  const m = row(r.message)
  const a = row(r.attachment)
  if (r.type === 'user' || (a.type === 'queued_command' && a.commandMode === 'prompt')) {
    const value = content(r.type === 'user' ? m.content : a.prompt)
    // Fleet can start the SDK directly. Its first prompt identifies the
    // supervisor even though an SDK prompt does not establish human input.
    if (r.type === 'user' && r.entrypoint === 'sdk-cli' && !r.isMeta && !r.isCompactSummary &&
        !f.lastHumanAt && !f.lastAgentAt && !f.child && !f.supervisor) f.supervisor = launchSupervisor(value)
    if (value.startsWith('[Request interrupted by user')) {
      f.pendingQuestions = []; f.approvals = []; enter(f, at, 'idle', 'stopped'); return
    }
    if (value.trim()) input(f, at, value, claudeRecordIsMachine({ text: value,
      isMeta: r.isMeta === true, isCompactSummary: r.isCompactSummary === true,
      entrypoint: typeof r.entrypoint === 'string' ? r.entrypoint : undefined }) || !claudeTypedPromptText(value).trim())
    if (Array.isArray(m.content)) for (const block of m.content.map(row)) {
      if (block.type !== 'tool_result') continue
      inboxOutput(f, at, block.tool_use_id, block.content)
      f.pendingQuestions = f.pendingQuestions.filter(q => q.callId !== block.tool_use_id)
      active(f, at)
    }
  } else if (r.type === 'assistant') {
    if (Array.isArray(m.content)) for (const block of m.content.map(row)) {
      if (block.type !== 'tool_use' || typeof block.id !== 'string') continue
      if (block.name === 'Bash') trackInbox(f, block.id, row(block.input).command)
      if (block.name === 'AskUserQuestion') addQuestions(f, at, block.id, row(block.input).questions)
    }
    const value = content(m.content)
    agent(f, at, value)
    if (r.isApiErrorMessage || m.model === '<synthetic>') failed(f, at, [r.error, value])
    else if (m.stop_reason === 'end_turn' || m.stop_reason === 'stop_sequence') end(f, at)
    else active(f, at)
  } else if (r.type === 'system' && r.subtype === 'api_error') failed(f, at, r.error ?? r.content)
  else if (r.type === 'call-started' || r.type === 'api-request') active(f, at)
}
function addQuestions(f: Facts, at: string, callId: string, questions: unknown) {
  if (!Array.isArray(questions) || f.pendingQuestions.some(q => q.callId === callId)) return
  for (const [index, question] of questions.entries()) {
    const q = row(question)
    const text = q.question ?? q.title
    if (typeof text !== 'string') continue
    const label = Array.from(clean(text).replace(/\s+/gu, ' ')).slice(0, 200).join('')
    const options = (Array.isArray(q.options) ? q.options : []).map(o => typeof o === 'string' ? o : row(o).label)
      .filter((o): o is string => typeof o === 'string')
    if (label) f.pendingQuestions.push({ callId, index, text: label, at, options })
  }
}
function codex(f: Facts, r: Row, at: string, id: string) {
  const p = row(r.payload)
  if (typeof p.thread_id === 'string' && p.thread_id !== id) return
  if (r.type === 'session_meta') {
    if ((p.id ?? p.session_id) !== id) return
    if (typeof p.cwd === 'string') f.cwd = p.cwd
    const spawn = row(row(row(p.source).subagent).thread_spawn)
    const parent = p.parent_thread_id ?? spawn.parent_thread_id
    if (typeof parent === 'string') f.parentId = parent
    f.child ||= Boolean(parent || row(p.source).subagent || row(p.thread_source).subagent)
    if (p.forked_from_id) f.forkAt = at
    return
  }
  if (f.forkAt && at < f.forkAt) return
  const kind = String(p.type ?? '')
  if (r.type === 'event_msg') {
    if (kind === 'task_started') { f.question = false; f.inboxCalls = []; f.approvals = []; f.pendingQuestions = []; active(f, at) }
    else if (kind === 'task_complete') {
      if (p.error) failed(f, at, p.error)
      else if (f.state !== 'limited' && f.state !== 'failed') {
        if (typeof p.last_agent_message === 'string') agent(f, at, p.last_agent_message)
        end(f, at)
      }
    } else if (kind === 'error' || kind === 'stream_error') failed(f, at, p)
    else if (kind === 'turn_aborted') { f.pendingQuestions = []; f.approvals = []; enter(f, at, 'idle', 'stopped') }
    else if (kind === 'request_user_input_response') {
      f.pendingQuestions = f.pendingQuestions.filter(q => q.callId !== p.call_id)
    }
    else if (kind === 'exec_approval_request' || kind === 'apply_patch_approval_request') {
      const key = String(p.call_id ?? p.approval_id ?? '')
      if (!f.approvals.includes(key)) f.approvals.push(key)
      enter(f, at, 'needs-you', 'permission')
    } else if (kind === 'exec_approval_response' || kind === 'exec_command_begin' || kind === 'exec_command_end' || kind === 'apply_patch_approval_response') {
      f.approvals = f.approvals.filter(key => key !== (p.call_id ?? p.approval_id ?? ''))
      active(f, at)
    }
    return
  }
  if (r.type !== 'response_item') return
  if (kind === 'message') {
    const value = content(p.content)
    if (p.role === 'assistant') {
      agent(f, at, value)
      if (p.phase === 'final_answer') end(f, at)
      else { f.question = false; active(f, at) }
    } else if (p.role === 'user' && value) input(f, at, value, codexInjectedUserText(value))
  } else if (kind.endsWith('_call_output')) {
    inboxOutput(f, at, p.call_id, p.output)
    const pending = f.pendingQuestions.find(q => q.callId === p.call_id)
    if (pending) {
      let receipt = p.output
      if (typeof receipt === 'string') {
        try { receipt = JSON.parse(receipt) } catch { /* Text answers have no envelope. */ }
      }
      // Async acceptance only enqueues the question. A synchronous answer,
      // a rejection or a later answer for this call closes the pending input.
      if (row(receipt).accepted !== true || row(receipt).answers !== undefined) {
        f.pendingQuestions = f.pendingQuestions.filter(q => q.callId !== pending.callId)
      }
    }
    f.approvals = f.approvals.filter(key => key !== p.call_id)
    active(f, at)
  } else if (kind.endsWith('_call') || kind === 'reasoning') {
    if (kind === 'custom_tool_call' && typeof p.call_id === 'string') trackInbox(f, p.call_id, p.input)
    if (kind === 'function_call' && typeof p.arguments === 'string') {
      const name = String(p.name).split('.').at(-1)
      let args: Row = {}
      try { args = row(JSON.parse(p.arguments)) } catch { /* unfinished arguments */ }
      if (typeof p.call_id === 'string') {
        if (name === 'request_user_input' || name === 'request_user_input_async') addQuestions(f, at, p.call_id, args.questions)
        if (name === 'exec_command') trackInbox(f, p.call_id, args.cmd)
      }
      if (name === 'exec_command' && args.sandbox_permissions === 'require_escalated' && typeof p.call_id === 'string') {
        if (!f.approvals.includes(p.call_id)) f.approvals.push(p.call_id)
        enter(f, at, 'needs-you', 'permission')
        return
      }
    }
    active(f, at)
  }
}
export function observe(f: Facts, harness: NativeHarness, r: Row, id: string) {
  if (typeof r.timestamp !== 'string' || !Number.isFinite(Date.parse(r.timestamp))) return
  const at = new Date(r.timestamp).toISOString()
  if (harness === 'claude-code') claude(f, r, at)
  else codex(f, r, at, id)
}

// Codex writes canonical headers ahead of potentially megabyte-sized encrypted
// reasoning, tool output and token accounting. Read the complete JSON for any
// unfamiliar shape and for every record that can change a request's lifetime.
const nativeHeader = /^\{"timestamp":"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)",(?:"ordinal":\d+,)?"type":"(\w+)","payload":\{"type":"(\w+)"/u
export function observeIndexedLine(f: Facts, bytes: Buffer, id: string) {
  const header = bytes.toString('latin1', 0, Math.min(bytes.length, 384))
  const m = nativeHeader.exec(header)
  if (m) {
    const at = m[1]!, type = m[2]!, kind = m[3]!
    if (f.forkAt && at < f.forkAt) return
    if (type === 'event_msg' && /^(?:token_count|item_completed|item_started|thread_settings_applied|agent_message|agent_reasoning|user_message)$/u.test(kind)) return
    if (type === 'response_item') {
      if (kind === 'message' && /"role":"(?:developer|system)"/u.test(header.split('"content":')[0]!)) return
      if (kind === 'additional_tools' || kind === 'configuration_update') return
      const tool = kind.endsWith('_call') || kind.endsWith('_call_output')
      if ((kind === 'reasoning' || tool) && !bytes.includes('"thread_id":')) {
        let relevant = false
        if (kind === 'function_call') relevant = bytes.includes('request_user_input') || bytes.includes('require_escalated') || bytes.includes('fleet')
        else if (kind === 'custom_tool_call') relevant = bytes.includes('fleet')
        else if (kind.endsWith('_call_output')) {
          const call = /"call_id":"([\w-]+)"/u.exec(header)?.[1]
          relevant = !call || f.approvals.includes(call) || f.inboxCalls.some(c => c.id === call) || f.pendingQuestions.some(q => q.callId === call)
        }
        if (!relevant) { active(f, at); return }
      }
    }
  } else if (/^\{"timestamp":"[^"]+",(?:"ordinal":\d+,)?"type":"(?:compacted|token_usage_record|world_state|turn_context)"/u.test(header)) return
  let record: Row
  try { record = row(JSON.parse(bytes.toString('utf8'))) } catch { return }
  observe(f, 'codex', record, id)
}
