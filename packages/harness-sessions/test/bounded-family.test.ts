import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  assertStoreRoot, BOUND_HARNESS_SESSION_READ_LIMITS, opencodeReader, readBoundHarnessSessions,
  readSessionInput, type HarnessFileBinding, type SessionRef,
} from '../src/index.js'

const { maxTotalBytes } = BOUND_HARNESS_SESSION_READ_LIMITS
const nativeSessionId = '01a108e5-81d9-71b0-9cec-e5d33586604f'
const path = `codex/rollout-2026-10-04T21-50-21-${nativeSessionId}.jsonl`
const rollout = readFileSync(join(import.meta.dirname, 'fixtures', path))
const file = { path, nativeSessionId }
const codex = {
  nativeSessionId,
  validatePath: assertStoreRoot,
  parse: (text: string, binding: HarnessFileBinding) =>
    readSessionInput('codex', { text }, { label: binding.path }, { corruption: 'strict' }),
}

it('retains a complete Codex rollout that uses the entire family budget', async () => {
  // Enlarge the first tool result in the recorded rollout. Later calls and the final answer must survive.
  const padding = 'x'.repeat(maxTotalBytes - rollout.length)
  const bytes = Buffer.from(rollout.toString().replace('Output:\\n', prefix => prefix + padding))
  const binding = { ...file, byteLength: maxTotalBytes, sha256: `sha256:${createHash('sha256').update(bytes).digest('hex')}` }
  const result = await readBoundHarnessSessions({ ...codex, files: [binding], read: async () => bytes })
  expect(result.files).toEqual([binding])
  expect(result.sessions.map(session => session.nativeSessionId)).toEqual([nativeSessionId])
  const session = result.sessions[0]!
  expect(session.toolCalls.map(call => call.status)).toEqual(['completed', 'completed'])
  expect(session.messages.at(-1)?.parts).toEqual([{ type: 'text', text: 'TRACEPROOF-WORKER-CODEX-FINAL-ANSWER done after 2 tool results' }])
  expect(session.ending.status).toBe('completed')
})

it('refuses a declared copy one byte over the remaining budget before reading it', async () => {
  const read = vi.fn(async () => rollout)
  const copy = { ...file, path: 'copy.jsonl', byteLength: maxTotalBytes - rollout.length + 1 }
  await expect(readBoundHarnessSessions({
    ...codex, files: [file, copy], read, failure: message => new RangeError(message),
  })).rejects.toThrow(RangeError)
  expect(read).toHaveBeenCalledTimes(1)
})

it.each([undefined, 1])('charges the actual bytes when the declared length is %s', async byteLength => {
  const copy = { ...file, path: 'copy.jsonl', byteLength }
  const read = async (binding: HarnessFileBinding) =>
    binding.path === path ? rollout : Buffer.alloc(maxTotalBytes - rollout.length + 1)
  await expect(readBoundHarnessSessions({ ...codex, files: [file, copy], read })).rejects.toThrow('bytes exceed')
})

it('rejects an incorrect byte count even when the file fits', async () => {
  await expect(readBoundHarnessSessions({
    ...codex, files: [{ ...file, byteLength: rollout.length - 1 }], read: async () => rollout,
  })).rejects.toThrow('bytes changed')
})

it('reads a retained OpenCode JSON export at the family limit and refuses one extra byte', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hs-opencode-export-'))
  try {
    const id = 'ses_export'
    const path = join(dir, `${id}.json`)
    const ref: SessionRef = {
      harness: 'opencode', format: 'opencode.session-export', nativeSessionId: id, path, files: [path],
      home: null, cwd: null, mtimeMs: 0, parentNativeSessionId: null,
    }
    const text = JSON.stringify({
      info: { id, directory: '/work', time: { created: 1, updated: 2 } },
      messages: [{
        info: { id: 'm1', sessionID: id, role: 'user', time: { created: 1 } },
        parts: [{ id: 'p1', sessionID: id, messageID: 'm1', type: 'text', text: 'hello' }],
      }],
    }).padEnd(maxTotalBytes)
    await writeFile(path, text)
    const session = await opencodeReader.read(ref)
    expect(session.nativeSessionId).toBe(id)
    expect(session.messages[0]!.parts).toEqual([{ type: 'text', text: 'hello' }])
    expect(session.integrity.sourceFiles).toEqual([{ path, bytes: maxTotalBytes, sha256: `sha256:${createHash('sha256').update(text).digest('hex')}` }])
    await appendFile(path, '\n')
    await expect(opencodeReader.read(ref)).rejects.toThrow('bounded regular file')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
