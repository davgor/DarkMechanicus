import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { IpcMain } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import { gitIn, scratchDir } from '../../test/gitScratch'
import { idOf, T0 } from '../../test/repoFixtures'
import { createGitRunner, type GitRunRequest } from '../git/runner'
import { createFolderRegistry } from './folderRegistry'
import { createForge, updateForge } from './forgeManifest'
import { startForge } from './forgeService'
import type { WorkspacePool } from './workspacePool'

const ORIGIN_URL = 'https://github.com/owner/tickets.git'
const cleanups: Array<() => void> = []
afterEach(() => {
  vi.useRealTimers()
  while (cleanups.length) cleanups.pop()?.()
})

/** Like Git's own test suite, disposable fixtures need real objects, not power-loss hardware flushes. */
function unflushed(request: GitRunRequest): GitRunRequest {
  return { ...request, env: { ...request.env, GIT_TEST_FSYNC: '0' } }
}

/**
 * A published world with one member ticket store, a bare origin standing in for GitHub, and a workspace pool whose
 * member reconcile waits behind a busy lane until the test settles it.
 */
function busyMemberWorld() {
  const scratch = scratchDir('forge-sync-publish-')
  cleanups.push(scratch.cleanup)
  const bare = join(scratch.path, 'origin.git')
  const world = join(scratch.path, 'world')
  const home = join(scratch.path, 'home')
  gitIn(scratch.path, 'init', '--bare', '--initial-branch=main', bare)
  gitIn(scratch.path, 'clone', bare, world)
  gitIn(world, 'config', 'user.name', 'Test')
  gitIn(world, 'config', 'user.email', 'test@example.test')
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
  const registry = createFolderRegistry({ file: join(home, 'folders.json'), dmHome: home, homeDir: home })
  registry.track(world)
  let reached = (): void => undefined
  const reconciling = new Promise<void>(resolve => { reached = resolve })
  let settle = (_error: Error): void => undefined
  const lane = new Promise<never>((_resolve, reject) => { settle = reject })
  const pool = {
    get: () => ({ call: async () => false }),
    reconcile: () => { reached(); return lane }
  } as unknown as WorkspacePool
  const warnings: string[] = []
  const real = createGitRunner()
  const handlers = new Map<string, Parameters<IpcMain['handle']>[1]>()
  const forge = startForge({ handle: (name, handler) => { handlers.set(name, handler) } }, {
    home, registry, pool, session: { getAccount: () => null, getToken: () => null },
    cleanup: () => undefined, pickDirectory: async () => null, publish: async () => undefined,
    onConflict: async () => undefined, onSynced: async () => undefined,
    syncLog: { warn: message => { warnings.push(message) } },
    runner: { run: request => request.kind !== 'network' ? real.run(unflushed(request)) : real.run(unflushed({ ...request, args: [
      '-c', 'url.' + pathToFileURL(bare).href + '.insteadOf=' + ORIGIN_URL,
      ...request.args.map(arg => arg === 'protocol.allow=never' ? 'protocol.file.allow=always' : arg)
    ] })) }
  })
  cleanups.push(() => { forge.stop() })
  return { bare, world, store, warnings, reconciling, ready: forge.ready,
    sync: () => handlers.get('forge:sync')!({} as Electron.IpcMainInvokeEvent, world) as Promise<void>,
    failReconcile: settle }
}

it('publishes a committed Kanban change while the member reconcile waits on a busy workspace, and logs the stalled and failed sync', async () => {
  // Only the sync's own timer and clock are faked: the member reconcile, not time, holds the sync.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const f = busyMemberWorld()
  await f.ready
  mkdirSync(join(f.store, 'kanban', 'kc_busy'), { recursive: true })
  writeFileSync(join(f.store, 'kanban', 'kc_busy', 'card.json'), '{"title":"Made while members are busy"}')
  const syncing = f.sync()
  const outcome = syncing.then(() => 'synced', (error: unknown) => error)
  // A sync that ends before the member reconcile starts fails here with its outcome rather than timing out.
  expect(await Promise.race([f.reconciling.then(() => 'reconciling'), outcome])).toBe('reconciling')
  const committed = gitIn(f.world, 'rev-parse', 'HEAD').trim()
  expect(gitIn(f.world, 'log', '-1', '--format=%s').trim()).toBe('Sync Forge World repository')
  expect(gitIn(f.bare, 'ls-remote', f.bare, 'refs/heads/main').trim().split(/\s+/)[0]).toBe(committed)
  expect(gitIn(f.bare, 'show', 'main:Tickets/.darkmechanicus/kanban/kc_busy/card.json')).toBe('{"title":"Made while members are busy"}')
  expect(f.warnings).toEqual([])

  await vi.advanceTimersByTimeAsync(60_000)
  expect(f.warnings).toEqual([`Forge World sync of ${f.world} still running after 60000 ms, in phase validate`])

  f.failReconcile(new Error('Workspace lane closed'))
  expect(await outcome).toEqual(new Error('Workspace lane closed'))
  expect(f.warnings.slice(1)).toEqual([
    `Forge World sync of ${f.world} failed in phase validate: Workspace lane closed`,
    `Forge World sync of ${f.world} took 60000 ms, ending in phase validate`
  ])
})
