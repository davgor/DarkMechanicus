import { describe, expect, it, vi } from 'vitest'
import { DomainError } from '../../core/errors'
import { AGENT_DEFINITIONS, AGENT_KINDS } from '../../shared/desktop/agentKinds'
import type { AgentDownloadResult, AgentFindResult, BuiltInAgentKind } from '../../shared/desktop/api'
import { agentKindSchema, createAgentHandlers, type AgentHandlers } from './agentHandlers'
import { DOWNLOADABLE_AGENT_KINDS } from './agentInstallRecipes'
import { locateAgent, type AgentLocation, type AgentLocatorDeps } from './agentLocator'
import { probeAgent, type AgentProbeResult } from './agentProbe'
import { type Db, openDatabase } from '../../core/db/database'
import { migrate } from '../../core/db/migrations'
import { createAgentRegistry, type AgentRegistry } from './agentRegistry'
import { APP_MIGRATIONS } from './appDatabase'
import { createFolderAgentDefaults } from './folderAgentDefaults'

function appDb(): Db {
  const db = openDatabase(':memory:')
  migrate(db, APP_MIGRATIONS)
  return db
}

function sqlRegistry(now?: () => string, db: Db = appDb()): AgentRegistry {
  return createAgentRegistry({ db, now })
}

interface WorldOptions {
  /** Successive results of the native file dialog (null is a cancelled dialog). */
  picks?: (string | null)[]
  /** What the probe says about each picked executable; defaults to Claude Code 2.1.281. */
  probe?: (kind: BuiltInAgentKind, path: string) => AgentProbeResult
  /** Kinds whose probe never answers, so detection has to hit its bound. */
  hangs?: BuiltInAgentKind[]
  /** What `locateCodex` finds; nothing by default. */
  located?: AgentLocation | null
  db?: Db
}

interface World {
  registry: AgentRegistry
  handlers: AgentHandlers
  /** The kind each file dialog was opened for. */
  dialogs: BuiltInAgentKind[]
  /** How many times Codex was looked for without a dialog. */
  locates: number
  /** Every executable the probe was asked to run. */
  probed: [BuiltInAgentKind, string][]
  /** Every kind the installer was asked to download. */
  downloaded: BuiltInAgentKind[]
  /** Every payload handed to the custom agent add and edit, as [method, payload]. */
  custom: [string, unknown][]
  /** The agents whose live chat processes were ended. */
  ended: string[]
  /** What `locateAgent` finds per kind (Codex's also serves `locateCodex`); nothing by default. */
  locatable: Partial<Record<BuiltInAgentKind, AgentLocation>>
}

const CUSTOM_RESULT: AgentFindResult = { outcome: 'refused', code: 'timed_out', reason: 'It did not finish the ACP handshake.' }

function createWorld(options: WorldOptions = {}): World {
  const picks = [...(options.picks ?? [])]
  const registry = sqlRegistry(() => '2026-01-01T00:00:00.000Z', options.db)
  const world: World = { registry, dialogs: [], locates: 0, probed: [], downloaded: [], custom: [], ended: [], locatable: {}, handlers: undefined as never }
  world.handlers = createAgentHandlers({
    agents: registry,
    pickExecutable: (kind) => {
      world.dialogs.push(kind)
      return Promise.resolve(picks.shift() ?? null)
    },
    locateAgent: (kind) => {
      if (kind === 'codex' && options.located !== undefined) return Promise.resolve(options.located)
      return Promise.resolve(world.locatable[kind] ?? null)
    },
    locateCodex: () => {
      world.locates += 1
      return Promise.resolve(options.located ?? null)
    },
    probeAgent: (kind, path) => {
      world.probed.push([kind, path])
      if (options.hangs?.includes(kind)) return new Promise<AgentProbeResult>(() => undefined)
      return Promise.resolve(options.probe?.(kind, path) ?? { ok: true, version: '2.1.281' })
    },
    installAgent: (kind) => {
      world.downloaded.push(kind)
      return Promise.resolve({ outcome: 'cancelled' })
    },
    customAgents: {
      add: (payload) => {
        world.custom.push(['add', payload])
        return Promise.resolve(CUSTOM_RESULT)
      },
      update: (payload) => {
        world.custom.push(['update', payload])
        return Promise.resolve(CUSTOM_RESULT)
      }
    },
    endAgentSessions: (id) => {
      // Ending them before the row is gone would let a new message start the agent again.
      world.ended.push(registry.get(id) === null ? id : `${id} (still connected)`)
      return Promise.resolve()
    }
  })
  return world
}

