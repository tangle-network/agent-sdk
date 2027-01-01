import { randomUUID } from 'node:crypto'
import { publishSessionFile } from './continue-file.js'
import { join } from 'node:path'
import type { HistoryMessage } from './continue-history.js'

export function planPiHistory(
  directory: string, cwd: string, sessionId: string, history: HistoryMessage[],
) {
  const created = new Date().toISOString()
  const file = join(directory, created.replace(/[:.]/g, '-') + '_' + sessionId + '.jsonl')
  const rows: string[] = []
  const line = (row: object) => rows.push(JSON.stringify(row))
  line({ type: 'session', version: 3, id: sessionId, timestamp: created, cwd })
  const toolNames = new Map<string, string>()
  let parentId: string | null = null
  for (const entry of history) {
    const timestamp = entry.at ?? created
    const time = Date.parse(timestamp)
    if (!Number.isFinite(time)) throw new Error('Invalid source message timestamp for Pi')
    function append(message: object) {
      const id = randomUUID()
      line({ type: 'message', id, parentId, timestamp, message: { ...message, timestamp: time } })
      parentId = id
    }
    if (entry.role === 'assistant') {
      const content = entry.parts.map(part => {
        if (part.type === 'text') return part
        if (part.type !== 'call') throw new Error('Unexpected result in a Pi assistant message')
        toolNames.set(part.id, part.name)
        return { type: 'toolCall', id: part.id, name: part.name, arguments: part.input }
      })
      // These required fields describe imported history. No model ran to create it.
      const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
      append({ role: 'assistant', content, provider: 'imported', model: 'imported', api: 'imported',
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost },
        stopReason: content.some(part => part.type === 'toolCall') ? 'toolUse' : 'stop' })
    } else if (entry.parts.every(part => part.type === 'text')) {
      append({ role: 'user', content: entry.parts })
    } else {
      for (const part of entry.parts) {
        if (part.type !== 'result') throw new Error('Unexpected content in a Pi tool result')
        const toolName = toolNames.get(part.id)
        if (!toolName) throw new Error('Missing call for a Pi tool result')
        append({ role: 'toolResult', toolCallId: part.id, toolName, isError: part.isError,
          content: [{ type: 'text', text: part.text }] })
        toolNames.delete(part.id)
      }
    }
  }
  const content = rows.join('\n') + '\n'
  return (signal: AbortSignal) => publishSessionFile(file, content, signal)
}
