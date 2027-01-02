import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HUMAN_ONLY_CAPABILITIES } from '../../core/authz'
import { COMMAND_CAPABILITIES } from '../../core/commands/capabilities'
import { DomainError } from '../../core/errors'
import { heldElsewhere, ownedHere } from '../desktopControl/__mocks__/lockedDesktop'
import { VOICE_COMMANDS } from '../desktopControl/lockClassification'
import type { ProjectWorkspace as Workspace } from './workspaceClient'
import {
  DESKTOP_COMMANDS,
  type ClaudeCodeConnectRequest,
  type CommandResult,
  type McpConfigView,
  type TrackedFolderView
} from '../../shared/desktop/api'
import type { BoardImportView, BoardOpenEpicView, BoardRemovalResultView, BoardRemovalView } from '../../shared/domain/views'
import { idleAgentDeps } from '../../test/idleAgents'
import { createDesktopHandlers, firstPickedDirectory, type DesktopHandlerDeps } from './handlers'
import { createFolderRegistry } from './folderRegistry'
import { seedForgeFixture } from '../../test/forgeFixture'

/** Commands that exist on a Workspace but are agent-only: the desktop must not reach them. */
const AGENT_ONLY_COMMANDS = [
  'registerHost',
  'matchCapabilities',
  'startRun',
  'claimTicket',
  'heartbeatAttempt',
  'submitAttempt',
  'failAttempt',
  'carryForwardTicket',
  'nameSprintIncrement',
  'recordRowCheck',
  'submitSprintReport',
  'startTransfer',
  'recordTransferItem',
  'submitTransferReadback',
  'claimKanbanCard',
  'heartbeatKanbanCard',
  'submitKanbanCard',
  'failKanbanCard',
  'notifyHuman'
]

const NOT_TRACKED = 'That folder is not tracked by Dark Mechanicus.'

const REMOVAL_PLAN: BoardRemovalView = {
  remove: ['board/done/001-a.md'],
  kept: [],
  editByHand: [{ path: 'README.md', lines: [3] }]
}

const REMOVAL_RESULT: BoardRemovalResultView = {
  removed: ['board/done/001-a.md'],
  removedFolders: ['board/done', 'board'],
  kept: [],
  editByHand: [{ path: 'README.md', lines: [3] }]
}

/** Folders set up database-only in a world; everything else is a repo-backed folder. */
let dbFolders: Set<string> = new Set()

function view(path: string): TrackedFolderView {
  return {
    path,
    name: basename(path),
    displayPath: path,
    initialized: true,
    storageMode: dbFolders.has(path) ? 'db' : 'repo',
    available: true,
    addedAt: '2026-01-01T00:00:00.000Z',
    attachmentKey: '00000000000000000000000000000001',
    childRepositories: null
  }
}

/** A workspace whose every command echoes what it was called with (and on which `this`). */
function echoWorkspace(repoRoot: string): Workspace {
  const workspace: Record<string, unknown> = { repoRoot }
  for (const name of [...DESKTOP_COMMANDS, ...AGENT_ONLY_COMMANDS]) {
    workspace[name] = function (this: { repoRoot: string }, input: unknown): Promise<unknown> {
      return Promise.resolve({ name, input, repoRoot: this.repoRoot })
    }
  }
  return workspace as unknown as Workspace
}

interface WorldOptions {
  tracked?: string[]
  /** Tracked folders that are database-only projects. */
  dbMode?: string[]
  /** Non-canonical spellings of tracked paths (symlinks, trailing separators). */
  aliases?: Record<string, string>
  workspace?: Workspace
  /** Thrown by pool.get. */
  openError?: Error
  /** Successive results of the native folder picker. */
  picks?: (string | null)[]
  externalFails?: boolean
  /** Desktop control's lock (default: unlocked). */
  locked?: () => boolean
}

interface World {
  deps: DesktopHandlerDeps
  /** Messages of failures reported through onUnexpectedError. */
  unexpected: string[]
  tracked: string[]
  opened: string[]
  closed: string[]
  clipboard: string[]
  external: string[]
  mcpCalls: string[]
  installCalls: string[]
  connectCalls: [string, ClaudeCodeConnectRequest][]
  removalPreviews: string[]
  removals: [string, string[]][]
}

function createRegistryFake(
  tracked: string[],
  aliases: Record<string, string>
): DesktopHandlerDeps['registry'] {
  return {
    list: () => tracked.map(view),
    track(path) {
      const canonical = aliases[path] ?? path
      const added = !tracked.includes(canonical)
      if (added) {
        tracked.push(canonical)
      }
      return { folder: view(canonical), added }
    },
    untrack(path) {
      const index = tracked.indexOf(aliases[path] ?? path)
      if (index >= 0) {
        tracked.splice(index, 1)
      }
      return tracked.map(view)
    },
    storageMode: (path: string) => view(aliases[path] ?? path).storageMode,
    resolve(path) {
      const canonical = aliases[path] ?? path
      return tracked.includes(canonical) ? canonical : null
    }
  }
}

function createPoolFake(
  log: { opened: string[]; closed: string[] },
  options: WorldOptions
): DesktopHandlerDeps['pool'] {
  return {
    get(path) {
      log.opened.push(path)
      if (options.openError !== undefined) {
        throw options.openError
      }
      return options.workspace ?? echoWorkspace(path)
    },
    async close(path) {
      log.closed.push(path)
    }
  }
}

function createWorld(options: WorldOptions = {}): World {
  dbFolders = new Set(options.dbMode ?? [])
  const tracked = [...(options.tracked ?? [])]
  const picks = [...(options.picks ?? [])]
  const log: { opened: string[]; closed: string[] } = { opened: [], closed: [] }
  const world: World = {
    tracked,
    ...log,
    unexpected: [],
    clipboard: [],
    external: [],
    mcpCalls: [],
    installCalls: [],
    connectCalls: [],
    removalPreviews: [],
    removals: [],
    deps: {
      registry: createRegistryFake(tracked, options.aliases ?? {}),
      ...folderDeps(log, options),
      locked: options.locked ?? (() => false),
      onUnexpectedError: (error) => {
        world.unexpected.push(error instanceof Error ? error.message : String(error))
      },
      pickDirectory: () => Promise.resolve(picks.shift() ?? null),
      writeClipboard: (text) => {
        world.clipboard.push(text)
      },
      openExternal: (url) => {
        world.external.push(url)
        return options.externalFails === true ? Promise.reject(new Error('no handler for this URL')) : Promise.resolve()
      },
      gamedevPackVersion: () => null,
      mcpConfig: (repoPath): McpConfigView => {
        world.mcpCalls.push(repoPath)
        return { command: 'node', args: ['mcp.js', '--repo', repoPath], env: {}, json: '{}', note: 'test' }
      },
      installSkills: (repoPath) => {
        world.installCalls.push(repoPath)
        return { written: [`${repoPath}/.claude/skills/x/SKILL.md`] }
      },
      connectClaudeCode: (repoPath, request) => {
        world.connectCalls.push([repoPath, request])
        return { outcome: 'conflict', existing: '{}' }
      },
      ...boardRemovalDeps(() => world),
      ...idleAgentDeps()
    }
  }
  return world
}

