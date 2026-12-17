import { stripVTControlCharacters } from 'node:util'
import { claudeRecordIsMachine, claudeTypedPromptText } from '../formats/claude-records.js'
import { codexInjectedUserText } from '../formats/codex-records.js'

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
  forkAt: string | null
  summary: string
  question: boolean
  lastHumanAt: string | null
  lastAgentAt: string | null
  state: 'working' | 'idle' | 'needs-you' | 'limited' | 'failed' | 'done'
  reason: 'permission' | 'question' | 'turn-ended' | 'limit' | 'error' | 'stopped' | null
  since: string | null
  evidenceAt: string | null
  pendingQuestions: { callId: string; text: string; at: string }[]
  approvals: string[]
}
export function initialFacts(child: boolean): Facts {
  return { child, parentId: null, forkAt: null, cwd: null, summary: '', question: false, lastHumanAt: null, lastAgentAt: null,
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
  if (!line) return
  f.summary = Array.from(line).slice(0, 200).join('')
  f.question = /^(?:please )?(?:choose|confirm whether|let me know (?:which|whether)|tell me which)\b/iu.test(line) || /[?？][\s"'’”)*_`]*$/u.test(line)
}
function end(f: Facts, at: string) {
  f.pendingQuestions = []
  f.approvals = []
  if (f.child) enter(f, at, 'done', 'turn-ended')
  else enter(f, at, 'needs-you', f.question ? 'question' : 'turn-ended')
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
const relay = /^\s*(?:<teammate-message\b|<subagent_notification\b|\[inter.session message\]|Message Type: (?:MESSAGE|FINAL_ANSWER))/iu
function claude(f: Facts, r: Row, at: string) {
  if (!f.child && r.isSidechain === true) return
  if (typeof r.cwd === 'string') f.cwd = r.cwd
  const m = row(r.message)
  const a = row(r.attachment)
  if (r.type === 'user' || (a.type === 'queued_command' && a.commandMode === 'prompt')) {
    const value = content(r.type === 'user' ? m.content : a.prompt)
    if (value.startsWith('[Request interrupted by user')) { enter(f, at, 'idle', 'stopped'); return }
    if (value && !f.child && !relay.test(value) && !claudeRecordIsMachine({ text: value,
      isMeta: r.isMeta === true, isCompactSummary: r.isCompactSummary === true,
      entrypoint: typeof r.entrypoint === 'string' ? r.entrypoint : undefined }) && claudeTypedPromptText(value).trim()) {
      f.lastHumanAt = at
      active(f, at)
    } else if (Array.isArray(m.content) && m.content.some(b => row(b).type === 'tool_result')) active(f, at)
  } else if (r.type === 'assistant') {
    const value = content(m.content)
    agent(f, at, value)
    if (r.isApiErrorMessage || m.model === '<synthetic>') failed(f, at, [r.error, value])
    else if (m.stop_reason === 'end_turn' || m.stop_reason === 'stop_sequence') end(f, at)
    else active(f, at)
  } else if (r.type === 'system' && r.subtype === 'api_error') failed(f, at, r.error ?? r.content)
  else if (r.type === 'call-started' || r.type === 'api-request') active(f, at)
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
    if (kind === 'task_started') { f.approvals = []; f.pendingQuestions = []; active(f, at) }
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
      else active(f, at)
    } else if (p.role === 'user' && value && !f.child && !relay.test(value) && !codexInjectedUserText(value)) {
      f.lastHumanAt = at
      active(f, at)
    }
  } else if (kind.endsWith('_call_output')) {
    const pending = f.pendingQuestions.find(q => q.callId === p.call_id)
    if (pending) {
      let receipt = p.output
      if (typeof receipt === 'string') {
        try { receipt = JSON.parse(receipt) } catch { /* Text answers have no envelope. */ }
      }
      // Async acceptance only enqueues the question. A synchronous answer,
      // a rejection or a later answer for this call closes the pending input.
      if (row(receipt).accepted !== true || row(receipt).answers !== undefined) {
        f.pendingQuestions = f.pendingQuestions.filter(q => q !== pending)
      }
    }
    f.approvals = f.approvals.filter(key => key !== p.call_id)
    active(f, at)
  } else if (kind.endsWith('_call') || kind === 'reasoning') {
    if (kind === 'function_call' && typeof p.arguments === 'string') {
      const name = String(p.name).split('.').at(-1)
      let args: Row = {}
      try { args = row(JSON.parse(p.arguments)) } catch { /* unfinished arguments */ }
      if ((name === 'request_user_input' || name === 'request_user_input_async') && typeof p.call_id === 'string' && Array.isArray(args.questions)) {
        const text = args.questions.map(q => row(q).question ?? row(q).title).filter(q => typeof q === 'string').join(' ')
        const label = Array.from(clean(text).replace(/\s+/gu, ' ')).slice(0, 200).join('')
        if (label && !f.pendingQuestions.some(q => q.callId === p.call_id)) {
          f.pendingQuestions.push({ callId: p.call_id, text: label, at })
        }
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