async function rejectionCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
  } catch (error) {
    return error instanceof DomainError ? error.code : 'unexpected'
  }
  return 'resolved'
}

const WRONG_PROGRAM: AgentProbeResult = {
  ok: false,
  code: 'wrong_program',
  reason: 'This is not the Codex CLI.'
}

describe('findAgent connects a verified pick', () => {
  it('stores the executable with the probed version, connected as found', async () => {
    const world = createWorld({ picks: ['/home/me/.local/bin/claude'] })

    const result = await world.handlers.findAgent('claude')

    const expected = {
      id: 'claude',
      kind: 'claude',
      displayName: 'Claude Code',
      args: [],
      executablePath: '/home/me/.local/bin/claude',
      version: '2.1.281',
      needsReview: false,
      connectedVia: 'found',
      connectedAt: '2026-01-01T00:00:00.000Z',
      lastProbed: '2026-01-01T00:00:00.000Z'
    }
    expect(result).toEqual({ outcome: 'connected', agent: expected })
    expect(world.registry.list()).toEqual([expected])
    expect(world.dialogs).toEqual(['claude'])
    expect(world.probed).toEqual([['claude', '/home/me/.local/bin/claude']])
  })

  it('replaces an earlier connection of the same kind', async () => {
    const world = createWorld({ picks: ['/old/claude', '/new/claude'] })

    await world.handlers.findAgent('claude')
    await world.handlers.findAgent('claude')

    expect(world.registry.list().map((agent) => agent.executablePath)).toEqual(['/new/claude'])
  })

  it('stores a connection that reported no version as null', async () => {
    const world = createWorld({ picks: ['/bin/codex'], probe: () => ({ ok: true, version: null }) })

    await world.handlers.findAgent('codex')

    expect(world.registry.list()[0]?.version).toBeNull()
  })

  it('stores a verified a8s as autonomous', async () => {
    const world = createWorld({ picks: ['/Users/me/.local/bin/a8s'], probe: () => ({ ok: true, version: '0.79.0' }) })

    const result = await world.handlers.findAgent('autonomous')

    expect(result).toMatchObject({ outcome: 'connected', agent: { id: 'autonomous', kind: 'autonomous', displayName: 'Autonomous', version: '0.79.0', args: [], needsReview: false } })
    expect(world.probed).toEqual([['autonomous', '/Users/me/.local/bin/a8s']])
  })
})

describe('findAgent stores nothing unless the pick is verified', () => {
  it('reports a cancelled dialog without probing', async () => {
    const world = createWorld({ picks: [null] })

    expect(await world.handlers.findAgent('codex')).toEqual({ outcome: 'cancelled' })
    expect(world.probed).toEqual([])
    expect(world.registry.list()).toEqual([])
  })

  it('returns the probe reason for a refused pick and stores nothing', async () => {
    const world = createWorld({ picks: ['/bin/claude'], probe: () => WRONG_PROGRAM })

    expect(await world.handlers.findAgent('codex')).toEqual({
      outcome: 'refused',
      code: 'wrong_program',
      reason: 'This is not the Codex CLI.'
    })
    expect(world.registry.list()).toEqual([])
  })

  it('keeps the existing connection when a later pick is refused', async () => {
    const results: AgentProbeResult[] = [{ ok: true, version: '0.46.0' }, WRONG_PROGRAM]
    const world = createWorld({ picks: ['/good/codex', '/bad/codex'], probe: () => results.shift() ?? WRONG_PROGRAM })

    await world.handlers.findAgent('codex')
    await world.handlers.findAgent('codex')

    expect(world.registry.list()).toMatchObject([{ kind: 'codex', executablePath: '/good/codex', version: '0.46.0' }])
  })
})

