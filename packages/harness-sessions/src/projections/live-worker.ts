import { parentPort, workerData } from 'node:worker_threads'
import { CodexHistory } from './live-codex-index.js'
import { readLog, type Entry, type LogFile } from './live-file.js'

const history = new CodexHistory()
const entries: [string, Entry][] = []
try {
  for (const file of workerData as LogFile[]) {
    const entry = readLog(file, undefined, history)
    if (entry) entries.push([file.path, entry])
  }
} finally { history.close() }
parentPort!.postMessage(entries)
