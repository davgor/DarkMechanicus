import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { IpcMain } from 'electron'
import { afterEach, expect, it } from 'vitest'
import type { ReconcileResultView } from '../../shared/domain/views'
import type { ForgeMemberStatus } from '../../shared/desktop/forgeWorld'
import { ForgeFixtureTiming, forgeTimingForPath, gitTimingLabel } from '../../test/forgeFixtureTiming'
import { gitIn as realGitIn, scratchDir } from '../../test/gitScratch'
import { copyRepositories, useTemplate } from '../../test/gitTemplate'
import { idOf, T0 } from '../../test/repoFixtures'
import { openWorkspace } from '../../core/workspace'
import { TEST_STORAGE } from '../../test/workspaceHarness'
import { createTestWorkspacePool } from './__mocks__/projectWorkspaceFixture'
import { createGitRunner, type GitRunner, type GitRunRequest } from '../git/runner'
import { createFolderRegistry } from './folderRegistry'
import { createForge, updateForge } from './forgeManifest'
import { writeAcceptedProblems } from './forgeRecordProblems'
import { startForge } from './forgeService'
import type { WorkspacePool } from './workspacePool'

const ORIGIN_URL = 'https://github.com/owner/tickets.git'
const INVALID = 'Card file is not valid JSON.'
const cleanups: Array<() => void | Promise<void>> = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.()
})

/** Git run by a test itself, timed in the report its fixture prints when the test fails. */
function gitIn(path: string, ...args: string[]): string {
  const trace = forgeTimingForPath(path)
  return trace ? trace.observe('git:fixture:' + gitTimingLabel(args), () => realGitIn(path, ...args)) : realGitIn(path, ...args)
}

/** Like Git's own test suite, disposable fixtures need real objects, not power-loss hardware flushes. */
function unflushed(request: GitRunRequest): GitRunRequest {
  return { ...request, env: { ...request.env, GIT_TEST_FSYNC: '0' } }
}

/** A member reconcile that rejects each Kanban card file on disk that is not JSON, as the importer does. */
function reconcileCards(member: string): { result: ReconcileResultView; hasLocalCache: boolean } {
  const kanban = join(member, '.darkmechanicus', 'kanban')
  const rejected = (existsSync(kanban) ? readdirSync(kanban) : []).sort().flatMap(card => {
    try {
      JSON.parse(readFileSync(join(kanban, card, 'card.json'), 'utf8'))
      return []
    } catch {
      return [{ path: `.darkmechanicus/kanban/${card}/card.json`, message: INVALID }]
    }
  })
  return { result: { imported: [], unchanged: [], conflicts: [], profileConflicts: [], kanbanConflicts: [], rejected, branchChanged: false, pausedRuns: [] }, hasLocalCache: true }
}

function card(root: string, id: string, content: string, folder = 'Tickets'): void {
  const dir = join(root, folder, '.darkmechanicus', 'kanban', id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'card.json'), content)
}

/** A world with one member ticket store, published to the bare repository `bare`; origin names GitHub. */
function publishedWorld(parent: string, bare: string, world: string): void {
  gitIn(parent, 'init', '--bare', '--initial-branch=main', bare)
  // The service commits with the checkout's own identity while no GitHub account is signed in.
  gitIn(parent, 'clone', '-c', 'user.name=Test', '-c', 'user.email=test@example.test', bare, world)
  createForge(world, 'owner')
  updateForge(world, manifest => manifest.projects.push({ folder: 'Tickets', repository: 'https://github.com/owner/code.git' }))
  const store = join(world, 'Tickets', '.darkmechanicus')
  mkdirSync(store, { recursive: true })
  writeFileSync(join(store, 'project.json'), JSON.stringify({
    format: 'darkmechanicus.project', formatVersion: 1, projectId: idOf('project', 1), name: 'Tickets', keyPrefix: 'TK', createdAt: T0
  }))
  gitIn(world, 'add', '-A')
  gitIn(world, 'commit', '-m', 'Published world')
  gitIn(world, 'push', 'origin', 'main')
  gitIn(world, 'remote', 'set-url', 'origin', ORIGIN_URL)
}

