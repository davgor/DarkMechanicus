/** Kanban key collisions between computers (DM-1255): reconcile moves the card that yields, and every computer agrees. */
import { isAbsolute, join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeBundle, makeTicket } from '../../test/bundles'
import { idsAfter, kanbanSessions, type KanbanSessions } from '../../test/kanbanFixtures'
import { copyTracked, createRepoEnv, createStubGit, flush, importerDeps, type RepoEnv, saveRevision } from '../../test/repoEnv'
import { idOf } from '../../test/repoFixtures'
import { createSequentialIds } from '../../test/testContext'
import { createKanbanCard, getKanbanCard, listKanbanCards } from '../services/kanban/cards'
import type { ReconcileResultView } from '../../shared/domain/views'
import { reconcileRepository } from './importer'
import { initializeRepository } from './initialize'
import { ownedPaths } from './paths'

interface Machine {
  env: RepoEnv
  s: KanbanSessions
  machineId: string
}

/** The computer that starts the project. */
function machineA(keyPrefix = 'DM'): Machine {
  const env = createRepoEnv()
  initializeRepository({ layout: env.layout, fs: env.fs, ids: createSequentialIds(), clock: env.clock }, { name: 'Demo', keyPrefix })
  const machineId = 'mc_0000000000000000000000000a'
  return { env, s: kanbanSessions(env, { machineId }), machineId }
}

/** Another computer with a fresh database and ids that never collide with the others'. */
function machine(n: number): Machine {
  const env = createRepoEnv()
  const machineId = `mc_${String(n).padStart(26, '0')}`
  return { env, s: kanbanSessions(env, { machineId, ids: idsAfter(n * 1_000) }), machineId }
}

function reconcile(target: Machine): ReconcileResultView {
  return reconcileRepository(importerDeps(target.env, createStubGit('main'), target.machineId))
}

/** `from` exports its records, `to` pulls them, reconciles, and exports what the reconcile wrote. */
function pull(from: Machine, to: Machine): ReconcileResultView {
  flush(from.env)
  copyTracked(from.env, to.env)
  const result = reconcile(to)
  flush(to.env)
  return result
}

/** `from` exports its records and `to` receives only the project record and these cards' folders, not reconciled yet. */
function copyCards(from: Machine, to: Machine, cardIds: string[]): void {
  flush(from.env)
  const wanted = ['project.json', ...cardIds.map((cardId) => relative(from.env.layout.dmDir, ownedPaths(from.env.layout).kanbanCardDir(cardId)))]
  for (const [path, text] of from.env.fs.files()) {
    const rel = relative(from.env.layout.dmDir, path)
    if (!isAbsolute(rel) && wanted.some((item) => rel === item || rel.startsWith(item + sep))) {
      to.env.fs.put(join(to.env.layout.dmDir, rel), text)
    }
  }
}

function problems(result: ReconcileResultView): unknown[] {
  return [...result.rejected, ...result.conflicts, ...result.kanbanConflicts, ...result.profileConflicts]
}

function keyOf(target: Machine, cardId: string): string {
  return getKanbanCard(target.s.desktop, { cardId }).key
}

/** The card's moves as `from → to`, in record order. */
function movesOf(target: Machine, cardId: string): string[] {
  return target.env.db
    .all<{ payload_json: string }>("SELECT payload_json FROM kanban_events WHERE card_id = ? AND kind = 'rekeyed' ORDER BY created_at, id", cardId)
    .map((row) => JSON.parse(row.payload_json) as { from: string; to: string })
    .map((move) => `${move.from} → ${move.to}`)
}

/** Every card's key on the computer, by card id. */
function boardKeys(target: Machine): Record<string, string> {
  const board = listKanbanCards(target.s.desktop, {})
  return Object.fromEntries(Object.values(board.lanes).flatMap((cards) => cards.map((card) => [card.id, card.key])))
}

function unique(keys: Record<string, string>): boolean {
  return new Set(Object.values(keys)).size === Object.keys(keys).length
}

it('uses the portable prefix for both card/card and card/ticket moves on the first import', () => {
  const a = machineA('ABC')
  const b = machine(1)
  const fresh = machine(2)
  reconcile(a)
  pull(a, b)
  const first = createKanbanCard(a.s.desktop, { title: 'First offline' })
  b.env.clock.advanceSeconds(60)
  const later = createKanbanCard(b.s.desktop, { title: 'Later offline' })
  expect([first.key, later.key]).toEqual(['ABC-1', 'ABC-1'])
  const ticket = makeTicket(1, { key: first.key })
  saveRevision(a.env, { epicId: idOf('epic', 1), revisionId: idOf('revision', 1), number: 1, bundle: makeBundle([[1]], [], { tickets: [ticket] }) })
  flush(a.env)
  copyTracked(a.env, fresh.env)
  copyCards(b, fresh, [later.id])
  expect(problems(reconcile(fresh))).toEqual([])
  expect(boardKeys(fresh)).toEqual({ [first.id]: 'ABC-3', [later.id]: 'ABC-2' })
})

