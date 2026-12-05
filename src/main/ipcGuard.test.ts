import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it, onTestFinished } from 'vitest'
import type { TrackedFolderView } from '../shared/desktop/api'
import { createStubWorkspace } from '../test/stubWorkspace'
import { createDesktopHandlers } from './desktop/handlers'
import { registerDesktopIpc, registerKnowledgeIpc } from './desktop/ipc'
import { createKnowledgeHandlers } from './desktop/knowledgeHandlers'
import type { FsAdapter } from '../core/repo/types'
import { guardIpc, isTrustedSender, type SenderFrame } from './ipcGuard'
import { idleAgentDeps } from '../test/idleAgents'
import { heldElsewhere } from './desktopControl/__mocks__/lockedDesktop'
import { guardLockVerdict, refusedWhileLocked, type GuardLock } from './desktopControl/lockClassification'

const PAGE = pathToFileURL('/opt/app/out/renderer/index.html').href
const DEV = 'http://localhost:5173'

const REFUSED = {
  ok: false,
  error: { code: 'unauthorized', message: 'Refused an IPC call that did not come from the Dark Mechanicus window.' }
}

function frameAt(url: string, overrides: Partial<SenderFrame> = {}): SenderFrame {
  return { url, parent: null, detached: false, isDestroyed: () => false, ...overrides }
}

/** A frame whose properties throw, like a WebFrameMain whose render frame was disposed mid-call. */
const DISPOSED: SenderFrame = {
  get url(): string {
    throw new Error('Render frame was disposed before WebFrameMain could be accessed')
  },
  parent: null,
  detached: false,
  isDestroyed: () => false
}

describe('isTrustedSender for the packaged page', () => {
  it('trusts the top-level frame showing the packaged renderer page', () => {
    expect(isTrustedSender(frameAt(PAGE), PAGE)).toBe(true)
  })

  it('treats a query or hash on the packaged page as the same page', () => {
    expect(isTrustedSender(frameAt(`${PAGE}?view=list`), PAGE)).toBe(true)
    expect(isTrustedSender(frameAt(`${PAGE}#/epic/1`), PAGE)).toBe(true)
  })

  it('compares the resolved path, never a prefix', () => {
    expect(isTrustedSender(frameAt(PAGE.replace('/renderer/index.html', '/renderer/../renderer/index.html')), PAGE)).toBe(true)
    expect(isTrustedSender(frameAt(`${PAGE}.html`), PAGE)).toBe(false)
    expect(isTrustedSender(frameAt(`${PAGE}/../../../../etc/passwd`), PAGE)).toBe(false)
  })

  it('refuses another file on the same scheme', () => {
    expect(isTrustedSender(frameAt(pathToFileURL('/opt/app/out/renderer/other.html').href), PAGE)).toBe(false)
    expect(isTrustedSender(frameAt(pathToFileURL('/tmp/index.html').href), PAGE)).toBe(false)
    expect(isTrustedSender(frameAt('file://evil.example/opt/app/out/renderer/index.html'), PAGE)).toBe(false)
  })

  it('refuses web origins, including the dev server outside development', () => {
    expect(isTrustedSender(frameAt('https://evil.example/'), PAGE)).toBe(false)
    expect(isTrustedSender(frameAt(`${DEV}/`), PAGE)).toBe(false)
  })
})

describe('isTrustedSender for the dev server', () => {
  it('trusts any page of the dev-server origin', () => {
    expect(isTrustedSender(frameAt(`${DEV}/`), DEV)).toBe(true)
    expect(isTrustedSender(frameAt(`${DEV}/#/epic/1`), DEV)).toBe(true)
  })

  it('refuses a foreign origin, another port, or a look-alike host', () => {
    expect(isTrustedSender(frameAt('https://evil.example/'), DEV)).toBe(false)
    expect(isTrustedSender(frameAt('http://localhost:5174/'), DEV)).toBe(false)
    expect(isTrustedSender(frameAt('http://localhost:5173.evil.example/'), DEV)).toBe(false)
    expect(isTrustedSender(frameAt(PAGE), DEV)).toBe(false)
  })
})

