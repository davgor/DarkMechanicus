/**
 * Keys of Kanban cards between computers (DM-1255). Plan tickets and cards share one key sequence, and every computer
 * mints the next key of it itself, so two computers that add work between syncs hand out one key twice. Reconcile
 * resolves that instead of refusing a record:
 *
 * - A plan ticket's key never moves: plan revisions, runs and branches carry it. A card holding it moves.
 * - Of two cards holding one key, the one created first (by `createdAt`, then id) keeps it, and the other moves.
 * - A move is an immutable `rekeyed` event `{ from, to }` in the card's own stream, to a key above every key the project
 *   has handed out. `card.json` keeps the key the card was created with, so two computers that move one card before
 *   they sync write two event files, which merge cleanly, never two versions of one file.
 * - A card's key is where its moves lead from that created key: each step takes the first unused move, in record order
 *   (`createdAt`, then id, both written in the event file), that leaves the key reached so far. Every computer holding
 *   the same records reaches the same key; a move that lost a race stays in the history and changes nothing.
 */
import { type Db, parseJson } from '../db/database'
import { getMeta, META_KEYS } from '../meta'
import { maxKeyNumber } from '../plan/normalize'

const DEFAULT_KEY_PREFIX = 'DM'

/** One `rekeyed` event of a card. */
export interface KeyMove {
  id: string
  from: string
  to: string
  createdAt: string
}

/** Every key a plan ticket holds, in any revision or draft of the project. */
export const TICKET_KEYS_SQL = `SELECT json_extract(t.value, '$.key') AS key FROM plan_revisions p, json_each(p.bundle_json, '$.tickets') t
  UNION ALL
  SELECT json_extract(t.value, '$.key') AS key FROM drafts d, json_each(d.bundle_json, '$.tickets') t`

function byRecordOrder(a: KeyMove, b: KeyMove): number {
  return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
}

/** The key the card was created with: where its moves start (the first `from` no move leads to), else `current`. */
export function createdKey(current: string, moves: readonly KeyMove[]): string {
  const sorted = [...moves].sort(byRecordOrder)
  const targets = new Set(sorted.map((move) => move.to))
  return (sorted.find((move) => !targets.has(move.from)) ?? sorted[0])?.from ?? current
}

/** The key the moves lead to from `created`; each move is taken at most once, so a cycle in bad records still ends. */
export function keyAfterMoves(created: string, moves: readonly KeyMove[]): string {
  const pending = [...moves].sort(byRecordOrder)
  let key = created
  for (let next = pending.findIndex((move) => move.from === key); next >= 0; next = pending.findIndex((move) => move.from === key)) {
    key = pending[next]?.to ?? key
    pending.splice(next, 1)
  }
  return key
}

/** The card's moves as this database holds them. */
export function storedMoves(db: Db, cardId: string): KeyMove[] {
  return db
    .all<{ id: string; payload_json: string; created_at: string }>(
      "SELECT id, payload_json, created_at FROM kanban_events WHERE card_id = ? AND kind = 'rekeyed'",
      cardId
    )
    .map((row) => ({ id: row.id, createdAt: row.created_at, ...parseJson(row.payload_json, { from: '', to: '' }) }))
}

/**
 * Every key the project has handed out: every plan ticket key, every card key, and every key a card moved from or to,
 * so a key a move left behind (or a move that lost a race named) is never handed out again.
 */
export function allProjectKeys(db: Db): string[] {
  return db
    .all<{ key: string | null }>(
      `${TICKET_KEYS_SQL}
       UNION ALL SELECT key FROM kanban_cards
       UNION ALL SELECT json_extract(payload_json, '$.from') AS key FROM kanban_events WHERE kind = 'rekeyed'
       UNION ALL SELECT json_extract(payload_json, '$.to') AS key FROM kanban_events WHERE kind = 'rekeyed'`
    )
    .map((row) => row.key ?? '')
}

/** The prefix of the project's keys. */
export function keyPrefix(db: Db): string {
  return getMeta(db, META_KEYS.keyPrefix) ?? DEFAULT_KEY_PREFIX
}

/** The next free key of the project's sequence: above every key it has handed out, and above `taken`. */
export function nextProjectKey(db: Db, prefix = keyPrefix(db), taken: Iterable<string> = []): string {
  return `${prefix}-${maxKeyNumber([...allProjectKeys(db), ...taken]) + 1}`
}
