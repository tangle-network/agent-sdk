import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { readFile, realpath, stat } from 'node:fs/promises'
import { continueSource } from './continue-source.js'
import { continueTargets, type ContinuedSession, type ContinuePreview, type ContinueSessionOptions } from './continue-types.js'
import { historyCounts, selectHistory } from './continue-history.js'
import { withInterrupt } from './continue-interrupt.js'
import { prepareReceipt } from './continue-receipt.js'
import { planClaudeHistory } from './continue-claude.js'
import { openCodeModel, planOpenCodeHistory } from './continue-opencode.js'
import { planCodexHistory } from './continue-codex.js'
import { planPiHistory } from './continue-pi.js'
import { kimiContinueHome, kimiHomeEnvironment, planKimiHistory } from './continue-kimi.js'
import { planGrokHistory } from './continue-grok.js'

const stores = {
  grok: ['GROK_HOME', '.grok'],
  'kimi-code': ['KIMI_CODE_HOME', '.kimi-code'],
  'claude-code': ['CLAUDE_CONFIG_DIR', '.claude'],
  codex: ['CODEX_HOME', '.codex'],
  opencode: ['XDG_DATA_HOME', '.local/share'],
  pi: ['PI_CODING_AGENT_DIR', '.pi/agent'],
} as const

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
export function continueSession(options: ContinueSessionOptions): Promise<ContinuePreview | ContinuedSession> {
  return withInterrupt(signal => continueWithSignal(options, signal))
}

