import type { ContextTransferReceipt } from '@tangle-network/agent-interface'
import type { HarnessSession } from './schema.js'

export const continueTargets = ['claude-code', 'codex', 'opencode', 'pi', 'kimi-code', 'grok'] as const
export type ContinueHarness = typeof continueTargets[number]

export interface ContinueSessionOptions {
  source?: string | HarnessSession
  on: { harness: ContinueHarness; model?: string; profile?: string; home?: string; cwd?: string }
  from?: string
  fork?: true
  dryRun?: boolean
  /** Who authorized sending the selected history to the destination. */
  acceptedBy?: 'user' | 'policy'
  goal?: string
}

export type ContinueKind = 'messages' | 'toolCalls' | 'toolResults' | 'images' | 'reasoning' |
  'subagents' | 'backgroundWork' | 'goal' | 'profileParts' | 'attachments'

export interface ContinueCount {
  whole: number
  changed: number
  leftOut: number
  reason: string
}

export type ContinueCounts = Record<ContinueKind, ContinueCount>

/** A preview contains decisions only. Admission fields exist only after a native write. */
export interface ContinuePreview {
  harness: ContinueHarness
  sessionId: null
  resume: []
  receipt: {
    status: 'dry-run'
    method?: 'interactive-first-message'
    importScope?: 'one-session-isolated-home'
    acceptedBy: 'user' | 'policy' | null
    requiresAcceptance: boolean
    sourcePartial: boolean
    destination: { harness: ContinueHarness; model?: string; provider?: string; cwd: string; home: string }
    sourceSessionId: string
    from: string
    operation: 'continue' | 'fork'
    contextDigest: ContextTransferReceipt['contextDigest']
    planDigest: ContextTransferReceipt['planDigest']
    blockers: string[]
    planned: ContinueCounts
  }
}

export interface ContinuedSession {
  harness: ContinueHarness
  sessionId: string
  resume: string[]
  receipt: {
    method?: 'interactive-first-message'
    importScope?: 'one-session-isolated-home'
    historyFile?: string
    transfer: Omit<ContextTransferReceipt, 'transferredMessageIds' | 'omittedMessageIds'> & {
      transferredMessageCount: number
      omittedMessageCount: number
    }
    counts: ContinueCounts
    acceptedBy: 'user' | 'policy' | null
  }
}
