import { lstat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { openCodeSessionFromFile, opencodeSessionsInStore } from './formats/opencode.js'
import { isNativeStoreDatabase } from './native-store.js'
import { continueTargets } from './continue-types.js'
import { readerFor } from './registry.js'
import type { HarnessSession, SessionRef } from './schema.js'
import { refsForFile } from './session-file.js'
import { kimiContinueHome } from './continue-kimi.js'
import { isMissing } from './source.js'

export async function continueSource(source?: string | HarnessSession): Promise<HarnessSession> {
  if (source && typeof source !== 'string') return source
  if (source === undefined) {
    const ids = new Set([process.env.CODEX_THREAD_ID, process.env.CLAUDE_CODE_SESSION_ID].filter(Boolean))
    if (ids.size === 1) source = [...ids][0]
  }
  if (!source) throw new Error('Specify the source session ID or its native file')
  const path = resolve(source)
  const info = await lstat(path).catch((error: unknown) => {
    if (isMissing(error)) return null
    throw error
  })
  let refs: SessionRef[]
  if (info) {
    if (!info.isFile()) throw new Error('The source must be a regular native session file')
    if (path.endsWith('.json') && !await isNativeStoreDatabase(path)) {
      const session = await openCodeSessionFromFile(path)
      if (session) return session
    }
    refs = await refsForFile(path, null, null)
  } else {
    if (!/^[\w-][\w.:-]*$/u.test(source)) throw new Error('The source file does not exist')
    // A named XDG store is authoritative for this caller's OpenCode session IDs.
    if (source.startsWith('ses_') && process.env.XDG_DATA_HOME) {
      const database = join(resolve(process.env.XDG_DATA_HOME), 'opencode', 'opencode.db')
      const selected = await opencodeSessionsInStore(database, null, { nativeSessionId: source }).catch((error: unknown) => {
        if (isMissing(error)) return []
        throw error
      })
      if (selected.length === 1) return readerFor('opencode').read(selected[0])
    }
    const isolatedId = /^ses_([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/u.exec(source)
    if (isolatedId) {
      const home = kimiContinueHome(resolve(process.env.KIMI_CODE_HOME ?? join(homedir(), '.kimi-code')), isolatedId[1])
      const reader = readerFor('kimi-code')
      const refs = await reader.locate(home, { nativeSessionId: source })
      const selected = refs.find(ref => ref.nativeSessionId === source)
      if (selected) return reader.read(selected)
    }
    const matches = await Promise.all(continueTargets.map(harness =>
      readerFor(harness).locate(homedir(), { nativeSessionId: source })))
    refs = matches.flat().filter(ref => ref.nativeSessionId === source)
  }
  if (refs.length !== 1) throw new Error(refs.length ? 'Multiple source sessions match. Specify one native file' : 'Source session was not found')
  return readerFor(refs[0].harness).read(refs[0])
}