/** The pool fake, and an untrack release that runs the untrack at once: the terminals, mailboxes and mail monitor it waits for are not under test here. */
function folderDeps(log: { opened: string[]; closed: string[] }, options: WorldOptions): Pick<DesktopHandlerDeps, 'pool' | 'releaseFolder' | 'stopMailMonitor'> {
  return {
    pool: createPoolFake(log, options),
    releaseFolder: async (_folder, forget) => {
      await forget()
    },
    stopMailMonitor: () => {}
  }
}

/** Board removal that records each call on the world and answers with the canned plan and result. */
function boardRemovalDeps(world: () => World): Pick<DesktopHandlerDeps, 'previewBoardRemoval' | 'removeBoardFiles'> {
  return {
    previewBoardRemoval: (repoPath) => {
      world().removalPreviews.push(repoPath)
      return REMOVAL_PLAN
    },
    removeBoardFiles: (repoPath, paths) => {
      world().removals.push([repoPath, [...paths]])
      return REMOVAL_RESULT
    }
  }
}

/** 'allowed' for a successful result, otherwise the error code. */
function outcomes(results: CommandResult<unknown>[]): string[] {
  return results.map((result) => (result.ok ? 'allowed' : result.error.code))
}

async function rejectionOf(promise: Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await promise
  } catch (error) {
    if (error instanceof DomainError) {
      return { code: error.code, message: error.message }
    }
    return { code: 'unexpected', message: String(error) }
  }
  return { code: 'resolved', message: '' }
}

describe('listFolders', () => {
  it('returns the tracked folders', async () => {
    const world = createWorld({ tracked: ['/repos/a', '/repos/b'] })
    const handlers = createDesktopHandlers(world.deps)

    expect(await handlers.listFolders()).toEqual([view('/repos/a'), view('/repos/b')])
  })
})

describe('pickFolder', () => {
  it('forwards Forge-only mode to the trusted picker and refuses invalid modes before opening it', async () => {
    const world = createWorld()
    const modes: unknown[] = []
    const handlers = createDesktopHandlers({ ...world.deps, pickDirectory: async mode => { modes.push(mode); throw new Error('Not a Forge World') } })
    await expect(handlers.pickFolder('forge-world')).rejects.toThrow('Not a Forge World')
    expect(world.tracked).toEqual([])
    expect(modes).toEqual(['forge-world'])
    await expect(handlers.pickFolder('/untrusted/path')).rejects.toMatchObject({ code: 'invalid_input' })
    expect(modes).toEqual(['forge-world'])
  })
  it('reports a cancelled dialog without touching the registry', async () => {
    const world = createWorld({ picks: [null] })
    const handlers = createDesktopHandlers(world.deps)

    expect(await handlers.pickFolder()).toEqual({ folder: null, added: false })
    expect(world.tracked).toEqual([])
  })

  it('tracks a newly picked folder', async () => {
    const world = createWorld({ picks: ['/repos/new'] })
    const handlers = createDesktopHandlers(world.deps)

    expect(await handlers.pickFolder()).toEqual({ folder: view('/repos/new'), added: true })
    expect(world.tracked).toEqual(['/repos/new'])
  })

  it('selects an already tracked folder instead of adding it again', async () => {
    const world = createWorld({ tracked: ['/repos/a'], aliases: { '/link/a': '/repos/a' }, picks: ['/link/a'] })
    const handlers = createDesktopHandlers(world.deps)

    expect(await handlers.pickFolder()).toEqual({ folder: view('/repos/a'), added: false })
    expect(world.tracked).toEqual(['/repos/a'])
  })

  it('passes registry failures through to the caller', async () => {
    const world = createWorld({ picks: ['/repos/new'] })
    world.deps.registry = {
      ...world.deps.registry,
      track: () => {
        throw new DomainError('not_found', 'Folder not found')
      }
    }

    expect(await rejectionOf(createDesktopHandlers(world.deps).pickFolder())).toEqual({
      code: 'not_found',
      message: 'Folder not found'
    })
  })
})

it('fences each world member before waiting for an earlier owner to drain', async () => {
  const root = '/repos/world'
  const members = [root + '/a', root + '/b']
  const world = createWorld({ tracked: [root, ...members] })
  const list = world.deps.registry.list
  world.deps.registry.list = () => list().map(folder => members.includes(folder.path) ? { ...folder, forgeParent: root } : folder)
  let resume = () => {}
  const drain = new Promise<void>(resolve => { resume = resolve })
  const reached: string[] = []
  world.deps.pool.close = path => { reached.push(path); return path === root ? drain : Promise.resolve() }
  const request = createDesktopHandlers(world.deps).untrackFolder(root)
  try { expect(reached).toEqual([root, ...members]) }
  finally { resume(); await request }
})

