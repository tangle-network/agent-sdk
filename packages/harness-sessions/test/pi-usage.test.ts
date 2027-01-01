import { expect, it } from 'vitest'
import { decodeUsage, readSessionInput, USAGE_ROWS, usageState, type HarnessUsage } from '../src/index.js'

// A turn of two model calls as `pi --mode rpc` writes it: each response's usage is restated by up to five records.
const ZERO = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
const assistant = (text: string, stopReason: string, timestamp: number, usage: object) => ({
  role: 'assistant', content: [{ type: 'text', text }], api: 'openai-completions', provider: 'traceproof', model: 'scripted', usage, stopReason, timestamp,
})
const first = assistant('Reading it.', 'toolUse', 1791160970862, { input: 1200, output: 80, cacheRead: 0, cacheWrite: 300, reasoning: 30, totalTokens: 1580, cost: { input: 0.5, output: 0.25, cacheRead: 0, cacheWrite: 0.25, total: 1 } })
const second = assistant('Done.', 'stop', 1791160970887, { input: 90, output: 20, cacheRead: 1500, cacheWrite: 0, reasoning: 0, totalTokens: 1610, cost: { input: 0.125, output: 0.0625, cacheRead: 0.0625, cacheWrite: 0, total: 0.25 } })
const toolResult = { role: 'toolResult', toolCallId: 'call_1', toolName: 'read', content: [{ type: 'text', text: 'body' }], isError: false, timestamp: 1791160970886 }
const user = { role: 'user', content: [{ type: 'text', text: 'Read it.' }], timestamp: 1791160970855 }

const response = (message: typeof first, toolResults: object[]) => [
  { type: 'message_start', message: { ...message, content: [], usage: ZERO } },
  { type: 'message_update', usage: { ...message.usage, output: 1 }, assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'R' } },
  { type: 'message_end', message },
  ...toolResults.flatMap((result) => [{ type: 'message_start', message: result }, { type: 'message_end', message: result }]),
  { type: 'turn_end', message, toolResults },
]
const turn = [
  { type: 'message_end', message: user },
  ...response(first, [toolResult]),
  ...response(second, []),
  { type: 'agent_end', messages: [user, first, toolResult, second] },
]

function counted(records: object[]): HarnessUsage[] {
  const state = usageState()
  return records.flatMap((record) => decodeUsage(USAGE_ROWS['pi-json'], record, state).usage ?? [])
}

it("counts each of a Pi turn's responses once, cache included in the prompt", () => {
  expect(counted(turn)).toEqual([
    { input: 1500, output: 80, cacheRead: 0, cacheWrite: 300, reasoning: 30, costUsd: 1 },
    { input: 1590, output: 20, cacheRead: 1500, cacheWrite: 0, reasoning: 0, costUsd: 0.25 },
  ])
})

it('counts a response cut off before its turn ended, and two that report the same numbers', () => {
  const cut = { type: 'message_end', message: { ...first, stopReason: 'aborted' } }
  expect(counted([cut, cut]).map((usage) => usage.input)).toEqual([1500, 1500])
})

it('reads the same responses from the session Pi stores, with the cache beside the input', () => {
  const entries = [user, first, toolResult, second].map((message, at) => ({ type: 'message', id: `e${at}`, parentId: at === 0 ? null : `e${at - 1}`, timestamp: new Date(message.timestamp).toISOString(), message }))
  const text = [{ type: 'session', version: 3, id: 'pi-usage', timestamp: '2026-10-05T00:42:50.830Z', cwd: '/work' }, ...entries].map((entry) => JSON.stringify(entry)).join('\n')
  expect(readSessionInput('pi', { text }).modelCalls.map(({ usage, costUsd }) => ({ ...usage, costUsd }))).toEqual([
    { input: 1200, output: 80, cacheRead: 0, cacheWrite: 300, reasoning: 30, costUsd: 1 },
    { input: 90, output: 20, cacheRead: 1500, cacheWrite: 0, reasoning: 0, costUsd: 0.25 },
  ])
})
