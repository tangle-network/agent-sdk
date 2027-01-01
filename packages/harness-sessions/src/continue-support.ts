import type { ContinueHarness } from './continue-types.js'
import pairData from './continue-pair-data.json' with { type: 'json' }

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

// The scorer exports only aggregate data for ordinary conversations with tools.
// Native readback and a real resumed answer still need independent qualification.
interface PairData {
  source: string
  target: string
  fidelity: string | null
  scored: number
  failed: number
}
const observations: readonly PairData[] = pairData
const levels: readonly ContinueFidelity[] = ['not possible', 'words only', 'calls as text', 'whole']

/** Source-level capability for ordinary text and complete, representable tool pairs.
 * Consult the dry-run receipt for the actual session and boundary.
 */
export function continuePairSupport(source: ContinueHarness, target: ContinueHarness, options: { terminal: boolean }) {
  const requiresTerminal = target === 'kimi-code'
  const pair = observations.find(row => row.source === source && row.target === target)
  const observed = levels.find(level => level === pair?.fidelity)
  const planned = destinationFidelity[target]
  const fidelity = requiresTerminal && !options.terminal ? 'not possible' :
    observed && levels.indexOf(observed) < levels.indexOf(planned) ? observed : planned
  return { source, target, fidelity, requiresTerminal, qualification: 'unverified' as const }
}