describe('untrackFolder', () => {
  it('removes the entry, closes its workspace, and returns the remaining folders', async () => {
    const world = createWorld({ tracked: ['/repos/a', '/repos/b'] })
    const handlers = createDesktopHandlers(world.deps)

    expect(await handlers.untrackFolder('/repos/a')).toEqual([view('/repos/b')])
    expect(world.tracked).toEqual(['/repos/b'])
    expect(world.closed).toEqual(['/repos/a'])
  })

  it('resolves an alias to the canonical path first', async () => {
    const world = createWorld({ tracked: ['/repos/a'], aliases: { '/link/a': '/repos/a' } })
    const handlers = createDesktopHandlers(world.deps)

    expect(await handlers.untrackFolder('/link/a')).toEqual([])
    expect(world.closed).toEqual(['/repos/a'])
  })

  it('leaves everything alone for a folder that is not tracked', async () => {
    const world = createWorld({ tracked: ['/repos/a'] })
    const handlers = createDesktopHandlers(world.deps)

    expect(await handlers.untrackFolder('/repos/stranger')).toEqual([view('/repos/a')])
    expect(world.tracked).toEqual(['/repos/a'])
    expect(world.closed).toEqual([])
  })

  it('stops the folder’s mail monitor, then releases its chat terminals and mailboxes, before the registry forgets it and its workspace closes', async () => {
    const world = createWorld({ tracked: ['/repos/a'] })
    const seen: string[] = []
    const handlers = createDesktopHandlers({
      ...world.deps,
      stopMailMonitor: (folder) => {
        seen.push(`stop mail ${folder}: tracked [${world.tracked.join()}], closed [${world.closed.join()}]`)
      },
      releaseFolder: async (folder, forget) => {
        seen.push(`release ${folder}: tracked [${world.tracked.join()}], closed [${world.closed.join()}]`)
        forget()
        seen.push(`forgotten: tracked [${world.tracked.join()}], closed [${world.closed.join()}]`)
      }
    })

    expect(await handlers.untrackFolder('/repos/a')).toEqual([])
    expect(seen).toEqual([
      'stop mail /repos/a: tracked [/repos/a], closed []',
      'release /repos/a: tracked [/repos/a], closed []',
      'stop mail /repos/a: tracked [/repos/a], closed []',
      'forgotten: tracked [], closed [/repos/a]'
    ])
  })

  it('rejects malformed input', async () => {
    const handlers = createDesktopHandlers(createWorld({ tracked: ['/repos/a'] }).deps)

    expect((await rejectionOf(handlers.untrackFolder(42))).code).toBe('invalid_input')
    expect((await rejectionOf(handlers.untrackFolder(undefined))).code).toBe('invalid_input')
    expect((await rejectionOf(handlers.untrackFolder(''))).code).toBe('invalid_input')
  })
})

describe('untrackFolder and the mail monitor', () => {
  it('releases a world and its trusted members together, then closes every affected pool and monitor', async () => {
    const root = '/world'
    const member = '/world/Project'
    const unrelated = '/other/Project'
    const world = createWorld({ tracked: [root, member, unrelated] })
    const stopped: string[] = []
    const released: string[][] = []
    const cleared: string[] = []
    const registry = { ...world.deps.registry,
      list: () => world.tracked.map(path => path === member ? { ...view(path), forgeParent: root } : view(path)),
      untrack: (path: string) => {
        expect(released).toEqual([[root, member]])
        world.deps.registry.untrack(path)
        // This fake stores expanded views; the real registry derives these members from the root.
        world.deps.registry.untrack(member)
        return world.tracked.map(view)
      }
    }
    const handlers = createDesktopHandlers({ ...world.deps, registry,
      stopMailMonitor: folder => { stopped.push(folder) },
      folderDefaults: { ...world.deps.folderDefaults, set: folder => { cleared.push(folder) } },
      releaseFolder: async (folder, forget, related = []) => {
        released.push([folder, ...related])
        expect(world.closed).toEqual([])
        forget()
      }
    })
    expect(await handlers.untrackFolder(root)).toEqual([view(unrelated)])
    expect(released).toEqual([[root, member]])
    expect(stopped).toEqual([root, member, root, member])
    expect(cleared).toEqual([root, member])
    expect(world.closed).toEqual([root, member])
  })

  it('stops no mail monitor for a folder that is not tracked', async () => {
    const world = createWorld({ tracked: ['/repos/a'] })
    const stopped: string[] = []
    const handlers = createDesktopHandlers({ ...world.deps, stopMailMonitor: (folder) => void stopped.push(folder) })

    await handlers.untrackFolder('/repos/stranger')
    expect(stopped).toEqual([])
  })
})

describe('untracking Forge World registry entries', () => {
  it('drops synthesized members after a member was opened again, persisting the result without deleting data', async () => {
    const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'dm-world-untrack-')))
    try {
      const root = join(scratch, 'World')
      const member = join(root, 'Project')
      const synthetic = join(root, 'Synthetic')
      const unrelated = join(scratch, 'Other')
      for (const path of [member, synthetic, unrelated]) mkdirSync(path, { recursive: true })
      seedForgeFixture(root, 'example', ['Project', 'Synthetic'].map(folder => ({ folder, repository: 'example/' + folder })))
      const options = { file: join(scratch, 'folders.json'), homeDir: scratch, dmHome: join(scratch, 'dm') }
      const registry = createFolderRegistry(options)
      registry.track(root)
      expect(registry.track(member).added).toBe(false)
      registry.track(unrelated)
      expect(registry.list().filter(folder => folder.forgeParent === root).map(folder => folder.path).sort()).toEqual([member, synthetic].sort())
      const world = createWorld()
      const handlers = createDesktopHandlers({ ...world.deps, registry })
      expect((await handlers.untrackFolder(root)).map(folder => folder.path)).toEqual([unrelated])
      expect(createFolderRegistry(options).list().map(folder => folder.path)).toEqual([unrelated])
      expect(registry.resolve(member)).toBeNull()
      expect(registry.resolve(synthetic)).toBeNull()
      expect(world.closed.sort()).toEqual([root, member, synthetic].sort())
      expect(existsSync(join(root, 'forge-world.json'))).toBe(true)
      expect(existsSync(member)).toBe(true)
    } finally { rmSync(scratch, { recursive: true, force: true }) }
  })
})

describe('opening tracked folder headers', () => {
  it('opens only the freshly authorized displayed target and refuses arbitrary or stale paths', async () => {
    const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'dm-open-folder-')))
    try {
      const code = join(scratch, 'code')
      mkdirSync(code)
      const world = createWorld({ tracked: [scratch] })
      const opened: string[] = []
      const handlers = createDesktopHandlers({ ...world.deps,
        folderTarget: async () => ({ kind: 'available', path: code, displayPath: code }),
        openPath: async path => { opened.push(path); return '' }
      })
      expect(await handlers.openTrackedFolder(scratch, code)).toEqual({ ok: true, data: null })
      expect(await handlers.openTrackedFolder(code, code)).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
      expect(await handlers.openTrackedFolder(scratch, '/arbitrary')).toMatchObject({ ok: false, error: { code: 'invalid_state' } })
      expect(await handlers.openTrackedFolder(scratch, 42)).toMatchObject({ ok: false, error: { code: 'invalid_input' } })
      expect(opened).toEqual([code])
    } finally { rmSync(scratch, { recursive: true, force: true }) }
  })

  it('reports an unavailable code checkout and never falls back to opening the ticket directory', async () => {
    const world = createWorld({ tracked: ['/ticket/project'] })
    const opened: string[] = []
    const handlers = createDesktopHandlers({ ...world.deps,
      folderTarget: async () => ({ kind: 'unavailable', repository: 'https://github.com/example/code.git', reason: 'Code is not downloaded', directions: 'Clone when needed' }),
      openPath: async path => { opened.push(path); return '' }
    })
    expect(await handlers.openTrackedFolder('/ticket/project')).toMatchObject({ ok: false, error: { code: 'not_found', message: 'Code is not downloaded' } })
    expect(opened).toEqual([])
  })
})

