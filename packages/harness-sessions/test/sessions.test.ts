/**
 * The trace-proof fixtures are sessions real harness CLIs wrote while talking to the
 * scripted model (beelink1 trace-proof-r2, 2026-10-04): Claude Code 2.1.286, Codex 0.145.0,
 * OpenCode 1.18.25 and Pi 0.85.1. The model's script fixes what each session must hold: two shell
 * tool calls and a final answer, 100 input and 20 output tokens per response. The assertions are
 * that script, read back through each harness's own store.
 */
import { readFileSync } from 'node:fs'
import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { validateTraceSpans } from '@tangle-network/agent-trace-contract'
import {
  assertStoreRoot, readBoundHarnessSessions, claudeCodeReader, claudeCodeRefForFile, codexReader, codexRefForFile, opencodeReader, opencodeSessionsInStore,
  claudeRecordIsMachine, claudeTypedPromptText, piReader, piRefForFile, readerFor, readSessionInput, toChatMessages, toOtlpSpans, toTurns,
  type HarnessSession, type HarnessSessionReader, type SessionRef,
} from '../src/index.js'

const fixture = (...parts: string[]): string => join(import.meta.dirname, 'fixtures', ...parts)
const SCRIPTED = { input: 100, output: 20, reasoning: 0, cacheRead: 0, cacheWrite: 0 }

async function both(reader: HarnessSessionReader, ref: SessionRef): Promise<HarnessSession> {
  const session = await reader.read(ref)
  const summary = await reader.summarize(ref)
  // read and summarize are one fold over the same records.
  expect(summary.modelCalls).toBe(session.modelCalls.length)
  expect(summary.toolCalls).toBe(session.toolCalls.length)
  expect(summary.servedModels).toEqual(session.servedModels)
  expect(summary.usage).toEqual(session.usage)
  expect(summary.ending).toEqual(session.ending)
  // The OTLP projection is a contract trace with no error findings.
  const validation = validateTraceSpans(toOtlpSpans(session))
  expect(validation.ok).toBe(true)
  expect(validation.findings.filter((f) => f.severity === 'error')).toEqual([])
  return session
}