describe('findAgent finds Codex without a dialog', () => {
  const desktop = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1120.6357.0_x64__2p2nqsd0c76g0\\app\\resources\\codex.exe'

  it('connects the located Codex through the probe, opening no dialog', async () => {
    const world = createWorld({ located: { path: desktop, source: 'msix' }, probe: () => ({ ok: true, version: '0.171.0-alpha.13.2' }) })

    const result = await world.handlers.findAgent('codex')

    expect(result).toMatchObject({ outcome: 'connected', agent: { kind: 'codex', executablePath: desktop, version: '0.171.0-alpha.13.2', connectedVia: 'found' } })
    expect(world.probed).toEqual([['codex', desktop]])
    expect(world.dialogs).toEqual([])
  })

  it('opens the dialog when nothing is found', async () => {
    const world = createWorld({ picks: ['C:\\bin\\codex.exe'], located: null })

    await world.handlers.findAgent('codex')

    expect(world.locates).toBe(1)
    expect(world.dialogs).toEqual(['codex'])
    expect(world.registry.list()).toMatchObject([{ kind: 'codex', executablePath: 'C:\\bin\\codex.exe' }])
  })

  it('opens the dialog when what was found is not Codex, storing nothing from the detection', async () => {
    const world = createWorld({ picks: [null], located: { path: 'C:\\bin\\codex.cmd', source: 'path' }, probe: () => WRONG_PROGRAM })

    expect(await world.handlers.findAgent('codex')).toEqual({ outcome: 'cancelled' })
    expect(world.dialogs).toEqual(['codex'])
    expect(world.registry.list()).toEqual([])
  })

  it('never replaces a connected Codex: with one connected, Find goes straight to the dialog', async () => {
    const world = createWorld({ picks: [null], located: { path: desktop, source: 'msix' } })
    world.registry.upsert({ kind: 'codex', executablePath: 'C:\\old\\codex.exe', version: '0.46.0', connectedVia: 'found' })

    expect(await world.handlers.findAgent('codex')).toEqual({ outcome: 'cancelled' })
    expect(world.locates).toBe(0)
    expect(world.registry.list()).toMatchObject([{ kind: 'codex', executablePath: 'C:\\old\\codex.exe', version: '0.46.0' }])
  })

  it('looks for no other kind without a dialog', async () => {
    const world = createWorld({ picks: [null], located: { path: desktop, source: 'msix' } })

    await world.handlers.findAgent('claude')

    expect(world.locates).toBe(0)
    expect(world.dialogs).toEqual(['claude'])
    expect(world.registry.list()).toEqual([])
  })
})

describe('listAgents and removeAgent', () => {
  it('lists the connected agents', async () => {
    const world = createWorld({ picks: ['/bin/claude', '/bin/codex'] })
    await world.handlers.findAgent('claude')
    await world.handlers.findAgent('codex')

    expect((await world.handlers.listAgents()).map((agent) => agent.kind)).toEqual(['claude', 'codex'])
  })

  it('removes only the registry entry of that kind and returns what remains', async () => {
    const world = createWorld({ picks: ['/bin/claude', '/bin/codex'] })
    await world.handlers.findAgent('claude')
    await world.handlers.findAgent('codex')
    const dialogsBefore = world.dialogs.length

    const remaining = await world.handlers.removeAgent('claude')

    expect(remaining.map((agent) => agent.kind)).toEqual(['codex'])
    expect(world.dialogs).toHaveLength(dialogsBefore)
    expect(world.probed).toHaveLength(2)
  })

  it('refuses removing an agent that is not connected with not_found, and changes nothing', async () => {
    const world = createWorld({ picks: ['/bin/claude'] })
    await world.handlers.findAgent('claude')

    for (const id of ['cursor', 'cu_01m65kwqqeyajbj5bnq81gngrb']) {
      expect(await rejectionCode(world.handlers.removeAgent(id))).toBe('not_found')
    }
    expect(world.registry.list().map((agent) => agent.id)).toEqual(['claude'])
    expect(world.ended).toEqual([])
  })

  it('ends the live chat processes of the agent it removes, after the row is gone', async () => {
    const world = createWorld({ picks: ['/bin/claude'] })
    await world.handlers.findAgent('claude')

    await world.handlers.removeAgent('claude')

    expect(world.ended).toEqual(['claude'])
    expect(world.registry.get('claude')).toBeNull()
  })
})

const CUSTOM_ID = 'cu_01m65kwqqeyajbj5bnq81gngrb'