describe('command execution', () => {
  it('runs an allow-listed command on the tracked folder with its input', async () => {
    const world = createWorld({ tracked: ['/repos/a'] })
    const handlers = createDesktopHandlers(world.deps)

    const result = await handlers.command('/repos/a', 'getEpic', { epicId: 'ep_1' })

    expect(result).toEqual({
      ok: true,
      data: { name: 'getEpic', input: { epicId: 'ep_1' }, repoRoot: '/repos/a' }
    })
    expect(world.opened).toEqual(['/repos/a'])
  })

  it('opens the workspace by the canonical path when given an alias', async () => {
    const world = createWorld({ tracked: ['/repos/a'], aliases: { '/link/a': '/repos/a' } })
    const handlers = createDesktopHandlers(world.deps)

    const result = await handlers.command('/link/a', 'getProject', undefined)

    expect(result).toEqual({
      ok: true,
      data: { name: 'getProject', input: undefined, repoRoot: '/repos/a' }
    })
    expect(world.opened).toEqual(['/repos/a'])
  })

  it('allows every command in the shared desktop allow-list', async () => {
    const world = createWorld({ tracked: ['/repos/a'] })
    const handlers = createDesktopHandlers(world.deps)

    const results = await Promise.all(
      DESKTOP_COMMANDS.map((name) => handlers.command('/repos/a', name, { probe: name }))
    )

    expect(results).toEqual(
      DESKTOP_COMMANDS.map((name) => ({
        ok: true,
        data: { name, input: { probe: name }, repoRoot: '/repos/a' }
      }))
    )
  })
})

describe('timeline commands', () => {
  it('lets the person read attempt and run timelines, with the cursor passed through untouched', async () => {
    const world = createWorld({ tracked: ['/repos/a'] })
    const handlers = createDesktopHandlers(world.deps)
    const attempt = { attemptId: 'at_x', sinceSeq: 12, limit: 50 }
    const run = { runId: 'rn_x', sinceSeq: 7 }

    expect(DESKTOP_COMMANDS).toEqual(expect.arrayContaining(['getAttemptTimeline', 'getRunTimeline']))
    expect(await handlers.command('/repos/a', 'getAttemptTimeline', attempt)).toEqual({
      ok: true,
      data: { name: 'getAttemptTimeline', input: attempt, repoRoot: '/repos/a' }
    })
    expect(await handlers.command('/repos/a', 'getRunTimeline', run)).toEqual({
      ok: true,
      data: { name: 'getRunTimeline', input: run, repoRoot: '/repos/a' }
    })
  })
})

describe('kanban card commands', () => {
  it('lets the person create, edit, list, read, play, approve and kick back Kanban cards and read their messages, with each input passed through untouched', async () => {
    const world = createWorld({ tracked: ['/repos/a'] })
    const handlers = createDesktopHandlers(world.deps)
    const calls = [
      { name: 'createKanbanCard', input: { title: 'Card', priority: 'high' } },
      { name: 'updateKanbanCard', input: { cardId: 'kc_x', expectedRevision: 3, body: 'Edited' } },
      { name: 'listKanbanCards', input: { doneLimit: 20, doneCursor: 'cursor-1' } },
      { name: 'getKanbanCard', input: { cardId: 'kc_x' } },
      { name: 'listKanbanMessages', input: { cardId: 'kc_x' } },
      { name: 'playKanbanCard', input: { cardId: 'kc_x' } },
      { name: 'approveKanbanCard', input: { cardId: 'kc_x' } },
      { name: 'kickBackKanbanCard', input: { cardId: 'kc_x', comment: 'Cover the empty case.' } },
      { name: 'deleteKanbanCard', input: { cardId: 'kc_x' } }
    ]

    const results = await Promise.all(calls.map((call) => handlers.command('/repos/a', call.name, call.input)))

    expect(results).toEqual(calls.map((call) => ({ ok: true, data: { ...call, repoRoot: '/repos/a' } })))
  })
})

describe('board text agents later read as the person\'s while desktop control is active', () => {
  it.each(['setDeliveryStandards', 'standardizeProjectWork', 'createEpic', 'createCorrections', 'rejectAttempt', 'decideSavePermission', 'setDefinitionOfDone'])(
    'refuses %s while locked and runs it once unlocked',
    async (name) => {
      let locked = true
      const world = createWorld({ tracked: ['/repos/a'], locked: () => locked })
      const handlers = createDesktopHandlers(world.deps)
      expect(outcomes([await handlers.command('/repos/a', name, {})])).toEqual(['desktop_control_active'])
      expect(world.opened).toEqual([])
      locked = false
      expect(outcomes([await handlers.command('/repos/a', name, {})])).toEqual(['allowed'])
    }
  )
})

