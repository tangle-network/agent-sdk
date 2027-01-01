import { isRecord } from '@tangle-network/agent-core'
import { basename, join } from 'node:path'
import { SessionBuilder, isoTime, sessionError, sessionUsage, str, textOf, type BuildMode } from '../builder.js'
import type { HarnessSessionReader, LocateOptions, Part, ReadOptions, SessionForkProvenance, SessionMessage, SessionRef, TokenUsage } from '../schema.js'
import { fileRecords, type RecordSource, type SourceStats } from '../source.js'
import { foldedReader, runFold, type SessionFold } from './fold.js'
import { EVIDENCE, STORES, mtimeMs, storeGlob, walkFiles, withinPath } from '../stores.js'
import { headRecord } from './head.js'
import { decodeUsage, UsageDecodeError, usageState } from '../usage/decode-usage.js'
import { USAGE_ROWS } from '../usage/usage-row.js'
import { isPrimeSessionHeader, primeParentNativeSessionId } from './prime-header.js'

const FORMAT = 'pi.session-jsonl' as const
const STORE = STORES[FORMAT]
const HARNESS = 'pi'

/** An entry's usage and cost. Counters that cannot be read leave both unknown. */
function usageOf(entry: Record<string, unknown>): { usage: TokenUsage | null; cost: number | null } {
  try {
    const { usage } = decodeUsage(USAGE_ROWS['pi-session-jsonl'], entry, usageState())
    return usage === null ? { usage: null, cost: null } : { usage: sessionUsage(usage), cost: usage.costUsd }
  } catch (error) {
    if (!(error instanceof UsageDecodeError)) throw error
    return { usage: null, cost: null }
  }
}

function contentParts(content: unknown, ref: string): Part[] {
  if (typeof content === 'string') return [{ type: 'text', text: content }]
  const parts: Part[] = []
  if (!Array.isArray(content)) return parts
  for (const block of content) {
    if (!isRecord(block)) continue
    if (block.type === 'text' && typeof block.text === 'string') parts.push({ type: 'text', text: block.text })
    else if (block.type === 'thinking') parts.push({ type: 'reasoning', text: str(block.thinking) ?? '', redacted: block.redacted === true })
    else if (block.type === 'image') parts.push({ type: 'attachment', mediaType: str(block.mimeType) ?? 'image', ref: `inline:${ref}` })
  }
  return parts
}

function idFromName(path: string): string {
  return basename(path, '.jsonl').replace(/^[\dTZ.:-]+_/u, '')
}