describe('custom agents', () => {
  it('hand the add and edit payloads to the custom agents untouched, for them to check', async () => {
    const world = createWorld()
    const hostile = { name: 'x', protocol: 'acp', args: [], executablePath: '/bin/sh' }

    expect(await world.handlers.addCustomAgent(hostile)).toEqual(CUSTOM_RESULT)
    expect(await world.handlers.updateCustomAgent({ id: CUSTOM_ID, protocol: 'codex' })).toEqual(CUSTOM_RESULT)

    expect(world.custom).toEqual([
      ['add', hostile],
      ['update', { id: CUSTOM_ID, protocol: 'codex' }]
    ])
    expect(world.dialogs).toEqual([])
  })

  it('removes a custom agent by its id: the row goes, its folder defaults with it, and its chats are stopped', async () => {
    const db = appDb()
    const world = createWorld({ db })
    const defaults = createFolderAgentDefaults({ db })
    const agent = world.registry.addCustom({
      id: CUSTOM_ID,
      displayName: 'My agent',
      executablePath: '/opt/mine',
      args: ['{folder}']
    })
    defaults.set('/repos/a', agent.id)

    expect(await world.handlers.removeAgent(CUSTOM_ID)).toEqual([])

    expect(world.registry.get(CUSTOM_ID)).toBeNull()
    expect(defaults.get('/repos/a')).toBeNull()
    expect(world.ended).toEqual([CUSTOM_ID])
  })
})

/** What a compromised renderer might send in place of a kind. */
const HOSTILE_INPUTS: [string, unknown][] = [
  ['a Windows path', 'C:\\Windows\\System32\\cmd.exe'],
  ['a POSIX path', '/bin/sh'],
  ['a shell command', 'claude; calc'],
  ['an object carrying a path', { kind: 'claude', executablePath: 'C:\\evil.exe' }],
  ['an object carrying only a path', { path: '/bin/sh' }],
  ['an array of kinds', ['claude']],
  ['an unknown kind', 'gemini'],
  ['a kind in the wrong case', 'Claude'],
  ['an empty string', ''],
  ['null', null],
  ['nothing', undefined],
  ['a number', 7]
]

describe('detectAgents lists the CLIs found on this machine that are not connected yet', () => {
  it('lists the found-but-unconnected kind with its version and never its path, omitting the connected Codex', async () => {
    const world = createWorld({ probe: (kind) => ({ ok: true, version: kind === 'claude' ? '2.1.0' : '0.171.0' }) })
    world.registry.upsert({ kind: 'codex', executablePath: 'C:\\old\\codex.exe', version: '0.46.0', connectedVia: 'found' })
    world.locatable = { claude: { path: 'C:\\tools\\claude.exe', source: 'path' }, codex: { path: 'C:\\tools\\codex.exe', source: 'path' } }

    const detected = await world.handlers.detectAgents()

    expect(detected).toEqual([{ kind: 'claude', version: '2.1.0', source: 'path' }])
    expect(JSON.stringify(detected)).not.toContain('claude.exe')
    expect(world.probed.map(([kind]) => kind)).not.toContain('codex')
  })

  it('leaves out only the kind that never answers: at the 10 s bound the others are still listed', async () => {
    vi.useFakeTimers()
    try {
      const world = createWorld({ hangs: ['omp'], probe: (kind) => ({ ok: true, version: kind === 'claude' ? '2.1.0' : '0.171.0' }) })
      world.locatable = {
        claude: { path: '/opt/bin/claude', source: 'path' },
        codex: { path: '/opt/bin/codex', source: 'msix' },
        omp: { path: '/opt/bin/omp', source: 'recipe' }
      }
      let settled = false

      const detection = world.handlers.detectAgents().finally(() => {
        settled = true
      })
      await vi.advanceTimersByTimeAsync(9_999)
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(1)

      expect(settled).toBe(true)
      const detected = await detection
      expect(detected).toHaveLength(2)
      expect(detected).toEqual(expect.arrayContaining([
        { kind: 'claude', version: '2.1.0', source: 'path' },
        { kind: 'codex', version: '0.171.0', source: 'msix' }
      ]))
    } finally {
      vi.useRealTimers()
    }
  })

  it('drops a found CLI whose probe refuses it, so a wrong program is never offered', async () => {
    const world = createWorld({ probe: () => WRONG_PROGRAM })
    world.locatable = { omp: { path: 'C:\\tools\\omp.exe', source: 'path' } }

    expect(await world.handlers.detectAgents()).toEqual([])
  })
})