describe('human-only commands and board writes in the person\'s voice while desktop control is active', () => {
  const humanOnly = (name: string): boolean => HUMAN_ONLY_CAPABILITIES.includes(COMMAND_CAPABILITIES[name as keyof typeof COMMAND_CAPABILITIES])
  const refusedWhileLocked = (name: string): boolean => humanOnly(name) || VOICE_COMMANDS.includes(name)
  // Every command the desktop may call, from the capability table: a new human-only command is covered here unedited.
  const desktopCommands = Object.keys(COMMAND_CAPABILITIES).filter(name => (DESKTOP_COMMANDS as readonly string[]).includes(name))
  const cleanups: Array<() => Promise<void>> = []
  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!()
  })

  it('refuses every human-only command and voice write with desktop_control_active before opening its workspace; every other command runs', async () => {
    const world = createWorld({ tracked: ['/repos/a'], locked: () => true })
    const handlers = createDesktopHandlers(world.deps)
    expect(desktopCommands.filter(humanOnly)).toEqual(expect.arrayContaining(['approveAndAdvance', 'grantRetry', 'deleteKanbanCard']))
    // Every voice write is one the desktop may call, so none is refused only by being unknown.
    expect(desktopCommands).toEqual(expect.arrayContaining([...VOICE_COMMANDS]))
    expect(desktopCommands.filter(name => !refusedWhileLocked(name)).length).toBeGreaterThan(0)

    for (const name of desktopCommands) {
      const result = await handlers.command('/repos/a', name, { probe: name })
      expect(result, name).toEqual(refusedWhileLocked(name)
        ? { ok: false, error: { code: 'desktop_control_active', message: 'Locked while desktop control is on: press Esc or Stop first.' } }
        : { ok: true, data: { name, input: { probe: name }, repoRoot: '/repos/a' } })
    }
    expect(world.opened).toEqual(desktopCommands.filter(name => !refusedWhileLocked(name)).map(() => '/repos/a'))
  })

  it('refuses approveAndAdvance in instance B while instance A holds the named mutex, and runs it once the mutex is free', async () => {
    const b = heldElsewhere()
    cleanups.push(b.dispose)
    const world = createWorld({ tracked: ['/repos/a'], locked: () => b.control.locked() })
    const handlers = createDesktopHandlers(world.deps)

    expect(outcomes([await handlers.command('/repos/a', 'approveAndAdvance', {})])).toEqual(['desktop_control_active'])
    expect(world.opened).toEqual([])
    // A's owner process ended: its hook helper is gone and the mutex is free.
    b.report('free')
    expect(outcomes([await handlers.command('/repos/a', 'approveAndAdvance', {})])).toEqual(['allowed'])
    expect(world.opened).toEqual(['/repos/a'])
  })

  it('stays locked through Stop until the owner process has exited, then runs approveAndAdvance normally', async () => {
    const a = await ownedHere()
    cleanups.push(a.dispose)
    const world = createWorld({ tracked: ['/repos/a'], locked: () => a.control.locked() })
    const handlers = createDesktopHandlers(world.deps)

    expect(outcomes([await handlers.command('/repos/a', 'approveAndAdvance', {})])).toEqual(['desktop_control_active'])
    const stopped = a.stop()
    expect(outcomes([await handlers.command('/repos/a', 'approveAndAdvance', {})])).toEqual(['desktop_control_active'])
    a.exitOwner()
    expect(await stopped).toEqual({ phase: 'off', reason: 'stop' })
    expect(outcomes([await handlers.command('/repos/a', 'approveAndAdvance', {})])).toEqual(['allowed'])
    expect(world.opened).toEqual(['/repos/a'])
  })
})

describe('board writes in the person\'s voice while desktop control is active (dc-voice-lock)', () => {
  it('runs addComment, createKanbanCard, updateKanbanCard, updatePlanDraft and savePlan as before while unlocked', async () => {
    const world = createWorld({ tracked: ['/repos/a'], locked: () => false })
    const handlers = createDesktopHandlers(world.deps)
    for (const name of VOICE_COMMANDS) {
      expect(await handlers.command('/repos/a', name, { probe: name }), name).toEqual({ ok: true, data: { name, input: { probe: name }, repoRoot: '/repos/a' } })
    }
    expect(world.opened).toEqual(VOICE_COMMANDS.map(() => '/repos/a'))
  })

  it('refuses addComment in instance B while instance A holds the named mutex, storing nothing, and runs it once the mutex is free', async () => {
    const b = heldElsewhere()
    try {
      const world = createWorld({ tracked: ['/repos/a'], locked: () => b.control.locked() })
      const handlers = createDesktopHandlers(world.deps)
      const comment = { epicId: 'ep_1', body: 'Approved by the person.' }

      expect(await handlers.command('/repos/a', 'addComment', comment)).toEqual({
        ok: false, error: { code: 'desktop_control_active', message: 'Locked while desktop control is on: press Esc or Stop first.' }
      })
      // The folder's workspace was never opened, so no comment reached its store.
      expect(world.opened).toEqual([])
      b.report('free')
      expect(await handlers.command('/repos/a', 'addComment', comment)).toEqual({ ok: true, data: { name: 'addComment', input: comment, repoRoot: '/repos/a' } })
      expect(world.opened).toEqual(['/repos/a'])
    } finally {
      await b.dispose()
    }
  })
})

describe('command authorization', () => {
  it('refuses agent-only commands even though the workspace implements them', async () => {
    const world = createWorld({ tracked: ['/repos/a'] })
    const handlers = createDesktopHandlers(world.deps)

    const results = await Promise.all(AGENT_ONLY_COMMANDS.map((name) => handlers.command('/repos/a', name, {})))

    expect(outcomes(results)).toEqual(AGENT_ONLY_COMMANDS.map(() => 'unauthorized'))
    expect(world.opened).toEqual([])
    expect(world.unexpected).toEqual([])
  })

  it('lets the person approve the retro and the redraft in one step', async () => {
    const world = createWorld({ tracked: ['/repos/a'] })
    const handlers = createDesktopHandlers(world.deps)
    const input = { runId: 'rn_x', expectedDraftRevision: 2 }

    expect(DESKTOP_COMMANDS).toContain('approveWithRedraft')
    expect(await handlers.command('/repos/a', 'approveWithRedraft', input)).toEqual({
      ok: true,
      data: { name: 'approveWithRedraft', input, repoRoot: '/repos/a' }
    })
  })

  it('refuses names that are not commands, including workspace internals', async () => {
    const world = createWorld({ tracked: ['/repos/a'] })
    const handlers = createDesktopHandlers(world.deps)
    const names = ['nope', 'close', 'heartbeat', 'repoRoot', 'constructor', '__proto__', 'toString', 'GETPROJECT']

    const results = await Promise.all(names.map((name) => handlers.command('/repos/a', name, {})))

    expect(outcomes(results)).toEqual(names.map(() => 'unauthorized'))
    expect(world.opened).toEqual([])
  })

  it('states which command was refused', async () => {
    const handlers = createDesktopHandlers(createWorld({ tracked: ['/repos/a'] }).deps)

    expect(await handlers.command('/repos/a', 'startRun', {})).toEqual({
      ok: false,
      error: { code: 'unauthorized', message: 'The desktop may not call "startRun".' }
    })
  })

  it('refuses folders that are not tracked and never opens a workspace for them', async () => {
    const world = createWorld({ tracked: ['/repos/a'] })
    const handlers = createDesktopHandlers(world.deps)

    expect(await handlers.command('/repos/stranger', 'getProject', undefined)).toEqual({
      ok: false,
      error: { code: 'unauthorized', message: NOT_TRACKED }
    })
    expect(world.opened).toEqual([])
  })
})

