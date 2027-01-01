import { createHash, randomUUID } from 'node:crypto'
import { link, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, onTestFinished, test } from 'vitest'
import { continueSession } from '../src/continue.js'
import { continueSource } from '../src/continue-source.js'
import { historyCounts, selectHistory } from '../src/continue-history.js'
import { codexHistoryItems } from '../src/continue-codex.js'
import { openCodeDocument } from '../src/continue-opencode.js'
import { finishLinkedSession } from '../src/continue-file.js'

async function workspace() {
  const root = await mkdtemp(join(tmpdir(), 'continue-files-'))
  onTestFinished(async () => { await rm(root, { recursive: true, force: true }) })
  return root
}

const timestamp = '2025-04-03T02:01:00.000Z'
async function claudeFile(root: string, messages: object[]) {
  const id = randomUUID()
  const path = join(root, id + '.jsonl')
  await writeFile(path, messages.map(message => JSON.stringify({
    uuid: randomUUID(), timestamp, cwd: root, sessionId: id, ...message,
  })).join('\n') + '\n')
  return path
}
const user = (content: unknown) => ({ type: 'user', message: { role: 'user', content } })
const assistant = (content: unknown) => ({ type: 'assistant', message: { role: 'assistant', content } })
const call = (id: string, name: string, input: object) => ({ type: 'tool_use', id, name, input })
const result = (id: string, content: string, is_error = false) => ({ type: 'tool_result', tool_use_id: id, content, is_error })

test('selects complete public pairs within the requested source boundary', async () => {
  const root = await workspace()
  const from = randomUUID()
  const source = await claudeFile(root, [
    user('Use the copper sample.'), user('sample_token = made-up'), { ...user('Internal note'), isMeta: true },
    assistant([call('private-input', 'read', { sampleToken: 'made-up' }), call('private-output', 'read', {})]),
    user([result('private-input', 'sample one'), result('private-output', 'sample_token = made-up')]),
    { ...assistant([call('later', 'read', {}), call('open', 'read', {})]), uuid: from },
    user([result('later', 'Only after the boundary')]),
  ])
  const home = join(root, 'dest')
  const options = { source, on: { harness: 'pi' as const, home, cwd: root } }
  const all = await continueSession({ ...options, dryRun: true })
  expect(all.receipt.planned.toolCalls).toMatchObject({ whole: 1, leftOut: 3 })
  expect(all.receipt.planned.toolResults).toMatchObject({ whole: 1, leftOut: 2 })
  const preview = await continueSession({ ...options, from, dryRun: true })
  expect(preview.receipt.planned.toolCalls).toMatchObject({ whole: 0, leftOut: 4 })
  expect(preview.receipt.planned.toolResults).toMatchObject({ whole: 0, leftOut: 2 })
  expect(preview.receipt.planned.messages).toMatchObject({ whole: 1, leftOut: 5 })
  await expect(continueSession({ ...options, from })).rejects.toThrow('Acceptance required')
  await expect(readdir(home)).rejects.toMatchObject({ code: 'ENOENT' })
  const written = await continueSession({ ...options, from, acceptedBy: 'user' })
  const file = written.resume[written.resume.indexOf('--session') + 1]
  const restored = await continueSource(file)
  expect(restored.messages.map(message => message.parts)).toEqual([[{ type: 'text', text: 'Use the copper sample.' }]])
  expect(restored.toolCalls).toEqual([])
})

test('keeps call and result identities distinct across native formats', async () => {
  const root = await workspace()
  const reserved = 'call_' + createHash('sha256').update('a|b', 'utf16le').digest('hex').slice(0, 32)
  const reservedName = 'tool_' + createHash('sha256').update('lab.read', 'utf16le').digest('hex').slice(0, 32)
  const ids = ['a|b', 'a:b', 'z'.repeat(65), reserved, 'safe']
  const names = ['lab.read', 'read', 'n'.repeat(65), reservedName, 'lab.read']
  const source = await claudeFile(root, [
    user('Compare the samples.'),
    assistant(ids.map((id, index) => call(id, names[index], { index }))),
    user(ids.map((id, index) => result(id, 'sample ' + index, index === 1))),
  ])
  const original = await continueSource(source)
  let expected: string[] | undefined
  let expectedNames: string[] | undefined
  for (const harness of ['pi', 'claude-code', 'codex', 'opencode'] as const) {
    let path: string
    if (harness === 'pi' || harness === 'claude-code') {
      const written = await continueSession({ source, on: { harness, cwd: root, home: root }, acceptedBy: 'policy' })
      if (harness === 'pi') path = written.resume[written.resume.indexOf('--session') + 1]
      else {
        const [bucket] = await readdir(join(root, '.claude', 'projects'))
        path = join(root, '.claude', 'projects', bucket, written.sessionId + '.jsonl')
      }
    } else {
      const { history } = selectHistory(original.messages, original.toolCalls, historyCounts(), harness)
      if (harness === 'opencode') {
        path = join(root, 'export.json')
        await writeFile(path, JSON.stringify(openCodeDocument(history, 'ses_sample', root, 'sample/local')))
      } else {
        const id = randomUUID()
        path = join(root, 'rollout-' + id + '.jsonl')
        const rows = [{ type: 'session_meta', payload: { id, cwd: root } },
          ...codexHistoryItems(history).map(payload => ({ type: 'response_item', payload }))]
        await writeFile(path, rows.map(row => JSON.stringify({ timestamp, ...row })).join('\n') + '\n')
      }
    }
    const restored = await continueSource(path)
    const calls = restored.toolCalls
    const mapped = calls.map(tool => tool.id)
    expect(mapped).toHaveLength(ids.length)
    expect(new Set(mapped).size).toBe(ids.length)
    expect(mapped[3]).toBe(reserved)
    expect(mapped[4]).toBe('safe')
    if (expected) expect(mapped).toEqual(expected)
    expected = mapped
    const mappedNames = calls.map(tool => tool.name)
    expect(new Set(mappedNames).size).toBe(new Set(names).size)
    expect(mappedNames[1]).toBe('read')
    expect(mappedNames[3]).toBe(reservedName)
    expect(mappedNames[4]).toBe(mappedNames[0])
    if (expectedNames) expect(mappedNames).toEqual(expectedNames)
    expectedNames = mappedNames
    for (const [index, tool] of calls.entries()) {
      expect(tool.id).toMatch(/^[A-Za-z0-9_-]{1,64}$/u)
      expect(tool.name).toMatch(/^[A-Za-z0-9_-]{1,64}$/u)
      expect(tool.input).toEqual({ index })
      expect(tool.result?.text).toBe((harness === 'codex' && index === 1 ? 'Error: ' : '') + 'sample ' + index)
      if (harness !== 'codex') expect(tool.result?.isError).toBe(index === 1)
    }
  }
})