describe('connectDetectedAgent connects only what it finds again in main', () => {
  it('re-locates and re-probes, then connects it through the found path', async () => {
    const world = createWorld({ probe: () => ({ ok: true, version: '2.1.0' }) })
    world.locatable = { claude: { path: 'C:\\tools\\claude.exe', source: 'path' } }

    const agent = await world.handlers.connectDetectedAgent('claude')

    expect(agent).toMatchObject({ kind: 'claude', executablePath: 'C:\\tools\\claude.exe', version: '2.1.0', connectedVia: 'found' })
    expect(world.probed).toEqual([['claude', 'C:\\tools\\claude.exe']])
    expect(world.dialogs).toEqual([])
  })

  it('refuses and stores nothing when the file found now is no longer that kind of CLI', async () => {
    const world = createWorld({ probe: () => WRONG_PROGRAM })
    world.locatable = { claude: { path: 'C:\\tools\\claude.exe', source: 'path' } }

    expect(await rejectionCode(world.handlers.connectDetectedAgent('claude'))).toBe('not_found')
    expect(world.registry.list()).toEqual([])
  })

  it('refuses with not_found and stores nothing when the CLI was removed since detection', async () => {
    const world = createWorld()
    world.locatable = {}

    expect(await rejectionCode(world.handlers.connectDetectedAgent('claude'))).toBe('not_found')
    expect(world.probed).toEqual([])
    expect(world.registry.list()).toEqual([])
  })

  it('refuses a kind that is already connected and leaves its row unchanged', async () => {
    const world = createWorld()
    world.registry.upsert({ kind: 'claude', executablePath: '/picked/claude', version: '2.0.0', connectedVia: 'downloaded' })
    const before = world.registry.list()
    world.locatable = { claude: { path: '/opt/bin/claude', source: 'path' } }

    expect(await rejectionCode(world.handlers.connectDetectedAgent('claude'))).toBe('conflict')
    expect(world.registry.list()).toEqual(before)
  })

  it('refuses a kind that gets connected while it is being probed, keeping that connection', async () => {
    const world: World = createWorld({
      probe: () => {
        world.registry.upsert({ kind: 'claude', executablePath: '/picked/claude', version: '2.0.0', connectedVia: 'downloaded' })
        return { ok: true, version: '2.1.0' }
      }
    })
    world.locatable = { claude: { path: '/opt/bin/claude', source: 'path' } }

    expect(await rejectionCode(world.handlers.connectDetectedAgent('claude'))).toBe('conflict')
    expect(world.registry.list()).toMatchObject([{ kind: 'claude', executablePath: '/picked/claude', version: '2.0.0', connectedVia: 'downloaded' }])
  })
})

describe('detection with the real locator and probe on a Windows machine', () => {
  function windowsMachine(files: Set<string>): { registry: AgentRegistry; handlers: AgentHandlers } {
    const registry = sqlRegistry()
    const machine: AgentLocatorDeps = {
      environment: { platform: 'win32', arch: 'x64', homeDir: 'C:\\Users\\me', localAppData: 'C:\\Users\\me\\AppData\\Local', systemRoot: 'C:\\Windows' },
      env: { Path: 'C:\\tools' },
      inspect: (path) => (files.has(path) ? 'ok' : 'not_a_file'),
      run: () => Promise.resolve({ kind: 'exited', exitCode: 0, output: '2.1.0 (Claude Code)\n' })
    }
    const handlers = createAgentHandlers({
      agents: registry,
      pickExecutable: () => Promise.resolve(null),
      probeAgent: (kind, path) => probeAgent(kind, path, { platform: 'win32', run: machine.run, inspect: machine.inspect }),
      locateAgent: (kind) => locateAgent(kind, machine),
      locateCodex: () => Promise.resolve(null),
      installAgent: () => Promise.resolve({ outcome: 'cancelled' }),
      customAgents: { add: () => Promise.resolve(CUSTOM_RESULT), update: () => Promise.resolve(CUSTOM_RESULT) },
      endAgentSessions: () => Promise.resolve()
    })
    return { registry, handlers }
  }

  it('lists claude.exe from PATH but not the connected Codex, then refuses to connect it once the file is gone', async () => {
    const files = new Set(['C:\\tools\\claude.exe', 'C:\\tools\\codex.exe'])
    const { registry, handlers } = windowsMachine(files)
    registry.upsert({ kind: 'codex', executablePath: 'C:\\tools\\codex.exe', version: '0.46.0', connectedVia: 'found' })
    const before = registry.list()

    expect(await handlers.detectAgents()).toEqual([{ kind: 'claude', version: '2.1.0', source: 'path' }])

    files.delete('C:\\tools\\claude.exe')
    expect(await rejectionCode(handlers.connectDetectedAgent('claude'))).toBe('not_found')
    expect(registry.list()).toEqual(before)
  })
})

