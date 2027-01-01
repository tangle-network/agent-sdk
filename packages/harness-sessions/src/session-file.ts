import { resolve, sep } from 'node:path'
import { isNativeStoreDatabase, nativeStoreSessions } from './native-store.js'
import { listReaders, readerFor } from './registry.js'
import type { SessionRef } from './schema.js'
import { isPrimeSessionHeader } from './formats/prime-header.js'
import { headRecord } from './formats/head.js'

function harnessOfFile(path: string): string | null {
  const absolute = resolve(path).split(sep).join('/')
  const known = listReaders().find(reader => reader.stores.some(store => absolute.includes('/' + store.root + '/')))
  return known?.harness ?? (/rollout-[^/]*\.jsonl$/u.test(path) ? 'codex' : null)
}

export async function refsForFile(path: string, harness: string | null, session: string | null): Promise<SessionRef[]> {
  if (await isNativeStoreDatabase(path)) {
    return nativeStoreSessions(path, { ...(harness && { harness }), ...(session && { nativeSessionId: session }) })
  }
  let h = harness ?? harnessOfFile(path)
  if (!h) {
    const header = await headRecord(path, row => row.type === 'session_meta' ||
      (row.type === 'session' && row.version === 3 && typeof row.id === 'string' && typeof row.cwd === 'string') ||
      (typeof row.sessionId === 'string' && (row.type === 'user' || row.type === 'assistant')), 64)
    if (header?.type === 'session') h = isPrimeSessionHeader(header) ? 'prime' : 'pi'
    else if (header) h = header.type === 'session_meta' ? 'codex' : 'claude-code'
  }
  if (h === null) throw new Error(`cannot tell which harness wrote ${path}; pass --harness`)
  const reader = readerFor(h)
  if (!reader.refForFile) throw new Error(`The ${reader.harness} reader requires its native store`)
  return [reader.refForFile(path)]
}