describe('isTrustedSender for unusable frames', () => {
  it('refuses subframes even when they show the app page', () => {
    expect(isTrustedSender(frameAt(PAGE, { parent: frameAt(PAGE) }), PAGE)).toBe(false)
    expect(isTrustedSender(frameAt(`${DEV}/`, { parent: frameAt(`${DEV}/`) }), DEV)).toBe(false)
  })

  it('refuses a missing, destroyed, detached, or disposed frame', () => {
    expect(isTrustedSender(null, PAGE)).toBe(false)
    expect(isTrustedSender(undefined, PAGE)).toBe(false)
    expect(isTrustedSender(frameAt(PAGE, { isDestroyed: () => true }), PAGE)).toBe(false)
    expect(isTrustedSender(frameAt(PAGE, { detached: true }), PAGE)).toBe(false)
    expect(isTrustedSender(DISPOSED, PAGE)).toBe(false)
  })

  it('refuses everything when the app URL is unknown', () => {
    expect(isTrustedSender(frameAt(PAGE), null)).toBe(false)
  })
})

type Listener = Parameters<IpcMain['handle']>[1]

/** Records handle() registrations and invokes them with an event from the given frame. */
function createFakeIpcMain(): {
  handle(channel: string, listener: Listener): void
  channels(): string[]
  invoke(channel: string, frame: SenderFrame | null, ...args: unknown[]): Promise<unknown>
} {
  const listeners = new Map<string, Listener>()
  return {
    handle(channel, listener) {
      listeners.set(channel, listener)
    },
    channels: () => [...listeners.keys()].sort(),
    invoke: async (channel, frame, ...args) =>
      listeners.get(channel)?.({ senderFrame: frame } as IpcMainInvokeEvent, ...args)
  }
}

describe('guardIpc', () => {
  it('registers each channel once on the underlying ipcMain', () => {
    const ipc = createFakeIpcMain()
    const guarded = guardIpc(ipc, { appUrl: PAGE })

    guarded.handle('app:one', () => 1)
    guarded.handle('app:two', () => 2)

    expect(ipc.channels()).toEqual(['app:one', 'app:two'])
  })

  it('runs the handler for the app page with the event and every payload argument', async () => {
    const ipc = createFakeIpcMain()
    const seen: unknown[][] = []
    guardIpc(ipc, { appUrl: PAGE }).handle('app:echo', (event, ...args) => {
      seen.push([event.senderFrame?.url, ...args])
      return 'handled'
    })

    const result = await ipc.invoke('app:echo', frameAt(PAGE), 'a', 2)

    expect(result).toBe('handled')
    expect(seen).toEqual([[PAGE, 'a', 2]])
  })

  it('answers other senders with the unauthorized envelope and never runs the handler', async () => {
    const ipc = createFakeIpcMain()
    const refusals: string[][] = []
    let runs = 0
    guardIpc(ipc, { appUrl: PAGE, onRefused: (channel, url) => refusals.push([channel, url]) }).handle(
      'app:echo',
      () => {
        runs += 1
        return 'handled'
      }
    )

    const foreign = await ipc.invoke('app:echo', frameAt('https://evil.example/'))
    const gone = await ipc.invoke('app:echo', null)
    const disposed = await ipc.invoke('app:echo', DISPOSED)

    expect([foreign, gone, disposed]).toEqual([REFUSED, REFUSED, REFUSED])
    expect(runs).toBe(0)
    expect(refusals).toEqual([
      ['app:echo', 'https://evil.example/'],
      ['app:echo', '(no frame)'],
      ['app:echo', '(unreadable frame)']
    ])
  })
})

const FOLDER = '/repos/demo'

const LOCKED = { ok: false, error: { code: 'desktop_control_active', message: 'Locked while desktop control is on: press Esc or Stop first.' } }

/** A guard locked by `locked()` through the real classification, with a recording handler on every listed channel. */
function lockedChannels(locked: () => boolean, channels: readonly string[]) {
  const ipc = createFakeIpcMain()
  const reached: unknown[][] = []
  const guarded = guardIpc(ipc, { appUrl: PAGE, locked: (channel, args) => locked() && refusedWhileLocked(channel, args) })
  for (const channel of channels) {
    guarded.handle(channel, (_event, ...args) => {
      reached.push([channel, ...args])
      return 'handled'
    })
  }
  return { reached, invoke: (channel: string, ...args: unknown[]) => ipc.invoke(channel, frameAt(PAGE), ...args) }
}