describe('Claude Code', () => {
  it('reads a completed scripted turn', async () => {
    const s = await both(claudeCodeReader, claudeCodeRefForFile(fixture('claude-code', 'completed.jsonl')))
    expect(s.nativeSessionId).toBe('0fddd385-d123-4c2c-b9f0-c0d37c529d7e')
    expect(s.modelCalls.map((c) => [c.servedModel, c.usage, c.stopReason])).toEqual([
      ['traceproof-scripted-model', SCRIPTED, 'tool_use'],
      ['traceproof-scripted-model', SCRIPTED, 'tool_use'],
      ['traceproof-scripted-model', SCRIPTED, 'end_turn'],
    ])
    // Each call keeps the reasoning effort the CLI recorded for it, and the projection carries it.
    expect(s.modelCalls.map((c) => c.reasoningEffort)).toEqual(['medium', 'medium', 'medium'])
    expect(toOtlpSpans(s).filter((span) => span.name === 'llm.call').map((span) => span.attributes['gen_ai.request.reasoning_effort'])).toEqual(['medium', 'medium', 'medium'])
    expect(s.toolCalls.map((t) => [t.name, t.status])).toEqual([['Bash', 'completed'], ['Bash', 'completed']])
    expect(String((s.toolCalls[0]!.input as { command: string }).command)).toContain('TRACEPROOF-WORKER-REAP-TOOL-OUTPUT')
    expect(s.toolCalls[0]!.result?.text).toContain('TRACEPROOF-WORKER-REAP-TOOL-OUTPUT')
    expect(s.usage).toEqual({ input: 300, output: 60, reasoning: 0, cacheRead: 0, cacheWrite: 0 })
    expect(s.ending.status).toBe('completed')
    const files = [{ path: 'claude-code/completed.jsonl', nativeSessionId: s.nativeSessionId }]
    const input = {
      nativeSessionId: s.nativeSessionId,
      files,
      validatePath: assertStoreRoot,
      read: (file: typeof files[number], signal?: AbortSignal) => readFile(fixture(file.path), { signal }),
      parse: (text: string, file: typeof files[number]) => readSessionInput('claude-code', { text }, { nativeSessionId: file.nativeSessionId }, { corruption: 'strict' }),
    }
    const captured = await readBoundHarnessSessions(input)
    expect(captured.sessions[0]!.usage).toEqual(s.usage)
    expect(captured.sessions[0]!.toolCalls).toEqual(s.toolCalls)
    expect(captured.files[0]!.sha256).toMatch(/^sha256:[0-9a-f]{64}$/)
    const next = await claudeCodeReader.read(claudeCodeRefForFile(fixture('claude-code', 'context-records.jsonl')))
    const multiple = {
      ...input,
      nativeSessionIds: [s.nativeSessionId, next.nativeSessionId],
      files: [...files, { path: 'claude-code/context-records.jsonl', nativeSessionId: next.nativeSessionId }],
    }
    expect((await readBoundHarnessSessions(multiple)).sessions.map(session => session.nativeSessionId)).toEqual(multiple.nativeSessionIds)
    await expect(readBoundHarnessSessions({ ...multiple, files })).rejects.toThrow('not retained')
    await expect(readBoundHarnessSessions({ ...multiple, nativeSessionIds: [s.nativeSessionId, s.nativeSessionId] })).rejects.toThrow('ambiguous root')
    await expect(readBoundHarnessSessions({
      ...multiple,
      nativeSessionIds: [next.nativeSessionId, s.nativeSessionId],
      parse: (text, file) => ({
        ...input.parse(text, file),
        ...(file.nativeSessionId === next.nativeSessionId
          ? { parentNativeSessionId: 'another-parent' }
          : { children: [{ nativeSessionId: next.nativeSessionId, toolCallId: null }] }),
      }),
    })).rejects.toThrow('different recorded parent')
    await expect(readBoundHarnessSessions({
      ...multiple,
      parse: (text, file) => ({
        ...input.parse(text, file),
        children: [{ nativeSessionId: file.nativeSessionId === s.nativeSessionId ? next.nativeSessionId : s.nativeSessionId, toolCallId: null }],
      }),
    })).rejects.toThrow('cyclic recorded parent')
    await expect(readBoundHarnessSessions({ ...input, files: files.map(file => ({ ...file, sha256: '0'.repeat(64) })) })).rejects.toThrow('bytes changed')
    await expect(readBoundHarnessSessions({ ...input, files: [{ path: '../outside.jsonl', nativeSessionId: s.nativeSessionId }] })).rejects.toThrow('normalized path')
    await expect(readBoundHarnessSessions({ ...input, files: [{ path: '.env', nativeSessionId: s.nativeSessionId }] })).rejects.toThrow('denied')
    let readsAfterRefusal = 0
    await expect(readBoundHarnessSessions({
      ...input,
      validatePath: async (path) => {
        const actual = await realpath(fixture(path))
        if (!actual.startsWith(`${fixture('codex')}/`)) throw new Error('Host root denied')
      },
      read: (file, signal) => { readsAfterRefusal++; return input.read(file, signal) },
    })).rejects.toThrow('Host root denied')
    expect(readsAfterRefusal).toBe(0)
    const snapshot = s.toolDefinitionSnapshots![0]!
    expect(snapshot.complete).toBe(true)
    expect(snapshot.definitions).toHaveLength(21)
    const recorded = JSON.parse(readFileSync(fixture('claude-code', 'completed.jsonl'), 'utf8').split('\n')[17]!).attachment.tools
    expect(snapshot.definitions).toEqual(recorded.map((tool: { schema: { name: string; description: string; input_schema: unknown } }) => ({
      name: tool.schema.name, description: tool.schema.description, inputSchema: tool.schema.input_schema,
    })))
    // The real inventory was written after the first response; it cannot condition that response retroactively.
    expect(s.modelCalls.map((call) => call.toolDefinitionSnapshotId)).toEqual([undefined, snapshot.id, snapshot.id])
    // The context Claude Code recorded around each turn is part of the chat, as Codex's developer messages are.
    expect(toChatMessages(s).map((m) => m.role)).toEqual(['user', ...Array(9).fill('system'), 'assistant', 'tool', 'system', 'system', 'assistant', 'tool', 'system', 'assistant'])
    expect(toChatMessages(s, { system: false }).map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant', 'tool', 'assistant'])
    expect(toTurns(s).filter((t) => t.role === 'assistant').map((t) => t.model)).toEqual(Array(3).fill('traceproof-scripted-model'))
  })

  it('keeps tool inventory exposure at the response boundary without future backfill', () => {
    // Perturb only inventory timing/content in the retained real conversation; no harness or model is invoked.
    const original = readFileSync(fixture('claude-code', 'completed.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    const recorded = original.find((row) => Array.isArray(row.attachment?.tools))!
    const firstSnapshot = original.find((row) => row.attachment?.type === 'prompt_snapshot')!
    const initial = { ...recorded, uuid: 'initial-tool-inventory' }
    const records = original.filter((row) => row !== recorded).map((row) => row === firstSnapshot ? initial : row)
    const responseIds = [...new Set(records.filter((row) => row.type === 'assistant' && row.message?.id).map((row) => row.message.id))]
    const second = records.findIndex((row) => row.message?.id === responseIds[1])
    const changed = structuredClone(initial)
    changed.uuid = 'changed-tool-inventory'
    changed.attachment.tools[0].schema.input_schema.description = 'A changed parameter schema'
    const read = (rows: unknown[]) => readSessionInput('claude-code', { text: rows.map((row) => JSON.stringify(row)).join('\n') + '\n' })
    const withChange = read([...records.slice(0, second), changed, ...records.slice(second)])
    expect(withChange.modelCalls.map((call) => call.toolDefinitionSnapshotId)).toEqual([initial.uuid, changed.uuid, changed.uuid])
    expect(withChange.toolDefinitionSnapshots![0]!.definitions[0]!.inputSchema).toEqual(initial.attachment.tools[0].schema.input_schema)
    expect(withChange.toolDefinitionSnapshots![1]!.definitions[0]!.inputSchema).toEqual(changed.attachment.tools[0].schema.input_schema)
    const lateOnly = read([...records.slice(0, second).filter((row) => row !== initial), changed, ...records.slice(second)])
    expect(lateOnly.modelCalls.map((call) => call.toolDefinitionSnapshotId)).toEqual([undefined, changed.uuid, changed.uuid])
    const absent = { ...changed, attachment: { type: 'prompt_snapshot' } }
    const unavailable = read([...records.slice(0, second), absent, ...records.slice(second)])
    expect(unavailable.modelCalls.map((call) => call.toolDefinitionSnapshotId)).toEqual([initial.uuid, undefined, undefined])
    const malformed = { ...changed, attachment: { ...changed.attachment, tools: [{ name: 'Bash' }] } }
    expect(read([...records.slice(0, second), malformed, ...records.slice(second)]).toolDefinitionSnapshots![1]).toMatchObject({ complete: false, definitions: [] })
  })

  it('classifies harness-written user records as injected and a typed slash command as human', async () => {
    // Records shaped as a Claude Code 2.1.286 interactive session writes them (entrypoint cli, no origin field).
    const s = await both(claudeCodeReader, claudeCodeRefForFile(fixture('claude-code', 'machine-records.jsonl')))
    const users = s.messages.filter((m) => m.role === 'user').map((m) => [m.actor, m.parts.map((p) => (p.type === 'text' ? p.text : p.type))])
    expect(users).toEqual([
      ['injected', [expect.stringContaining('<local-command-caveat>')]],
      ['human', ['/effort']],
      ['injected', [expect.stringContaining('<local-command-stdout>')]],
      ['human', ['Rename the helper to parseConfig.']],
    ])
  })

  it('reads a resumed transcript that writes its earlier records again once, with unique span identities', async () => {
    // A resumed agent's file repeats its prefix with the same record uuids and timestamps.
    const s = await both(claudeCodeReader, claudeCodeRefForFile(fixture('claude-code', 'replayed-records.jsonl')))
    expect(s.messages.filter((m) => m.actor === 'human').map((m) => m.parts)).toEqual([
      [{ type: 'text', text: 'Summarize the build failure.' }],
      [{ type: 'text', text: 'Try again.' }],
      [{ type: 'text', text: 'Thanks, now fix it.' }],
    ])
    expect(s.modelCalls.map((c) => [c.error ? 'error' : 'ok', c.servedModel])).toEqual([
      ['error', null], ['ok', 'scripted-model'], ['ok', 'scripted-model'],
    ])
    expect(s.integrity.gaps).toEqual([])
    const ids = toOtlpSpans(s).map((span) => span.span_id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('reads what Claude Code put in the context, and a message sent while the turn ran, from its attachment records', async () => {
    // Records shaped as Claude Code 2.1.290 writes them: `rendered` is the text the model was shown.
    const s = await both(claudeCodeReader, claudeCodeRefForFile(fixture('claude-code', 'context-records.jsonl')))
    const text = (m: HarnessSession['messages'][number]): string => m.parts.map((p) => (p.type === 'text' ? p.text : p.type)).join('')
    expect(s.messages.filter((m) => m.role === 'system').map((m) => [m.actor, m.source, text(m)])).toEqual([
      ['injected', 'instructions', expect.stringContaining('Contents of /work/CLAUDE.md (project instructions):\n\nRun the tests before you commit.')],
      ['injected', 'prompt_snapshot', 'You are Claude Code.\nUse the tools you are given.'],
      ['injected', 'skill_listing', '<system-reminder>\nSkills: verify, simplify\n</system-reminder>'],
      ['injected', 'output_style', '<system-reminder>\nConcise output style is active.\n</system-reminder>'],
    ])
    expect(s.messages.filter((m) => m.role === 'user').map((m) => [m.actor, text(m)])).toEqual([
      ['human', 'Fix the failing test.'],
      ['human', 'Also update the changelog.'],
      ['injected', expect.stringContaining('<task-notification>')],
    ])
    expect(toChatMessages(s, { system: false }).map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'user', 'tool', 'assistant'])
  })

  it('reads a turn as ended when Claude Code writes its prompt snapshot after the answer', async () => {
    // Records shaped as Claude Code 2.1.346 writes a first turn the model answers in one call: the answer
    // (`end_turn`), then the prompt snapshot with the tool inventory, then the turn's duration. The snapshot
    // is context Claude Code recorded, not a message anyone waits on, so the session has ended.
    const file = fixture('claude-code', 'snapshot-after-answer.jsonl')
    const s = await both(claudeCodeReader, claudeCodeRefForFile(file))
    expect(s.modelCalls.map((c) => c.stopReason)).toEqual(['end_turn'])
    expect(s.messages.map((m) => [m.role, m.actor, m.source])).toEqual([
      ['user', 'human', undefined],
      ['system', 'injected', 'prompt_snapshot'],
      ['assistant', 'agent', undefined],
      ['system', 'injected', 'prompt_snapshot'],
    ])
    expect(s.ending.status).toBe('completed')
    // The next prompt reopens it: only context the harness recorded is passed over.
    const rows = readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    const next = { ...rows[0], uuid: '00000000-0000-4000-8000-000000000106', timestamp: '2026-12-14T08:04:10.000Z', message: { role: 'user', content: 'And a second word.' } }
    const reopened = readSessionInput('claude-code', { text: [...rows, next].map((row) => JSON.stringify(row)).join('\n') + '\n' })
    expect(reopened.ending.status).toBe('open')
  })

  it('leaves a turn killed during its tool call open with the call pending', async () => {
    const s = await both(claudeCodeReader, claudeCodeRefForFile(fixture('claude-code', 'killed.jsonl')))
    expect(s.modelCalls).toHaveLength(1)
    expect(s.toolCalls.map((t) => t.status)).toEqual(['pending'])
    expect(s.ending).toEqual({ status: 'open', error: null, at: null })
  })

  it('rejects a read whose signal aborts while the file opens, with no unhandled stream error', async () => {
    const controller = new AbortController()
    const read = claudeCodeReader.read(claudeCodeRefForFile(fixture('claude-code', 'completed.jsonl')), { signal: controller.signal })
    controller.abort()
    await expect(read).rejects.toThrow(/abort/iu)
  })
})

describe('Codex', () => {
  it('reads a completed scripted turn; the model is the turn context', async () => {
    const s = await both(codexReader, codexRefForFile(fixture('codex', 'rollout-2026-10-04T21-50-21-01a108e5-81d9-71b0-9cec-e5d33586604f.jsonl')))
    expect(s.modelSource).toBe('turn-context')
    expect(s.toolDefinitionSnapshots).toBeUndefined()
    expect(s.modelCalls.every((call) => call.toolDefinitionSnapshotId === undefined)).toBe(true)
    expect(s.modelCalls.map((c) => [c.provider, c.servedModel, c.usage])).toEqual(Array(3).fill(['tangle', 'gpt-5.5', SCRIPTED]))
    expect(s.toolCalls.map((t) => [t.name, t.status])).toEqual([['exec_command', 'completed'], ['exec_command', 'completed']])
    expect(s.toolCalls.map((t) => t.result?.exitCode)).toEqual([0, 0])
    expect(s.usage).toEqual({ input: 300, output: 60, reasoning: 0, cacheRead: 0, cacheWrite: 0 })
    expect(s.ending.status).toBe('completed')
  })
})

describe('OpenCode', () => {
  it('keeps the quota-refused native request placeholder unobserved', async () => {
    const [ref, ...rest] = await opencodeSessionsInStore(fixture('opencode', 'quota-refused.db'), null)
    expect(rest).toHaveLength(0)
    const s = await both(opencodeReader, ref!)
    expect(s.ending.status).toBe('open')
    expect(s.modelCalls).toHaveLength(1)
    expect(s.modelCalls[0]).toMatchObject({ requestedModel: 'glm-5.3-flash-free', provider: null, servedModel: null, usage: null, costUsd: null, stopReason: null, error: null })
    expect(s.servedModels).toEqual({})
    expect(s.usage).toBeNull()
    expect(s.toolCalls).toEqual([])
  })

  it('reads the session from the SQLite store', async () => {
    const [ref, ...rest] = await opencodeSessionsInStore(fixture('opencode', 'opencode.db'), null)
    expect(rest).toHaveLength(0)
    const s = await both(opencodeReader, ref!)
    expect(s.modelCalls.map((c) => [c.provider, c.servedModel, c.usage, c.stopReason])).toEqual([
      ['openai-compat', 'openai/gpt-5.5', SCRIPTED, 'tool-calls'],
      ['openai-compat', 'openai/gpt-5.5', SCRIPTED, 'tool-calls'],
      ['openai-compat', 'openai/gpt-5.5', SCRIPTED, 'stop'],
    ])
    expect(s.modelCalls.map((c) => c.costUsd)).toEqual([0, 0, 0])
    expect(s.toolCalls.map((t) => [t.name, t.status])).toEqual([['bash', 'completed'], ['bash', 'completed']])
    expect(s.toolCalls.map((t) => t.result?.exitCode)).toEqual([0, 0])
    expect(s.ending.status).toBe('completed')
  })
})

describe('Pi', () => {
  it('reads a session resumed for a second turn as one session', async () => {
    const s = await both(piReader, piRefForFile(fixture('pi', '2026-10-05T00-42-50-830Z_7b2f3c4e-1d2a-4b5c-8e9f-0a1b2c3d4e5f.jsonl')))
    expect(s.nativeSessionId).toBe('7b2f3c4e-1d2a-4b5c-8e9f-0a1b2c3d4e5f')
    expect(s.modelCalls.map((c) => [c.provider, c.servedModel, c.usage])).toEqual(Array(4).fill(['traceproof', 'traceproof-scripted-model', SCRIPTED]))
    expect(s.messages.filter((m) => m.actor === 'human')).toHaveLength(2)
    // The scripted commands write into a directory the CLI could not write: Pi recorded both results as errors.
    expect(s.toolCalls.map((t) => [t.name, t.status])).toEqual([['bash', 'error'], ['bash', 'error']])
    expect(s.ending.status).toBe('completed')
  })

  it('records a provider failure as failed calls with no served model and an error ending', async () => {
    const s = await both(piReader, piRefForFile(fixture('pi', '2026-10-05T00-42-59-018Z_9c8d7e6f-5a4b-4c3d-9e2f-1a0b9c8d7e6f.jsonl')))
    expect(s.modelCalls).toHaveLength(4)
    expect(s.modelCalls.every((c) => c.servedModel === null && c.requestedModel === 'traceproof-scripted-model' && c.error?.message === 'Connection error.')).toBe(true)
    expect(s.servedModels).toEqual({})
    expect(s.ending.status).toBe('error')
    expect(s.ending.error?.message).toBe('Connection error.')
  })
})

describe('in-memory input', () => {
  it('reads text and parsed records through the same fold as the file', async () => {
    for (const [harness, path, ref] of [
      ['claude-code', fixture('claude-code', 'completed.jsonl'), claudeCodeRefForFile(fixture('claude-code', 'completed.jsonl'))],
      ['codex', fixture('codex', 'rollout-2026-10-04T21-50-21-01a108e5-81d9-71b0-9cec-e5d33586604f.jsonl'), codexRefForFile(fixture('codex', 'rollout-2026-10-04T21-50-21-01a108e5-81d9-71b0-9cec-e5d33586604f.jsonl'))],
      ['pi', fixture('pi', '2026-10-05T00-42-50-830Z_7b2f3c4e-1d2a-4b5c-8e9f-0a1b2c3d4e5f.jsonl'), piRefForFile(fixture('pi', '2026-10-05T00-42-50-830Z_7b2f3c4e-1d2a-4b5c-8e9f-0a1b2c3d4e5f.jsonl'))],
    ] as const) {
      const text = readFileSync(path, 'utf8')
      const fromFile = await readerFor(harness).read(ref)
      const fromText = await readSessionInput(harness, { text })
      const fromRecords = await readSessionInput(harness, { records: text.split('\n').filter(Boolean).map((line) => JSON.parse(line)) })
      for (const other of [fromText, fromRecords]) {
        expect(other.nativeSessionId).toBe(fromFile.nativeSessionId)
        expect(other.messages).toEqual(fromFile.messages)
        expect(other.toolCalls).toEqual(fromFile.toolCalls)
        expect(other.modelCalls).toEqual(fromFile.modelCalls)
        expect(other.ending).toEqual(fromFile.ending)
      }
      expect(fromText.integrity.sourceFiles[0]!.sha256).toBe(fromFile.integrity.sourceFiles[0]!.sha256)
    }
  })
})

describe('registry', () => {
  it('resolves harness aliases and refuses an unknown harness', () => {
    expect(readerFor('claude').harness).toBe('claude-code')
    expect(readerFor('codex-acp').harness).toBe('codex')
    expect(() => readerFor('no-such-harness')).toThrow(/no session reader/)
  })
})

describe('Claude Code record rules', () => {
  it('names harness-written records and recovers typed commands', () => {
    expect(claudeRecordIsMachine({ text: 'hi', isMeta: true })).toBe(true)
    expect(claudeRecordIsMachine({ text: 'hi', isCompactSummary: true })).toBe(true)
    expect(claudeRecordIsMachine({ text: 'hi', entrypoint: 'sdk-cli' })).toBe(true)
    expect(claudeRecordIsMachine({ text: '  <task-notification>x' })).toBe(true)
    expect(claudeRecordIsMachine({ text: '[Request interrupted by user for tool use]' })).toBe(true)
    expect(claudeRecordIsMachine({ text: '<command-name>/model</command-name>', entrypoint: 'cli' })).toBe(false)
    expect(claudeRecordIsMachine({ text: '<bash-input>ls</bash-input>' })).toBe(false)
    expect(claudeTypedPromptText('<command-name>/model</command-name><command-args>opus</command-args>')).toBe('/model opus')
    expect(claudeTypedPromptText('plain text')).toBe('plain text')
  })
})

describe('a session read in parts', () => {
  it('names a record without an id by its file line, whichever part of the file is read', () => {
    const id = '01a10000-0000-7000-8000-000000000001'
    const rows = [
      { timestamp: '2026-10-16T10:00:00.000Z', type: 'session_meta', payload: { id, cwd: '/w' } },
      { timestamp: '2026-10-16T10:00:01.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'First.' }] } },
      { timestamp: '2026-10-16T10:00:02.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Second.' }] } },
    ]
    const users = (input: Parameters<typeof readSessionInput>[1], firstLine?: number): string[] =>
      readSessionInput('codex', input, { nativeSessionId: id, ...(firstLine === undefined ? {} : { firstLine }) })
        .messages.filter((message) => message.role === 'user').map((message) => message.id)
    const whole = users({ text: `${rows.map((row) => JSON.stringify(row)).join('\n')}\n` })
    expect(whole).toHaveLength(2)
    // The last line alone, as text and as parsed records, read as starting on line 3.
    expect(users({ text: `${JSON.stringify(rows[2])}\n` }, 3)).toEqual([whole[1]])
    expect(users({ records: [rows[2]] }, 3)).toEqual([whole[1]])
  })
})
