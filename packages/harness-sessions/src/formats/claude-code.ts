import { isRecord } from '@tangle-network/agent-core'
import { basename, join } from 'node:path'
import { SessionBuilder, count, sessionError, str, textOf, usageOrNull, type BuildMode } from '../builder.js'
import type { HarnessSessionReader, LocateOptions, Part, ReadOptions, SessionRef, SessionToolDefinition, TokenUsage } from '../schema.js'
import { fileRecords, type RecordSource, type SourceStats } from '../source.js'
import { foldedReader, runFold, type SessionFold } from './fold.js'
import { CLAUDE_CODE_STORES, EVIDENCE, LOCATE_READS, mapLimit, mtimeMs, storeGlob, walkFiles, withinPath } from '../stores.js'
import { headRecord } from './head.js'
import { claudeRecordIsMachine, claudeTypedPromptText } from './claude-records.js'
import { decodeUsage, UsageDecodeError, usageState, type HarnessUsage } from '../usage/decode-usage.js'
import { USAGE_ROWS } from '../usage/usage-row.js'

const FORMAT = 'claude-code.projects-jsonl' as const
const STORE = CLAUDE_CODE_STORES[0]
const HARNESS = 'claude-code'

function usageOf(value: unknown): TokenUsage | null {
  if (!isRecord(value)) return null
  const details = isRecord(value.output_tokens_details) ? value.output_tokens_details : {}
  return usageOrNull({
    input: count(value.input_tokens),
    output: count(value.output_tokens),
    reasoning: count(details.thinking_tokens),
    cacheRead: count(value.cache_read_input_tokens),
    cacheWrite: count(value.cache_creation_input_tokens),
  })
}

/**
 * The usage of a `claude -p --output-format stream-json` capture, whose `assistant` records carry only the counts
 * their response opened with. The session's total is decoded from the whole stream. A response keeps its output
 * count only when its own `message_delta` reported it, or when it is its turn's one response; otherwise it is null.
 */
function streamUsage(builder: SessionBuilder): { observe(record: Record<string, unknown>): void; finish(): void } {
  const state = usageState()
  const total: TokenUsage = { input: null, output: null, reasoning: null, cacheRead: null, cacheWrite: null }
  const final = new Set<string>()
  let streamed = false
  let readable = true
  let turnStart = 0
  const add = (key: keyof TokenUsage, value: number | null): void => {
    if (value !== null) total[key] = (total[key] ?? 0) + value
  }
  const tally = (usage: HarnessUsage): void => {
    add('input', usage.input === null ? null : usage.input - (usage.cacheRead ?? 0) - (usage.cacheWrite ?? 0))
    for (const key of ['output', 'reasoning', 'cacheRead', 'cacheWrite'] as const) add(key, usage[key])
  }
  return {
    observe(record) {
      if (record.type === 'system' && record.subtype === 'init') streamed = true
      if (!streamed) return
      try {
        const { usage } = decodeUsage(USAGE_ROWS['claude-stream-json'], record, state)
        if (usage !== null) tally(usage)
      } catch (error) {
        if (!(error instanceof UsageDecodeError)) throw error
        readable = false
      }
      const event = record.type === 'stream_event' && isRecord(record.event) ? record.event : null
      if (event?.type === 'message_delta') {
        const id = str(record.api_message_id) ?? state.open.get(str(record.parent_tool_use_id) ?? '')
        const call = id === undefined ? undefined : builder.getModelCall(id)
        const usage = usageOf(event.usage)
        if (call && usage) {
          final.add(call.id)
          call.usage = usage
          call.stopReason = (isRecord(event.delta) ? str(event.delta.stop_reason) : null) ?? call.stopReason
        }
      }
      if (record.type !== 'result') return
      const calls = builder.modelCalls.slice(turnStart).filter((call) => call.usage !== null)
      turnStart = builder.modelCalls.length
      const only = calls.length === 1 ? calls[0]! : null
      const usage = usageOf(record.usage)
      if (only && usage && (usage.output ?? 0) >= (only.usage?.output ?? 0)) {
        final.add(only.id)
        only.usage = usage
        only.stopReason ??= str(record.stop_reason)
      }
    },
    finish() {
      if (!streamed) return
      const opened = builder.modelCalls.filter((call) => call.usage !== null && !final.has(call.id))
      for (const call of opened) call.usage = { ...call.usage!, output: null, reasoning: null }
      const cut = state.turn !== null && opened.some((call) => builder.modelCalls.indexOf(call) >= turnStart)
      if (cut) builder.gap('the stream ended inside a turn, so its output tokens are not known')
      builder.setSessionUsage(readable ? usageOrNull(cut ? { ...total, output: null, reasoning: null } : total) : null)
    },
  }
}