/** Calls through the real classification, and whether each is refused while desktop control is active. */
const CALLS: Array<[channel: string, args: unknown[], refused: boolean]> = [
  ['browser:decideOrigin', [{ folder: null, chatId: 'chat_1', promptId: 'p1', decision: 'once' }], true],
  ['browser:decideOrigin', [{ folder: null, chatId: 'chat_1', promptId: 'p1', decision: 'always' }], true],
  ['browser:decideOrigin', [{ folder: null, chatId: 'chat_1', promptId: 'p1', decision: 'deny' }], false],
  ['browser:setEnabled', [{ enabled: true }], true],
  ['browser:setEnabled', [{ enabled: false }], false],
  ['chats:startOrchestrator', [{ folder: FOLDER }], true],
  ['chats:startPlanner', [{ folder: FOLDER }], true],
  ['chats:startTransferChat', [{ folder: FOLDER }], true],
  ['chats:startKanbanCard', [{ folder: FOLDER }], true],
  ['chats:kickBackKanbanCard', [{ folder: FOLDER }], true],
  ['chats:create', [{ folder: FOLDER, agent: 'claude', role: 'orchestrator' }], true],
  ['chats:create', [{ folder: FOLDER, agent: 'claude', role: 'planner', allowSave: true }], true],
  ['chats:create', [{ folder: null, agent: 'claude' }], true],
  ['chats:create', [{ folder: FOLDER, agent: 'claude', role: 'orchestrator', allowSave: false }], false],
  ['chats:create', [{ folder: FOLDER, agent: 'claude', role: 'worker' }], false],
  ['autoUpdate:quitAndInstall', [], true],
  ['dm:approveLearningCard', [FOLDER, {}], true],
  ['corrections:createCrossRepo', [FOLDER, {}], true],
  // GO-time choice 2: an approving answer is refused in every chat, the owner's own included; Deny is not.
  ['agentChat:answer', [{ folder: null, chatId: 'chat_owner', promptId: 'p1', optionId: 'allow_once' }], true],
  ['agentChat:answer', [{ folder: null, chatId: 'chat_other', promptId: 'p1', optionId: 'allow_chat' }], true],
  ['agentChat:answer', [{ folder: null, chatId: 'chat_other', promptId: 'p1', optionIds: ['allow_once'] }], true],
  ['agentChat:answer', [{ folder: null, chatId: 'chat_owner', promptId: 'p1', optionId: 'deny' }], false],
  // Stop, interrupt and Stop desktop control are never locked; reading stays available.
  ['agentChat:stop', [{ folder: null, chatId: 'chat_owner' }], false],
  ['agentChat:interrupt', [{ folder: null, chatId: 'chat_owner' }], false],
  ['agentChat:setDesktopControl', [{ folder: null, chatId: 'chat_owner', on: false }], false],
  ['chats:list', [FOLDER], false],
  // A channel nobody classified fails closed.
  ['test:unclassified', [], true]
]
const CALL_CHANNELS = [...new Set(CALLS.map(([channel]) => channel))]

describe('guardIpc while desktop control is active', () => {
  it('refuses each locked call with desktop_control_active before its handler, and lets the rest through', async () => {
    const guard = lockedChannels(() => true, CALL_CHANNELS)
    for (const [channel, args, refused] of CALLS) {
      expect(await guard.invoke(channel, ...args), `${channel} ${JSON.stringify(args)}`).toEqual(refused ? LOCKED : 'handled')
    }
    expect(guard.reached).toEqual(CALLS.filter(([, , refused]) => !refused).map(([channel, args]) => [channel, ...args]))
  })

  it('runs every call as before when desktop control is off', async () => {
    const guard = lockedChannels(() => false, CALL_CHANNELS)
    for (const [channel, args] of CALLS) expect(await guard.invoke(channel, ...args)).toBe('handled')
    expect(guard.reached).toHaveLength(CALLS.length)
  })

  it('checks the sender first: an untrusted sender is unauthorized whether or not control is on', async () => {
    const ipc = createFakeIpcMain()
    guardIpc(ipc, { appUrl: PAGE, locked: () => true }).handle('autoUpdate:quitAndInstall', () => 'handled')
    expect(await ipc.invoke('autoUpdate:quitAndInstall', frameAt('https://evil.example/'))).toEqual(REFUSED)
  })
})

/** A lock that reads held until its first check settles, then reads `after`. */
function startingLock(after: boolean): GuardLock & { settle(): void } {
  let settled = false
  let settle!: () => void
  const first = new Promise<void>((resolve) => { settle = () => { settled = true; resolve() } })
  return { locked: () => !settled || after, settled: () => first, settle: () => settle() }
}

