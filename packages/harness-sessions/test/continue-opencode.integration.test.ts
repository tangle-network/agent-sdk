import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'
import { expect, test } from 'vitest'
import { continueSession } from '../src/continue.js'

const execute = promisify(execFile)
const candidates = (process.env.PATH ?? '').split(delimiter).map(dir => join(dir, 'opencode'))
const installed = (await Promise.all(candidates.map(path => access(path, constants.X_OK).then(() => true, () => false)))).some(Boolean)

test.runIf(installed || process.env.REQUIRE_OPENCODE_INTEGRATION === '1')('rolls back a partially inserted OpenCode session and retries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'opencode-transaction-'))
  const env = { PATH: process.env.PATH, HOME: root, XDG_DATA_HOME: join(root, '.local/share'),
    XDG_CONFIG_HOME: join(root, '.config'), XDG_STATE_HOME: join(root, '.local/state'), XDG_CACHE_HOME: join(root, '.cache'),
    OPENCODE_DISABLE_AUTOUPDATE: '1' }
  const cli = (args: string[]) => execute('opencode', args, { cwd: root, env, timeout: 30_000 })
  try {
    const sourceId = randomUUID()
    const source = join(root, sourceId + '.jsonl')
    const record = (role: string, content: unknown) => JSON.stringify({ uuid: randomUUID(), type: role,
      sessionId: sourceId, timestamp: '2025-04-03T02:01:00.000Z', cwd: root, message: { role, content } })
    const options = { source, on: { harness: 'opencode' as const, home: root, cwd: root } }
    await writeFile(source, record('assistant', [{ type: 'text', text: 'Start with the request.' }]) + '\n')
    for (const dryRun of [true, false]) {
      await expect(continueSession({ ...options, dryRun })).rejects.toThrow('OpenCode needs a user message')
    }
    await writeFile(source, record('user', 'Save the copper sample.') + '\n')
    const preview = await continueSession({ ...options, dryRun: true })
    await cli(['db', 'SELECT 1'])
    const db = new DatabaseSync((await cli(['db', 'path'])).stdout.trim())
    try {
      const counts = () => ['session', 'message', 'part'].map(table => db.prepare('SELECT COUNT(*) AS n FROM ' + table).get()?.n)
      const before = counts()
      db.exec("CREATE TRIGGER reject_part BEFORE INSERT ON part BEGIN SELECT RAISE(ABORT, 'part rejected'); END")
      await expect(continueSession(options)).rejects.toThrow('part rejected')
      expect(counts()).toEqual(before)
      db.exec('DROP TRIGGER reject_part')
      const written = await continueSession(options)
      expect(written.receipt.transfer.planDigest).toBe(preview.receipt.planDigest)
      const { stdout } = await cli(['export', written.sessionId])
      const exported = JSON.parse(stdout)
      expect(exported.info.id).toBe(written.sessionId)
      expect(exported.messages[0].parts[0].text).toBe('Save the copper sample.')
    } finally { db.close() }
  } finally { await rm(root, { recursive: true, force: true }) }
}, 120_000)