/** The published world, its bare origin and the peer's clone, built once for the file; each test copies the folder. */
const worldTemplate = useTemplate(templateCleanups => {
  const scratch = scratchDir('forge-sync-problems-')
  templateCleanups.push(scratch.cleanup)
  const bare = join(scratch.path, 'origin.git')
  publishedWorld(scratch.path, bare, join(scratch.path, 'world'))
  gitIn(scratch.path, 'clone', bare, join(scratch.path, 'peer'))
  return scratch.path
})

/** A test's own copy of the template, which starts no git process, and the timing report it prints if the test fails. */
function copiedWorld(): { root: string; trace: ForgeFixtureTiming } {
  const removals: Array<() => void> = []
  const removeCopy = (): void => { for (const remove of removals) remove() }
  let trace: ForgeFixtureTiming | undefined
  // Registered before the copy, whose folder is in `removals` as soon as it exists: a copy that throws is removed too.
  cleanups.push(() => {
    if (trace === undefined) return removeCopy()
    trace.observe('fixture:scratch cleanup', removeCopy)
    trace.finished()
  })
  const started = performance.now()
  const root = copyRepositories(worldTemplate(), removals)
  const copied = performance.now() - started
  trace = new ForgeFixtureTiming(root)
  trace.record('fixture:copy', copied)
  return { root, trace }
}

/** The production runner, unflushed and timed, with `bare` in place of the GitHub origin. */
function fixtureRunner(bare: string, trace: ForgeFixtureTiming): GitRunner {
  const real = createGitRunner()
  const run = (request: GitRunRequest) =>
    trace.observe(`git:run:${request.kind}:${gitTimingLabel(request.args)}`, () => real.run(unflushed(request)))
  return { run: request => request.kind !== 'network' ? run(request) : run({ ...request, args: [
    '-c', 'url.' + pathToFileURL(bare).href + '.insteadOf=' + ORIGIN_URL,
    ...request.args.map(arg => arg === 'protocol.allow=never' ? 'protocol.file.allow=always' : arg)
  ] }) }
}

/** Starts a Forge service syncing `world`, whose GitHub origin is the bare repository `bare`; `stop` ends it, as a quit would. */
function startService({ home, bare, world, trace }: { home: string; bare: string; world: string; trace: ForgeFixtureTiming }, realImporter: boolean) {
  const registry = createFolderRegistry({ file: join(home, 'folders.json'), dmHome: home, homeDir: home })
  registry.track(world)
  const realPool = realImporter ? createTestWorkspacePool((repoRoot, deferOpenReconcile) => openWorkspace({
    repoRoot, homeDir: home, transport: 'desktop', role: 'desktop', label: 'Baseline fixture', deferOpenReconcile, ...TEST_STORAGE
  }), home) : undefined
  if (realPool) cleanups.push(() => realPool.closeAll())
  const pool = realPool ?? { get: () => ({ call: async () => false }), reconcile: async (path: string) => reconcileCards(path) } as unknown as WorkspacePool
  const handlers = new Map<string, Parameters<IpcMain['handle']>[1]>()
  const forge = startForge({ handle: (name, handler) => { handlers.set(name, handler) } }, {
    home, registry, pool, session: { getAccount: () => null, getToken: () => null },
    cleanup: () => undefined, pickDirectory: async () => null, publish: async () => undefined,
    onConflict: async () => undefined, onSynced: async () => undefined,
    runner: fixtureRunner(bare, trace)
  })
  cleanups.push(() => { forge.stop() })
  const invoke = <T>(name: string, ...args: unknown[]) =>
    trace.observe('ipc:' + name, () => handlers.get(name)!({} as Electron.IpcMainInvokeEvent, ...args) as Promise<T>)
  return {
    ready: trace.observe('fixture:forge ready', () => forge.ready),
    stop: () => forge.stop(),
    sync: () => invoke<void>('forge:sync', world),
    status: () => invoke<{ last: number | null; error: string | null; warning: string | null }>('forge:status', world),
    memberStatus: () => invoke<ForgeMemberStatus>('forge:memberStatus', world, join(world, 'Tickets'))
  }
}

