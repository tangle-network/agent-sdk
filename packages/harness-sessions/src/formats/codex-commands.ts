import { isRecord } from '@tangle-network/agent-core'
import type { HarnessSessionReader, NativeCommandOutcome } from '../schema.js'
import { fileRecords } from '../source.js'

// The client renders an argv as shell words. Match only a literal rendering,
// including adjacent quoted fragments. Never interpret substitutions or globs.
function matchesCommand(command: string, argv: unknown): boolean {
  if (!Array.isArray(argv) || !argv.length || !argv[0] || command.includes('\0')) return false
  let at = 0
  for (const arg of argv) {
    if (typeof arg !== 'string') return false
    if (at && command[at++] !== ' ') return false
    const first = at
    let pos = 0
    while (at < command.length && command[at] !== ' ') {
      const ch = command[at++]
      if (ch !== '"' && ch !== "'") {
        if (!/[A-Za-z0-9_@%+=:,./-]/u.test(ch) || ch !== arg[pos++]) return false
        continue
      }
      while (at < command.length && command[at] !== ch) {
        let literal = command[at++]
        if (ch === '"') {
          if (literal === '$' || literal === '`') return false
          if (literal === '\\') {
            literal = command[at++]
            if (!['"', '\\', '$', '`'].includes(literal)) return false
          }
        }
        if (literal !== arg[pos++]) return false
      }
      if (command[at++] !== ch) return false
    }
    if (at === first || pos !== arg.length) return false
  }
  return at === command.length
}

function timestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 8_640_000_000_000_000
}

// CommandExecution can finish *after* the turn closes. These are process
// outcomes, separate from any output the model saw (e.g. an initial yield).
export const codexCommandOutcomes: NonNullable<HarnessSessionReader['commandOutcomes']> = async (ref, commands, opts) => {
  const thread = ref.nativeSessionId
  if (!thread || !commands.size || ref.harness !== 'codex' || ref.format !== 'codex.rollout-jsonl' ||
      ref.parentNativeSessionId != null || ref.truncated || ref.files.length !== 1 || ref.files[0] !== ref.path) return null

  const source = fileRecords(ref.path, { strict: true, signal: opts?.signal })
  const outcomes = new Map<string, NativeCommandOutcome>()
  const seen = new Set<string>()
  let header = false
  let turn: string | null = null
  for await (const row of source.records) {
    const data = row.payload
    if (!header || row.type === 'session_meta') {
      if (header || row.type !== 'session_meta' || !isRecord(data) || data.id !== thread ||
          data.forked_from_id != null || data.parent_thread_id != null ||
          (isRecord(data.source) && data.source.subagent != null)) return null
      header = true
      continue
    }
    if (row.type !== 'event_msg' || !isRecord(data)) continue
    if (data.type === 'task_started') {
      turn = typeof data.turn_id === 'string' ? data.turn_id : null
      continue
    }
    if (data.type !== 'item_completed' || !isRecord(data.item)) continue
    const item = data.item
    const id = item.id
    if (typeof id !== 'string' || !id) continue
    const command = commands.get(id)
    if (!command) continue
    if (seen.has(id)) {
      outcomes.delete(id)
      continue
    }
    seen.add(id)
    const exitCode = item.exit_code
    const startedAtMs = data.started_at_ms
    const completedAtMs = data.completed_at_ms
    if (!turn || data.turn_id !== turn || data.thread_id !== thread || item.type !== 'CommandExecution' ||
        typeof exitCode !== 'number' || !Number.isSafeInteger(exitCode) ||
        item.status !== (exitCode === 0 ? 'completed' : 'failed') ||
        !timestamp(startedAtMs) || !timestamp(completedAtMs) || completedAtMs < startedAtMs ||
        !matchesCommand(command, item.command)) continue
    outcomes.set(id, { line: source.stats.line, startedAtMs, completedAtMs, exitCode })
  }
  const { sha256, bytes, tornTail } = source.stats
  return header && !tornTail ? { sha256, bytes, outcomes } : null
}