describe('guardIpc at startup, before the desktop-control lock check has reported', () => {
  const START = [{ folder: FOLDER, agent: 'claude', firstPrompt: 'hello first' }]

  function startGuard(lock: GuardLock | undefined) {
    const ipc = createFakeIpcMain()
    const reached: unknown[] = []
    guardIpc(ipc, { appUrl: PAGE, locked: (channel, args) => guardLockVerdict(lock, channel, args) })
      .handle('chats:create', (_event, ...args) => { reached.push(args); return 'handled' })
    return { reached, invoke: () => ipc.invoke('chats:create', frameAt(PAGE), ...START) }
  }

  it('runs a new chat started at once once the first check reads free, instead of refusing it as locked', async () => {
    const lock = startingLock(false)
    const guard = startGuard(lock)
    const answer = guard.invoke()
    await Promise.resolve()
    expect(guard.reached).toEqual([])
    lock.settle()
    expect(await answer).toBe('handled')
    expect(guard.reached).toEqual([START])
  })

  it('still refuses it when the first check reads control held elsewhere, and before the lock exists', async () => {
    const lock = startingLock(true)
    const held = startGuard(lock)
    const answer = held.invoke()
    lock.settle()
    expect(await answer).toEqual(LOCKED)
    const unbound = startGuard(undefined)
    expect(await unbound.invoke()).toEqual(LOCKED)
    expect([held.reached, unbound.reached]).toEqual([[], []])
  })

  it('answers an unlocked or unclassified-open call at once, without waiting for the check', () => {
    const lock = startingLock(false)
    expect(guardLockVerdict(lock, 'chats:list', [FOLDER])).toBe(false)
    lock.settle()
    expect(guardLockVerdict(lock, 'chats:create', START)).toBe(false)
  })
})

describe('guardIpc in instance B while instance A holds desktop control', () => {
  it('refuses approveAndAdvance and chats:startOrchestrator over the machine owner seam (the probe reads the mutex held)', async () => {
    const b = heldElsewhere()
    onTestFinished(b.dispose)
    const { opened, handlers } = trustingDesktop(() => b.control.locked())
    const ipc = createFakeIpcMain()
    const guarded = guardIpc(ipc, { appUrl: PAGE, locked: (channel, args) => b.control.locked() && refusedWhileLocked(channel, args) })
    registerDesktopIpc(guarded, handlers)
    let started = 0
    guarded.handle('chats:startOrchestrator', () => { started += 1 })

    expect(await ipc.invoke('dm:command', frameAt(PAGE), FOLDER, 'approveAndAdvance', {})).toMatchObject({ ok: false, error: { code: 'desktop_control_active' } })
    expect(await ipc.invoke('chats:startOrchestrator', frameAt(PAGE), { folder: FOLDER })).toEqual(LOCKED)
    expect(opened).toEqual([])
    expect(started).toBe(0)
  })
})

const FOLDER_VIEW: TrackedFolderView = {
  path: FOLDER,
  name: 'demo',
  displayPath: FOLDER,
  initialized: true,
  storageMode: 'repo',
  available: true,
  addedAt: '2026-01-01T00:00:00.000Z',
  attachmentKey: '00000000000000000000000000000001',
  childRepositories: null
}

/** Desktop handlers over a registry that tracks every folder and a pool that records what it opens. */
function trustingDesktop(locked: () => boolean = () => false) {
  const workspace = createStubWorkspace({ canned: { listEpics: [] } })
  const opened: string[] = []
  const handlers = createDesktopHandlers({
    locked,
    registry: {
      list: () => [FOLDER_VIEW],
      track: () => ({ folder: FOLDER_VIEW, added: false }),
      untrack: () => [],
      resolve: (path) => path,
      storageMode: () => 'repo' as const
    },
    pool: {
      get: (path) => {
        opened.push(path)
        return workspace
      },
      close: () => undefined
    },
    releaseFolder: async (_folder, forget) => {
      forget()
    },
    stopMailMonitor: () => undefined,
    pickDirectory: async () => null,
    writeClipboard: () => undefined,
    openExternal: async () => undefined,
    gamedevPackVersion: () => null,
    mcpConfig: () => ({ command: 'node', args: [], env: {}, json: '{}', note: 'n' }),
    installSkills: () => ({ written: [] }),
    connectClaudeCode: () => ({ outcome: 'unchanged' }),
    previewBoardRemoval: () => ({ remove: [], kept: [], editByHand: [] }),
    removeBoardFiles: () => ({ removed: [], removedFolders: [], kept: [], editByHand: [] }),
    ...idleAgentDeps()
  })
  return { workspace, opened, handlers }
}

