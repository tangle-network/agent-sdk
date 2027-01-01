import { randomUUID } from 'node:crypto'
import {
  canonicalAgentProfileDigest, canonicalCandidateDigest, contextTransferReceiptMatches, createContextTransferRequest,
  portableContextPlanDigest, portableConversationContextDigest, type BackendMessage, type ContextTransferReceipt,
  type InputPart, type PortableContextMessagePlan, type PortableConversationContext,
} from '@tangle-network/agent-interface'
import type { HistoryMessage, HistoryPart } from './continue-history.js'
import type { HarnessSession, SessionMessage } from './schema.js'
import type { ContinueHarness } from './continue-types.js'
import { kimiHistoryText } from './continue-kimi.js'

function context(source: PortableConversationContext['source'], messages: BackendMessage[], partial: boolean): PortableConversationContext {
  const material = { source, messages, attachments: [], completeness: partial ? 'partial' as const : 'complete' as const }
  return { ...material, digest: portableConversationContextDigest(material) }
}

function portablePart(part: HistoryPart): InputPart {
  if (part.type === 'text') return part
  // The portable contract admits typed file content. Only the native adapters render this
  // local payload, as actual tool records. No JSON envelope is inserted into conversation text.
  return { type: 'file', mediaType: 'application/json', content: JSON.stringify(part) }
}

export function prepareReceipt(
  session: HarnessSession, boundary: SessionMessage[], history: HistoryMessage[], decisions: PortableContextMessagePlan[],
  destination: { harness: ContinueHarness; cwd: string; configDir: string; sessionId: string; model?: string },
  acceptedAt: string, fork: boolean, acceptedBy: 'user' | 'policy' | 'system',
): () => ContextTransferReceipt {
  const last = boundary[boundary.length - 1]
  const source = {
    runId: session.nativeSessionId, messageId: last.id, provider: session.harness,
    environmentId: 'local-source:' + session.nativeSessionId, sessionId: session.nativeSessionId,
    executionId: session.nativeSessionId,
    requestDigest: canonicalCandidateDigest({ sessionId: session.nativeSessionId, from: last.id, fork,
      files: session.integrity.sourceFiles.map(file => file.sha256) }),
  }
  const byId = new Map(history.map(message => [message.id, message]))
  const selected: BackendMessage[] = []
  const planMessages: PortableContextMessagePlan[] = []
  const originals = boundary.map((message, index): BackendMessage => {
    const value = byId.get(message.id)
    const metadata = { id: message.id, role: message.role === 'tool' ? 'user' as const : message.role,
      timestamp: message.at ?? session.startedAt ?? acceptedAt }
    const parts = value?.parts.map(portablePart) ?? []
    const firstMessage = destination.harness === 'kimi-code'
    const outputs = value?.parts.map((part, i): InputPart => {
      if (firstMessage) return { type: 'file', filename: 'history.txt', mediaType: 'text/plain', content: kimiHistoryText(part) }
      if (destination.harness === 'grok' && part.type === 'result' && part.isError) {
        return portablePart({ ...part, text: 'Error: ' + part.text })
      }
      return parts[i]
    }) ?? []
    if (value) selected.push({ ...metadata, parts: outputs })
    let included = 0
    const decision = decisions[index]
    planMessages.push({ ...decision, parts: decision.parts.map(part => {
      if (part.action !== 'include') return part
      const i = included++
      if (parts[i] === outputs[i]) return part
      return { ...part, action: 'transform', output: outputs[i], reason: firstMessage ?
        'History in the Kimi first-message attachment.' : 'Grok keeps the failure visible in result text.' }
    }) })
    let next = 0
    return { ...metadata, parts: decisions[index].parts.map(part => part.action === 'include' ? parts[next++] :
      { type: message.parts[part.partIndex].type, withheld: true }) }
  })
  const partial = session.integrity.truncated || session.integrity.unparsedRecords > 0 || session.integrity.gaps.length > 0
  const changed = partial || planMessages.some(message => message.parts.some(part => part.action !== 'include') || message.action === 'omit')
  const operationId = randomUUID()
  const target = {
    runner: destination.harness, provider: destination.harness, sessionId: destination.sessionId,
    runId: operationId, executionId: operationId, environmentId: 'local:' + canonicalCandidateDigest([destination.configDir, destination.cwd]),
    profileDigest: canonicalAgentProfileDigest({ harness: destination.harness }),
    ...(destination.model && { model: destination.model }),
  }
  const plan = { planId: operationId, source: context(source, originals, partial), destination: target,
    messages: planMessages, context: context(source, selected, changed), requiresAcceptance: changed }
  const digest = portableContextPlanDigest(plan)
  const request = createContextTransferRequest({ operationId, plan: { ...plan, digest },
    acceptance: { planDigest: digest, acceptedBy, acceptedAt } })
  return () => {
    const observedAt = new Date().toISOString()
    const receipt: ContextTransferReceipt = {
      status: 'accepted', operationId, requestDigest: request.requestDigest, planDigest: digest,
      contextDigest: plan.context.digest, source, destination: target, provider: target.provider,
      environmentId: target.environmentId, sessionId: target.sessionId, runId: operationId, executionId: operationId,
      sessionCreatedForOperationId: operationId, sessionCreatedAt: observedAt, admittedAt: observedAt,
      transferredMessageIds: history.map(message => message.id),
      omittedMessageIds: decisions.filter(message => message.action === 'omit').map(message => message.messageId),
    }
    if (!contextTransferReceiptMatches(request, receipt)) throw new Error('Native write receipt did not match its accepted plan')
    return receipt
  }
}