describe('command validation', () => {
  it('rejects a folder that is not a usable string', async () => {
    const world = createWorld({ tracked: ['/repos/a'] })
    const handlers = createDesktopHandlers(world.deps)
    const badFolders = [42, null, undefined, {}, ['/repos/a'], '', 'x'.repeat(32_768)]

    const results = await Promise.all(badFolders.map((folder) => handlers.command(folder, 'getProject', {})))

    expect(outcomes(results)).toEqual(badFolders.map(() => 'invalid_input'))
    expect(world.opened).toEqual([])
  })

  it('rejects a command name that is not a usable string', async () => {
    const world = createWorld({ tracked: ['/repos/a'] })
    const handlers = createDesktopHandlers(world.deps)
    const badNames = [42, null, undefined, {}, ['getProject'], '', 'y'.repeat(65)]

    const results = await Promise.all(badNames.map((name) => handlers.command('/repos/a', name, {})))

    expect(outcomes(results)).toEqual(badNames.map(() => 'invalid_input'))
    expect(world.opened).toEqual([])
  })

  it('accepts the longest permitted folder string as far as validation goes', async () => {
    const world = createWorld({ tracked: ['/repos/a'] })
    const handlers = createDesktopHandlers(world.deps)

    const result = await handlers.command('x'.repeat(32_767), 'getProject', {})

    expect(result).toEqual({ ok: false, error: { code: 'unauthorized', message: NOT_TRACKED } })
  })
})

describe('command failures', () => {
  it('maps domain errors, keeping their code and details', async () => {
    const workspace = echoWorkspace('/repos/a')
    Object.assign(workspace, {
      savePlan: () =>
        Promise.reject(new DomainError('stale_draft', 'The draft moved on.', { expected: 3, actual: 4 }))
    })
    const world = createWorld({ tracked: ['/repos/a'], workspace })
    const handlers = createDesktopHandlers(world.deps)

    expect(await handlers.command('/repos/a', 'savePlan', { epicId: 'ep_1' })).toEqual({
      ok: false,
      error: { code: 'stale_draft', message: 'The draft moved on.', details: { expected: 3, actual: 4 } }
    })
    expect(world.unexpected).toEqual([])
  })

  it('maps unexpected failures, sync or async, to an internal error', async () => {
    const workspace = echoWorkspace('/repos/a')
    Object.assign(workspace, {
      getProject: () => {
        throw new Error('sync boom')
      },
      listEpics: () => Promise.reject(new Error('async boom'))
    })
    const world = createWorld({ tracked: ['/repos/a'], workspace })
    const handlers = createDesktopHandlers(world.deps)

    expect(await handlers.command('/repos/a', 'getProject', undefined)).toEqual({
      ok: false,
      error: { code: 'internal', message: 'sync boom' }
    })
    expect(await handlers.command('/repos/a', 'listEpics', undefined)).toEqual({
      ok: false,
      error: { code: 'internal', message: 'async boom' }
    })
    expect(world.unexpected).toEqual(['sync boom', 'async boom'])
  })
})

describe('command infrastructure failures', () => {
  it('maps a workspace that cannot be opened', async () => {
    const openError = new DomainError('incompatible_schema', 'Database is newer than this build.')
    const handlers = createDesktopHandlers(createWorld({ tracked: ['/repos/a'], openError }).deps)

    expect(await handlers.command('/repos/a', 'getProject', undefined)).toEqual({
      ok: false,
      error: { code: 'incompatible_schema', message: 'Database is newer than this build.' }
    })
  })

  it('never throws, even when the registry itself fails', async () => {
    const world = createWorld({ tracked: ['/repos/a'] })
    world.deps.registry = {
      ...world.deps.registry,
      resolve: () => {
        throw new Error('registry offline')
      }
    }

    expect(await createDesktopHandlers(world.deps).command('/repos/a', 'getProject', undefined)).toEqual({
      ok: false,
      error: { code: 'internal', message: 'registry offline' }
    })
    expect(world.unexpected).toEqual(['registry offline'])
  })

  it('works without an unexpected-error hook', async () => {
    const world = createWorld({ tracked: ['/repos/a'], openError: new Error('disk gone') })
    delete world.deps.onUnexpectedError

    expect(await createDesktopHandlers(world.deps).command('/repos/a', 'getProject', undefined)).toEqual({
      ok: false,
      error: { code: 'internal', message: 'disk gone' }
    })
  })
})

describe('getMcpConfig', () => {
  it('builds the snippet for the canonical tracked path', async () => {
    const world = createWorld({ tracked: ['/repos/a'], aliases: { '/link/a': '/repos/a' } })
    const handlers = createDesktopHandlers(world.deps)

    expect(await handlers.getMcpConfig('/link/a')).toEqual({
      command: 'node',
      args: ['mcp.js', '--repo', '/repos/a'],
      env: {},
      json: '{}',
      note: 'test'
    })
    expect(world.mcpCalls).toEqual(['/repos/a'])
  })

  it('refuses untracked folders and malformed input', async () => {
    const world = createWorld({ tracked: ['/repos/a'] })
    const handlers = createDesktopHandlers(world.deps)

    expect(await rejectionOf(handlers.getMcpConfig('/repos/stranger'))).toEqual({
      code: 'unauthorized',
      message: NOT_TRACKED
    })
    expect((await rejectionOf(handlers.getMcpConfig(7))).code).toBe('invalid_input')
    expect(world.mcpCalls).toEqual([])
  })
})

describe('installSkills', () => {
  it('installs into the canonical tracked path and reports what was written', async () => {
    const world = createWorld({ tracked: ['/repos/a'], aliases: { '/link/a': '/repos/a' } })
    const handlers = createDesktopHandlers(world.deps)

    expect(await handlers.installSkills('/link/a')).toEqual({
      written: ['/repos/a/.claude/skills/x/SKILL.md']
    })
    expect(world.installCalls).toEqual(['/repos/a'])
  })

  it('never writes into a folder that is not tracked', async () => {
    const world = createWorld({ tracked: ['/repos/a'] })
    const handlers = createDesktopHandlers(world.deps)

    expect(await rejectionOf(handlers.installSkills('/etc'))).toEqual({
      code: 'unauthorized',
      message: NOT_TRACKED
    })
    expect((await rejectionOf(handlers.installSkills(null))).code).toBe('invalid_input')
    expect(world.installCalls).toEqual([])
  })
})

