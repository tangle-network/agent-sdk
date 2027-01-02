/** Real retained Kimi parent/child wires; provenance and redaction are beside the fixtures. */
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { validateTraceSpans } from '@tangle-network/agent-trace-contract'
import { assertStoreRoot, kimiReader, kimiRefForFile, readBoundHarnessSessions, readSessionInput, toOtlpSpans } from '../src/index.js'

const fixture = join(import.meta.dirname, 'fixtures', 'kimi', 'parent')
const childIds = ['id-011afd997439', 'id-4fb3cf18797e']

describe('recorded Kimi child sessions', () => {
  it('discovers native child wires and projects their own recorded work exactly once', async () => {
    const home = await mkdtemp(join(tmpdir(), 'kimi-child-capture-'))
    try {
      const root = join(home, '.kimi', 'sessions', 'capture', 'parent')
      await cp(fixture, root, { recursive: true })
      const refs = await kimiReader.locate(home, { nativeSessionId: 'parent' })
      expect(refs.map((ref) => ref.nativeSessionId).sort()).toEqual([...childIds, 'parent'].sort())
      const sessions = await Promise.all(refs.map(async (ref) => {
        const session = await kimiReader.read(ref)
        const summary = await kimiReader.summarize(ref)
        expect(summary.modelCalls).toBe(session.modelCalls.length)
        expect(summary.toolCalls).toBe(session.toolCalls.length)
        expect(summary.usage).toEqual(session.usage)
        expect(summary.parentNativeSessionId).toBe(session.parentNativeSessionId)
        expect(readSessionInput('kimi-code', { text: await readFile(ref.path, 'utf8') }, {
          nativeSessionId: ref.nativeSessionId,
          parentNativeSessionId: ref.parentNativeSessionId,
        }).usage).toEqual(session.usage)
        const spans = toOtlpSpans(session, { contentChars: 0 })
        expect(validateTraceSpans(spans).findings.filter((finding) => finding.severity === 'error')).toEqual([])
        if (ref.nativeSessionId === 'parent') {
          // Fourteen requests across nine turns, including two batches of three.
          const turns = spans.filter((span) => span.name === 'llm.call')
          expect(turns.map((turn) => turn.attributes['tangle.harness_session.requested_tool_calls']))
            .toEqual([1, 1, 3, 3, 2, 2, 1, 1, undefined])
        }
        expect(spans[0]!.attributes['tangle.harness_session.parent'] ?? null).toBe(ref.parentNativeSessionId)
        expect(session.servedModels).toEqual({})
        return session
      }))
      const files = refs.map(ref => ({ path: relative(home, ref.path), nativeSessionId: ref.nativeSessionId }))
      const input = {
        nativeSessionId: 'parent',
        files,
        validatePath: assertStoreRoot,
        read: (file: typeof files[number]) => readFile(join(home, file.path)),
        parse: (text: string, file: typeof files[number]) => readSessionInput('kimi-code', { text }, {
          nativeSessionId: file.nativeSessionId,
          parentNativeSessionId: refs.find(ref => ref.nativeSessionId === file.nativeSessionId)!.parentNativeSessionId,
        }, { corruption: 'strict' }),
      }
      // The ordinary projection retains these known gaps; exact native capture refuses them.
      await expect(readBoundHarnessSessions(input)).rejects.toThrow('identity or integrity')
      const parent = sessions.find((session) => session.nativeSessionId === 'parent')!
      expect(parent.children.map((child) => child.nativeSessionId).sort()).toEqual(childIds)
      for (const child of parent.children) {
        expect(parent.toolCalls.some((call) => call.id === child.toolCallId)).toBe(true)
      }
      expect(parent.usage).toEqual({ input: 35022, output: 3981, reasoning: null, cacheRead: 302848, cacheWrite: 0 })
      const children = sessions.filter((session) => session.nativeSessionId !== 'parent')
      expect(children.map((session) => session.modelCalls.length).sort((a, b) => a - b)).toEqual([11, 28])
      for (const child of children) {
        expect(child.parentNativeSessionId).toBe('parent')
        expect(child.messages.some((message) => message.role === 'user')).toBe(true)
        expect(child.messages.filter((message) => message.role === 'user').every((message) => message.actor === 'subagent-spawn')).toBe(true)
        expect(kimiRefForFile(refs.find((ref) => ref.nativeSessionId === child.nativeSessionId)!.path).parentNativeSessionId).toBe('parent')
        const selected = await kimiReader.locate(home, { nativeSessionId: child.nativeSessionId })
        expect(selected.map((ref) => ref.nativeSessionId)).toEqual([child.nativeSessionId])
      }
      expect(sessions.reduce((sum, session) => sum + session.modelCalls.length, 0)).toBe(48)
      expect(sessions.reduce((sum, session) => sum + session.toolCalls.length, 0)).toBe(112)
      expect(sessions.reduce((sum, session) => sum + (session.usage?.input ?? 0), 0)).toBe(183251)
      expect(sessions.reduce((sum, session) => sum + (session.usage?.output ?? 0), 0)).toBe(19511)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })
})