describe('a card arriving with a key a card made here holds', () => {
  it('imports both: the card created first keeps the key, and the later one moves above every key', () => {
    const a = machineA()
    const b = machine(1)
    const later = createKanbanCard(a.s.desktop, { title: 'Made later on A' })
    b.env.clock.advanceSeconds(-60)
    const first = createKanbanCard(b.s.desktop, { title: 'Made first on B' })
    const second = createKanbanCard(b.s.desktop, { title: 'Also on B' })
    expect(later.key).toBe(first.key)
    const result = pull(a, b)
    expect(problems(result)).toEqual([])
    expect(result.imported).toEqual([`kanban:${later.id}`])
    const fresh = `DM-${Number(second.key.split('-')[1]) + 1}`
    expect([keyOf(b, first.id), keyOf(b, second.id), keyOf(b, later.id)]).toEqual([first.key, second.key, fresh])
    expect(movesOf(b, later.id)).toEqual([`${later.key} → ${fresh}`])
    expect(unique(boardKeys(b))).toBe(true)
    // The move is a record of its own: the computer that made the card takes it, and nobody moves it again.
    const back = pull(b, a)
    expect(problems(back)).toEqual([])
    expect([keyOf(a, first.id), keyOf(a, second.id), keyOf(a, later.id)]).toEqual([first.key, second.key, fresh])
    expect(movesOf(a, later.id)).toEqual(movesOf(b, later.id))
    expect(boardKeys(a)).toEqual(boardKeys(b))
    // `card.json` keeps the key the card was created with; only its events move it.
    expect(JSON.parse(a.env.fs.get(ownedPaths(a.env.layout).kanbanCardFile(later.id)) ?? '{}').key).toBe(later.key)
    expect(problems(reconcile(a))).toEqual([])
    expect(problems(reconcile(b))).toEqual([])
    expect(movesOf(a, later.id)).toHaveLength(1)
  })

  it('moves the card made here when the arriving card was created first', () => {
    const a = machineA()
    const b = machine(1)
    const first = createKanbanCard(a.s.desktop, { title: 'Made first on A' })
    b.env.clock.advanceSeconds(60)
    const mine = createKanbanCard(b.s.desktop, { title: 'Made later on B' })
    const result = pull(a, b)
    expect(problems(result)).toEqual([])
    expect([keyOf(b, first.id), keyOf(b, mine.id)]).toEqual([first.key, 'DM-2'])
    expect(movesOf(b, mine.id)).toEqual([`${mine.key} → DM-2`])
    expect(problems(pull(b, a))).toEqual([])
    expect(boardKeys(a)).toEqual(boardKeys(b))
  })
})

describe('two computers moving one card before they sync', () => {
  /**
   * A made `p` first; B made `q` later with the same key, and `extra` too. Each computer sees the collision before it
   * sees the other's move, so each moves `q` to a different key: B to DM-3 (first in record order), A to DM-2.
   */
  function racedMoves() {
    const a = machineA()
    const b = machine(1)
    const p = createKanbanCard(a.s.desktop, { title: 'First' })
    b.env.clock.advanceSeconds(60)
    const q = createKanbanCard(b.s.desktop, { title: 'Second' })
    const extra = createKanbanCard(b.s.desktop, { title: 'Extra' })
    copyCards(b, a, [q.id])
    copyCards(a, b, [p.id])
    expect(problems(reconcile(b))).toEqual([])
    flush(b.env)
    a.env.clock.advanceSeconds(120)
    expect(problems(reconcile(a))).toEqual([])
    flush(a.env)
    expect([movesOf(a, q.id), movesOf(b, q.id)]).toEqual([['DM-1 → DM-2'], ['DM-1 → DM-3']])
    return { a, b, p, q, extra }
  }

  it('reaches the same key on computers importing the two moves in either order', () => {
    const { a, b, q } = racedMoves()
    const aFirst = machine(2)
    const bFirst = machine(3)
    for (const [target, order] of [[aFirst, [a, b]], [bFirst, [b, a]]] as const) {
      for (const source of order) {
        expect(problems(pull(source, target))).toEqual([])
      }
    }
    expect([keyOf(aFirst, q.id), keyOf(bFirst, q.id)]).toEqual(['DM-3', 'DM-3'])
    expect(boardKeys(aFirst)).toEqual(boardKeys(bFirst))
    expect(unique(boardKeys(aFirst))).toBe(true)
    // Neither importer moved anything itself: the move that lost the race stays in the history and changes nothing.
    expect(movesOf(aFirst, q.id)).toEqual(['DM-1 → DM-3', 'DM-1 → DM-2'])
    expect(movesOf(bFirst, q.id)).toEqual(movesOf(aFirst, q.id))
  })

  it('brings both computers to the same keys once they exchange their moves', () => {
    const { a, b, q } = racedMoves()
    expect(problems(pull(a, b))).toEqual([])
    expect(problems(pull(b, a))).toEqual([])
    expect([keyOf(a, q.id), keyOf(b, q.id)]).toEqual(['DM-3', 'DM-3'])
    expect(boardKeys(a)).toEqual(boardKeys(b))
    expect(unique(boardKeys(a))).toBe(true)
    expect(movesOf(a, q.id)).toEqual(movesOf(b, q.id))
  })
})

