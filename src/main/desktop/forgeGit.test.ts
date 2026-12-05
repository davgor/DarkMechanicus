import { gatedRunner } from '../../test/gatedRunner'
import { gitIn, scratchDir } from '../../test/gitScratch'
import { seedForgeFixture } from '../../test/forgeFixture'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createGitRunner, type GitRunner } from '../git/runner'
import { FORGE_GIT_MAINTENANCE, ForgeGit } from './forgeGit'
import { ensureForgeDirections } from './forgeDirections'
import { createForge, githubRemote, parseForge } from './forgeManifest'

const cleanups: Array<() => void> = []
// The code under test's git (a sync's commit, fetch, merge and push into a local bare origin) writes thrown-away
// repositories, as the fixtures' `gitIn` does: no hardware flush, about 56 of them per sync test otherwise.
beforeEach(() => { vi.stubEnv('GIT_TEST_FSYNC', '0') })
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.()
  vi.unstubAllEnvs()
})

function repositoryPair() {
  const scratch = scratchDir('forge-git-')
  cleanups.push(scratch.cleanup)
  const root = scratch.path
  const bare = join(root, 'origin.git')
  const first = join(root, 'one')
  const second = join(root, 'two')
  gitIn(root, 'init', '--bare', '--initial-branch=main', bare)
  gitIn(root, 'clone', bare, first)
  const url = 'https://github.com/tester/tickets.git'
  const real = createGitRunner()
  const runner: GitRunner = {
    run: request => request.kind !== 'network' ? real.run(request) : real.run({ ...request, args: [
      '-c', 'url.' + pathToFileURL(bare).href + '.insteadOf=' + url,
      ...request.args.map(a => a === 'protocol.allow=never' ? 'protocol.file.allow=always' : a)
    ] })
  }
  const client = new ForgeGit({ getAccount: () => null, getToken: () => null }, runner)
  const setup = (cwd: string) => {
    gitIn(cwd, 'remote', 'set-url', 'origin', url)
    gitIn(cwd, 'config', 'user.email', 'forge@example.test')
    gitIn(cwd, 'config', 'user.name', 'Forge Test')
  }
  setup(first)
  return { root, bare, first, second, client, setup, runner }
}

function portableFiles(first: string) {
  seedForgeFixture(first, 'tester', [{ folder: 'Demo', repository: 'tester/Demo' }])
  const store = join(first, 'Demo', '.darkmechanicus')
  mkdirSync(join(store, 'local'), { recursive: true })
  writeFileSync(join(store, '.gitignore'), 'local/\n')
  writeFileSync(join(store, 'project.json'), '{}')
  writeFileSync(join(store, 'local', 'state.sqlite'), 'private')
  const recovered = join(store, 'recovered-attachments', 'im_example')
  mkdirSync(recovered, { recursive: true })
  const attachment = Buffer.from([0, 255, 17, 200, 10])
  writeFileSync(join(recovered, 'evidence.png'), attachment)
  writeFileSync(join(recovered, 'metadata.json'), '{"id":"im_example","attemptId":"at_missing"}')
  writeFileSync(join(first, '.gitignore'), 'scratch.txt\n')
  writeFileSync(join(first, 'scratch.txt'), 'ignored')
  writeFileSync(join(first, 'README.md'), 'World directions')
  writeFileSync(join(first, 'notes.txt'), 'World notes')
  writeFileSync(join(first, 'Demo', 'SETUP.md'), 'Clone code when needed')
  writeFileSync(join(first, 'Demo', 'obsolete.md'), 'Remove after first sync')
  gitIn(first, 'add', 'README.md')
  return { store, attachment }
}

it('rejects ambiguous project folders and credential-bearing clone URLs', () => {
  expect(() => githubRemote('https://user:password@github.com/owner/repo')).toThrow()
  const data = { version: 1, owner: 'tester', syncMinutes: 5, projects: ['Alpha', 'alpha'].map(folder => ({ folder, repository: 'user/repo' })) }
  expect(() => parseForge(JSON.stringify(data))).toThrow('Duplicate')
  data.projects[0].folder = '../outside'
  expect(() => parseForge(JSON.stringify(data))).toThrow()
})

/**
 * A world already published from `first`, seeded with plain git instead of a whole sync (three git processes instead
 * of about twenty): its manifest, directions, portable project file, notes and a file a peer will delete. The round
 * trip is split over the tests below so each stays well inside its timeout on a loaded Windows runner.
 */
