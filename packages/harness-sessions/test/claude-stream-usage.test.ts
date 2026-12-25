/**
 * Six real `claude -p --output-format stream-json` runs (test/fixtures/claude-stream/provenance.json). The expected
 * counts are those the same runs' saved transcripts hold, response by response and subagents included:
 * two: 293 and 138 output tokens; agent: 85, 213 and 397, its subagent 85 and 301; agent-partial: 85, 208 and 428,
 * its subagent 85 and 296. An interrupted response's saved record keeps its opening count too, so there the
 * CLI's own `model_usage_since_last_result` is the only total.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { decodeUsage, readSessionInput, USAGE_ROWS, UsageDecodeError, usageState } from '../src/index.js'

type Name = 'two' | 'resume' | 'agent' | 'agent-partial' | 'interrupt' | 'killed'
const text = (name: Name): string => readFileSync(join(import.meta.dirname, 'fixtures', 'claude-stream', `${name}.jsonl`), 'utf8')
const records = (name: Name): Record<string, unknown>[] => text(name).trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)

/** The stream as a CLI without `model_usage_since_last_result` writes it. */
const older = (name: Name): Record<string, unknown>[] => records(name).map(({ model_usage_since_last_result: _, ...record }) => record)

/** What a caller that adds every decoded record holds after each turn, and at the end of the stream. */
function turns(stream: Record<string, unknown>[]) {
  const state = usageState()
  const total = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  const ended: (typeof total | string)[] = []
  for (const record of stream) {
    try {
      const { usage } = decodeUsage(USAGE_ROWS['claude-stream-json'], record, state)
      for (const key of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) total[key] += usage?.[key] ?? 0
      if (record.type === 'result') ended.push({ ...total })
    } catch (error) {
      if (!(error instanceof UsageDecodeError)) throw error
      ended.push(error.detail)
    }
  }
  return { ended, total, settled: state.turn === null }
}