describe('a move landing on a key another computer handed out meanwhile', () => {
  it('settles the new collision by the same rule and then stays put', () => {
    const a = machineA()
    const b = machine(1)
    const p = createKanbanCard(a.s.desktop, { title: 'First' })
    b.env.clock.advanceSeconds(60)
    const q = createKanbanCard(b.s.desktop, { title: 'Second' })
    copyCards(b, a, [q.id])
    expect(problems(reconcile(a))).toEqual([])
    expect(keyOf(a, q.id)).toBe('DM-2')
    // Offline, B hands out DM-2 itself, to a card made after `q`.
    b.env.clock.advanceSeconds(60)
    const r = createKanbanCard(b.s.desktop, { title: 'Third' })
    expect(r.key).toBe('DM-2')
    expect(problems(pull(a, b))).toEqual([])
    expect(problems(pull(b, a))).toEqual([])
    const keys = { [p.id]: 'DM-1', [q.id]: 'DM-2' }
    expect(boardKeys(a)).toMatchObject(keys)
    expect(boardKeys(a)).toEqual(boardKeys(b))
    expect(unique(boardKeys(a))).toBe(true)
    expect(movesOf(a, r.id)).toEqual([`DM-2 → ${keyOf(a, r.id)}`])
    // Settled: reconciling again on either computer moves nothing more.
    const settled = [movesOf(a, q.id), movesOf(a, r.id)]
    for (const target of [a, b, a]) {
      expect(problems(pull(target === a ? b : a, target))).toEqual([])
    }
    expect([movesOf(a, q.id), movesOf(a, r.id)]).toEqual(settled)
    expect([movesOf(b, q.id), movesOf(b, r.id)]).toEqual(settled)
    expect(boardKeys(a)).toEqual(boardKeys(b))
  })
})

describe('a card and a plan ticket holding one key', () => {
  it('moves the card off the ticket key, on the computer with the ticket and the one with the card alike', () => {
    const a = machineA()
    const b = machine(1)
    const card = createKanbanCard(b.s.desktop, { title: 'Card on B' })
    const ticket = makeTicket(1, { key: card.key })
    saveRevision(a.env, { epicId: idOf('epic', 1), revisionId: idOf('revision', 1), number: 1, bundle: makeBundle([[1]], [], { tickets: [ticket] }) })
    // Both computers see the clash before either sees the other's move.
    flush(b.env)
    copyTracked(b.env, a.env)
    expect(problems(pull(a, b))).toEqual([])
    expect(problems(reconcile(a))).toEqual([])
    flush(a.env)
    expect(keyOf(b, card.id)).not.toBe(card.key)
    expect(keyOf(a, card.id)).not.toBe(card.key)
    expect(problems(pull(a, b))).toEqual([])
    expect(problems(pull(b, a))).toEqual([])
    expect(keyOf(a, card.id)).toBe(keyOf(b, card.id))
    expect(keyOf(a, card.id)).not.toBe(card.key)
    expect(movesOf(a, card.id)).toEqual(movesOf(b, card.id))
    expect(movesOf(a, card.id)).toHaveLength(2)
    const ticketKeys = (target: Machine): string[] => target.env.db.all<{ key: string }>(
      "SELECT json_extract(t.value, '$.key') AS key FROM plan_revisions p, json_each(p.bundle_json, '$.tickets') t"
    ).map((row) => row.key)
    expect([ticketKeys(a), ticketKeys(b)]).toEqual([[card.key], [card.key]])
  })
})