function publishedWorld() {
  const pair = repositoryPair()
  const { first, bare } = pair
  seedForgeFixture(first, 'tester', [{ folder: 'Demo', repository: 'tester/Demo' }])
  ensureForgeDirections(first)
  const store = join(first, 'Demo', '.darkmechanicus')
  mkdirSync(store, { recursive: true })
  writeFileSync(join(store, 'project.json'), '{}')
  writeFileSync(join(first, 'notes.txt'), 'World notes')
  writeFileSync(join(first, 'Demo', 'obsolete.md'), 'Remove after first sync')
  gitIn(first, 'add', '-A')
  gitIn(first, 'commit', '-m', 'Published world')
  gitIn(first, 'push', bare, 'HEAD:refs/heads/main')
  return { ...pair, store }
}

/** A peer's edits in `checkout`: one committed (notes), the rest left for sync to commit (a project file, a deletion). */
function peerEdits(checkout: string) {
  writeFileSync(join(checkout, 'Demo/.darkmechanicus/project.json'), '{"changed":true}')
  writeFileSync(join(checkout, 'notes.txt'), 'Updated notes')
  unlinkSync(join(checkout, 'Demo', 'obsolete.md'))
  gitIn(checkout, 'add', 'notes.txt')
  gitIn(checkout, 'commit', '-m', 'Update world notes independently')
}

it('syncs every repository file and recovered attachment to a new checkout while excluding private and ignored files', async () => {
  const { root, bare, first, second, client, setup } = repositoryPair()
  const { attachment } = portableFiles(first)
  await client.sync(first, async () => undefined)
  gitIn(root, 'clone', bare, second)
  setup(second)
  expect(gitIn(second, 'ls-files')).not.toMatch(/state.sqlite|scratch.txt/)
  expect(readFileSync(join(second, 'notes.txt'), 'utf8')).toBe('World notes')
  expect(readFileSync(join(second, 'README.md'), 'utf8')).toBe('World directions')
  expect(readFileSync(join(second, 'Demo', 'SETUP.md'), 'utf8')).toBe('Clone code when needed')
  expect(readFileSync(join(second, 'Demo/.darkmechanicus/recovered-attachments/im_example/evidence.png'))).toEqual(attachment)
  expect(readFileSync(join(second, 'Demo/.darkmechanicus/recovered-attachments/im_example/metadata.json'), 'utf8')).toBe('{"id":"im_example","attemptId":"at_missing"}')
  expect(existsSync(join(second, 'FORGE-REPOSITORIES.md'))).toBe(true)
})

it("publishes a peer checkout's committed edit, uncommitted edit and deletion", async () => {
  const { root, bare, second, client, setup } = publishedWorld()
  gitIn(root, 'clone', bare, second)
  setup(second)
  peerEdits(second)
  await client.sync(second, async () => undefined)
  expect(gitIn(bare, 'show', 'main:Demo/.darkmechanicus/project.json')).toBe('{"changed":true}')
  expect(gitIn(bare, 'show', 'main:notes.txt')).toBe('Updated notes')
  expect(gitIn(bare, 'ls-tree', '-r', '--name-only', 'main')).not.toContain('Demo/obsolete.md')
})

it("brings a peer's published edits and deletion into a synced checkout", async () => {
  const { root, bare, first, second, client, store } = publishedWorld()
  gitIn(root, 'clone', bare, second)
  peerEdits(second)
  gitIn(second, 'commit', '-a', '-m', 'Publish the rest of the peer edits')
  gitIn(second, 'push', 'origin', 'HEAD:refs/heads/main')
  await client.sync(first, async () => undefined)
  expect(readFileSync(join(store, 'project.json'), 'utf8')).toBe('{"changed":true}')
  expect(readFileSync(join(first, 'notes.txt'), 'utf8')).toBe('Updated notes')
  expect(existsSync(join(first, 'Demo', 'obsolete.md'))).toBe(false)
})