describe('guarded desktop channels', () => {
  it('never opens or calls the workspace for an untrusted sender', async () => {
    const ipc = createFakeIpcMain()
    const desktop = trustingDesktop()
    registerDesktopIpc(guardIpc(ipc, { appUrl: PAGE }), desktop.handlers)

    const refused = await ipc.invoke('dm:command', frameAt('https://evil.example/'), FOLDER, 'listEpics', undefined)
    const fromSubframe = await ipc.invoke('dm:command', frameAt(PAGE, { parent: frameAt(PAGE) }), FOLDER, 'listEpics')

    expect([refused, fromSubframe]).toEqual([REFUSED, REFUSED])
    expect(desktop.opened).toEqual([])
    expect(desktop.workspace.calls).toEqual([])
  })

  it('still serves the app page itself', async () => {
    const ipc = createFakeIpcMain()
    const desktop = trustingDesktop()
    registerDesktopIpc(guardIpc(ipc, { appUrl: PAGE }), desktop.handlers)

    const served = await ipc.invoke('dm:command', frameAt(PAGE), FOLDER, 'listEpics', undefined)

    expect(served).toEqual({ ok: true, data: [] })
    expect(desktop.opened).toEqual([FOLDER])
    expect(desktop.workspace.calls).toEqual([{ name: 'listEpics', input: undefined }])
  })

  it('refuses every dm and agents channel for an untrusted sender', async () => {
    // What the desktop registers is the list: the same registration, once straight on ipcMain and once through the
    // guard, so a channel added later is counted and guarded without this test changing.
    const registered = createFakeIpcMain()
    registerDesktopIpc(registered, trustingDesktop().handlers)
    const ipc = createFakeIpcMain()
    registerDesktopIpc(guardIpc(ipc, { appUrl: DEV }), trustingDesktop().handlers)

    const answers = await Promise.all(ipc.channels().map((channel) => ipc.invoke(channel, frameAt(PAGE), FOLDER)))

    expect(registered.channels().length).toBeGreaterThan(0)
    expect(ipc.channels()).toEqual(registered.channels())
    expect(answers).toEqual(registered.channels().map(() => REFUSED))
  })
})

describe('guarded knowledge channels', () => {
  it('refuses every knowledge channel for an untrusted sender before the picker opens or a file is touched', async () => {
    const touched: string[] = []
    const fs = new Proxy({} as FsAdapter, {
      get: (_target, method: string) => () => {
        touched.push(method)
        throw new Error(`fs.${method} called`)
      }
    })
    const ipc = createFakeIpcMain()
    registerKnowledgeIpc(
      guardIpc(ipc, { appUrl: PAGE }),
      createKnowledgeHandlers({
        registry: { resolve: (path) => path, storageMode: () => 'repo' },
        dmHome: '/dm-home',
        fs,
        gitRunner: {
          run: async () => {
            touched.push('git')
            throw new Error('git called')
          }
        },
        pickKnowledgeRepository: async () => {
          touched.push('picker')
          return '/repos/knowledge'
        }
      })
    )

    const answers = await Promise.all(ipc.channels().map((channel) => ipc.invoke(channel, frameAt('https://evil.example/'), FOLDER)))

    expect(ipc.channels()).toEqual(['knowledge:choose-repository', 'knowledge:clear-repository', 'knowledge:status'])
    expect(answers).toEqual([REFUSED, REFUSED, REFUSED])
    expect(touched).toEqual([])
  })
})

const MAIN_DIR = fileURLToPath(new URL('.', import.meta.url))

/** Every production source file of the main process, keyed by its path relative to src/main. */
function mainSources(): [string, string][] {
  return readdirSync(MAIN_DIR, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.ts') && !path.endsWith('.test.ts'))
    .map((path): [string, string] => [path.split('\\').join('/'), readFileSync(join(MAIN_DIR, path), 'utf8')])
    .sort(([a], [b]) => a.localeCompare(b))
}

describe('main-process IPC registration', () => {
  it('registers every handler through the sender guard', () => {
    const sources = mainSources()
    const importers = sources
      .filter(([, text]) => /import\s*\{[^}]*\bipcMain\b[^}]*\}\s*from\s*'electron'/.test(text))
      .map(([path]) => path)
    const index = sources.find(([path]) => path === 'index.ts')?.[1] ?? ''

    expect(importers).toEqual(['index.ts'])
    expect(index.match(/\bipcMain\b/g)).toHaveLength(2)
    expect(index).toMatch(/guardIpc\(\s*ipcMain\b/)
    // The guard refuses the classified calls while desktop control is on in any window (D §5.6 rule 1).
    expect(index).toContain('locked: (channel, args) => guardLockVerdict(desktopLock, channel, args)')
    expect(index).toContain('desktopLock = { locked: bridge.locked, settled: bridge.lockSettled }')
    // The first window opens only once the lock rests on the probe's first check, never before it.
    expect(index).toContain('void lockSettled.then(() => createMainWindow())')
    expect(index).toContain('openMainWindowOnceLockSettles(bridge.lockSettled())')
    expect(sources.filter(([, text]) => /\.ipc\.(?:handle|handleOnce|on|once)\(/.test(text))).toEqual([])
  })
})