describe('claude-stream-json usage', () => {
  it('counts what each turn wrote, not what its responses opened with', () => {
    expect(turns(records('two')).ended).toEqual([
      { input: 23_369, output: 293, cacheRead: 0, cacheWrite: 23_367 },
      { input: 23_369 + 23_677, output: 293 + 138, cacheRead: 23_366, cacheWrite: 23_367 + 307 },
    ])
    expect(turns(older('two'))).toEqual(turns(records('two')))
  })

  it("leaves a resumed session's earlier turns out", () => {
    expect(turns(records('resume')).ended).toEqual([{ input: 23_829, output: 149, cacheRead: 0, cacheWrite: 23_825 }])
  })

  it('counts a subagent whose last response the stream never shows', () => {
    expect(turns(records('agent')).ended).toEqual([
      { input: 10 + 66_959 + 44_921, output: 85 + 213 + 397 + 85 + 301, cacheRead: 66_959, cacheWrite: 44_921 },
    ])
    expect(turns(older('agent')).ended).toEqual([expect.stringContaining('leaves out its subagents')])
  })

  it('has each response final at its message_delta, and counts it once when the turn ends', () => {
    const stream = records('agent-partial')
    const main = stream.filter((record) => record.type !== 'result' && !record.parent_tool_use_id)
    expect(turns(main).total.output).toBe(85 + 208 + 428)
    expect(turns(main.map(({ api_message_id: _, ...record }) => record)).total.output).toBe(85 + 208 + 428)
    expect(turns(stream).total.output).toBe(85 + 208 + 428 + 85 + 296)
  })

  describe('a response closed by its message_delta', () => {
    type Counters = Record<string, unknown>
    type Streamed = { type?: string; message?: { usage?: Counters }; usage?: Counters }
    const recorded = records('agent-partial')
    /** The recording, with the counters of each response's opening and closing record passed through `edit`. */
    const edited = (edit: { opening?: (usage: Counters) => Counters; closing?: (usage: Counters) => Counters }) =>
      structuredClone(recorded).map((record) => {
        const event = record.event as Streamed | undefined
        if (event?.message?.usage) event.message.usage = edit.opening?.(event.message.usage) ?? event.message.usage
        else if (event?.type === 'message_delta' && event.usage) event.usage = edit.closing?.(event.usage) ?? event.usage
        return record
      })
    /** What each closing record adds to its response. */
    const closings = (stream: Record<string, unknown>[]) => {
      const state = usageState()
      return stream.flatMap((record) => {
        const { usage } = decodeUsage(USAGE_ROWS['claude-stream-json'], record, state)
        return (record.event as Streamed | undefined)?.type === 'message_delta' ? [usage] : []
      })
    }
    const outputAlone = ({ output_tokens }: Counters) => ({ output_tokens })

    it('is not counted twice when it repeats the input', () => {
      expect(closings(recorded)).toEqual([
        expect.objectContaining({ input: 0, output: 85 - 16 }), expect.objectContaining({ input: 0, output: 208 - 16 }), null,
      ])
    })

    it('keeps the input it opened with when only its output is reported', () => {
      const stream = edited({ closing: outputAlone })
      // Null would say the response's input is unknown.
      expect(closings(stream)).toEqual([
        expect.objectContaining({ input: 0, cacheRead: 0, cacheWrite: 0, output: 85 - 16 }),
        expect.objectContaining({ input: 0, cacheRead: 0, cacheWrite: 0, output: 208 - 16 }),
        null,
      ])
      expect(turns(stream)).toEqual(turns(recorded))
    })

    it('leaves a reported zero a zero, and a counter no record reports unknown', () => {
      const zero = (usage: Counters) => ({ ...usage, input_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 })
      for (const closing of [zero, outputAlone]) {
        const state = usageState()
        const [opened, closed] = edited({ opening: zero, closing })
          .filter(({ type }) => type === 'stream_event').slice(0, 2)
          .map((record) => decodeUsage(USAGE_ROWS['claude-stream-json'], record, state).usage)
        expect(opened).toMatchObject({ input: 0, output: 16 })
        expect(closed).toMatchObject({ input: 0, output: 85 - 16 })
      }
      const silent = edited({ opening: outputAlone, closing: outputAlone }).filter(({ type }) => type === 'stream_event')
      expect(closings(silent)[0]).toMatchObject({ input: null, output: 85 - 16 })
    })
  })

  it('counts an interrupted turn, or says it cannot', () => {
    expect(turns(records('interrupt')).ended).toEqual([
      expect.objectContaining({ output: 1_364 }), expect.objectContaining({ output: 1_364 + 99 }),
    ])
    expect(turns(older('interrupt')).ended[0]).toMatch(/below the responses it ends/u)
  })

  it('counts a repeated result once, and marks a stream cut off inside a turn', () => {
    const stream = records('two')
    expect(turns([...stream, stream.at(-1)!]).total).toEqual(turns(stream).total)
    expect(turns(stream).settled).toBe(true)
    expect(turns(records('killed')).settled).toBe(false)
  })
})

describe('a stream-json capture read as a session', () => {
  const read = (name: Name) => readSessionInput('claude-code', { text: text(name) })
  const outputs = async (name: Name) => (await read(name)).modelCalls.map((call) => call.usage?.output)

  it("holds the run's own total, and no response's opening count", async () => {
    expect((await read('two')).usage).toMatchObject({ input: 6, output: 431, cacheRead: 23_366, cacheWrite: 23_674 })
    expect(await outputs('two')).toEqual([293, 138])
    expect((await read('agent')).usage).toMatchObject({ input: 10, output: 1_081, cacheRead: 66_959, cacheWrite: 44_921 })
    expect(await outputs('agent')).toEqual([null, null, null, null])
    expect((await read('agent-partial')).usage?.output).toBe(1_102)
    expect(await outputs('agent-partial')).toEqual([85, 208, null, 428])
    expect((await read('interrupt')).usage?.output).toBe(1_463)
  })

  it('has no output total for a run killed inside a turn', async () => {
    const session = await read('killed')
    expect(session.usage).toMatchObject({ input: 4, output: null })
    expect(session.integrity.gaps).toContainEqual(expect.stringContaining('ended inside a turn'))
  })
})
