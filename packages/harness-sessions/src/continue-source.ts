import { lstat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { continueTargets } from './continue-types.js'
import { readerFor } from './registry.js'
import type { HarnessSession, SessionRef } from './schema.js'
import { refsForFile } from './session-file.js'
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
    refs = await refsForFile(path, null, null)
  } else {
    if (!/^[\w-][\w.:-]*$/u.test(source)) throw new Error('The source file does not exist')
    const matches = await Promise.all(continueTargets.map(harness =>
      readerFor(harness).locate(homedir(), { nativeSessionId: source })))
    refs = matches.flat().filter(ref => ref.nativeSessionId === source)
  }
  if (refs.length !== 1) throw new Error(refs.length ? 'Multiple source sessions match. Specify one native file' : 'Source session was not found')
  return readerFor(refs[0].harness).read(refs[0])
}