function firstText(parts: Part[]): string {
  for (const part of parts) if (part.type === 'text') return part.text
  return ''
}

const INTERRUPTED = /^\[Request interrupted by user/u

/**
 * Tally keys for every record as written, sidechain and repeated records included: `record:<type>`
 * (`user`, `assistant`, `pr-link`, `file-history-snapshot`, ...), `content:<block type>` for each block of
 * `message.content`, `content:tool_result:error` for a block with `is_error: true`, and
 * `system:<subtype>` for each system record (`stop_hook_summary`, `turn_duration`, ...). A
 * `compact_boundary` system record counts as a compaction.
 */
function tallyClaudeRecord(builder: SessionBuilder, record: Record<string, unknown>): void {
  builder.tallyRecord(`record:${typeof record.type === 'string' ? record.type : 'unknown'}`)
  if (record.type === 'system' && typeof record.subtype === 'string') builder.tallyRecord(`system:${record.subtype}`)
  if (record.type === 'system' && record.subtype === 'compact_boundary') builder.compaction()
  const message = isRecord(record.message) ? record.message : null
  if (!message || !Array.isArray(message.content)) return
  for (const block of message.content) {
    if (!isRecord(block) || typeof block.type !== 'string') continue
    builder.tallyRecord(`content:${block.type}`)
    if (block.type === 'tool_result' && block.is_error === true) builder.tallyRecord('content:tool_result:error')
  }
}

export function createFold(ref: SessionRef, mode: BuildMode, stats: SourceStats): SessionFold {
  const subagent = ref.parentNativeSessionId !== null
  const builder = new SessionBuilder(HARNESS, FORMAT, EVIDENCE[FORMAT].servedModel, mode, ref.nativeSessionId, ref.parentNativeSessionId)
  let sidechainSkipped = 0
  let aborted: { at: string | null } | null = null
  let errors = 0
  let identified = false
  let toolDefinitionSnapshotId: string | undefined
  // The end a `claude -p --output-format stream-json` run reported in its last `result` record, cleared
  // by any later conversation record (a stream fed several prompts reports one result per prompt).
  let reported: { failed: boolean; kind: string; message: string | null; at: string | null } | null = null
  const seenUuids = new Set<string>()
  const streamed = streamUsage(builder)

  const observe = (record: Record<string, unknown>): void => {
    foldRecord(record)
    streamed.observe(record)
  }
  const foldRecord = (record: Record<string, unknown>): void => {
    tallyClaudeRecord(builder, record)
    if (!subagent && record.isSidechain === true) {
      sidechainSkipped += 1
      return
    }
    const type = record.type
    if (type === 'result') {
      const subtype = str(record.subtype) ?? 'result'
      const failed = record.is_error === true || subtype.startsWith('error')
      // An `is_error` result under a `success` subtype is an error the CLI turned into its answer (an API error).
      const kind = failed && !subtype.startsWith('error') ? 'error_result' : subtype
      reported = { failed, kind, message: str(record.result) ?? subtype, at: builder.seen(record.timestamp) }
      return
    }
    if (type !== 'user' && type !== 'assistant' && type !== 'system' && type !== 'attachment') return
    if (type === 'user' || type === 'assistant') reported = null
    if (typeof record.uuid === 'string') {
      if (seenUuids.has(record.uuid)) return
      seenUuids.add(record.uuid)
    }
    const at = builder.seen(record.timestamp)
    if (builder.cwd === null && typeof record.cwd === 'string') builder.cwd = record.cwd
    if (!identified && typeof record.sessionId === 'string') {
      identified = true
      if (subagent && typeof record.agentId === 'string') {
        builder.nativeSessionId = record.agentId
        builder.parentNativeSessionId = record.sessionId
      } else if (!subagent) {
        builder.nativeSessionId = record.sessionId
      }
    }
    const uuid = str(record.uuid) ?? `${builder.nativeSessionId}:${stats.line}`
    const machine = (text: string): boolean =>
      claudeRecordIsMachine({ text, isMeta: record.isMeta === true, isCompactSummary: record.isCompactSummary === true, entrypoint: str(record.entrypoint) ?? undefined })

    if (type === 'attachment') {
      // What Claude Code put in the model's context: `rendered` is its exact text, a prompt snapshot the system prompt.
      // A queued command is a message sent while the turn ran, so it is a prompt.
      const attachment = isRecord(record.attachment) ? record.attachment : {}
      const kind = str(attachment.type) ?? 'attachment'
      if (kind === 'prompt_snapshot') {
        // Only this producer-recorded inventory establishes exposure. A newer snapshot
        // without definitions clears the prior inventory rather than assuming it survived.
        toolDefinitionSnapshotId = undefined
        if (Object.hasOwn(attachment, 'tools')) {
          const definitions: SessionToolDefinition[] = []
          const names = new Set<string>()
          let complete = Array.isArray(attachment.tools)
          for (const tool of Array.isArray(attachment.tools) ? attachment.tools : []) {
            const schema = isRecord(tool) && isRecord(tool.schema) ? tool.schema : null
            const name = schema === null ? null : str(schema.name)
            if (!name || !schema || !isRecord(schema.input_schema) ||
              (tool.name !== undefined && tool.name !== name) || names.has(name) ||
              (schema.description !== undefined && typeof schema.description !== 'string')) {
              complete = false
              continue
            }
            names.add(name)
            definitions.push({
              name,
              ...(typeof schema.description === 'string' ? { description: schema.description } : {}),
              inputSchema: schema.input_schema,
            })
          }
          toolDefinitionSnapshotId = uuid
          builder.toolDefinitionSnapshot({ id: uuid, at, source: kind, definitions, complete })
        }
      }
      const queued = kind === 'queued_command' ? textOf(attachment.prompt) : null
      if (queued !== null) {
        const typed = attachment.commandMode === 'prompt' && !machine(queued)
        builder.message({ id: uuid, role: 'user', actor: !typed ? 'injected' : subagent ? 'subagent-spawn' : 'human', at, modelCallId: null, parts: [{ type: 'text', text: typed ? claudeTypedPromptText(queued) : queued }] })
        return
      }
      const parts = Array.isArray(record.rendered) ? record.rendered : kind === 'prompt_snapshot' && Array.isArray(attachment.systemPrompt) ? attachment.systemPrompt : []
      const text = parts.map((part) => (typeof part === 'string' ? part : isRecord(part) ? str(part.content) ?? '' : '')).join('\n')
      if (text) builder.message({ id: uuid, role: 'system', actor: 'injected', at, modelCallId: null, source: kind, parts: [{ type: 'text', text }] })
      return
    }

    if (type === 'system') {
      if (record.subtype !== 'api_error') return
      const error = isRecord(record.error) ? record.error : {}
      const message = str(error.formatted) ?? str(error.message) ?? str(record.content) ?? 'API error'
      builder.modelCall({ id: uuid, at, provider: null, servedModel: null, requestedModel: null, usage: null, costUsd: null, stopReason: null, error: sessionError('api_error', message, at, count(error.status)) })
      errors += 1
      return
    }

    const message = isRecord(record.message) ? record.message : null
    if (message === null) {
      builder.gap(`record ${uuid}: ${type} record has no message`)
      return
    }

    if (type === 'user') {
      aborted = null
      const content = message.content
      if (typeof content === 'string') {
        if (INTERRUPTED.test(content)) aborted = { at }
        builder.message({ id: uuid, role: 'user', actor: machine(content) ? 'injected' : subagent ? 'subagent-spawn' : 'human', at, modelCallId: null, parts: [{ type: 'text', text: machine(content) ? content : claudeTypedPromptText(content) }] })
        return
      }
      if (!Array.isArray(content)) return
      const toolParts: Part[] = []
      const userParts: Part[] = []
      for (const block of content) {
        if (!isRecord(block)) continue
        if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
          toolParts.push({ type: 'tool-result', toolCallId: block.tool_use_id })
          const results = content.filter((b) => isRecord(b) && b.type === 'tool_result').length
          builder.toolResult(block.tool_use_id, {
            output: block.content ?? null,
            text: textOf(block.content),
            isError: block.is_error === true,
            at,
            messageId: `${uuid}:tool`,
            details: results === 1 ? (record.toolUseResult ?? null) : null,
          })
          const result = isRecord(record.toolUseResult) ? record.toolUseResult : null
          const agentId = result ? str(result.agentId) : null
          if (agentId) builder.child(agentId, block.tool_use_id)
        } else if (block.type === 'text' && typeof block.text === 'string') {
          if (INTERRUPTED.test(block.text)) aborted = { at }
          userParts.push({ type: 'text', text: claudeTypedPromptText(block.text) })
        } else if (block.type === 'image' || block.type === 'document') {
          const source = isRecord(block.source) ? block.source : {}
          userParts.push({ type: 'attachment', mediaType: str(source.media_type) ?? String(block.type), ref: str(source.url) ?? `inline:${uuid}` })
        }
      }
      if (toolParts.length > 0) builder.message({ id: `${uuid}:tool`, role: 'tool', actor: 'tool-result', at, modelCallId: null, parts: toolParts })
      if (userParts.length > 0) builder.message({ id: uuid, role: 'user', actor: machine(firstText(userParts)) ? 'injected' : subagent ? 'subagent-spawn' : 'human', at, modelCallId: null, parts: userParts })
      return
    }

    aborted = null
    const model = str(message.model)
    const content = Array.isArray(message.content) ? message.content : []
    if (record.isApiErrorMessage === true || model === '<synthetic>') {
      const text = textOf(content) ?? 'API error'
      const call = builder.modelCall({ id: uuid, at, provider: null, servedModel: null, requestedModel: null, usage: null, costUsd: null, stopReason: str(message.stop_reason), error: sessionError(str(record.error) ?? 'api-error', text, at) })
      builder.message({ id: uuid, role: 'assistant', actor: 'injected', at, modelCallId: call.id, parts: [{ type: 'text', text }] })
      errors += 1
      return
    }
    const apiId = str(message.id) ?? uuid
    const parts: Part[] = []
    for (const block of content) {
      if (!isRecord(block)) continue
      if (block.type === 'text' && typeof block.text === 'string') parts.push({ type: 'text', text: block.text })
      else if (block.type === 'thinking' && typeof block.thinking === 'string') parts.push({ type: 'reasoning', text: block.thinking, redacted: false })
      else if (block.type === 'redacted_thinking') parts.push({ type: 'reasoning', text: '', redacted: true })
      else if ((block.type === 'tool_use' || block.type === 'server_tool_use') && typeof block.id === 'string') {
        parts.push({ type: 'tool-call', toolCallId: block.id })
        builder.toolCall({ id: block.id, name: str(block.name) ?? 'unknown', input: block.input ?? null, inputText: null, at, messageId: apiId })
      } else if (typeof block.type === 'string' && block.type.endsWith('_tool_result') && typeof block.tool_use_id === 'string') {
        builder.toolResult(block.tool_use_id, { output: block.content ?? null, text: textOf(block.content), isError: false, at, messageId: apiId })
      }
    }
    const existing = builder.getModelCall(apiId)
    if (existing) {
      existing.usage = usageOf(message.usage) ?? existing.usage
      existing.stopReason = str(message.stop_reason) ?? existing.stopReason
      if (builder.hasMessage(apiId)) builder.appendParts(apiId, parts)
      return
    }
    const effort = str(record.effort)
    builder.modelCall({ id: apiId, at, provider: null, servedModel: model, requestedModel: null, ...(effort === null ? {} : { reasoningEffort: effort }), usage: usageOf(message.usage), costUsd: null, stopReason: str(message.stop_reason), error: null, ...(toolDefinitionSnapshotId === undefined ? {} : { toolDefinitionSnapshotId }) })
    builder.message({ id: apiId, role: 'assistant', actor: 'agent', at, modelCallId: apiId, parts })
  }

  const finish = (): SessionBuilder => {
    streamed.finish()
    builder.source(stats)
    if (sidechainSkipped > 0) builder.gap(`${sidechainSkipped} sidechain records in the main transcript belong to subagents and were not read as this session`)
    if (errors > 0 && builder.modelCalls.every((c) => c.error)) builder.gap('every model call in the session failed')
    builder.inferEnding(aborted ? { at: aborted.at, error: null } : undefined)
    // The CLI's own report decides a failure (`error_max_turns`, `error_during_execution`, or an
    // `is_error` result such as an API error), and closes a session the records alone leave open.
    const end = reported
    if (end?.failed) builder.end({ status: 'error', error: sessionError(end.kind, end.message, end.at), at: end.at })
    else if (end && builder.endingStatus === 'open') builder.end({ status: 'completed', error: null, at: end.at })
    return builder
  }
  return { builder, observe, finish }
}

