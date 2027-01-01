import { randomUUID } from 'node:crypto'
import { link, mkdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { HistoryMessage, HistoryPart } from './continue-history.js'

function block(part: HistoryPart) {
  if (part.type === 'text') return part
  if (part.type === 'call') return { type: 'tool_use', id: part.id, name: part.name, input: part.input }
  return { type: 'tool_result', tool_use_id: part.id, content: part.text, is_error: part.isError }
}

export async function writeClaudeHistory(
  configDir: string, cwd: string, sessionId: string, history: HistoryMessage[], model?: string,
) {
  const directory = join(configDir, 'projects', Array.from(cwd, ch => /[A-Za-z0-9]/u.test(ch) ? ch : '-').join(''))
  await mkdir(directory, { recursive: true, mode: 0o700 })
  let parentUuid: string | null = null
  let lastPrompt = ''
  const rows: object[] = []
  for (const message of history) {
    const uuid = randomUUID()
    const common = { parentUuid, uuid, type: message.role, sessionId, cwd, isSidechain: false,
      timestamp: message.at ?? new Date().toISOString(), userType: 'external' }
    const content = message.parts.map(block)
    if (message.role === 'user') {
      const single = message.parts.length === 1 ? message.parts[0] : undefined
      if (single?.type === 'text') lastPrompt = single.text
      rows.push({ ...common, message: { role: 'user', content: single?.type === 'text' ? single.text : content } })
    } else {
      rows.push({ ...common, message: { id: 'msg_' + uuid.replaceAll('-', ''), type: 'message', role: 'assistant',
        model: model ?? 'sonnet', content, stop_reason: message.parts.some(p => p.type === 'call') ? 'tool_use' : 'end_turn',
        stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } })
    }
    parentUuid = uuid
  }
  rows.push({ type: 'last-prompt', lastPrompt, leafUuid: parentUuid, sessionId })
  const temporary = join(directory, '.' + randomUUID() + '.tmp')
  try {
    await writeFile(temporary, rows.map(row => JSON.stringify(row)).join('\n') + '\n', { flag: 'wx', mode: 0o600 })
    const file = join(directory, sessionId + '.jsonl')
    await link(temporary, file)
    return file
  } finally {
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error })
  }
}