describe('agent channel inputs accept a kind and nothing else', () => {
  it('is a closed set of exactly the supported kinds', () => {
    expect([...agentKindSchema.options]).toEqual([...AGENT_KINDS])
    for (const kind of AGENT_KINDS) {
      expect(agentKindSchema.safeParse(kind).success).toBe(true)
    }
  })

  it.each(HOSTILE_INPUTS)('findAgent rejects %s before any dialog opens or anything runs', async (_label, input) => {
    const world = createWorld({ picks: ['/bin/claude'] })

    expect(await rejectionCode(world.handlers.findAgent(input))).toBe('invalid_input')
    expect(world.dialogs).toEqual([])
    expect(world.probed).toEqual([])
    expect(world.registry.list()).toEqual([])
  })

  it.each<[string, unknown]>([...HOSTILE_INPUTS, ['a custom agent id', CUSTOM_ID]])('connectDetectedAgent rejects %s before anything runs', async (_label, input) => {
    const world = createWorld()
    world.locatable = { claude: { path: '/opt/bin/claude', source: 'path' } }

    expect(await rejectionCode(world.handlers.connectDetectedAgent(input))).toBe('invalid_input')
    expect(world.probed).toEqual([])
    expect(world.registry.list()).toEqual([])
  })

  it.each(HOSTILE_INPUTS)('removeAgent rejects %s without touching the registry', async (_label, input) => {
    const world = createWorld({ picks: ['/bin/claude'] })
    await world.handlers.findAgent('claude')

    expect(await rejectionCode(world.handlers.removeAgent(input))).toBe('invalid_input')
    expect(world.registry.list()).toHaveLength(1)
  })

  it('only ever runs the executable the file dialog returned', async () => {
    const world = createWorld({ picks: ['/dialog/chose/this'] })

    await world.handlers.findAgent('claude')

    expect(world.probed).toEqual([['claude', '/dialog/chose/this']])
  })
})

describe('downloadAgent takes a kind and nothing else', () => {
  it.each(HOSTILE_INPUTS)('rejects %s before anything is downloaded', async (_label, input) => {
    const world = createWorld()

    expect(await rejectionCode(world.handlers.downloadAgent(input))).toBe('invalid_input')
    expect(world.downloaded).toEqual([])
    expect(world.registry.list()).toEqual([])
  })

  it.each(DOWNLOADABLE_AGENT_KINDS)('hands %s to the installer, which owns the source, command and location', async (kind) => {
    const world = createWorld()

    expect(await world.handlers.downloadAgent(kind)).toEqual({ outcome: 'cancelled' })

    expect(world.downloaded).toEqual([kind])
  })

  it('refuses autonomous, which has no download, with invalid_input and downloads nothing', async () => {
    const world = createWorld()

    expect(DOWNLOADABLE_AGENT_KINDS).toEqual(AGENT_KINDS.filter((kind) => AGENT_DEFINITIONS[kind].downloadable))
    expect(DOWNLOADABLE_AGENT_KINDS).not.toContain('autonomous')
    expect(await rejectionCode(world.handlers.downloadAgent('autonomous'))).toBe('invalid_input')
    expect(world.downloaded).toEqual([])
  })

  it('returns whatever the installer reports', async () => {
    const failed: AgentDownloadResult = { outcome: 'failed', code: 'installer_failed', reason: 'nope', output: ['last line'] }
    const handlers = createAgentHandlers({
      agents: sqlRegistry(),
      pickExecutable: () => Promise.resolve(null),
      probeAgent: () => Promise.resolve(WRONG_PROGRAM),
      locateAgent: () => Promise.resolve(null),
      locateCodex: () => Promise.resolve(null),
      installAgent: () => Promise.resolve(failed),
      customAgents: { add: () => Promise.resolve(CUSTOM_RESULT), update: () => Promise.resolve(CUSTOM_RESULT) },
      endAgentSessions: () => Promise.resolve()
    })

    expect(await handlers.downloadAgent('codex')).toEqual(failed)
  })
})
