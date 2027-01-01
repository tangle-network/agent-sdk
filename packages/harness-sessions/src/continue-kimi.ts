import { spawn } from 'node:child_process'
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { withDirectory } from './continue-file.js'
import { planClaudeHistory } from './continue-claude.js'
import type { HistoryMessage, HistoryPart } from './continue-history.js'
import { headRecord } from './formats/head.js'
import { kimiReader, kimiRefForFile } from './formats/kimi.js'

export function kimiContinueHome(store: string, sourceId: string) {
  return join(store, 'continue-homes', sourceId)
}

export function kimiHomeEnvironment(home: string) {
  return { HOME: home, KIMI_CODE_HOME: join(home, '.kimi-code'),
    CLAUDE_CONFIG_DIR: join(home, '.claude'), CODEX_HOME: join(home, '.codex') }
}

export function kimiHistoryText(part: HistoryPart): string {
  if (part.type === 'text') return part.text
  if (part.type === 'call') return 'Tool call ' + part.name + ' (' + part.id + ')\n' + JSON.stringify(part.input)
  return 'Tool result (' + part.id + ', ' + (part.isError ? 'error' : 'success') + ')\n' + part.text
}

async function importInTerminal(cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  await new Promise<void>((resolve, reject) => {
    const child = spawn('kimi', ['import-sessions'], { cwd, env, signal, killSignal: 'SIGKILL', stdio: [0, 2, 2] })
    let failure: Error | undefined
    child.once('error', () => { failure = new Error('Cannot complete kimi import-sessions') })
    child.once('close', code => code === 0 && !failure ? resolve() : reject(failure ?? new Error('Kimi import did not complete')))
  })
}

export function planKimiHistory(home: string, cwd: string, sourceId: string, history: HistoryMessage[]) {
  const text = history.map(message => [message.parts[0]?.type === 'result' ? 'Tool' : message.role,
      ...message.parts.map(kimiHistoryText)].join('\n')).join('\n\n') + '\n'
  return (signal: AbortSignal) => withDirectory(dirname(home), () => writeKimiHistory(home, cwd, sourceId, text, signal))
}

async function writeKimiHistory(home: string, cwd: string, sourceId: string, text: string, signal: AbortSignal) {
  const sessionId = 'ses_' + sourceId
  const env = kimiHomeEnvironment(home)
  // Exclusive creation keeps an existing store or a concurrent import out of this scan.
  await mkdir(home, { mode: 0o700 })
  try {
    await mkdir(env.CODEX_HOME, { mode: 0o700 })
    const claude = env.CLAUDE_CONFIG_DIR
    const relativeFile = sourceId + '/history.txt'
    const prompt = 'Read ' + relativeFile + ' in the Source copy directory for the conversation and recorded tool outcomes.'
    const writePointer = planClaudeHistory(claude, cwd, sourceId, [
      { id: sourceId, at: null, role: 'user', parts: [{ type: 'text', text: prompt }] },
    ])
    const file = await writePointer(signal)
    const folder = join(dirname(file), sourceId)
    await mkdir(folder, { mode: 0o700 })
    await writeFile(join(folder, 'history.txt'), text, { mode: 0o600, flag: 'wx' })

    // Kimi 2.7.2 sourceHomes() checks CLAUDE_CONFIG_DIR and CODEX_HOME,
    // falling back to HOME/.claude and HOME/.codex. Both routes stay here.
    await importInTerminal(home, { PATH: process.env.PATH, TERM: process.env.TERM, ...env }, signal)
    const configDir = env.KIMI_CODE_HOME

    const entry = await headRecord(join(configDir, 'session_index.jsonl'),
      row => row.sessionId === sessionId && row.workDir === cwd, Infinity)
    if (typeof entry?.sessionDir !== 'string') throw new Error('Kimi did not register the selected session. Repeat the command and finish the import')
    const registeredDir = entry.sessionDir
    const directory = await realpath(registeredDir)
    if (dirname(dirname(directory)) !== await realpath(join(configDir, 'sessions')) || basename(directory) !== sessionId) {
      throw new Error('Kimi registered the session outside the selected store')
    }
    const sourceCopy = join(directory, 'attachments', 'source')
    const historyFile = join(sourceCopy, relativeFile)
    const wire = join(directory, 'agents', 'main', 'wire.jsonl')
    const imported = await kimiReader.read(kimiRefForFile(wire))
    const directoryLine = 'Source copy: ' + join(registeredDir, 'attachments', 'source')
    const hasPointer = imported.messages.some(message => message.role === 'user' && message.parts.some(part =>
      part.type === 'text' && part.text.includes(prompt) && part.text.includes(directoryLine)))
    if (!hasPointer || await realpath(historyFile) !== historyFile || await readFile(historyFile, 'utf8') !== text) {
      throw new Error('Kimi did not retain the first message and complete history attachment for ' + sessionId)
    }
    await rm(claude, { recursive: true })
    signal.throwIfAborted()
    return historyFile
  } catch (error) {
    await rm(home, { recursive: true, force: true })
    throw error
  }
}