/**
 * A published world with one member ticket store, a bare origin standing in for GitHub, `start` for the Forge service
 * syncing `world`, and a second clone, `peer`, standing in for another computer.
 */
function twoCheckoutWorld() {
  const { root, trace } = copiedWorld()
  const bare = join(root, 'origin.git')
  const world = join(root, 'world')
  const peer = join(root, 'peer')
  const remoteMain = (): string => gitIn(bare, 'rev-parse', 'refs/heads/main').trim()
  /** Commits `id` with `content` on the peer and pushes it, as the other computer's own fast-forward sync would. */
  const peerPushes = (id: string, content: string, folder = 'Tickets'): string => {
    gitIn(peer, 'pull', '--ff-only', 'origin', 'main')
    card(peer, id, content, folder)
    gitIn(peer, 'add', '-A')
    gitIn(peer, 'commit', '-m', 'Peer work ' + id)
    gitIn(peer, 'push', 'origin', 'main')
    return remoteMain()
  }
  return {
    bare, world, peerRoot: peer, peerPushes, remoteMain,
    start: (realImporter = false) => startService({ home: join(root, 'home'), bare, world, trace }, realImporter),
    head: (): string => gitIn(world, 'rev-parse', 'HEAD').trim(),
    accepted: join(world, '.git', 'darkmechanicus', 'forge-accepted-problems.json')
  }
}

const knownWarning = (path: string) => `Synced with ticket records that still need reconciliation:\nTickets: ${path}: ${INVALID}`

it('publishes a merge past a rejection origin already holds, and warns with the member, path and reason', async () => {
  const f = twoCheckoutWorld()
  const forge = f.start()
  await forge.ready
  writeAcceptedProblems(join(f.world, '.git'), new Map([['Tickets', new Set()]]))
  card(f.world, 'kc_broken', '{')
  await forge.sync()
  expect(f.remoteMain()).toBe(f.head())
  const warning = knownWarning('.darkmechanicus/kanban/kc_broken/card.json')
  expect(await forge.status()).toMatchObject({ error: null, warning })
  const peer = f.peerPushes('kc_peer', '{"title":"Peer card"}')
  card(f.world, 'kc_local', '{"title":"Local card"}')

  await forge.sync()

  expect(f.remoteMain()).toBe(f.head())
  expect(gitIn(f.world, 'rev-list', '--parents', '-n', '1', 'HEAD').trim().split(' ')).toContain(peer)
  expect(gitIn(f.bare, 'show', 'main:Tickets/.darkmechanicus/kanban/kc_local/card.json')).toBe('{"title":"Local card"}')
  expect(await forge.status()).toMatchObject({ error: null, warning })
  expect(await forge.memberStatus()).toMatchObject({ error: null, warning })
})

it('warns on an unchanged retry when an own push reached origin before its baseline was updated', async () => {
  const f = twoCheckoutWorld()
  const forge = f.start()
  await forge.ready
  card(f.world, 'kc_broken', '{')
  await forge.sync()
  const published = f.remoteMain()
  expect(published).toBe(f.head())
  // Restore the last clean baseline as if the app stopped between publishing and reconciliation.
  writeAcceptedProblems(join(f.world, '.git'), new Map([['Tickets', new Set()]]))
  await forge.sync()
  expect(f.remoteMain()).toBe(published)
  expect(await forge.status()).toMatchObject({ error: null, warning: knownWarning('.darkmechanicus/kanban/kc_broken/card.json') })
})

