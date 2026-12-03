/** Temp-repository harness for Workspace integration tests. Not shipped. */
import { cpSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nodeFs } from '../core/repo/nodeFs'
import type { FsAdapter, GitAdapter, GitHead } from '../core/repo/types'
import { openWorkspace, type OpenWorkspaceOptions, type Workspace } from '../core/workspace'
import type { SessionRole } from '../shared/domain/views'
import { releaseScratch, trackHandle } from './scratchHandles'
import { createSequentialIds, createTestClock, type TestClock } from './testContext'

interface FakeGit extends GitAdapter {
  setHead(head: GitHead | null): void
}

export function createFakeGit(initial: GitHead | null): FakeGit {
  let head = initial
  return {
    head: () => head,
    setHead: (next) => {
      head = next
    },
    indexStamp: () => null,
    countUncommitted: async () => 0,
    listLocalBranches: async () => [],
    listWorktrees: async () => [],
    listFiles: async () => [],
    showFile: async () => null,
    isAncestor: async () => null,
    isAncestorSync: () => null,
    commitParents: async () => null,
    mergeBase: async () => null,
    changedPaths: async () => null,
    diffPaths: () => ({ ok: false, reason: 'git_failed' }),
    statusPaths: () => ({ ok: false, reason: 'git_failed' }),
    branchCommit: () => null,
    resolveCommit: () => ({ status: 'git_failed' })
  }
}

export interface Harness {
  root: string
  /** Dark Mechanicus home directory db-mode sessions store their projects in. */
  homeDir: string
  clock: TestClock
  git: FakeGit
  open(role: SessionRole, options?: OpenOptions): Workspace
  /** Copies tracked records (without local/) into a fresh directory, like a clone; `from` defaults to the harness root. */
  cloneTracked(from?: string): string
  /**
   * Closes every workspace it opened, releasing each database. Removing a scratch folder (`removeScratch`, `cleanup`)
   * closes the workspaces registered inside it first, so a workspace opened on a real repository is released before
   * that repository is removed, whichever cleanup runs first: Windows cannot delete a folder holding an open database.
   */
  closeWorkspaces(): void
  cleanup(): void
}

interface OpenOptions {
  allowSave?: boolean
  root?: string
  /** Forces the storage mode instead of resolving it from the home directory. */
  mode?: OpenWorkspaceOptions['mode']
  /** A grant token, for a `cli` session. */
  grantToken?: string
  /** Replaces the harness's fake Git, e.g. with `createGitAdapter` on a real temporary repository. */
  git?: GitAdapter
  fs?: FsAdapter
  /** Defaults to in-process; stdio sessions search upward for the repository root. */
  transport?: OpenWorkspaceOptions['transport']
  autoReconcile?: boolean
  /** Opens the restricted mailbox-poll mode, as the CLI does for status and wake polls. */
  mailPoll?: boolean
  /** What the session reports about its own build; defaults to an unpackaged test server, and null reports none. */
  serverInfo?: OpenWorkspaceOptions['serverInfo'] | null
  gamedevPackRoot?: OpenWorkspaceOptions['gamedevPackRoot']
  /** Replaces the browser pipe's client, e.g. with a fake that answers each op. */
  browserClient?: OpenWorkspaceOptions['browserClient']
}

interface HarnessEnv {
  root: string
  homeDir: string
  clock: TestClock
  ids: ReturnType<typeof createSequentialIds>
  git: FakeGit
}

/** The real filesystem without fsync: writes, renames and reads behave as in production. */
const UNSYNCED_FS: FsAdapter = { ...nodeFs, fsyncFile: () => undefined }

/**
 * Storage options for any test that opens a workspace itself instead of through the harness: the real filesystem without
 * fsync, and the database with synchronous off. Test folders are thrown away, and a forced sync per write made those
 * tests take seconds on a Windows CI runner.
 */
export const TEST_STORAGE: Pick<OpenWorkspaceOptions, 'fs' | 'databaseSynchronous'> = { fs: UNSYNCED_FS, databaseSynchronous: 'off' }

/** The session's own build: the given one, an unpackaged test server by default, or none for null. */
function serverInfoOf(options: OpenOptions): Pick<OpenWorkspaceOptions, 'serverInfo'> {
  if (options.serverInfo === null) {
    return {}
  }
  return { serverInfo: options.serverInfo ?? { name: 'darkmechanicus-test', version: '0.0.0-test' } }
}

function openOptions(env: HarnessEnv, role: SessionRole, options: OpenOptions): OpenWorkspaceOptions {
  return {
    repoRoot: options.root ?? env.root,
    role,
    label: `${role} session`,
    transport: options.transport ?? 'in_process',
    allowSave: options.allowSave ?? true,
    homeDir: env.homeDir,
    ...(options.mode === undefined ? {} : { mode: options.mode }),
    ...(options.grantToken === undefined ? {} : { grantToken: options.grantToken }),
    clock: env.clock,
    ids: env.ids,
    git: options.git ?? env.git,
    // Harness folders are thrown away, so nothing here needs to reach the disk before a call returns. Forcing it (a
    // file fsync per tracked write, a WAL sync per commit) made a workspace test take seconds on a Windows CI runner
    // instead of milliseconds. Durability has its own tests: database.test.ts, nodeFs.test.ts and finalizer.test.ts.
    ...TEST_STORAGE,
    ...(options.fs ? { fs: options.fs } : {}),
    ...(options.autoReconcile === undefined ? {} : { autoReconcile: options.autoReconcile }),
    ...(options.mailPoll === undefined ? {} : { mailPoll: options.mailPoll }),
    gamedevPackRoot: options.gamedevPackRoot,
    ...serverInfoOf(options)
  }
}

export function createHarness(): Harness {
  // Canonical, like the paths the desktop registry and the MCP entry point hand the workspace.
  const dirs = [
    realpathSync.native(mkdtempSync(join(tmpdir(), 'dm-ws-'))),
    realpathSync.native(mkdtempSync(join(tmpdir(), 'dm-home-')))
  ]
  const env: HarnessEnv = {
    root: dirs[0] ?? '',
    homeDir: dirs[1] ?? '',
    clock: createTestClock('2026-03-01T10:00:00.000Z'),
    ids: createSequentialIds(),
    git: createFakeGit({ branch: 'main', commit: 'a'.repeat(40), detached: false })
  }
  const { root, homeDir, clock, git } = env
  const workspaces: { close(): void }[] = []
  return {
    root,
    homeDir,
    clock,
    git,
    open(role, options = {}) {
      const extra = { ...(options.browserClient && { browserClient: options.browserClient }) }
      const opened = { ...openOptions(env, role, options), ...extra }
      const workspace = openWorkspace(opened)
      workspaces.push(trackHandle(`${role} workspace on ${opened.repoRoot}`, [opened.repoRoot, homeDir], () => workspace.close()))
      return workspace
    },
    cloneTracked(from = root) {
      const target = mkdtempSync(join(tmpdir(), 'dm-clone-'))
      dirs.push(target)
      cpSync(join(from, '.darkmechanicus'), join(target, '.darkmechanicus'), {
        recursive: true,
        filter: (source) => !source.includes(`${join('.darkmechanicus', 'local')}`)
      })
      return target
    },
    closeWorkspaces() {
      for (const workspace of workspaces) {
        workspace.close()
      }
    },
    cleanup() {
      this.closeWorkspaces()
      for (const dir of dirs) {
        releaseScratch(dir)
        rmSync(dir, { recursive: true, force: true })
      }
    }
  }
}