it.each(['post-reconcile inspection', 'queued push'] as const)(
  'keeps local commits without publishing when the workspace closes during %s', async (boundary) => {
    const { first, bare, client, runner } = repositoryPair()
    createForge(first, 'tester')
    await client.sync(first, async () => undefined)
    const original = gitIn(bare, 'rev-parse', 'main')
    let validated = false
    let tracked = true
    const gated = gatedRunner(runner, ({ args }) => validated && args.includes(boundary === 'queued push' ? 'push' : 'ls-tree'))
    const workspace = new ForgeGit({ getAccount: () => null, getToken: () => null }, gated)
    const sync = workspace.sync(first, async () => {
      writeFileSync(join(first, 'post-import.txt'), 'Keep this local commit')
      validated = true
    }, { beforePush: () => {
      if (!tracked) throw new Error('The Forge World was untracked before publishing.')
    } })
    try {
      expect(await Promise.race([gated.reached.then(() => true), sync.then(() => false)])).toBe(true)
      expect(gitIn(first, 'show', 'HEAD:post-import.txt')).toBe('Keep this local commit')
      tracked = false
    } finally {
      gated.release()
    }
    await expect(sync).rejects.toThrow('untracked before publishing')
    expect(gitIn(bare, 'rev-parse', 'main')).toBe(original)
  }
)

it('does not overwrite a peer that advances main after the fetch and publishes both histories next sync', async () => {
  const { root, bare, first, second, client, setup, runner } = repositoryPair()
  createForge(first, 'tester')
  const validate = async () => undefined
  await client.sync(first, validate)
  gitIn(root, 'clone', bare, second)
  setup(second)
  const gated = gatedRunner(runner, ({ args }) => args.includes('push'))
  const syncer = new ForgeGit({ getAccount: () => null, getToken: () => null }, gated)
  writeFileSync(join(first, 'local.txt'), 'Keep local work')
  const syncing = syncer.sync(first, validate)
  let local = '', remote = ''
  try {
    expect(await Promise.race([gated.reached.then(() => true), syncing.then(() => false)])).toBe(true)
    local = gitIn(first, 'rev-parse', 'HEAD').trim()
    writeFileSync(join(second, 'remote.txt'), 'Keep peer work')
    gitIn(second, 'add', 'remote.txt')
    gitIn(second, 'commit', '-m', 'Peer publishes while the first push waits')
    gitIn(second, 'push', bare, 'main')
    remote = gitIn(second, 'rev-parse', 'HEAD').trim()
  } finally { gated.release() }
  await expect(syncing).rejects.toThrow(/rejected|fetch first/i)
  expect(gitIn(first, 'rev-parse', 'HEAD').trim()).toBe(local)
  expect(gitIn(bare, 'rev-parse', 'main').trim()).toBe(remote)
  await client.sync(first, validate)
  expect(gitIn(bare, 'rev-list', '--parents', '-n', '1', 'main').trim().split(' ').slice(1)).toEqual([local, remote])
  expect(gitIn(bare, 'show', 'main:local.txt')).toBe('Keep local work')
  expect(gitIn(bare, 'show', 'main:remote.txt')).toBe('Keep peer work')
})

it('publishes only the inspected commit when HEAD changes before Git starts the push', async () => {
  const { bare, first, client, runner } = repositoryPair()
  createForge(first, 'tester')
  await client.sync(first, async () => undefined)
  let validated = false
  const gated = gatedRunner(runner, ({ args }) => validated && args.includes('push'))
  const syncer = new ForgeGit({ getAccount: () => null, getToken: () => null }, gated)
  const syncing = syncer.sync(first, async () => {
    writeFileSync(join(first, 'inspected.txt'), 'Ready for publication')
    validated = true
  })
  let inspected = ''
  try {
    expect(await Promise.race([gated.reached.then(() => true), syncing.then(() => false)])).toBe(true)
    inspected = gitIn(first, 'rev-parse', 'HEAD').trim()
    writeFileSync(join(first, 'late.txt'), 'Concurrent local work')
    gitIn(first, 'add', 'late.txt')
    gitIn(first, 'commit', '-m', 'Concurrent local commit')
  } finally { gated.release() }
  await syncing
  expect(gitIn(bare, 'rev-parse', 'main').trim()).toBe(inspected)
  expect(gitIn(first, 'show', 'HEAD:late.txt')).toBe('Concurrent local work')
  expect(gitIn(bare, 'ls-tree', 'main', 'late.txt')).toBe('')
})

function pending<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(settle => { resolve = settle })
  return { promise, resolve }
}

/** The commit origin's main names, read from the bare repository as a peer's `git ls-remote` would see it. */
function remoteMain(bare: string): string {
  return gitIn(bare, 'ls-remote', bare, 'refs/heads/main').trim().split(/\s+/)[0] ?? ''
}

