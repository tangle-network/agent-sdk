import type { ContinueHarness } from './continue-types.js'

export type ContinueFidelity = 'whole' | 'calls as text' | 'words only' | 'not possible'

// All six readers supply selectHistory() with messages and linked call/result
// records. Each destination writer determines how those selected parts travel.
const destinationFidelity = {
  'claude-code': 'whole',
  codex: 'whole',
  opencode: 'whole',
  pi: 'whole',
  'kimi-code': 'calls as text',
  grok: 'whole',
} as const satisfies Record<ContinueHarness, ContinueFidelity>

/** Source-level capability for ordinary text and complete, representable tool pairs.
 * Consult the dry-run receipt for the actual session and boundary.
 */
export function continuePairSupport(source: ContinueHarness, target: ContinueHarness, options: { terminal: boolean }) {
  const requiresTerminal = target === 'kimi-code'
  const fidelity: ContinueFidelity = requiresTerminal && !options.terminal ? 'not possible' : destinationFidelity[target]
  return { source, target, fidelity, requiresTerminal, qualification: 'unverified' as const }
}