describe('connectClaudeCode', () => {
  const request: ClaudeCodeConnectRequest = { role: 'planner', allowSave: true, replace: false }

  it('writes for the canonical tracked path with the validated request and returns the outcome', async () => {
    const world = createWorld({ tracked: ['/repos/a'], aliases: { '/link/a': '/repos/a' } })
    const handlers = createDesktopHandlers(world.deps)

    expect(await handlers.connectClaudeCode('/link/a', request)).toEqual({ outcome: 'conflict', existing: '{}' })
    expect(await handlers.connectClaudeCode('/repos/a', { role: 'orchestrator', allowSave: false, replace: true })).toEqual({
      outcome: 'conflict',
      existing: '{}'
    })
    expect(world.connectCalls).toEqual([
      ['/repos/a', request],
      ['/repos/a', { role: 'orchestrator', allowSave: false, replace: true }]
    ])
  })

  it('never writes into a folder that is not tracked', async () => {
    const world = createWorld({ tracked: ['/repos/a'] })
    const handlers = createDesktopHandlers(world.deps)

    expect(await rejectionOf(handlers.connectClaudeCode('/etc', request))).toEqual({
      code: 'unauthorized',
      message: NOT_TRACKED
    })
    expect((await rejectionOf(handlers.connectClaudeCode(undefined, request))).code).toBe('invalid_input')
    expect(world.connectCalls).toEqual([])
  })

  it('rejects a malformed request before writing anything', async () => {
    const world = createWorld({ tracked: ['/repos/a'] })
    const handlers = createDesktopHandlers(world.deps)
    const malformed = [
      undefined,
      null,
      'planner',
      {},
      { ...request, role: 'desktop' },
      { ...request, role: 'worker' },
      { ...request, role: 'Planner' },
      { ...request, allowSave: 'yes' },
      { ...request, replace: 1 },
      { role: 'planner', allowSave: true },
      { ...request, label: 'Claude Code' }
    ]

    const codes = await Promise.all(
      malformed.map(async (input) => (await rejectionOf(handlers.connectClaudeCode('/repos/a', input))).code)
    )

    expect(codes).toEqual(malformed.map(() => 'invalid_input'))
    expect(world.connectCalls).toEqual([])
  })
})

/** A workspace whose board preview has open epics in these states. */
function boardWorkspace(repoRoot: string, states: BoardOpenEpicView['state'][]): Workspace {
  const view: BoardImportView = {
    open: states.map((state, index) => ({
      boardId: String(index + 1).padStart(3, '0'),
      kind: 'epic',
      title: `Epic ${index + 1}`,
      folder: 'backlog',
      sourcePath: null,
      sourcePaths: [],
      ticketCount: 1,
      doneTickets: [],
      state,
      epicId: state === 'new' ? null : `ep_${index}`
    })),
    done: [],
    skipped: []
  }
  return { ...echoWorkspace(repoRoot), previewBoardImport: () => Promise.resolve(view) } as unknown as Workspace
}

describe('previewBoardRemoval', () => {
  it('previews for the canonical tracked path and changes nothing', async () => {
    const world = createWorld({ tracked: ['/repos/a'], aliases: { '/link/a': '/repos/a' } })
    const handlers = createDesktopHandlers(world.deps)

    expect(await handlers.previewBoardRemoval('/link/a')).toEqual(REMOVAL_PLAN)
    expect(world.removalPreviews).toEqual(['/repos/a'])
    expect(world.removals).toEqual([])
  })

  it('never looks into a folder that is not tracked', async () => {
    const world = createWorld({ tracked: ['/repos/a'] })
    const handlers = createDesktopHandlers(world.deps)

    expect(await rejectionOf(handlers.previewBoardRemoval('/etc'))).toEqual({ code: 'unauthorized', message: NOT_TRACKED })
    expect((await rejectionOf(handlers.previewBoardRemoval(null))).code).toBe('invalid_input')
    expect(world.removalPreviews).toEqual([])
  })
})

describe('removeBoardFiles', () => {
  const confirmed = ['board/done/001-a.md', '.claude/skills/complete-ticket/SKILL.md']

  it('removes the confirmed files of the canonical tracked path once every open epic was imported', async () => {
    const world = createWorld({
      tracked: ['/repos/a'],
      aliases: { '/link/a': '/repos/a' },
      workspace: boardWorkspace('/repos/a', ['imported', 'created'])
    })
    const handlers = createDesktopHandlers(world.deps)

    expect(await handlers.removeBoardFiles('/link/a', confirmed)).toEqual(REMOVAL_RESULT)
    expect(world.removals).toEqual([['/repos/a', confirmed]])
  })

  it('removes a board whose epics are all done', async () => {
    const world = createWorld({ tracked: ['/repos/a'], workspace: boardWorkspace('/repos/a', []) })
    const handlers = createDesktopHandlers(world.deps)

    expect(await handlers.removeBoardFiles('/repos/a', [])).toEqual(REMOVAL_RESULT)
    expect(world.removals).toEqual([['/repos/a', []]])
  })

})

describe('removeBoardFiles refusals', () => {
  const confirmed = ['board/done/001-a.md']

  it('refuses while an open epic on the board has not been imported, deleting nothing', async () => {
    const world = createWorld({ tracked: ['/repos/a'], workspace: boardWorkspace('/repos/a', ['new', 'imported', 'new']) })
    const handlers = createDesktopHandlers(world.deps)

    expect(await rejectionOf(handlers.removeBoardFiles('/repos/a', confirmed))).toEqual({
      code: 'conflict',
      message: 'Import the board first: 2 open epics on it have not been imported yet.'
    })
    expect(world.removals).toEqual([])
  })

  it('never deletes in a folder that is not tracked, and never opens it', async () => {
    const world = createWorld({ tracked: ['/repos/a'] })
    const handlers = createDesktopHandlers(world.deps)

    expect(await rejectionOf(handlers.removeBoardFiles('/etc', confirmed))).toEqual({
      code: 'unauthorized',
      message: NOT_TRACKED
    })
    expect((await rejectionOf(handlers.removeBoardFiles(undefined, confirmed))).code).toBe('invalid_input')
    expect(world.opened).toEqual([])
    expect(world.removals).toEqual([])
  })

  it('rejects a malformed list of files before opening the folder', async () => {
    const world = createWorld({ tracked: ['/repos/a'], workspace: boardWorkspace('/repos/a', []) })
    const handlers = createDesktopHandlers(world.deps)
    const malformed = [
      undefined,
      null,
      'board/done/001-a.md',
      { paths: confirmed },
      [42],
      [''],
      ['a'.repeat(4_097)],
      Array.from({ length: 20_001 }, (_, index) => `board/done/${index}.md`)
    ]

    const codes = await Promise.all(
      malformed.map(async (input) => (await rejectionOf(handlers.removeBoardFiles('/repos/a', input))).code)
    )

    expect(codes).toEqual(malformed.map(() => 'invalid_input'))
    expect(world.opened).toEqual([])
    expect(world.removals).toEqual([])
  })
})

