import { randomUUID } from 'node:crypto'
import { link, mkdir, open, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { HistoryMessage } from './continue-history.js'

export async function writePiHistory(
  directory: string, cwd: string, sessionId: string, history: HistoryMessage[],
): Promise<string> {
  const created = new Date().toISOString()
  const file = join(directory, created.replace(/[:.]/g, '-') + '_' + sessionId + '.jsonl')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const temporary = join(directory, '.' + randomUUID() + '.tmp')
  const handle = await open(temporary, 'wx', 0o600)
  try {
    try {
      const line = (row: object) => handle.writeFile(JSON.stringify(row) + '\n')
      await line({ type: 'session', version: 3, id: sessionId, timestamp: created, cwd })
      const toolNames = new Map<string, string>()
      let parentId: string | null = null
      for (const entry of history) {
        const timestamp = entry.at ?? created
        const time = Date.parse(timestamp)
        if (!Number.isFinite(time)) throw new Error('Invalid source message timestamp for Pi')
        async function append(message: object) {
          const id = randomUUID()
          await line({ type: 'message', id, parentId, timestamp, message: { ...message, timestamp: time } })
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
          await append({ role: 'assistant', content, provider: 'imported', model: 'imported', api: 'imported',
            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost },
            stopReason: content.some(part => part.type === 'toolCall') ? 'toolUse' : 'stop' })
        } else if (entry.parts.every(part => part.type === 'text')) {
          await append({ role: 'user', content: entry.parts })
        } else {
          for (const part of entry.parts) {
            if (part.type !== 'result') throw new Error('Unexpected content in a Pi tool result')
            const toolName = toolNames.get(part.id)
            if (!toolName) throw new Error('Missing call for a Pi tool result')
            await append({ role: 'toolResult', toolCallId: part.id, toolName, isError: part.isError,
              content: [{ type: 'text', text: part.text }] })
            toolNames.delete(part.id)
          }
        }
      }
    } finally {
      await handle.close()
    }
    await link(temporary, file)
  } finally {
    await unlink(temporary)
  }
  return file
}