const HELD = 'Forge World sync held back the merge with origin: it adds ticket records that need reconciliation.\n'
  + `Tickets: .darkmechanicus/kanban/kc_bad/card.json (also on origin): ${INVALID}`

it('holds back a peer member whose invalid records never existed in the local checkout', async () => {
  const f = twoCheckoutWorld()
  updateForge(f.peerRoot, manifest => manifest.projects.push({ folder: 'Other', repository: 'https://github.com/owner/other.git' }))
  const store = join(f.peerRoot, 'Other', '.darkmechanicus')
  mkdirSync(store, { recursive: true })
  writeFileSync(join(store, 'project.json'), JSON.stringify({
    format: 'darkmechanicus.project', formatVersion: 1, projectId: idOf('project', 2), name: 'Other', keyPrefix: 'OT', createdAt: T0
  }))
  const peer = f.peerPushes('kc_bad', '{', 'Other')
  card(f.world, 'kc_local', '{}')
  const forge = f.start()
  await forge.ready
  await expect(forge.sync()).rejects.toThrow(HELD.replace('Tickets:', 'Other:'))
  expect(f.remoteMain()).toBe(peer)
})

/**
 * A clean world with no accepted-problems file, then a peer pushes an invalid card and this checkout
 * commits its own work: the next sync has a merge to hold back. `peer` is origin's main after the peer's push.
 */
function heldMergeWorld() {
  const f = twoCheckoutWorld()
  const peer = f.peerPushes('kc_bad', '{')
  card(f.world, 'kc_local', '{"title":"Local card"}')
  return { ...f, peer }
}

it('holds back a merge that adds a rejected record, names it, and keeps holding it back on retry and after a restart', async () => {
  const f = heldMergeWorld()
  let forge = f.start()
  await forge.ready

  await expect(forge.sync()).rejects.toThrow(HELD)
  expect(f.remoteMain()).toBe(f.peer)
  expect(await forge.status()).toMatchObject({ error: HELD, warning: null })
  expect(await forge.memberStatus()).toMatchObject({ error: HELD })

  // The held merge is now this checkout's HEAD; it is still not this checkout's to publish.
  await expect(forge.sync()).rejects.toThrow(HELD)
  expect(f.remoteMain()).toBe(f.peer)
  forge.stop()
  forge = f.start()
  await forge.ready
  await expect(forge.sync()).rejects.toThrow(HELD)
  expect(f.remoteMain()).toBe(f.peer)
})

it('publishes the held merge once the record is fixed, and the same record breaking again is new', async () => {
  const f = heldMergeWorld()
  const forge = f.start()
  await forge.ready
  await expect(forge.sync()).rejects.toThrow(HELD)

  card(f.world, 'kc_bad', '{"title":"Repaired"}')
  await forge.sync()
  expect(f.remoteMain()).toBe(f.head())
  expect(await forge.status()).toMatchObject({ error: null, warning: null })

  // Fixed, the problem left the accepted set.
  f.peerPushes('kc_bad', '{')
  card(f.world, 'kc_another', '{}')
  await expect(forge.sync()).rejects.toThrow(HELD)
})

