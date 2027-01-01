import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { readFile, realpath, stat } from 'node:fs/promises'
import { continueSource } from './continue-source.js'
import { continueTargets, type ContinuedSession, type ContinuePreview, type ContinueSessionOptions } from './continue-types.js'
import { historyCounts, selectHistory } from './continue-history.js'
import { prepareReceipt } from './continue-receipt.js'
import { writeClaudeHistory } from './continue-claude.js'
import { openCodeModel, writeOpenCodeHistory } from './continue-opencode.js'
import { writeCodexHistory } from './continue-codex.js'
import { writePiHistory } from './continue-pi.js'
import { kimiContinueHome, kimiHomeEnvironment, writeKimiHistory } from './continue-kimi.js'
import { writeGrokHistory } from './continue-grok.js'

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
export async function continueSession(options: ContinueSessionOptions): Promise<ContinuePreview | ContinuedSession> {
  const { harness } = options.on
  if (!continueTargets.includes(harness)) throw new Error('Choose one of ' + continueTargets.join(', '))
  const session = await continueSource(options.source)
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
  const callIds = new Set(history.flatMap(message => message.parts.flatMap(part => part.type === 'call' ? [part.id] : [])))
  counts.subagents.leftOut = options.from === undefined ? session.children.length :
    session.children.filter(child => child.toolCallId && callIds.has(child.toolCallId)).length
  const home = resolve(options.on.home ?? homedir())
  const cwd = resolve(options.on.cwd ?? session.cwd ?? process.cwd())
  const model = options.on.model ?? (harness === 'opencode' ? 'zai-coding-plan/glm-5.3' : undefined)
  if (model !== undefined && (!model.trim() || model.startsWith('-') || model.includes('\0'))) throw new Error('Invalid destination model')
  if (harness === 'opencode') openCodeModel(model!)
  const acceptedBy = options.acceptedBy ?? null
  if (acceptedBy !== null && acceptedBy !== 'user' && acceptedBy !== 'policy') throw new Error('Unknown acceptance source')
  const sourcePartial = session.integrity.truncated || session.integrity.unparsedRecords > 0 || session.integrity.gaps.length > 0
  const requiresAcceptance = sourcePartial || Object.values(counts).some(row => row.changed || row.leftOut)
  const preview: ContinuePreview = { harness, sessionId: null, resume: [], receipt: {
    status: 'dry-run', ...importDetails, acceptedBy, requiresAcceptance, sourcePartial, operation: options.fork ? 'fork' : 'continue',
    destination: { harness, model, cwd, home }, sourceSessionId: session.nativeSessionId,
    from: messages[end].id, planned: counts,
    messages: method ? decisions.map(decision => ({ ...decision, parts: decision.parts.map(part =>
      part.action === 'include' ? { ...part, action: 'transform', reason: 'Text in the first-message attachment.',
        output: { type: 'file', filename: 'history.txt', mediaType: 'text/plain' } } : part) })) : decisions,
  } }
  if (options.dryRun) return preview
  if (requiresAcceptance && !acceptedBy) {
    const losses = Object.entries(counts).filter(([, row]) => row.changed || row.leftOut)
      .map(([kind, row]) => kind + ': ' + row.changed + ' changed, ' + row.leftOut + ' left out')
    if (sourcePartial) losses.push('source history is partial')
    throw new Error('Acceptance required (' + losses.join(', ') + '). Review --dry-run and repeat with --accept-loss to approve')
  }
  if (options.on.profile || options.goal) throw new Error('Native goal and profile materialization is unavailable. Review the dry run first')
  const workspace = await realpath(cwd)
  if (!(await stat(workspace)).isDirectory()) throw new Error('Destination workspace must be an existing directory')
  const [envKey, suffix] = stores[harness]
  const defaultDir = join(home, suffix)
  const configDir = resolve(options.on.home === undefined ? process.env[envKey] ?? defaultDir : defaultDir)
  const acceptedAt = new Date().toISOString()
  const prepare = (sessionId: string, store = configDir) => prepareReceipt(session, messages, history, decisions, { harness, cwd: workspace, configDir: store, sessionId, model },
      acceptedAt, !!options.fork, acceptedBy ?? 'system')
  let historyFile: string | undefined
  let transfer: ContinuedSession['receipt']['transfer']
  let sessionId: string
  let command: string[]
  const env: Record<string, string> = {}
  if (home !== homedir()) env.HOME = home
  if (configDir !== defaultDir || home !== homedir()) env[envKey] = configDir
  if (harness === 'claude-code') {
    sessionId = randomUUID()
    const admit = prepare(sessionId)
    await writeClaudeHistory(configDir, workspace, sessionId, history, model)
    transfer = admit()
    command = ['claude', '--resume', sessionId]
  } else if (harness === 'grok') {
    sessionId = randomUUID()
    const admit = prepare(sessionId)
    await writeGrokHistory(home, configDir, workspace, sessionId, history, model)
    transfer = admit()
    command = ['grok', '--resume', sessionId]
  } else if (harness === 'kimi-code') {
    const sourceId = randomUUID()
    sessionId = 'ses_' + sourceId
    const privateHome = kimiContinueHome(configDir, sourceId)
    const privateEnv = kimiHomeEnvironment(privateHome)
    const admit = prepare(sessionId, privateEnv.KIMI_CODE_HOME)
    historyFile = await writeKimiHistory(privateHome, workspace, sourceId, history)
    Object.assign(env, privateEnv)
    transfer = admit()
    command = ['kimi', '--session', sessionId]
  } else if (harness === 'pi') {
    sessionId = randomUUID()
    const safePath = '--' + workspace.replace(/^[/\\]/u, '').replace(/[/\\:]/gu, '-') + '--'
    const override = options.on.home === undefined && process.env.PI_CODING_AGENT_SESSION_DIR
    const directory = override ? resolve(workspace, override) : join(configDir, 'sessions', safePath)
    const admit = prepare(sessionId)
    const file = await writePiHistory(directory, workspace, sessionId, history)
    transfer = admit()
    command = ['pi', '--session', file, '--session-dir', directory]
  } else if (harness === 'opencode') {
    sessionId = 'ses_' + randomUUID().replaceAll('-', '')
    env.HOME = home
    env.XDG_DATA_HOME = configDir
    for (const [key, fallback] of Object.entries({ XDG_CONFIG_HOME: '.config', XDG_STATE_HOME: '.local/state', XDG_CACHE_HOME: '.cache' })) {
      env[key] = options.on.home === undefined && process.env[key] ? resolve(process.env[key]!) : join(home, fallback)
    }
    if (options.on.home === undefined && process.env.OPENCODE_RUNTIME_ID) env.OPENCODE_RUNTIME_ID = process.env.OPENCODE_RUNTIME_ID
    const admit = prepare(sessionId)
    await writeOpenCodeHistory(env, workspace, sessionId, history, model!)
    transfer = admit()
    command = ['opencode', '--session', sessionId]
  } else {
    const written = await writeCodexHistory(home, configDir, workspace, history, model, prepare)
    sessionId = written.sessionId
    transfer = written.transfer
    command = ['codex', 'resume', sessionId]
  }
  if (model) command.push('--model', model)
  const resume = ['sh', '-c', 'cd "$1" && shift && exec "$@"', 'continue', workspace, 'env',
    ...(options.on.home && harness === 'opencode' && process.env.OPENCODE_RUNTIME_ID ? ['-u', 'OPENCODE_RUNTIME_ID'] : []),
    ...(options.on.home && home === homedir() && process.env[envKey] ? ['-u', envKey] : []),
    ...Object.entries(env).map(([key, value]) => key + '=' + value), ...command]
  return { harness, sessionId, resume, receipt: { transfer, counts, acceptedBy, ...importDetails, ...(historyFile && { historyFile }) } }
}
