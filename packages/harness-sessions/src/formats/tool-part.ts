import { isRecord } from '@tangle-network/agent-core'

/** OpenCode marks a shell invocation completed even when the command exits nonzero. */
export function toolPartResult(harness: string, state: Record<string, unknown>) {
  if (state.status !== 'completed' && state.status !== 'failed' && state.status !== 'error') return
  const code = harness === 'opencode' && isRecord(state.metadata) ? state.metadata.exit : undefined
  const exitCode = typeof code === 'number' && Number.isSafeInteger(code) ? code : undefined
  const output = state.status === 'completed' ? state.output ?? null : state.error ?? state.output ?? null
  return {
    output, text: typeof output === 'string' ? output : null,
    isError: state.status !== 'completed' || (exitCode !== undefined && exitCode !== 0),
    ...(exitCode === undefined ? {} : { exitCode }),
  }
}
