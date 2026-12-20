import { expect, it } from 'vitest'
import { decodeUsage, usageState } from '../src/usage/decode-usage.js'
import { USAGE_ROWS } from '../src/usage/usage-row.js'

// nanocode's OTLP spans carry Codex's counter names as decimal strings; input already includes the cached tokens.
const span = (attributes: Record<string, string>) => ({
  resourceSpans: [{ scopeSpans: [{ spans: [{ spanId: 'a1', attributes: Object.entries(attributes).map(([key, v]) => ({ key, value: { intValue: v } })) }] }] }],
})

it('reads cached input and reasoning tokens from a nanocode span', () => {
  const { usage } = decodeUsage(
    USAGE_ROWS['nanocode-otel-traces'],
    span({ input_tokens: '4000', output_tokens: '300', cached_input_tokens: '1000', reasoning_output_tokens: '50' }),
    usageState(),
  )
  expect(usage).toMatchObject({ output: 300, cacheRead: 1000, reasoning: 50 })
})

it('keeps a span without cache or reasoning counters readable', () => {
  const { usage } = decodeUsage(USAGE_ROWS['nanocode-otel-traces'], span({ input_tokens: '10', output_tokens: '2' }), usageState())
  expect(usage).toMatchObject({ output: 2 })
})