it('publishes its own committed change before a validation that has not finished, and once only', async () => {
  const { bare, first, client, runner } = repositoryPair()
  createForge(first, 'tester')
  await client.sync(first, async () => undefined)
  writeFileSync(join(first, 'card.json'), '{"title":"Made while members are busy"}')
  const pushes: string[] = []
  const phases: string[] = []
  const syncer = new ForgeGit({ getAccount: () => null, getToken: () => null }, {
    run: request => {
      if (request.args.includes('push')) pushes.push(request.args.at(-1) ?? '')
      return runner.run(request)
    }
  })
  const validating = pending<void>(), reconciled = pending<void>()
  let atValidation = ''
  const syncing = syncer.sync(first, async () => {
    atValidation = remoteMain(bare)
    validating.resolve()
    await reconciled.promise
  }, { onPhase: phase => { phases.push(phase) } })
  await validating.promise
  const committed = gitIn(first, 'rev-parse', 'HEAD').trim()
  expect(atValidation).toBe(committed)
  expect(gitIn(bare, 'show', 'main:card.json')).toBe('{"title":"Made while members are busy"}')
  reconciled.resolve()
  await syncing
  expect(pushes).toEqual([committed + ':refs/heads/main'])
  expect(phases).toEqual(['commit', 'merge', 'push', 'validate', 'commit'])
})

it("publishes a merge of a peer's history only after validation accepts it", async () => {
  const { root, bare, first, second, client, setup } = repositoryPair()
  createForge(first, 'tester')
  await client.sync(first, async () => undefined)
  gitIn(root, 'clone', bare, second)
  setup(second)
  writeFileSync(join(second, 'peer.txt'), 'Peer work')
  await client.sync(second, async () => undefined)
  const peer = remoteMain(bare)
  writeFileSync(join(first, 'local.txt'), 'Local work')
  const phases: string[] = []
  let atValidation = ''
  await client.sync(first, async () => { atValidation = remoteMain(bare) }, { onPhase: phase => { phases.push(phase) } })
  expect(atValidation).toBe(peer)
  expect(phases).toEqual(['commit', 'merge', 'validate', 'commit', 'push'])
  expect(remoteMain(bare)).toBe(gitIn(first, 'rev-parse', 'HEAD').trim())
  expect(gitIn(bare, 'show', 'main:local.txt')).toBe('Local work')
  expect(gitIn(bare, 'show', 'main:peer.txt')).toBe('Peer work')
})

it('rejects machine-private outgoing history before opening a merge for a resolver', async () => {
  const { root, bare, first, second, client, setup } = repositoryPair()
  createForge(first, 'tester')
  writeFileSync(join(first, 'README.md'), 'Originally shared\n')
  await client.sync(first, async () => undefined)
  gitIn(root, 'clone', bare, second)
  setup(second)
  writeFileSync(join(second, 'README.md'), 'Peer main\n')
  await client.sync(second, async () => undefined)
  const published = gitIn(bare, 'rev-parse', 'main')

  const privatePath = '.darkmechanicus/local/fixture.txt'
  mkdirSync(join(first, '.darkmechanicus', 'local'), { recursive: true })
  writeFileSync(join(first, privatePath), 'Disposable private fixture')
  gitIn(first, 'add', '-f', privatePath)
  gitIn(first, 'commit', '-m', 'Accidentally commit nonportable test data')
  gitIn(first, 'rm', privatePath)
  gitIn(first, 'commit', '-m', 'Remove fixture from current tree only')
  writeFileSync(join(first, 'README.md'), 'Unpublished local edit\n')
  await expect(client.sync(first, async () => undefined)).rejects.toThrow('machine-private')
  expect(gitIn(first, 'ls-files', '-u')).toBe('')
  expect(gitIn(first, 'show', 'HEAD:README.md')).toBe('Unpublished local edit\n')
  expect(gitIn(bare, 'rev-parse', 'main')).toBe(published)
})

it('recovers a world branch onto main without losing either branch or publishing an extra branch', async () => {
  const { bare, first, client } = repositoryPair()
  createForge(first, 'tester')
  await client.sync(first, async () => undefined)
  gitIn(first, 'switch', '-c', 'accidental')
  writeFileSync(join(first, 'branch.txt'), 'Committed branch work')
  gitIn(first, 'add', 'branch.txt')
  gitIn(first, 'commit', '-m', 'Preserve branch work')
  const preserved = gitIn(first, 'rev-parse', 'HEAD').trim()
  writeFileSync(join(first, 'uncommitted.txt'), 'Pending portable work')
  await client.sync(first, async () => undefined)
  expect(gitIn(first, 'branch', '--show-current').trim()).toBe('main')
  expect(gitIn(first, 'merge-base', '--is-ancestor', preserved, 'main')).toBe('')
  expect(readFileSync(join(first, 'branch.txt'), 'utf8')).toBe('Committed branch work')
  expect(readFileSync(join(first, 'uncommitted.txt'), 'utf8')).toBe('Pending portable work')
  expect(gitIn(bare, 'for-each-ref', '--format=%(refname)', 'refs/heads').trim()).toBe('refs/heads/main')
  expect(gitIn(bare, 'rev-parse', 'main').trim()).toBe(gitIn(first, 'rev-parse', 'HEAD').trim())
})

