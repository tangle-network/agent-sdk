import type { NativeSessionStore, SessionEvidenceSources, SessionFormatId } from './schema.js'
import { USAGE_ROWS, type UsageRow } from './usage/usage-row.js'

export const SESSION_FORMAT_IDS = [
  'claude-code.projects-jsonl',
  'codex.rollout-jsonl',
  'opencode.sqlite',
  'opencode.session-export',
  'pi.session-jsonl',
  'kimi.session-dir',
  'factory.session-jsonl',
  'gemini.chat-json',
  'amp.thread-json',
  'forge.sqlite',
  'hermes.state-sqlite',
  'prime.session-jsonl',
  'openclaw.session-jsonl',
  'grok.acp-session-dir',
  'nanoclaw.session-sqlite',
  'nanocode.session-jsonl',
  'exo.thread-dir',
  'sandbox.events',
] as const

function store<const F extends SessionFormatId, const Files extends readonly string[]>(
  format: F, root: string, files: Files, write: NativeSessionStore['write'] = 'jsonl-append',
  shared = write === 'sqlite-wal',
) {
  return { format, root, files, write, shared }
}

export const STORES = {
  'claude-code.projects-jsonl': store('claude-code.projects-jsonl', '.claude/projects', [
    '*/{id}.jsonl', '*/{id}/subagents/**/*.jsonl',
  ]),
  'codex.rollout-jsonl': store('codex.rollout-jsonl', '.codex/sessions', ['*/*/*/rollout-*-{id}.jsonl']),
  'opencode.sqlite': store('opencode.sqlite', '.local/share/opencode', [
    'opencode.db', 'opencode.db-wal', 'opencode.db-shm',
  ], 'sqlite-wal'),
  'opencode.session-export': {
    ...store('opencode.session-export', 'evidence/opencode', ['{id}.json', '{id}/**/*.json'], 'json-rewrite'),
    globs: { session: '{id}.json', children: '{id}/**/*.json' },
  },
  'pi.session-jsonl': store('pi.session-jsonl', '.pi/agent/sessions', ['**/*_{id}.jsonl']),
  'kimi.session-dir': store('kimi.session-dir', '.kimi/sessions', ['*/{id}/**', '*/{id}.jsonl']),
  'factory.session-jsonl': store('factory.session-jsonl', '.factory/sessions', [
    '*/{id}.jsonl', '*/{id}.settings.json',
  ]),
  'gemini.chat-json': store('gemini.chat-json', '.gemini/tmp', ['*/chats/session-*{id}*.json'], 'json-rewrite'),
  'amp.thread-json': store('amp.thread-json', '.local/share/amp/threads', ['{id}.json'], 'json-rewrite'),
  'forge.sqlite': store('forge.sqlite', '.forge', ['.forge.db', '.forge.db-wal', '.forge.db-shm'], 'sqlite-wal'),
  'hermes.state-sqlite': store('hermes.state-sqlite', '.hermes', ['state.db', 'state.db-wal', 'state.db-shm'], 'sqlite-wal'),
  'prime.session-jsonl': store('prime.session-jsonl', '.prime-provider/prime-agent-dirs', ['**/sessions/*.jsonl']),
  'openclaw.session-jsonl': store('openclaw.session-jsonl', '.openclaw', ['agents/main/agent/openclaw-agent.sqlite', 'agents/main/agent/openclaw-agent.sqlite-wal', 'agents/main/agent/openclaw-agent.sqlite-shm'], 'sqlite-wal'),
  'grok.acp-session-dir': store('grok.acp-session-dir', '.grok/sessions', ['*/{id}/updates.jsonl', '*/{id}/chat_history.jsonl', '*/{id}/summary.json', '*/{id}/signals.json']),
  'nanocode.session-jsonl': store('nanocode.session-jsonl', '.nanocode', ['sessions/{id}.jsonl']),
  'exo.thread-dir': store('exo.thread-dir', '.exo', ['exoharness/agents/*/conversations/{id}/events/*.json'], 'json-rewrite'),
  'sandbox.events': store('sandbox.events', 'evidence/live-stream', ['{id}/*.jsonl']),
  'nanoclaw.session-sqlite': store('nanoclaw.session-sqlite', '.nanoclaw/data/v2-sessions', ['*/{id}/outbound.db', '*/{id}/inbound.db'], 'sqlite-wal', false),
} as const satisfies Record<SessionFormatId, NativeSessionStore>

export const KIMI_STORES = [
  { ...STORES['kimi.session-dir'], root: '.kimi-code/sessions', files: ['wd_*/{id}/**'], globs: { session: 'wd_*/{id}/agents/main/wire.jsonl', children: 'wd_*/{id}/agents/*/wire.jsonl' } },
  STORES['kimi.session-dir'],
] as const satisfies readonly NativeSessionStore[]

/** Every root the pinned CLIs write transcripts to: the classic home layout and the XDG config layout (#553). */
export const CLAUDE_CODE_STORES = [
  STORES['claude-code.projects-jsonl'],
  { ...STORES['claude-code.projects-jsonl'], root: '.config/claude/projects' },
] as const satisfies readonly NativeSessionStore[]

/** Rollouts in date directories under each Codex home, and the flat archived_sessions Codex moves finished ones to (#556). */
export const CODEX_STORES = [
  STORES['codex.rollout-jsonl'],
  { ...STORES['codex.rollout-jsonl'], root: '.codex/archived_sessions', files: ['rollout-*-{id}.jsonl'] },
] as const satisfies readonly NativeSessionStore[]

