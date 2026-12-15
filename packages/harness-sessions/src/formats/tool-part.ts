import { isRecord } from '@tangle-network/agent-core'

export function toolPartResult(harness: string, tool: unknown, state: Record<string, unknown>) {
  if (state.status !== 'completed' && state.status !== 'failed' && state.status !== 'error') return
  // OpenCode completes the tool even on failure. A timeout or abort sets exit to null.
  // A missing exit is different, and command output is never evidence of the exit code.
  const code = harness === 'opencode' && tool === 'bash' && isRecord(state.metadata) ? state.metadata.exit : undefined
  const exitCode = typeof code === 'number' && Number.isSafeInteger(code) ? code : undefined
  const output = state.status === 'completed' ? state.output ?? null : state.error ?? state.output ?? null
  return {
    output, text: typeof output === 'string' ? output : null,
    isError: state.status !== 'completed' || code === null || (exitCode !== undefined && exitCode !== 0),
    ...(exitCode === undefined ? {} : { exitCode }),
  }
}