export async function fold(ref: SessionRef, mode: BuildMode, options: ReadOptions, source: RecordSource = fileRecords(ref.path, { strict: options.corruption === 'strict', signal: options.signal })): Promise<SessionBuilder> {
  return runFold(createFold(ref, mode, source.stats), source)
}

async function locate(home: string, opts: LocateOptions): Promise<SessionRef[]> {
  const refs: SessionRef[] = []
  for (const store of CLAUDE_CODE_STORES) {
    const root = join(home, store.root)
    const all = await walkFiles(root)
    const main = storeGlob(store.files[0], opts.nativeSessionId)
    const nested = storeGlob(store.files[1], opts.nativeSessionId)
    const subagentsBySession = new Map<string, string[]>()
    for (const rel of all) {
      if (!nested.test(rel)) continue
      const [project, id] = rel.split('/')
      const key = `${project}/${id}`
      subagentsBySession.set(key, [...(subagentsBySession.get(key) ?? []), join(root, rel)])
    }
    const sessions = await mapLimit(all.filter((rel) => main.test(rel)), LOCATE_READS, async (rel): Promise<SessionRef[]> => {
      const path = join(root, rel)
      const id = basename(rel, '.jsonl')
      const mtime = await mtimeMs(path)
      if (opts.sinceMs && mtime < opts.sinceMs) return []
      const head = await headRecord(path, (r) => typeof r.cwd === 'string')
      const cwd = head ? str(head.cwd) : null
      if (opts.cwd && (cwd === null || !withinPath(cwd, opts.cwd))) return []
      const subagents = subagentsBySession.get(`${rel.split('/')[0]}/${id}`) ?? []
      const found: SessionRef[] = [{ harness: HARNESS, format: FORMAT, nativeSessionId: id, path, files: [path, ...subagents], home, cwd, mtimeMs: mtime, parentNativeSessionId: null }]
      for (const file of subagents) {
        const agentId = basename(file, '.jsonl').replace(/^agent-/u, '')
        found.push({ harness: HARNESS, format: FORMAT, nativeSessionId: agentId, path: file, files: [file], home, cwd, mtimeMs: await mtimeMs(file), parentNativeSessionId: id })
      }
      return found
    })
    refs.push(...sessions.flat())
  }
  return refs.sort((a, b) => b.mtimeMs - a.mtimeMs)
}

export const claudeCodeReader: HarnessSessionReader = foldedReader({ harness: HARNESS, refForFile: claudeCodeRefForFile, aliases: ['claude', 'claude-code-acp', 'claudish'], format: FORMAT, globs: { session: STORE.files[0], children: STORE.files[1] }, stores: CLAUDE_CODE_STORES }, locate, fold)

function parentForFile(path: string): string | null {
  const parts = path.split(/[/\\]/u)
  const index = parts.lastIndexOf('subagents')
  return index > 0 && /^agent-.*\.jsonl$/u.test(parts.at(-1) ?? '') ? parts[index - 1]! : null
}

export function claudeCodeRefForFile(path: string, parentNativeSessionId: string | null = parentForFile(path)): SessionRef {
  const name = basename(path, '.jsonl')
  return {
    harness: HARNESS,
    format: FORMAT,
    nativeSessionId: parentNativeSessionId === null ? name : name.replace(/^agent-/u, ''),
    path,
    files: [path],
    home: null,
    cwd: null,
    mtimeMs: 0,
    parentNativeSessionId,
  }
}
