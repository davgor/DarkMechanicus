/**
 * DM-1255: two member checkouts of one Forge World, each holding a card made offline with the same next key, sync in
 * turn through a local bare origin. Each sync's validation is the member reconcile the sync gate checks; it must find
 * nothing to reconcile, and both checkouts must end with the same unique keys.
 */
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushOutbox } from '../../core/repo/finalizer'
import { createFileHashCache } from '../../core/repo/fileHashes'
import { reconcileRepository } from '../../core/repo/importer'
import { initializeRepository } from '../../core/repo/initialize'
import { resolveLayout } from '../../core/repo/layout'
import { nodeFs } from '../../core/repo/nodeFs'
import type { RepoLayout } from '../../core/repo/types'
import { createKanbanCard, getKanbanCard } from '../../core/services/kanban/cards'
import { seedForgeFixture } from '../../test/forgeFixture'
import { gitIn, scratchDir } from '../../test/gitScratch'
import { idsAfter, kanbanSessions, type KanbanSessions } from '../../test/kanbanFixtures'
import { createStubGit } from '../../test/repoEnv'
import { createSaveHook } from '../../test/repoFixtures'
import { createSequentialIds, createTestClock, createTestDb, type TestClock } from '../../test/testContext'
import { createGitRunner, type GitRunner } from '../git/runner'
import { ensureForgeDirections } from './forgeDirections'
import { ForgeGit, type ForgeSyncPhase } from './forgeGit'

const URL = 'https://github.com/tester/tickets.git'
const cleanups: Array<() => void> = []
// Thrown-away repositories, as in forgeGit.test.ts: no hardware flush for the sync's own git.
beforeEach(() => { vi.stubEnv('GIT_TEST_FSYNC', '0') })
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.()
  vi.unstubAllEnvs()
})

/** A Forge World with one member project (`Tickets`, keys `DM-n`) published to a bare origin, and two checkouts of it. */
function publishedWorld() {
  const scratch = scratchDir('forge-kanban-keys-')
  cleanups.push(scratch.cleanup)
  const root = scratch.path
  const bare = join(root, 'origin.git')
  const [one, two] = [join(root, 'one'), join(root, 'two')]
  gitIn(root, 'init', '--bare', '--initial-branch=main', bare)
  gitIn(root, 'clone', bare, one)
  seedForgeFixture(one, 'tester', [{ folder: 'Tickets', repository: 'tester/Tickets' }])
  ensureForgeDirections(one)
  const layout = resolveLayout(join(one, 'Tickets'), { mode: 'repo' })
  initializeRepository({ layout, fs: nodeFs, ids: createSequentialIds(), clock: createTestClock() }, { name: 'Tickets', keyPrefix: 'DM' })
  gitIn(one, 'add', '-A')
  gitIn(one, '-c', 'user.name=Forge Test', '-c', 'user.email=forge@example.test', 'commit', '-m', 'Published world')
  gitIn(one, 'push', bare, 'HEAD:refs/heads/main')
  gitIn(root, 'clone', bare, two)
  for (const checkout of [one, two]) {
    gitIn(checkout, 'remote', 'set-url', 'origin', URL)
    gitIn(checkout, 'config', 'user.email', 'forge@example.test')
    gitIn(checkout, 'config', 'user.name', 'Forge Test')
  }
  const real = createGitRunner()
  const runner: GitRunner = {
    run: request => request.kind !== 'network' ? real.run(request) : real.run({ ...request, args: [
      '-c', 'url.' + pathToFileURL(bare).href + '.insteadOf=' + URL,
      ...request.args.map(a => a === 'protocol.allow=never' ? 'protocol.file.allow=always' : a)
    ] })
  }
  return { bare, one, two, client: new ForgeGit({ getAccount: () => null, getToken: () => null }, runner) }
}

interface Member {
  checkout: string
  s: KanbanSessions
  clock: TestClock
  layout: RepoLayout
  /** Exports what the member's database holds for its checkout's files. */
  flush(): void
  /** The member reconcile a sync validates with: refused as the sync gate refuses it, then its writes exported. */
  validate(): Promise<void>
}

/** One computer's member workspace on a checkout: its own database, clock and ids, over the checkout's real files. */
function member(checkout: string, n: number): Member {
  const db = createTestDb()
  const clock = createTestClock()
  const machineId = `mc_${String(n).padStart(26, '0')}`
  const layout = resolveLayout(join(checkout, 'Tickets'), { mode: 'repo' })
  const s = kanbanSessions({ db, clock }, { machineId, ids: idsAfter(n * 1_000) })
  const deps = { db, layout, fs: nodeFs, clock, machineId, git: createStubGit('main'), fileHashes: createFileHashCache() }
  const flush = (): void => { flushOutbox({ db, layout, fs: nodeFs, clock }, createSaveHook(db, clock)) }
  return {
    checkout,
    s,
    clock,
    layout,
    flush,
    validate: async (): Promise<void> => {
      const result = reconcileRepository(deps)
      if (result.rejected.length || result.conflicts.length || result.profileConflicts.length || result.kanbanConflicts.length) {
        throw new Error('Ticket records need reconciliation.')
      }
      flush()
    }
  }
}

async function sync(client: ForgeGit, target: Member): Promise<ForgeSyncPhase[]> {
  const phases: ForgeSyncPhase[] = []
  await client.sync(target.checkout, target.validate, { onPhase: phase => phases.push(phase) })
  return phases
}

it('converges two checkouts that each made a card with the same key offline, every sync validating cleanly', async () => {
  const { bare, one, two, client } = publishedWorld()
  const first = member(one, 1)
  const second = member(two, 2)
  // Each computer has imported the published project, then adds a card offline: both mint DM-1.
  await first.validate()
  await second.validate()
  const early = createKanbanCard(first.s.desktop, { title: 'Made first, on one' })
  second.clock.advanceSeconds(60)
  const late = createKanbanCard(second.s.desktop, { title: 'Made later, on two' })
  expect([early.key, late.key]).toEqual(['DM-1', 'DM-1'])
  first.flush()
  second.flush()

  for (const target of [first, second, first]) {
    expect(await sync(client, target)).toContain('validate')
  }

  const keys = (target: Member) => [early.id, late.id].map(cardId => getKanbanCard(target.s.desktop, { cardId }).key)
  expect(keys(first)).toEqual(['DM-1', 'DM-2'])
  expect(keys(second)).toEqual(['DM-1', 'DM-2'])
  // The move is published as an event of the later card, and the first card has none.
  const events = (cardId: string) => readdirSync(join(first.layout.kanbanDir, cardId, 'events'))
  const moves = events(late.id).filter(name => gitIn(bare, 'show', `main:Tickets/.darkmechanicus/kanban/${late.id}/events/${name}`).includes('"rekeyed"'))
  expect(moves).toHaveLength(1)
  expect(gitIn(bare, 'show', `main:Tickets/.darkmechanicus/kanban/${late.id}/events/${moves[0]}`)).toMatch(/"from": "DM-1",\s+"to": "DM-2"/)
  expect(events(early.id).some(name => gitIn(bare, 'show', `main:Tickets/.darkmechanicus/kanban/${early.id}/events/${name}`).includes('"rekeyed"'))).toBe(false)
})