export function createFold(ref: SessionRef, mode: BuildMode, stats: SourceStats, harness = HARNESS, format: 'pi.session-jsonl' | 'prime.session-jsonl' = FORMAT): SessionFold {
  const builder = new SessionBuilder(harness, format, EVIDENCE[format].servedModel, mode, ref.nativeSessionId, ref.parentNativeSessionId)
  let previousId: string | null = null
  let branches = 0
  let compactions = 0
  let aborted: { at: string | null; message: string | null } | null = null
  let fork: SessionForkProvenance | null = null
  let readingForkPrefix = false

  const observe = (entry: Record<string, unknown>): void => {
    const entryAt = builder.seen(entry.timestamp)
    const id = str(entry.id) ?? `${builder.nativeSessionId}:${stats.line}`
    const parentId = str(entry.parentId)
    if (entry.type === 'session') {
      if (isPrimeSessionHeader(entry)) {
        if (harness !== 'prime') throw new Error('expected pi, found prime session header')
        builder.nativeSessionId = entry.id
        if (typeof entry.parentSession === 'string' && entry.parentSession.trim()) {
          fork = {
            parentNativeSessionId: primeParentNativeSessionId(entry.parentSession),
            parentSession: entry.parentSession,
            rlmDepth: entry.rlmDepth,
            userFork: entry.rlmDepth === 0,
            createdAt: isoTime(entry.timestamp),
            inheritedEntries: 0,
          }
          builder.parentNativeSessionId = fork.parentNativeSessionId
          builder.fork(fork)
          readingForkPrefix = true
        }
      } else if (typeof entry.id === 'string' && harness !== 'prime') {
        builder.nativeSessionId = entry.id
      }
      builder.cwd = str(entry.cwd)
      previousId = null
      return
    }
    // Prime copies its parent's linked path, in order, before appending new work. A later
    // event with an old clock cannot reopen that path. Equal timestamps establish no ordering.
    const inherited = readingForkPrefix && fork?.createdAt != null && entryAt !== null
      && entryAt < fork.createdAt && typeof entry.id === 'string' && entry.id.length > 0
      && entry.parentId === previousId
    if (inherited && fork) fork.inheritedEntries += 1
    else readingForkPrefix = false
    const provenance = inherited ? { inherited: true } : {}
    const emit = (value: SessionMessage): void => { builder.message(inherited ? { ...value, inherited: true } : value) }
    if (parentId !== null && previousId !== null && parentId !== previousId) branches += 1
    previousId = id
    if (entry.type === 'compaction') {
      compactions += 1
      if (typeof entry.summary === 'string') {
        emit({ id, role: 'user', actor: 'injected', at: entryAt, modelCallId: null, parts: [{ type: 'text', text: entry.summary }] })
      }
      return
    }
    if (entry.type !== 'message' || !isRecord(entry.message)) return
    const message = entry.message
    const at = entryAt ?? builder.seen(message.timestamp)
    const role = str(message.role)

    if (role === 'user') {
      aborted = null
      // A Prime session that kept the conversation level (userFork) is a user fork, not a delegated child.
      emit({ id, role: 'user', actor: builder.parentNativeSessionId && fork?.userFork !== true ? 'subagent-spawn' : 'human', at, modelCallId: null, parts: contentParts(message.content, id) })
      return
    }
    if (role === 'toolResult') {
      const callId = str(message.toolCallId) ?? `${id}:result`
      emit({ id, role: 'tool', actor: 'tool-result', at, modelCallId: null, parts: [{ type: 'tool-result', toolCallId: callId }] })
      const content = message.content
      const single = Array.isArray(content) && content.length === 1 && isRecord(content[0]) && content[0].type === 'text'
      builder.toolResult(callId, {
        ...provenance,
        output: single ? (content as Array<Record<string, unknown>>)[0]!.text : (content ?? null),
        text: textOf(content),
        isError: message.isError === true,
        at,
        name: str(message.toolName) ?? undefined,
        messageId: id,
        details: message.details ?? null,
      })
      return
    }
    if (role === 'assistant') {
      const stopReason = str(message.stopReason)
      const errorText = str(message.errorMessage)
      const failed = stopReason === 'error'
      const { usage, cost } = usageOf(entry)
      builder.modelCall({
        ...provenance,
        id,
        at,
        provider: failed ? null : str(message.provider),
        servedModel: failed ? null : (str(message.responseModel) ?? str(message.model)),
        requestedModel: str(message.model),
        usage,
        costUsd: cost,
        stopReason,
        error: failed ? sessionError('error', errorText ?? 'Pi assistant stopped with an error', at) : null,
      })
      const parts = contentParts(message.content, id)
      const content = Array.isArray(message.content) ? message.content : []
      for (const block of content) {
        if (!isRecord(block) || block.type !== 'toolCall') continue
        const callId = str(block.id) ?? `${id}:call:${parts.length}`
        parts.push({ type: 'tool-call', toolCallId: callId })
        const input = block.arguments ?? block.input ?? null
        builder.toolCall({ ...provenance, id: callId, name: str(block.name) ?? 'tool', input, inputText: typeof input === 'string' ? input : null, at, messageId: id })
      }
      emit({ id, role: 'assistant', actor: failed ? 'injected' : 'agent', at, modelCallId: id, parts: failed && parts.length === 0 && errorText ? [{ type: 'text', text: errorText }] : parts })
      if (!inherited) aborted = stopReason === 'aborted' ? { at, message: errorText } : null
      return
    }
    if (role === 'system' || role === 'custom' || role === 'bashExecution') {
      emit({ id, role: role === 'system' ? 'system' : 'user', actor: 'injected', at, modelCallId: null, parts: contentParts(message.content ?? message.output, id) })
    }
  }

  const finish = (): SessionBuilder => {
    builder.source(stats)
    if (branches > 0) builder.gap(`${branches} entries continue an earlier entry rather than the previous one (the session branched); all branches are read in file order`)
    if (compactions > 0) builder.gap(`${compactions} compaction entries replaced earlier context`)
    builder.inferEnding(aborted ? { at: aborted.at, error: aborted.message ? sessionError('aborted', aborted.message, aborted.at, null) : null } : undefined)
    return builder
  }
  return { builder, observe, finish }
}

export async function fold(ref: SessionRef, mode: BuildMode, options: ReadOptions, source: RecordSource = fileRecords(ref.path, { strict: options.corruption === 'strict', signal: options.signal })): Promise<SessionBuilder> {
  return runFold(createFold(ref, mode, source.stats), source)
}

async function locate(home: string, opts: LocateOptions): Promise<SessionRef[]> {
  const root = join(home, STORE.root)
  const pattern = storeGlob(STORE.files[0], opts.nativeSessionId)
  const refs: SessionRef[] = []
  for (const rel of await walkFiles(root)) {
    if (!pattern.test(rel)) continue
    const path = join(root, rel)
    const mtime = await mtimeMs(path)
    if (opts.sinceMs && mtime < opts.sinceMs) continue
    const header = await headRecord(path, (r) => r.type === 'session', 1)
    if (isPrimeSessionHeader(header)) continue
    const cwd = header ? str(header.cwd) : null
    if (opts.cwd && (cwd === null || !withinPath(cwd, opts.cwd))) continue
    const id = (header && str(header.id)) ?? idFromName(rel)
    if (opts.nativeSessionId && id !== opts.nativeSessionId && idFromName(rel) !== opts.nativeSessionId) continue
    refs.push({ harness: HARNESS, format: FORMAT, nativeSessionId: id, path, files: [path], home, cwd, mtimeMs: mtime, parentNativeSessionId: null })
  }
  return refs.sort((a, b) => b.mtimeMs - a.mtimeMs)
}

export const piReader: HarnessSessionReader = foldedReader({ harness: HARNESS, refForFile: piRefForFile, aliases: ['pi-coding-agent', 'pi-agent'], format: FORMAT }, locate, fold)

export function piRefForFile(path: string): SessionRef {
  return { harness: HARNESS, format: FORMAT, nativeSessionId: idFromName(path), path, files: [path], home: null, cwd: null, mtimeMs: 0, parentNativeSessionId: null }
}