export const EVIDENCE = {
  'claude-code.projects-jsonl': { servedModel: 'provider-response', usage: 'per-response', endingError: 'session-record' },
  'codex.rollout-jsonl': { servedModel: 'turn-context', usage: 'cumulative', endingError: 'session-record' },
  'opencode.sqlite': { servedModel: 'turn-context', usage: 'per-response', endingError: 'session-record' },
  'opencode.session-export': { servedModel: 'turn-context', usage: 'per-response', endingError: 'session-record' },
  'pi.session-jsonl': { servedModel: 'session-record', usage: 'per-response', endingError: 'session-record' },
  'kimi.session-dir': { servedModel: 'none', usage: 'per-response', endingError: 'session-record' },
  'factory.session-jsonl': { servedModel: 'turn-context', usage: 'session-total', endingError: 'none' },
  'gemini.chat-json': { servedModel: 'session-record', usage: 'per-response', endingError: 'none' },
  'amp.thread-json': { servedModel: 'session-record', usage: 'per-response', endingError: 'none' },
  'forge.sqlite': { servedModel: 'session-record', usage: 'per-response', endingError: 'none' },
  'hermes.state-sqlite': { servedModel: 'session-record', usage: 'session-total', endingError: 'none' },
  'prime.session-jsonl': { servedModel: 'session-record', usage: 'per-response', endingError: 'session-record' },
  'openclaw.session-jsonl': { servedModel: 'session-record', usage: 'per-response', endingError: 'none' },
  // NanoCode can exit on a provider error without closing the journaled turn.
  'nanocode.session-jsonl': { servedModel: 'provider-response', usage: 'per-response', endingError: 'none' },
  'exo.thread-dir': { servedModel: 'session-record', usage: 'per-response', endingError: 'session-record' },
  'grok.acp-session-dir': { servedModel: 'session-record', usage: 'session-total', endingError: 'none' },
  'nanoclaw.session-sqlite': { servedModel: 'none', usage: 'per-response', endingError: 'none' },
  'sandbox.events': { servedModel: 'none', usage: 'per-response', endingError: 'none' },
} as const satisfies Record<SessionFormatId, SessionEvidenceSources>

/**
 * The usage row each store's records are decoded with (`decodeUsage`), or null where no normaliser reads that
 * store yet. Usage kept outside a transcript (DeepSeek Harness's projection cache, nanocode's trace export)
 * is declared on its row's `store` in usage-row.ts.
 */
export const STORE_USAGE = {
  'claude-code.projects-jsonl': USAGE_ROWS['claude-projects-jsonl'],
  'codex.rollout-jsonl': USAGE_ROWS['codex-rollout-jsonl'],
  'opencode.sqlite': USAGE_ROWS['opencode-store'],
  'opencode.session-export': USAGE_ROWS['opencode-store'],
  'pi.session-jsonl': USAGE_ROWS['pi-session-jsonl'],
  'kimi.session-dir': null,
  'factory.session-jsonl': null,
  'gemini.chat-json': null,
  'amp.thread-json': null,
  'forge.sqlite': null,
  'hermes.state-sqlite': null,
  'prime.session-jsonl': USAGE_ROWS['pi-session-jsonl'],
  'openclaw.session-jsonl': null,
  'nanocode.session-jsonl': null,
  'exo.thread-dir': null,
  'grok.acp-session-dir': null,
  'nanoclaw.session-sqlite': null,
  'sandbox.events': null,
} as const satisfies Record<SessionFormatId, UsageRow | null>

export const CODEX_HOME_RULE = {
  siblings: /^\.codex(?:-.+)?$/u,
  accounts: '.config/agent-accounts/codex',
  sessionDirs: ['sessions', 'archived_sessions'],
  rollout: 'rollout-*.jsonl',
  named: 'rollout-*-{id}.jsonl',
} as const

export function isCodexHome(dir: string): boolean {
  const parts = dir.replace(/\/+$/u, '').split('/')
  const [name, parent, grandparent] = [parts.at(-1) ?? '', parts.at(-2) ?? '', parts.at(-3) ?? '']
  if (CODEX_HOME_RULE.siblings.test(name)) return true
  if (grandparent === 'agent-accounts' && parent === 'codex') return true
  return name === 'codex' && parent !== 'agent-accounts'
}

export function withinPath(path: string, root: string): boolean {
  const p = path.replace(/\/+$/u, '')
  const r = root.replace(/\/+$/u, '')
  return p === r || p.startsWith(`${r}/`)
}

const REGEX_SPECIALS = /[.+^$()|[\]\\]/gu

export function storeGlob(glob: string, nativeSessionId?: string): RegExp {
  let pattern = ''
  for (let i = 0; i < glob.length; i += 1) {
    const rest = glob.slice(i)
    if (rest.startsWith('{id}')) {
      pattern += nativeSessionId === undefined ? '[^/]+' : nativeSessionId.replace(REGEX_SPECIALS, '\\$&').replace(/[*?{}]/gu, '\\$&')
      i += 3
    } else if (rest.startsWith('**/')) {
      pattern += '(?:[^/]+/)*'
      i += 2
    } else if (rest.startsWith('**')) {
      pattern += '.*'
      i += 1
    } else if (glob[i] === '*') {
      pattern += '[^/]*'
    } else if (glob[i] === '?') {
      pattern += '[^/]'
    } else {
      pattern += glob[i]!.replace(REGEX_SPECIALS, '\\$&')
    }
  }
  return new RegExp(`^${pattern}$`, 'u')
}

export function assertStoreRoot(root: string): void {
  const segments = root.split('/')
  if (root.startsWith('/') || segments.some((s) => s === '' || s === '.' || s === '..')) {
    throw new Error(`store root must be a normalized path relative to HOME: ${root}`)
  }
}
