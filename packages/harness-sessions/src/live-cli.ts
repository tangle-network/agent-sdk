import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { projectLiveSessions, type LiveCache } from './projections/live.js'

/** Each CLI invocation re-discovers and stats the stores. Persist only reduced facts
 * and offsets so separate polling processes can reuse completed work. A lost
 * cache race costs a replay. The native logs remain authoritative. */
export async function liveCommand(argv: string[]): Promise<void> {
  const now = Date.now()
  let since = now - 2 * 3600000
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--json') continue
    if (argv[i] !== '--since') throw new Error('usage: harness-sessions live --json [--since 2h]')
    const match = /^(\d+)(s|m|h|d)$/u.exec(argv[++i] ?? '')
    if (!match) throw new Error('--since expects a duration such as 30m or 2h')
    const units = { s: 1000, m: 60000, h: 3600000, d: 86400000 }
    since = now - Number(match[1]) * units[match[2] as keyof typeof units]
    if (!Number.isSafeInteger(since)) throw new Error('--since is outside the supported time range')
  }
  const dir = join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'harness-sessions')
  const file = join(dir, 'live-attention-0-v3.json')
  let cache: LiveCache = new Map()
  try { cache = new Map(JSON.parse(await readFile(file, 'utf8'))) } catch { /* cold cache */ }
  const result = await projectLiveSessions({ now, since }, cache)
  const tmp = join(dir, randomUUID())
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await writeFile(tmp, JSON.stringify([...cache]), { flag: 'wx', mode: 0o600 })
    await rename(tmp, file)
  } catch { await rm(tmp, { force: true }).catch(() => {}) }
  process.stdout.write(JSON.stringify(result) + '\n')
}
