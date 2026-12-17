import { appendFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { liveSessions } from '../src/projections/live.js'

test('follows complete native records through append, process exit and file replacement', async () => {
  const root = await mkdtemp(join(tmpdir(), 'live-projects-'))
  try {
    const project = join(root, 'project')
    await mkdir(project)
    const input = await readFile(new URL('./fixtures/claude-code/completed.jsonl', import.meta.url), 'utf8')
    const lines = input.trimEnd().split('\n')
    const final = lines.findIndex(line => JSON.parse(line).message?.stop_reason === 'end_turn')
    expect(final).toBeGreaterThan(0)
    const id = JSON.parse(lines[final]!).sessionId as string
    const path = join(project, id + '.jsonl')
    const options = { stores: [{ harness: 'claude-code' as const, root }], since: 0 }
    await writeFile(path, lines.slice(0, final).join('\n') + '\n' + lines[final]!.slice(0, 12))
    expect((await liveSessions(options))[0]?.state).toBe('working')
    await appendFile(path, lines[final]!.slice(12) + '\n')
    const [ended] = await liveSessions(options)
    expect(ended?.state).toBe('idle')
    expect(ended?.reason).toBe('turn-ended')
    expect(ended?.lastHumanAt).toBeNull() // native sdk-cli input
    expect(ended?.waitsOn).toBeNull()
    expect(ended?.summary).toBeTruthy()
    const processes = new Map([[id, { alive: false, observedAt: new Date().toISOString() }]])
    expect((await liveSessions({ ...options, processes }))[0]?.reason).toBe('stopped')

    await writeFile(path + '.next', lines.slice(0, final).join('\n') + '\n')
    await rename(path + '.next', path)
    expect((await liveSessions(options))[0]?.state).toBe('working')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
