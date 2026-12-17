import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { initialFacts, observe, row, type Facts } from './live-records.js'

/** Codex's optional history index locates the start of the last turn. The
 * rollout remains authoritative for everything that happened in that turn. */
export class CodexHistory {
  private stores = new Map<string, DatabaseSync | null>()

  private open(root: string): DatabaseSync | null {
    const path = join(dirname(root), 'thread_history_1.sqlite')
    if (!this.stores.has(path)) {
      let db: DatabaseSync | null = null
      if (existsSync(path)) {
        const sqlite = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')
        // An immutable URI avoids creation of journals for a checkpointed DB.
        const uri = pathToFileURL(path).href + (existsSync(path + '-wal') ? '?mode=ro' : '?immutable=1')
        db = new sqlite.DatabaseSync(uri, { readOnly: true })
      }
      this.stores.set(path, db)
    }
    return this.stores.get(path) ?? null
  }

  seed(root: string, id: string, size: number, f: Facts, verifyStart: (start: number, turn: string) => boolean): number {
    try {
      const db = this.open(root)
      if (!db) return 0
      const t = db.prepare(`SELECT t.turn_id, t.rollout_byte_offset, t.rollout_ordinal, p.next_rollout_byte_offset
        FROM thread_turns t JOIN thread_history_projection_state p USING (thread_id)
        WHERE t.thread_id=? ORDER BY t.rollout_ordinal DESC LIMIT 1`).get(id)
      if (!t || typeof t.rollout_byte_offset !== 'number' || typeof t.turn_id !== 'string' ||
          typeof t.next_rollout_byte_offset !== 'number' || t.next_rollout_byte_offset > size ||
          t.rollout_byte_offset < 0 || t.rollout_byte_offset >= t.next_rollout_byte_offset ||
          !verifyStart(t.rollout_byte_offset, t.turn_id)) return 0
      // Read through the user-message index, including injected rows that
      // don't establish a human. An inherited fork cannot borrow its parent's input.
      const base = initialFacts(f.child)
      base.forkAt = f.forkAt
      const users = db.prepare(`SELECT created_at_ms, item_json FROM thread_items
        WHERE thread_id=? AND item_type='userMessage' AND rollout_ordinal < ?
        ORDER BY rollout_ordinal DESC`)
      if (!f.child) for (const u of users.iterate(id, t.rollout_ordinal!)) {
        const at = new Date(Number(u.created_at_ms)).toISOString()
        if (f.forkAt && at < f.forkAt) break
        observe(base, 'codex', { timestamp: at, type: 'response_item',
          payload: { type: 'message', role: 'user', content: row(JSON.parse(String(u.item_json))).content } }, id)
        if (base.lastHumanAt) break
      }
      // Usually the latest turn supplies its own agent text, but an early
      // tool-only turn must retain the previous agent's line.
      const a = db.prepare(`SELECT created_at_ms, item_json FROM thread_items WHERE thread_id=? AND
        item_type='agentMessage' AND rollout_ordinal < ? AND json_extract(item_json, '$.delivery') IS NULL ORDER BY rollout_ordinal DESC LIMIT 1`).get(id, t.rollout_ordinal!)
      if (a) {
        const msg = row(JSON.parse(String(a.item_json)))
        if (!msg.delivery) observe(base, 'codex', { timestamp: new Date(Number(a.created_at_ms)).toISOString(),
          type: 'response_item', payload: { type: 'message', role: 'assistant', content: msg.text } }, id)
      }
      f.summary = base.summary
      f.lastAgentAt = base.lastAgentAt
      f.lastHumanAt = base.lastHumanAt
      return t.rollout_byte_offset
    } catch {
      // An unavailable, changing or older schema always has a JSONL fallback.
      return 0
    }
  }

  close() {
    for (const db of this.stores.values()) db?.close()
  }
}