it.each(['missing-main', 'detached'])('recovers %s onto main while retaining its committed tree', async mode => {
  const { bare, first, client } = repositoryPair()
  createForge(first, 'tester')
  if (mode === 'missing-main') gitIn(first, 'symbolic-ref', 'HEAD', 'refs/heads/old-default')
  else {
    await client.sync(first, async () => undefined)
    gitIn(first, 'checkout', '--detach')
  }
  writeFileSync(join(first, 'retained.txt'), 'Keep this content')
  await client.sync(first, async () => undefined)
  expect(gitIn(first, 'branch', '--show-current').trim()).toBe('main')
  expect(gitIn(bare, 'show', 'main:retained.txt')).toBe('Keep this content')
})

it('leaves branch-recovery conflicts on main without pushing or losing the preserved branch', async () => {
  const { bare, first, client } = repositoryPair()
  createForge(first, 'tester')
  writeFileSync(join(first, 'README.md'), 'Base\n')
  await client.sync(first, async () => undefined)
  gitIn(first, 'branch', 'accidental')
  writeFileSync(join(first, 'README.md'), 'Main work\n')
  gitIn(first, 'commit', '-am', 'Main work')
  const main = gitIn(first, 'rev-parse', 'HEAD').trim()
  gitIn(first, 'switch', 'accidental')
  writeFileSync(join(first, 'README.md'), 'Branch work\n')
  const published = gitIn(bare, 'rev-parse', 'main')
  await expect(client.sync(first, async () => undefined)).rejects.toThrow()
  expect(gitIn(first, 'branch', '--show-current').trim()).toBe('main')
  expect(gitIn(first, 'rev-parse', 'HEAD').trim()).toBe(main)
  expect(gitIn(first, 'show', 'accidental:README.md')).toBe('Branch work\n')
  expect(gitIn(first, 'ls-files', '-u')).toContain('README.md')
  expect(gitIn(bare, 'rev-parse', 'main')).toBe(published)
})

it.each(['nested-root', 'directory-manifest'] as const)('refuses unsafe main recovery for %s without committing, switching or publishing', async invalid => {
  const { first, bare, client } = repositoryPair()
  createForge(first, 'tester')
  await client.sync(first, async () => undefined)
  gitIn(first, 'switch', '-c', 'preserve-work')
  writeFileSync(join(first, 'pending.txt'), 'Keep pending work')
  let target = first
  if (invalid === 'nested-root') {
    target = join(first, 'Nested')
    mkdirSync(target)
    createForge(target, 'tester')
  } else {
    renameSync(join(first, 'forge-world.json'), join(first, 'original-manifest.json'))
    mkdirSync(join(first, 'forge-world.json'))
  }
  const before = [gitIn(first, 'rev-parse', 'HEAD'), gitIn(first, 'ls-files', '--stage'), gitIn(first, 'status', '--porcelain')]
  await expect(client.ensureMain(target)).rejects.toThrow(invalid === 'nested-root' ? 'must be the root' : 'Invalid Forge World manifest')
  expect(gitIn(first, 'branch', '--show-current').trim()).toBe('preserve-work')
  expect([gitIn(first, 'rev-parse', 'HEAD'), gitIn(first, 'ls-files', '--stage'), gitIn(first, 'status', '--porcelain')]).toEqual(before)
  expect(gitIn(bare, 'rev-parse', 'main')).toBe(before[0])
})