async function continueWithSignal(options: ContinueSessionOptions, signal: AbortSignal): Promise<ContinuePreview | ContinuedSession> {
  const { harness } = options.on
  if (!continueTargets.includes(harness)) throw new Error('Choose one of ' + continueTargets.join(', '))
  const session = await continueSource(options.source)
  signal.throwIfAborted()
  const end = options.from === undefined ? session.messages.length - 1 : session.messages.findIndex(message => message.id === options.from)
  if (end < 0) throw new Error(options.from === undefined ? 'Source has no messages' : 'Selected source message was not found')
  const messages = session.messages.slice(0, end + 1)

  const counts = historyCounts()
  counts.backgroundWork.leftOut = options.from === undefined ? session.tally.backgroundFailures : 0
  counts.goal.leftOut = options.goal ? 1 : 0
  counts.profileParts.leftOut = await profilePartCount(options.on.profile)
  const { history, decisions } = selectHistory(messages, session.toolCalls, counts, harness)
  const method = harness === 'kimi-code' ? 'interactive-first-message' as const : undefined
  const importDetails = method ? { method, importScope: 'one-session-isolated-home' as const } : {}
  if (method) {
    for (const kind of ['messages', 'toolCalls', 'toolResults'] as const) {
      const row = counts[kind]
      row.changed += row.whole
      row.whole = 0
      row.reason = 'Selected history is text in a local attachment named in the Kimi first message.' +
        (row.leftOut ? ' Unselected parts stay in the source.' : '')
    }
  }
  const callIds = new Set(messages.flatMap((message, i) => message.parts.flatMap((part, j) =>
    part.type === 'tool-call' && decisions[i].parts[j].action === 'include' ? [part.toolCallId] : [])))
  counts.subagents.leftOut = options.from === undefined ? session.children.length :
    session.children.filter(child => child.toolCallId && callIds.has(child.toolCallId)).length
  const home = resolve(options.on.home ?? homedir())
  const cwd = resolve(options.on.cwd ?? session.cwd ?? process.cwd())
  const model = options.on.model
  if (model !== undefined && (!model.trim() || model.startsWith('-') || model.includes('\0'))) throw new Error('Invalid destination model')
  const acceptedBy = options.acceptedBy ?? null
  if (acceptedBy !== null && acceptedBy !== 'user' && acceptedBy !== 'policy') throw new Error('Unknown acceptance source')
  const sourcePartial = session.integrity.truncated || session.integrity.unparsedRecords > 0 || session.integrity.gaps.length > 0
  const requiresAcceptance = sourcePartial || Object.values(counts).some(row => row.changed || row.leftOut)
  const workspace = await realpath(cwd)
  if (!(await stat(workspace)).isDirectory()) throw new Error('Destination workspace must be an existing directory')
  const [envKey, suffix] = stores[harness]
  const defaultDir = join(home, suffix)
  const configDir = resolve(options.on.home === undefined ? process.env[envKey] ?? defaultDir : defaultDir)
  let planStore = configDir
  let admissionStore = configDir
  const blockers: string[] = []
  if (options.on.profile || options.goal) blockers.push('Native goal and profile materialization is unavailable')
  if (method && (!process.stdin.isTTY || !process.stderr.isTTY)) blockers.push('Kimi import-sessions requires a terminal')
  const id = randomUUID()
  let write: (() => Promise<{ sessionId: string; command: string[]; historyFile?: string }>) | undefined
  const env: Record<string, string> = {}
  if (home !== homedir()) env.HOME = home
  if (configDir !== defaultDir || home !== homedir()) env[envKey] = configDir
  if (harness === 'claude-code') {
    const create = planClaudeHistory(configDir, workspace, id, history, model)
    write = async () => {
      await create(signal)
      return { sessionId: id, command: ['claude', '--resume', id] }
    }
  } else if (harness === 'grok') {
    const create = planGrokHistory(home, configDir, workspace, id, history, model)
    write = async () => {
      await create(signal)
      return { sessionId: id, command: ['grok', '--resume', id] }
    }
  } else if (harness === 'kimi-code') {
    const sessionId = 'ses_' + id
    const privateHome = kimiContinueHome(configDir, id)
    Object.assign(env, kimiHomeEnvironment(privateHome))
    admissionStore = env.KIMI_CODE_HOME
    const create = planKimiHistory(privateHome, workspace, id, history)
    write = async () => ({ sessionId, historyFile: await create(signal), command: ['kimi', '--session', sessionId] })
  } else if (harness === 'pi') {
    const safePath = '--' + workspace.replace(/^[/\\]/u, '').replace(/[/\\:]/gu, '-') + '--'
    const override = options.on.home === undefined && process.env.PI_CODING_AGENT_SESSION_DIR
    const directory = override ? resolve(workspace, override) : join(configDir, 'sessions', safePath)
    planStore = admissionStore = directory
    const create = planPiHistory(directory, workspace, id, history)
    write = async () => ({ sessionId: id, command: ['pi', '--session', await create(signal), '--session-dir', directory] })
  } else if (harness === 'opencode') {
    const sessionId = 'ses_' + id.replaceAll('-', '')
    env.HOME = home
    env.XDG_DATA_HOME = configDir
    for (const [key, fallback] of Object.entries({ XDG_CONFIG_HOME: '.config', XDG_STATE_HOME: '.local/state', XDG_CACHE_HOME: '.cache' })) {
      env[key] = options.on.home === undefined && process.env[key] ? resolve(process.env[key]!) : join(home, fallback)
    }
    if (options.on.home === undefined && process.env.OPENCODE_RUNTIME_ID) env.OPENCODE_RUNTIME_ID = process.env.OPENCODE_RUNTIME_ID
    if (options.on.home === undefined && process.env.OPENCODE_DB) env.OPENCODE_DB = process.env.OPENCODE_DB
    if (env.OPENCODE_DB === ':memory:') blockers.push('OpenCode needs a persistent destination database')
    planStore = admissionStore = JSON.stringify([configDir, env.OPENCODE_DB ?? null, env.OPENCODE_RUNTIME_ID ?? null])
    if (model) {
      const create = planOpenCodeHistory(env, workspace, sessionId, history, model)
      write = async () => {
        await create(signal)
        return { sessionId, command: ['opencode', '--session', sessionId] }
      }
    } else blockers.push('OpenCode needs --model provider/model. Run opencode models to list the available choices')
  } else {
    const create = await planCodexHistory(configDir, workspace, history, signal, model)
    write = async () => {
      const sessionId = await create()
      return { sessionId, command: ['codex', 'resume', sessionId] }
    }
  }

  const receipt = prepareReceipt(session, messages[end].id, history, decisions, counts,
    { harness, cwd: workspace, planStore, admissionStore, model }, !!options.fork, sourcePartial, acceptedBy)
  signal.throwIfAborted()
  if (options.dryRun) return { harness, sessionId: null, resume: [], receipt: {
    status: 'dry-run', ...importDetails, acceptedBy, requiresAcceptance, sourcePartial, operation: options.fork ? 'fork' : 'continue',
    destination: { harness, model, ...(harness === 'opencode' && model && { provider: openCodeModel(model).providerID }),
      cwd: workspace, home }, sourceSessionId: session.nativeSessionId,
    from: messages[end].id, planned: counts, blockers, planDigest: receipt.planDigest, contextDigest: receipt.contextDigest,
  } }
  if (!write || blockers.length) throw new Error(blockers.join('. ') + '. Review --dry-run before continuing')
  if (requiresAcceptance && !acceptedBy) {
    const losses = Object.entries(counts).filter(([, row]) => row.changed || row.leftOut)
      .map(([kind, row]) => kind + ': ' + row.changed + ' changed, ' + row.leftOut + ' left out')
    if (sourcePartial) losses.push('source history is partial')
    throw new Error('Acceptance required (' + losses.join(', ') + '). Review --dry-run and repeat with --accept-loss to approve')
  }
  const { sessionId, command, historyFile } = await write()
  const transfer = receipt.admit(sessionId)
  if (model) command.push('--model', model)
  const resume = ['sh', '-c', 'cd "$1" && shift && exec "$@"', 'continue', workspace, 'env',
    ...(options.on.home && harness === 'opencode' && process.env.OPENCODE_DB ? ['-u', 'OPENCODE_DB'] : []),
    ...(options.on.home && harness === 'opencode' && process.env.OPENCODE_RUNTIME_ID ? ['-u', 'OPENCODE_RUNTIME_ID'] : []),
    ...(options.on.home && home === homedir() && process.env[envKey] ? ['-u', envKey] : []),
    ...Object.entries(env).map(([key, value]) => key + '=' + value), ...command]
  return { harness, sessionId, resume, receipt: { transfer, counts, acceptedBy, ...importDetails, ...(historyFile && { historyFile }) } }
}
