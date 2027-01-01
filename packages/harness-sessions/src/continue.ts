import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { readFile, realpath, stat } from 'node:fs/promises'
import { continueSource } from './continue-source.js'
import { continueTargets, type ContinuedSession, type ContinuePreview, type ContinueSessionOptions } from './continue-types.js'
import { historyCounts, selectHistory } from './continue-history.js'
import { prepareReceipt } from './continue-receipt.js'
import { writeClaudeHistory } from './continue-claude.js'
import { writeCodexHistory } from './continue-codex.js'

async function profilePartCount(file?: string): Promise<number> {
  if (file === undefined) return 0
  const text = await readFile(file, 'utf8')
  let value: unknown
  try { value = JSON.parse(text) } catch { throw new Error('The profile must be a JSON object') }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('The profile must be a JSON object')
  return Object.keys(value).length
}

export function continueSession(options: ContinueSessionOptions & { dryRun: true }): Promise<ContinuePreview>
export function continueSession(options: ContinueSessionOptions & { dryRun?: false }): Promise<ContinuedSession>
export function continueSession(options: ContinueSessionOptions): Promise<ContinuePreview | ContinuedSession>
export async function continueSession(options: ContinueSessionOptions): Promise<ContinuePreview | ContinuedSession> {
  const { harness } = options.on
  if (!continueTargets.includes(harness)) throw new Error('Choose one of ' + continueTargets.join(', '))
  if (harness !== 'codex' && harness !== 'claude-code') throw new Error('This target has no import plan yet. Run harness-sessions continue <session> --on codex --dry-run')
  const session = await continueSource(options.source)
  const end = options.from === undefined ? session.messages.length - 1 : session.messages.findIndex(message => message.id === options.from)
  if (end < 0) throw new Error(options.from === undefined ? 'Source has no messages' : 'Selected source message was not found')
  const messages = session.messages.slice(0, end + 1)

  const counts = historyCounts()
  counts.backgroundWork.leftOut = options.from === undefined ? session.tally.backgroundFailures : 0
  counts.goal.leftOut = options.goal ? 1 : 0
  counts.profileParts.leftOut = await profilePartCount(options.on.profile)
  const { history, decisions } = selectHistory(messages, session.toolCalls, counts, harness)
  const callIds = new Set(history.flatMap(message => message.parts.flatMap(part => part.type === 'call' ? [part.id] : [])))
  counts.subagents.leftOut = options.from === undefined ? session.children.length :
    session.children.filter(child => child.toolCallId && callIds.has(child.toolCallId)).length
  const home = resolve(options.on.home ?? homedir())
  const cwd = resolve(options.on.cwd ?? session.cwd ?? process.cwd())
  const model = options.on.model
  if (model !== undefined && (!model.trim() || model.startsWith('-') || model.includes('\0'))) throw new Error('Invalid destination model')
  if (options.dryRun) return { harness, sessionId: null, resume: [], receipt: {
    status: 'dry-run', operation: options.fork ? 'fork' : 'continue',
    destination: { harness, model, cwd, home }, sourceSessionId: session.nativeSessionId,
    from: messages[end].id, messages: decisions, planned: counts,
  } }
  if (options.on.profile || options.goal) throw new Error('Native goal and profile materialization is unavailable. Review the dry run first')
  const workspace = await realpath(cwd)
  if (!(await stat(workspace)).isDirectory()) throw new Error('Destination workspace must be an existing directory')
  const envKey = harness === 'claude-code' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME'
  const defaultDir = join(home, harness === 'claude-code' ? '.claude' : '.codex')
  const configDir = resolve(options.on.home === undefined ? process.env[envKey] ?? defaultDir : defaultDir)
  const acceptedAt = new Date().toISOString()
  const prepare = (sessionId: string) => prepareReceipt(session, messages, history, decisions, { harness, cwd: workspace, configDir, sessionId, model },
      acceptedAt, !!options.fork, options.acceptedBy ?? 'user')
  let admit: ReturnType<typeof prepareReceipt>
  let sessionId: string
  let command: string[]
  if (harness === 'claude-code') {
    sessionId = randomUUID()
    admit = prepare(sessionId)
    await writeClaudeHistory(configDir, workspace, sessionId, history, model)
    command = ['claude', '--resume', sessionId]
  } else {
    const written = await writeCodexHistory(configDir, workspace, history, model, prepare)
    sessionId = written.sessionId
    admit = written.prepared
    command = ['codex', 'resume', sessionId]
  }
  if (model) command.push('--model', model)
  const resume = ['sh', '-c', 'cd "$1" && shift && exec "$@"', 'continue', workspace, 'env',
    envKey + '=' + configDir, ...command]
  return { harness, sessionId, resume, receipt: { transfer: admit(), counts } }
}