it('finishes an ours-only resolved merge even when its staged tree is unchanged, preserving remote ancestry', async () => {
  const { root, bare, first, second, client, setup } = repositoryPair()
  createForge(first, 'tester')
  writeFileSync(join(first, 'README.md'), 'Base\n')
  await client.sync(first, async () => undefined)
  gitIn(root, 'clone', bare, second)
  setup(second)
  writeFileSync(join(second, 'README.md'), 'Remote\n')
  await client.sync(second, async () => undefined)
  const remote = gitIn(second, 'rev-parse', 'HEAD').trim()
  writeFileSync(join(first, 'README.md'), 'Local\n')
  await expect(client.sync(first, async () => undefined)).rejects.toThrow()
  // The conflict stays staged: a sync refuses it before staging anything over it.
  await expect(client.sync(first, async () => undefined)).rejects.toThrow('unresolved merge')
  gitIn(first, 'checkout', '--ours', 'README.md')
  gitIn(first, 'add', 'README.md')
  expect(gitIn(first, 'diff', '--cached', '--name-only')).toBe('')
  await client.sync(first, async () => undefined)
  expect(gitIn(first, 'merge-base', '--is-ancestor', remote, 'main')).toBe('')
  expect(gitIn(bare, 'rev-parse', 'main').trim()).toBe(gitIn(first, 'rev-parse', 'HEAD').trim())
  expect(gitIn(bare, 'show', 'main:README.md')).toBe('Local\n')
})

it('inspects each commit tree once in a sync that commits and merges', async () => {
  const { first, client, runner } = repositoryPair()
  createForge(first, 'tester')
  await client.sync(first, async () => undefined)
  const published = gitIn(first, 'rev-parse', 'HEAD').trim()
  writeFileSync(join(first, 'README.md'), 'Next\n')
  const trees: string[] = []
  const counting = new ForgeGit({ getAccount: () => null, getToken: () => null }, {
    run: request => {
      if (request.args.includes('ls-tree')) trees.push(request.args.at(-1) ?? '')
      return runner.run(request)
    }
  })
  await counting.sync(first, async () => undefined)
  const committed = gitIn(first, 'rev-parse', 'HEAD').trim()
  expect(trees).toEqual([published, committed])
})

/** The `-c` settings a git invocation carries before its subcommand. */
function settingsBefore(args: readonly string[], subcommand: string): string[] {
  return args.slice(0, args.indexOf(subcommand)).flatMap((arg, at, before) => arg === '-c' ? [before[at + 1] ?? ''] : [])
}

it('runs every local and network command with git maintenance kept inside it, set on the command line only', async () => {
  const seen: (readonly string[])[] = []
  const client = new ForgeGit({ getAccount: () => null, getToken: () => null }, {
    run: async request => { seen.push(request.args); return { code: 0, stdout: '', stderr: '' } }
  })
  await client.run('/repo', ['commit', '-m', 'Sync'])
  await client.run('/repo', ['push', 'https://github.com/tester/tickets.git', 'main'], 'https://github.com/tester/tickets.git')
  expect(FORGE_GIT_MAINTENANCE).toEqual(['-c', 'maintenance.autoDetach=false', '-c', 'gc.autoDetach=false'])
  expect(seen.map((args, at) => settingsBefore(args, at === 0 ? 'commit' : 'push'))).toEqual([0, 1].map(() =>
    expect.arrayContaining(['maintenance.autoDetach=false', 'gc.autoDetach=false'])))
})

it('finishes the automatic repack a commit starts before the command returns, and writes no setting to the config', async () => {
  const scratch = scratchDir('forge-git-maintenance-')
  cleanups.push(scratch.cleanup)
  const root = scratch.path
  gitIn(root, 'init', '-q', '--initial-branch=main')
  gitIn(root, 'config', 'user.email', 'forge@example.test')
  gitIn(root, 'config', 'user.name', 'Forge Test')
  for (const name of ['one', 'two']) {
    writeFileSync(join(root, name + '.txt'), name + '\n')
    gitIn(root, 'add', '--', name + '.txt')
    gitIn(root, 'commit', '-q', '-m', name)
    gitIn(root, 'repack', '-q', '-d')
  }
  // Two packs over a limit of one: the next commit's automatic maintenance repacks them into one.
  gitIn(root, 'config', 'maintenance.auto', 'true')
  gitIn(root, 'config', 'gc.autoPackLimit', '1')
  const config = readFileSync(join(root, '.git', 'config'), 'utf8')
  const packs = () => readdirSync(join(root, '.git', 'objects', 'pack')).filter(name => name.endsWith('.pack')).length
  expect(packs()).toBe(2)
  writeFileSync(join(root, 'three.txt'), 'three\n')
  gitIn(root, 'add', '--', 'three.txt')
  await new ForgeGit({ getAccount: () => null, getToken: () => null }).run(root, ['commit', '-q', '-m', 'three'])
  expect(packs()).toBe(1)
  expect(readFileSync(join(root, '.git', 'config'), 'utf8')).toBe(config)
})
