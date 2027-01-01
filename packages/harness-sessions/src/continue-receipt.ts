import { randomUUID } from 'node:crypto'
import {
  canonicalAgentProfileDigest, canonicalCandidateDigest, PortableContextDestinationSchema,
  PortableContextSourceBoundarySchema, type PortableContextMessagePlan,
} from '@tangle-network/agent-interface'
import type { HistoryMessage } from './continue-history.js'
import type { HarnessSession } from './schema.js'
import type { ContinuedSession, ContinueCounts, ContinueHarness } from './continue-types.js'

/** Native admission commits to the ordered selection. Only routing metadata goes through
 * the portable identity schemas. The transcript never enters a wire request or receipt. */
export function prepareReceipt(
  session: HarnessSession, from: string, history: HistoryMessage[], decisions: PortableContextMessagePlan[],
  counts: ContinueCounts, destination: { harness: ContinueHarness; cwd: string; planStore: string; admissionStore: string; model?: string },
  fork: boolean, sourcePartial: boolean, acceptedBy: 'user' | 'policy' | null,
) {
  const source = PortableContextSourceBoundarySchema.parse({
    runId: session.nativeSessionId, messageId: from, provider: session.harness,
    environmentId: 'local-source:' + session.nativeSessionId, sessionId: session.nativeSessionId,
    executionId: session.nativeSessionId, requestDigest: canonicalCandidateDigest({
      sessionId: session.nativeSessionId, from, fork, files: session.integrity.sourceFiles.map(file => file.sha256),
    }),
  })
  const operationId = randomUUID()
  const environmentId = 'local:' + canonicalCandidateDigest([destination.admissionStore, destination.cwd])
  const route = PortableContextDestinationSchema.parse({
    runner: destination.harness, provider: destination.harness, environmentId,
    sessionId: operationId, runId: operationId, executionId: operationId,
    profileDigest: canonicalAgentProfileDigest({ harness: destination.harness }),
    ...(destination.model && { model: destination.model }),
  })
  const transferredMessageCount = history.length
  const omittedMessageCount = counts.messages.leftOut
  const contextDigest = canonicalCandidateDigest(history)
  const planDigest = canonicalCandidateDigest({
    version: 1, source, sourcePartial, contextDigest, decisionsDigest: canonicalCandidateDigest(decisions),
    counts, harness: destination.harness, model: destination.model ?? null, cwd: destination.cwd, store: destination.planStore,
  })
  const acceptedAt = new Date().toISOString()
  const requestDigest = canonicalCandidateDigest({ operationId, planDigest, acceptedBy, acceptedAt })
  function admit(sessionId: string): ContinuedSession['receipt']['transfer'] {
    const observedAt = new Date().toISOString()
    return {
      status: 'accepted', operationId, requestDigest, planDigest, contextDigest, source,
      destination: { ...route, sessionId }, provider: route.provider, environmentId, sessionId,
      runId: operationId, executionId: operationId, sessionCreatedForOperationId: operationId,
      sessionCreatedAt: observedAt, admittedAt: observedAt,
      transferredMessageCount, omittedMessageCount,
    }
  }
  return { contextDigest, planDigest, admit }
}