it.each(['missing', 'unreadable'] as const)('adopts the problems this checkout already holds when its accepted state is %s', async state => {
  const f = twoCheckoutWorld()
  // Committed and published before this checkout recorded anything, like a world synced by an older version.
  card(f.world, 'kc_broken', '{')
  gitIn(f.world, 'add', '-A')
  gitIn(f.world, 'commit', '-m', 'Older sync')
  gitIn(f.world, 'push', f.bare, 'main')
  if (state === 'unreadable') {
    mkdirSync(join(f.accepted, '..'), { recursive: true })
    writeFileSync(f.accepted, '{"format":')
  }
  f.peerPushes('kc_peer', '{"title":"Peer card"}')
  card(f.world, 'kc_local', '{"title":"Local card"}')
  gitIn(f.world, 'add', '-A')
  gitIn(f.world, 'commit', '-m', 'Unpublished local work')
  const forge = f.start()
  await forge.ready

  await forge.sync()

  expect(f.remoteMain()).toBe(f.head())
  expect(await forge.status()).toMatchObject({ error: null, warning: knownWarning('.darkmechanicus/kanban/kc_broken/card.json') })
  expect(JSON.parse(readFileSync(f.accepted, 'utf8'))).toEqual({
    format: 'darkmechanicus.forge-accepted-problems/1',
    members: { Tickets: [JSON.stringify(['.darkmechanicus/kanban/kc_broken/card.json', INVALID])] }
  })
})

/** An unparseable profile: exercise the actual record importer, not just file identity. */
function brokenProfile(root: string, name: string): string {
  const dir = join(root, 'Tickets/.darkmechanicus/profiles')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, name + '.json'), '{')
  return `.darkmechanicus/profiles/${name}.json`
}

function commitFiles(root: string, message: string): void {
  gitIn(root, 'add', '-A')
  gitIn(root, 'commit', '-m', message)
}

it.each([false, true])('recovers a pre-upgrade unpublished merge from its local parent (new peer problem: %s)', async peerBad => {
  const f = twoCheckoutWorld()
  const old = brokenProfile(f.world, 'already-broken')
  commitFiles(f.world, 'Common ancestor with a rejected profile')
  gitIn(f.world, 'push', f.bare, 'main')
  gitIn(f.peerRoot, 'pull', '--ff-only', 'origin', 'main')
  const added = peerBad ? brokenProfile(f.peerRoot, 'newly-broken') : undefined
  writeFileSync(join(f.peerRoot, 'peer.txt'), 'valid peer work')
  commitFiles(f.peerRoot, 'Peer work')
  gitIn(f.peerRoot, 'push', 'origin', 'main')
  const remote = f.remoteMain()
  writeFileSync(join(f.world, 'local.txt'), 'valid local work')
  commitFiles(f.world, 'Local work')
  gitIn(f.world, 'fetch', f.bare, 'main')
  gitIn(f.world, 'merge', '--no-edit', 'FETCH_HEAD') // The old client left this unpublished, with no baseline.
  const held = f.head()
  const forge = f.start(true)
  await forge.ready
  if (added) {
    const error = `Tickets: ${added} (also on origin): ${added} is not valid JSON.`
    await expect(forge.sync()).rejects.toThrow(error)
    await expect(forge.sync()).rejects.toThrow(error)
    expect(f.remoteMain()).toBe(remote)
  } else {
    await forge.sync()
    expect(f.remoteMain()).toBe(f.head())
    expect(gitIn(f.bare, 'merge-base', '--is-ancestor', held, 'main')).toBe('')
  }
  expect((await forge.status()).warning).toContain(`Tickets: ${old}: ${old} is not valid JSON.`)
})

it('publishes unrelated peer work when the local member broke since the last clean sync', async () => {
  const f = twoCheckoutWorld()
  writeAcceptedProblems(join(f.world, '.git'), new Map([['Tickets', new Set()]]))
  const local = brokenProfile(f.world, 'local-only')
  writeFileSync(join(f.peerRoot, 'peer.txt'), 'valid peer work')
  commitFiles(f.peerRoot, 'Peer work')
  gitIn(f.peerRoot, 'push', 'origin', 'main')
  const forge = f.start(true)
  await forge.ready
  await forge.sync()
  expect(f.remoteMain()).toBe(f.head())
  expect(gitIn(f.bare, 'show', 'main:peer.txt')).toBe('valid peer work')
  expect(await forge.status()).toMatchObject({ error: null, warning: expect.stringContaining(`Tickets: ${local}: ${local} is not valid JSON.`) })
})