test('counts child sessions at a fork using their source call references', async () => {
  const root = await workspace()
  const uuid = randomUUID()
  const source = await claudeFile(root, [
    user('Inspect the copper sample.'), assistant([call('child:sample', 'inspect', {})]),
    { ...user([result('child:sample', 'inspected')]), uuid, toolUseResult: { agentId: 'sample-child' } },
    user('A later request'),
  ])
  const preview = await continueSession({ source, from: uuid + ':tool', fork: true, dryRun: true,
    on: { harness: 'pi', home: root, cwd: root } })
  expect(preview.receipt.planned.subagents.leftOut).toBe(1)
  expect(preview.receipt.planned.toolCalls.changed).toBe(1)
  expect(preview.receipt.planned.toolResults.changed).toBe(1)
})

test('continues native plain-text arguments and accounts for their conversion', async () => {
  const root = await workspace()
  const id = randomUUID()
  const source = join(root, 'rollout-' + id + '.jsonl')
  const inputs = ['plain sample', '42', '{"part":"copper"}']
  const rows = [
    { type: 'session_meta', payload: { id, cwd: root } },
    ...inputs.flatMap((input, index) => [
      { type: 'response_item', payload: { type: 'custom_tool_call', name: 'edit', call_id: 'sample' + index, input } },
      { type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'sample' + index, output: 'done' } },
    ]),
  ]
  await writeFile(source, rows.map(row => JSON.stringify({ timestamp, ...row })).join('\n') + '\n')
  const written = await continueSession({ source, on: { harness: 'pi', cwd: root, home: root }, acceptedBy: 'user' })
  expect(written.receipt.counts.toolCalls).toMatchObject({ whole: 0, changed: inputs.length, leftOut: 0 })
  const restored = await continueSource(written.resume[written.resume.indexOf('--session') + 1])
  expect(restored.toolCalls.map(tool => tool.input)).toEqual(inputs.map(input => ({ input })))
  expect(restored.toolCalls.every(tool => tool.result?.text === 'done')).toBe(true)
})

test('withdraws a linked file when publication is interrupted', async () => {
  const root = await workspace()
  const temp = join(root, 'staged')
  const final = join(root, 'session.jsonl')
  await writeFile(temp, 'sample')
  await link(temp, final)
  expect(await readFile(final, 'utf8')).toBe('sample')
  const controller = new AbortController()
  controller.abort(new Error('interrupted'))
  await expect(finishLinkedSession(temp, final, controller.signal)).rejects.toThrow('interrupted')
  expect(await readdir(root)).toEqual([])
})

test('requires an explicit OpenCode model even when the destination has a configured model', async () => {
  const root = await workspace()
  const source = await claudeFile(root, [user('Continue the sample.')])
  const on = { harness: 'opencode' as const, cwd: root, home: root }
  const directory = join(root, '.config', 'opencode')
  await mkdir(directory, { recursive: true })
  const file = join(directory, 'opencode.jsonc')
  await writeFile(file, '{ "model": "sample/two" }')
  const missing = await continueSession({ source, on, dryRun: true })
  expect(missing.receipt.destination.model).toBeUndefined()
  expect(missing.receipt.blockers.join(' ')).toContain('opencode models')
  await expect(continueSession({ source, on })).rejects.toThrow('OpenCode needs --model provider/model')
  await expect(readdir(join(root, '.local'))).rejects.toMatchObject({ code: 'ENOENT' })
  const override = await continueSession({ source, on: { ...on, model: 'local/three' }, dryRun: true })
  expect(override.receipt.destination).toMatchObject({ provider: 'local', model: 'local/three' })
})
