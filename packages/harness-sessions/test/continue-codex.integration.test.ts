import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { access, glob, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { constants, watch } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { expect, test } from 'vitest'
import { continueSession } from '../src/continue.js'

const binary = (process.env.PATH ?? '').split(delimiter).map(dir => join(dir, 'codex'))
const installed = (await Promise.all(binary.map(path => access(path, constants.X_OK).then(() => true, () => false)))).some(Boolean)
const realCodex = test.runIf(installed || process.env.REQUIRE_CODEX_INTEGRATION === '1')

// Open the published ID with a fresh copy of the real program in the destination
// home. No model turn or network credentials are needed to resume a thread.
async function resume(home: string, id: string, cwd: string) {
  const child = spawn('codex', ['app-server', '--listen', 'stdio://'], {
    cwd, env: { PATH: process.env.PATH, HOME: home, CODEX_HOME: join(home, '.codex') }, stdio: ['pipe', 'pipe', 'ignore'],
  })
  const closed = new Promise<void>(resolve => child.once('close', () => resolve()))
  let failed = false
  child.once('error', () => { failed = true })
  child.stdin.on('error', () => { failed = true })
  const reader = createInterface({ input: child.stdout })
  const lines = reader[Symbol.asyncIterator]()
  const timer = setTimeout(() => child.kill('SIGKILL'), 30_000)
  const send = (message: object) => child.stdin.write(JSON.stringify(message) + '\n')
  async function rpc(id: number, method: string, params: object) {
    send({ id, method, params })
    for (;;) {
      const line = await lines.next()
      if (line.done || failed) throw new Error('Codex closed during ' + method)
      const response = JSON.parse(line.value)
      if (response.id === id) {
        expect(response.error).toBeUndefined()
        return response.result
      }
    }
  }
  try {
    await rpc(1, 'initialize', { clientInfo: { name: 'integration', version: '1' } })
    send({ method: 'initialized', params: {} })
    expect((await rpc(2, 'thread/resume', { threadId: id })).thread.id).toBe(id)
  } finally {
    clearTimeout(timer)
    reader.close()
    child.kill('SIGKILL')
    await closed
  }
}

const cases = [
  { name: 'a large file read', messages: 1, width: 18_000 },
  { name: 'more than 1,024 messages', messages: 1_025, width: 24 },
  { name: 'more than 1 MiB of text', messages: 128, width: 9_000 },
]

for (const example of cases) {
  realCodex('previews, writes and reopens ' + example.name, async () => {
    const root = await mkdtemp(join(tmpdir(), 'continue-integration-'))
    try {
      const home = join(root, 'home')
      const sourceId = randomUUID()
      const source = join(root, sourceId + '.jsonl')
      const options = { source, on: { harness: 'codex' as const, cwd: root, home } }
      const texts = Array.from({ length: example.messages }, (_, i) =>
        ('The copper drawer holds sample ' + i + '. ').padEnd(example.width, '.'))
      let parentUuid: string | null = null
      const rows: string[] = []
      function record(role: string, content: unknown) {
        const uuid = randomUUID()
        rows.push(JSON.stringify({ uuid, parentUuid, type: role, sessionId: sourceId, cwd: root,
          timestamp: '2025-04-03T02:01:00.000Z', message: { role, content } }))
        parentUuid = uuid
      }
      for (const text of texts) record('user', text)
      const callId = 'sample-read'
      const result = 'File contents: ' + '.'.repeat(17_000)
      record('assistant', [{ type: 'tool_use', id: callId, name: 'read', input: { path: 'sample.txt' } }])
      record('user', [{ type: 'tool_result', tool_use_id: callId, content: result }])
      await writeFile(source, rows.join('\n') + '\n')
      if (example === cases[0]) {
        await mkdir(join(home, '.codex'), { recursive: true })
        const marker = join(root, 'extension-started')
        await writeFile(join(home, '.codex', 'config.toml'), [
          'notify = ' + JSON.stringify(['touch', join(root, 'notify-started')]),
          'model = "sample-model"', 'model_provider = "sample"', '[model_providers.sample]',
          'name = "Sample"', 'base_url = "http://127.0.0.1:9/v1"', 'wire_api = "responses"',
          '[mcp_servers.sample]', 'command = ' + JSON.stringify(process.execPath),
          'args = ' + JSON.stringify(['-e', "require('node:fs').writeFileSync(process.argv[1], 'started')", marker]),
          '[[hooks.SessionStart]]', '[[hooks.SessionStart.hooks]]',
          'type = "command"', 'command = "touch hook-started"',
        ].join('\n'))
      }
      const beforePreview = (await readdir(root)).sort()
      const preview = await continueSession({ ...options, dryRun: true })
      expect(preview.receipt.blockers).toEqual([])
      expect(preview.receipt.requiresAcceptance).toBe(false)
      expect(preview.receipt.planned.messages.whole).toBe(example.messages + 2)
      expect((await readdir(root)).sort()).toEqual(beforePreview)

      if (example === cases[0]) {
        // Force publication to fail after the real server has created and
        // acknowledged a thread. The original destination must stay intact.
        const obstruction = join(home, '.codex', 'sessions')
        await writeFile(obstruction, 'occupied')
        await expect(continueSession(options)).rejects.toMatchObject({ code: expect.stringMatching(/ENOTDIR|EEXIST/) })
        expect((await readdir(join(home, '.codex'))).sort()).toEqual(['config.toml', 'sessions'])
        expect(await readFile(obstruction, 'utf8')).toBe('occupied')
        await rm(obstruction)
      }

      const written = await continueSession(options)
      if (example === cases[0]) {
        for (const marker of ['extension-started', 'hook-started', 'notify-started']) {
          await expect(access(join(root, marker))).rejects.toMatchObject({ code: 'ENOENT' })
        }
      }
      expect(written.receipt.counts).toEqual(preview.receipt.planned)
      expect(written.receipt.transfer).toMatchObject({ sessionId: written.sessionId,
        contextDigest: preview.receipt.contextDigest, planDigest: preview.receipt.planDigest,
        transferredMessageCount: example.messages + 2, omittedMessageCount: 0 })
      for (const receipt of [written.receipt, preview.receipt]) {
        const json = JSON.stringify(receipt)
        expect(json.length).toBeLessThan(8_192)
        expect(json).not.toContain('The copper drawer')
        expect(json).not.toContain('sample.txt')
        expect(json).not.toContain('File contents:')
      }
      const rollouts: string[] = []
      for await (const path of glob('sessions/*/*/*/*.jsonl', { cwd: join(home, '.codex') })) rollouts.push(path)
      expect(rollouts).toHaveLength(1)
      const rowsOnDisk = (await readFile(join(home, '.codex', rollouts[0]), 'utf8')).trimEnd().split('\n')
      const records = rowsOnDisk.map(line => JSON.parse(line))
      if (example === cases[0]) expect(records.find(row => row.type === 'session_meta')?.payload.model_provider).toBe('sample')
      const items = records.filter(row => row.type === 'response_item').map(row => row.payload)
      expect(items.filter(item => item.role === 'user').slice(-texts.length).map(item => item.content[0].text)).toEqual(texts)
      expect(items).toContainEqual(expect.objectContaining({ type: 'function_call', call_id: callId, arguments: '{"path":"sample.txt"}' }))
      expect(items).toContainEqual(expect.objectContaining({ type: 'function_call_output', call_id: callId, output: result }))
      await resume(home, written.sessionId, root)
    } finally { await rm(root, { recursive: true, force: true }) }
  }, 120_000)
}

realCodex('removes the staging directory when the command is interrupted', async () => {
  const root = await mkdtemp(join(tmpdir(), 'continue-interrupt-'))
  try {
    const temporary = join(root, 'tmp')
    const home = join(root, 'home')
    await mkdir(temporary)
    await mkdir(home)
    const id = randomUUID()
    const source = join(root, id + '.jsonl')
    await writeFile(source, JSON.stringify({ uuid: randomUUID(), type: 'user', sessionId: id, cwd: root,
      timestamp: '2025-04-03T02:01:00.000Z', message: { role: 'user', content: 'Read the sample.' } }) + '\n')
    const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
    const child = spawn(process.execPath, [cli, 'continue', source, '--on', 'codex', '--home', home], {
      cwd: root, env: { PATH: process.env.PATH, HOME: home, TMPDIR: temporary, TMP: temporary, TEMP: temporary },
      stdio: 'ignore',
    })
    const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', (code, signal) => resolve({ code, signal }))
    })
    let interrupted = false
    const watcher = watch(temporary, (_, filename) => {
      if (!interrupted && filename?.startsWith('codex-import-')) interrupted = child.kill('SIGINT')
    })
    const timeout = setTimeout(() => child.kill('SIGKILL'), 20_000)
    try {
      const result = await closed
      expect(interrupted).toBe(true)
      expect(result.signal === 'SIGINT' || result.code === 130).toBe(true)
      expect((await readdir(temporary)).filter(name => name.startsWith('codex-import-'))).toEqual([])
      expect(await readdir(home)).toEqual([])
    } finally { clearTimeout(timeout); watcher.close() }
  } finally { await rm(root, { recursive: true, force: true }) }
}, 30_000)
