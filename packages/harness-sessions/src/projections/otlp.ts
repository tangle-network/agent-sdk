import {
  contractSpan,
  deriveHexId,
  llmSpan,
  toolSpan,
  type ContractSpan,
} from '@tangle-network/agent-trace-contract'
import type { HarnessSession } from '../schema.js'

export interface OtlpProjectionOptions {
  contentChars?: number
}

const cap = (text: string, n: number): string => (text.length <= n ? text : `${text.slice(0, n)}…`)

export function toOtlpSpans(session: HarnessSession, options: OtlpProjectionOptions = {}): ContractSpan[] {
  const chars = options.contentChars ?? 8000
  const traceId = deriveHexId(`${session.harness}:${session.nativeSessionId}`, 16)
  const spanId = (key: string): string => deriveHexId(`${session.harness}:${session.nativeSessionId}:${key}`, 8)
  const rootId = spanId('session')
  const start = session.startedAt ?? new Date(0).toISOString()
  const end = session.endedAt ?? start
  const spans: ContractSpan[] = [
    contractSpan({
      traceId,
      spanId: rootId,
      parentSpanId: null,
      name: 'session',
      kind: 'AGENT',
      startTime: start,
      endTime: end,
      status: session.ending.status === 'error'
        ? { code: 'STATUS_CODE_ERROR', message: session.ending.error?.message ?? 'session ended in error' }
        : session.ending.status === 'completed' ? { code: 'STATUS_CODE_OK' } : { code: 'STATUS_CODE_UNSET' },
      attributes: {
        'tangle.sessionId': session.nativeSessionId,
        'tangle.harness': session.harness,
        'tangle.harness_session.format': session.format,
        'tangle.harness_session.ending': session.ending.status,
        ...(session.parentNativeSessionId ? { 'tangle.harness_session.parent': session.parentNativeSessionId } : {}),
        ...(session.fork ? { 'tangle.harness_session.role': session.fork.userFork ? 'operator' : 'child' } : {}),
      },
    }),
  ]
  const messageByCall = new Map<string, HarnessSession['messages'][number]>()
  const requested = new Map<string, Set<string>>()
  for (const message of session.messages) {
    const id = message.modelCallId
    if (!id) continue
    messageByCall.set(id, message)
    if (message.role !== 'assistant') continue
    for (const part of message.parts) {
      if (part.type !== 'tool-call' || !part.toolCallId) continue
      const ids = requested.get(id) ?? new Set<string>()
      ids.add(part.toolCallId)
      requested.set(id, ids)
    }
  }
  const llmIdByMessage = new Map<string, string>()
  for (const call of session.modelCalls) {
    const id = spanId(`llm:${call.id}`)
    const message = messageByCall.get(call.id)
    if (message) llmIdByMessage.set(message.id, id)
    const text = message ? message.parts.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join('\n') : ''
    spans.push(llmSpan({
      traceId,
      spanId: id,
      parentSpanId: rootId,
      name: 'llm.call',
      startTime: call.at ?? start,
      status: call.error ? { code: 'STATUS_CODE_ERROR', message: call.error.message } : { code: 'STATUS_CODE_OK' },
      ...(call.servedModel ? { model: call.servedModel } : {}),
      ...(call.provider ? { system: call.provider } : {}),
      ...(call.usage?.input != null ? { inputTokens: call.usage.input } : {}),
      ...(call.usage?.output != null ? { outputTokens: call.usage.output } : {}),
      ...(call.costUsd != null ? { costUsd: call.costUsd } : {}),
      attributes: {
        ...(call.inherited ? { 'tangle.harness_session.inherited': true } : {}),
        ...(call.usage?.cacheRead != null ? { 'gen_ai.usage.cache_read.input_tokens': call.usage.cacheRead } : {}),
        ...(call.usage?.cacheWrite != null ? { 'gen_ai.usage.cache_creation.input_tokens': call.usage.cacheWrite } : {}),
        ...(call.usage?.reasoning != null ? { 'gen_ai.usage.reasoning_tokens': call.usage.reasoning } : {}),
        ...(call.reasoningEffort ? { 'gen_ai.request.reasoning_effort': call.reasoningEffort } : {}),
        ...(call.stopReason ? { 'gen_ai.response.finish_reasons': [call.stopReason] } : {}),
        // The response still names the batch when an execution span is missing downstream.
        ...(requested.has(call.id) ? { 'tangle.harness_session.requested_tool_calls': requested.get(call.id)!.size } : {}),
        ...(call.error?.httpStatus != null ? { 'http.response.status_code': call.error.httpStatus } : {}),
        'tangle.harness_session.model_source': session.modelSource,
        ...(chars > 0 && text ? { 'output.value': cap(text, chars) } : {}),
      },
    }))
  }
  for (const call of session.toolCalls) {
    spans.push(toolSpan({
      traceId,
      spanId: spanId(`tool:${call.id}`),
      parentSpanId: llmIdByMessage.get(call.messageId) ?? rootId,
      name: `tool.${call.name}`,
      toolName: call.name,
      startTime: call.startedAt ?? start,
      endTime: call.endedAt ?? call.startedAt ?? start,
      status: call.status === 'error'
        ? { code: 'STATUS_CODE_ERROR', message: cap(call.result?.text ?? 'tool reported an error', 500) }
        : call.status === 'completed' ? { code: 'STATUS_CODE_OK' } : { code: 'STATUS_CODE_UNSET' },
      attributes: {
        'gen_ai.tool.call.id': call.id,
        ...(call.inherited ? { 'tangle.harness_session.inherited': true } : {}),
        'tangle.tool.status': call.status,
        ...(chars > 0 ? { 'input.value': cap(call.inputText ?? JSON.stringify(call.input ?? null), chars) } : {}),
        ...(chars > 0 && call.result?.text ? { 'output.value': cap(call.result.text, chars) } : {}),
      },
    }))
  }
  return spans
}