describe('copyText', () => {
  it('copies text up to the size limit', async () => {
    const world = createWorld()
    const handlers = createDesktopHandlers(world.deps)
    const atLimit = 'a'.repeat(100_000)

    await handlers.copyText('hello')
    await handlers.copyText('')
    await handlers.copyText(atLimit)

    expect(world.clipboard).toEqual(['hello', '', atLimit])
  })

  it('rejects text over the limit and non-strings without touching the clipboard', async () => {
    const world = createWorld()
    const handlers = createDesktopHandlers(world.deps)

    expect((await rejectionOf(handlers.copyText('a'.repeat(100_001)))).code).toBe('invalid_input')
    expect((await rejectionOf(handlers.copyText(42))).code).toBe('invalid_input')
    expect((await rejectionOf(handlers.copyText(undefined))).code).toBe('invalid_input')
    expect((await rejectionOf(handlers.copyText({ text: 'x' }))).code).toBe('invalid_input')
    expect(world.clipboard).toEqual([])
  })
})

describe('openExternal', () => {
  it('opens http, https, and mailto links using the normalized URL', async () => {
    const world = createWorld()
    const handlers = createDesktopHandlers(world.deps)

    expect(await handlers.openExternal('https://Example.com')).toBe(true)
    expect(await handlers.openExternal('http://example.com/a b')).toBe(true)
    expect(await handlers.openExternal('mailto:a@b.co')).toBe(true)
    expect(world.external).toEqual(['https://example.com/', 'http://example.com/a%20b', 'mailto:a@b.co'])
  })

  it('refuses everything else without opening anything', async () => {
    const world = createWorld()
    const handlers = createDesktopHandlers(world.deps)
    const refused = [
      'javascript:alert(1)',
      'file:///etc/passwd',
      'data:text/html,hi',
      'ftp://example.com',
      '/relative',
      'not a url',
      '',
      42,
      null,
      undefined,
      { href: 'https://example.com' },
      `https://example.com/${'a'.repeat(4_096)}`
    ]

    const results = await Promise.all(refused.map((url) => handlers.openExternal(url)))

    expect(results).toEqual(refused.map(() => false))
    expect(world.external).toEqual([])
  })

})

describe('openExternal limits and failures', () => {
  it('accepts a URL exactly at the length limit', async () => {
    const world = createWorld()
    const handlers = createDesktopHandlers(world.deps)
    const url = `https://example.com/${'a'.repeat(4_096 - 'https://example.com/'.length)}`

    expect(url).toHaveLength(4_096)
    expect(await handlers.openExternal(url)).toBe(true)
    expect(world.external).toEqual([url])
  })

  it('reports false when the system cannot open the link', async () => {
    const world = createWorld({ externalFails: true })
    const handlers = createDesktopHandlers(world.deps)

    expect(await handlers.openExternal('mailto:a@b.co')).toBe(false)
    expect(world.external).toEqual(['mailto:a@b.co'])
  })
})

describe('agent handlers', () => {
  it('are part of the desktop handlers, validated like every other channel', async () => {
    const handlers = createDesktopHandlers(createWorld().deps)

    expect(await handlers.listAgents()).toEqual([])
    expect(await handlers.findAgent('claude')).toEqual({ outcome: 'cancelled' })
    expect(await rejectionOf(handlers.removeAgent('claude'))).toMatchObject({ code: 'not_found' })
    expect(await rejectionOf(handlers.findAgent('/bin/sh'))).toMatchObject({ code: 'invalid_input' })
    expect(await rejectionOf(handlers.removeAgent({ kind: 'claude' }))).toMatchObject({ code: 'invalid_input' })
    expect(await rejectionOf(handlers.agentStatus('claude'))).toMatchObject({ code: 'not_found' })
    expect(await rejectionOf(handlers.agentStatus('cu_../etc'))).toMatchObject({ code: 'invalid_input' })
    expect(await rejectionOf(handlers.agentStatus({ kind: 'claude', apiKey: 'sk-x' }))).toMatchObject({
      code: 'invalid_input'
    })
  })
})

describe('firstPickedDirectory', () => {
  it('returns the first chosen path, or null when cancelled or empty', () => {
    expect(firstPickedDirectory({ canceled: false, filePaths: ['/repos/a', '/repos/b'] })).toBe('/repos/a')
    expect(firstPickedDirectory({ canceled: true, filePaths: ['/repos/a'] })).toBeNull()
    expect(firstPickedDirectory({ canceled: false, filePaths: [] })).toBeNull()
  })
})

describe('a database-only folder stays invisible to its repository', () => {
  const FOLDER = '/repos/work'

  function dbWorld(): World {
    return createWorld({ tracked: [FOLDER], dbMode: [FOLDER] })
  }

  it('refuses to install skills into it, and writes nothing', async () => {
    const world = dbWorld()
    const handlers = createDesktopHandlers(world.deps)
    await expect(handlers.installSkills(FOLDER)).rejects.toMatchObject({ code: 'unsupported_capability' })
    expect(world.installCalls).toEqual([])
  })

  it('refuses to write .mcp.json into it, and writes nothing', async () => {
    const world = dbWorld()
    const handlers = createDesktopHandlers(world.deps)
    const request: ClaudeCodeConnectRequest = { role: 'orchestrator', allowSave: true, replace: false }
    await expect(handlers.connectClaudeCode(FOLDER, request)).rejects.toMatchObject({
      code: 'unsupported_capability'
    })
    expect(world.connectCalls).toEqual([])
  })

  it('says why, and points at the snippet instead', async () => {
    const world = dbWorld()
    const handlers = createDesktopHandlers(world.deps)
    const error = await handlers.installSkills(FOLDER).catch((caught: unknown) => caught)
    expect((error as DomainError).message).toMatch(/database-only/i)
    expect((error as DomainError).message).toMatch(/writes nothing into it/i)
  })

  it('refuses to delete the old board files from it, and deletes nothing', async () => {
    const world = dbWorld()
    const handlers = createDesktopHandlers(world.deps)
    await expect(handlers.removeBoardFiles(FOLDER, ['board/done/001-a.md'])).rejects.toMatchObject({
      code: 'unsupported_capability'
    })
    expect(world.removals).toEqual([])
  })

  it('still shows the connection snippet, which is copied rather than written', async () => {
    const world = dbWorld()
    const handlers = createDesktopHandlers(world.deps)
    await expect(handlers.getMcpConfig(FOLDER)).resolves.toBeDefined()
    expect(world.mcpCalls).toEqual([FOLDER])
  })

  it('leaves a repository-backed folder able to do both', async () => {
    const world = createWorld({ tracked: ['/repos/own'] })
    const handlers = createDesktopHandlers(world.deps)
    await handlers.installSkills('/repos/own')
    await handlers.connectClaudeCode('/repos/own', { role: 'orchestrator', allowSave: true, replace: false })
    expect(world.installCalls).toEqual(['/repos/own'])
    expect(world.connectCalls).toHaveLength(1)
  })
})
