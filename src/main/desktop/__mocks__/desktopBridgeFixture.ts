import type { IpcMain } from 'electron'
import { EventEmitter } from 'node:events'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, vi } from 'vitest'
import type { CommandResult, FolderPickResult, TrackedFolderView } from '../../../shared/desktop/api'
import { scratchDir } from '../../../test/gitScratch'
import type { GithubClient } from '../../github/client'
import type { GithubSession } from '../../github/session'
import type * as ForgeServiceModule from '../forgeService'
import type * as MachineOwnerModule from '../../desktopControl/machineOwner'
import type { UsageLedger } from '../../usage/usageLedger'
import type { WorkspaceRequest, WorkspaceResponse } from '../workspaceClient'

/** Keep the native boundaries hermetic. The bridge, authorization, disk and utility protocol remain real. */
const desktop = vi.hoisted(() => ({
  appPath: '',
  home: '',
  userData: '',
  fork: vi.fn(),
  getFocusedWindow: vi.fn(),
  fromWebContents: vi.fn<(sender: unknown) => unknown>(() => null),
  getAllWindows: vi.fn(),
  showOpenDialog: vi.fn(),
  showMessageBox: vi.fn(),
  registerProtocol: vi.fn(),
  writeClipboard: vi.fn(),
  openExternal: vi.fn(),
  openPath: vi.fn<(path: string) => Promise<string>>(),
  trashItem: vi.fn<(path: string) => Promise<void>>(),
  startPty: vi.fn(),
  keepAwake: vi.fn<() => number>(() => { throw new Error('Unexpected terminal start') }),
  releaseAwake: vi.fn(),
  send: vi.fn(),
  closedWindowSend: vi.fn(),
  version: '1.0.0-test',
  setBeforeInstall: vi.fn<(hook: () => void) => void>(),
  packaged: vi.fn(() => false),
  encryption: vi.fn(() => false),
  storageBackend: vi.fn(() => 'gnome_libsecret'),
  fetch: vi.fn<typeof globalThis.fetch>(() => { throw new Error('Unexpected network operation') }),
  createView: vi.fn<(options: unknown) => object>(() => { throw new Error('Unexpected browser view') }),
  notifySupported: vi.fn(() => false),
  showNotification: vi.fn(),
  /** The resume print window (`resumePdf.ts`): a test supplies its own; any other window or partition fails closed. */
  createWindow: vi.fn<(options: unknown) => object>(() => { throw new Error('Unexpected window') }),
  fromPartition: vi.fn<(partition: string) => object>(() => { throw new Error('Unexpected session partition') }),
  /** Whether another Dark Mechanicus window holds desktop control, as this bridge's mutex probe reads it (Windows). */
  machineHeld: vi.fn<() => boolean>(() => false),
  /** When this bridge's mutex probe first reports (at once unless a scenario holds it back). */
  machineFirstReport: vi.fn<() => Promise<void>>(async () => {})
}))

/** What the desktop logged, by level and in order: a recording fake, so scenarios assert on the logged lines themselves. */
const logged = vi.hoisted(() => ({ info: [] as unknown[][], warn: [] as unknown[][], error: [] as unknown[][] }))
const forgeStartup = vi.hoisted(() => vi.fn<(ready: Promise<void>) => void>())

export { desktop, logged }

/** Electron's main-side port forwards native messages only while open; no OS resources are needed. */
export class TestMessagePort extends EventEmitter {
  peer?: TestMessagePort
  private closed = false

  postMessage(data: unknown): void {
    if (!this.closed) this.peer?.emit('message', { data: structuredClone(data) })
  }

  start(): void {}

  close(): void {
    if (this.closed) return
    this.closed = true
    this.emit('close')
    this.peer?.close()
  }
}

vi.mock('electron', () => ({
  app: {
    getPath: (kind: 'home' | 'userData') => desktop[kind],
    getAppPath: () => desktop.appPath,
    getVersion: () => desktop.version,
    get isPackaged() { return desktop.packaged() }
  },
  BrowserWindow: Object.assign(function BrowserWindow(options: unknown) { return desktop.createWindow(options) }, {
    getFocusedWindow: desktop.getFocusedWindow,
    fromWebContents: desktop.fromWebContents,
    getAllWindows: () => desktop.getAllWindows() ?? [
      { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: desktop.send } },
      { isDestroyed: () => true, webContents: { isDestroyed: () => true, send: desktop.closedWindowSend } }
    ]
  }),
  clipboard: { writeText: desktop.writeClipboard },
  dialog: { showOpenDialog: desktop.showOpenDialog, showMessageBox: desktop.showMessageBox },
  MessageChannelMain: class {
    readonly port1 = new TestMessagePort()
    readonly port2 = new TestMessagePort()
    constructor() {
      this.port1.peer = this.port2
      this.port2.peer = this.port1
    }
  },
  net: { fetch: desktop.fetch },
  Notification: class extends EventEmitter {
    static isSupported = desktop.notifySupported
    constructor(private readonly options: unknown) { super() }
    show(): void { desktop.showNotification(this.options) }
    close(): void { this.emit('close') }
  },
  powerSaveBlocker: { start: desktop.keepAwake, stop: desktop.releaseAwake },
  protocol: { handle: desktop.registerProtocol },
  safeStorage: {
    isEncryptionAvailable: desktop.encryption,
    getSelectedStorageBackend: desktop.storageBackend,
    encryptString: (text: string) => Buffer.from(text, 'utf8'),
    decryptString: (data: Buffer) => data.toString('utf8')
  },
  session: { fromPartition: desktop.fromPartition },
  shell: { openExternal: desktop.openExternal, openPath: desktop.openPath, trashItem: desktop.trashItem },
  utilityProcess: { fork: desktop.fork },
  WebContentsView: class {
    constructor(options: unknown) { return desktop.createView(options) }
  }
}))

vi.mock('../../logger', () => ({
  logger: {
    info: (...line: unknown[]) => { logged.info.push(line) },
    warn: (...line: unknown[]) => { logged.warn.push(line) },
    error: (...line: unknown[]) => { logged.error.push(line) }
  }
}))
vi.mock('../../autoUpdate', () => ({ setBeforeInstall: desktop.setBeforeInstall }))
vi.mock('../../terminals/ptyHost', () => ({ createNodePtyHost: desktop.startPty }))
// On Windows the bridge starts the desktop-control machine owner, whose mutex probe is a PowerShell child: here the owner
// reads the desktop from `desktop.machineHeld` (free unless a scenario says another window holds control), and no hook
// helper may start.
vi.mock('../../desktopControl/machineOwner', async (original) => {
  const actual = await original<typeof MachineOwnerModule>()
  return { ...actual, createMachineOwner: (): MachineOwnerModule.MachineOwner => ({
    acquire: async () => { throw new Error('Unexpected desktop-control hook helper') },
    release: async () => {},
    held: () => desktop.machineHeld(),
    probeFailing: () => false,
    firstReport: () => desktop.machineFirstReport(),
    holder: async () => desktop.machineHeld() ? { owner: null, note: actual.ANOTHER_WINDOW } : null,
    onChange: () => () => {},
    dispose: async () => {}
  }) }
})
vi.mock('../forgeService', async (original) => {
  const actual = await original<typeof ForgeServiceModule>()
  return { ...actual, startForge: (...args: Parameters<typeof actual.startForge>) => {
    const service = actual.startForge(...args)
    forgeStartup(service.ready)
    return service
  } }
})

// Warm the transform outside the test budget. Each simulated app start still re-evaluates its modules after reset.
await import('../workspaceOwnerRuntime')
await import('../bootstrap')

/** A process's own close request, never one the desktop numbered (those count up from 1). */
const KILLED = -1

class InProcessUtility extends EventEmitter {
  readonly messages = new EventEmitter()
  readonly requests: WorkspaceRequest[] = []
  killed = false

  constructor(private readonly generation: number) {
    super()
  }

  /** A killed process receives nothing more: the request is recorded as posted, and left unanswered. */
  postMessage(request: WorkspaceRequest): void {
    this.requests.push(request)
    if (!this.killed) this.messages.emit('request', { data: structuredClone(request) })
  }

  /** The owner's replies; a killed process sends nothing, and exits once its owner has let go of the project. */
  reply(response: WorkspaceResponse): void {
    if (!this.killed) this.emit('message', structuredClone(response))
    else if (response.id === KILLED) this.emit('exit', 0)
  }

  /**
   * As a process exit releases what the process held, the in-process owner closes its project database and files
   * before the utility exits; otherwise Windows keeps them locked and the scratch home cannot be removed.
   */
  kill(): boolean {
    if (this.killed) return true
    this.killed = true
    const close: WorkspaceRequest = { type: 'close', id: KILLED, generation: this.generation }
    this.messages.emit('request', { data: close })
    return true
  }
}

const cleanups: Array<() => void | Promise<void>> = []

/** Scenario-owned state is released in LIFO order, together with each bridge and scratch home. */
export function cleanup(task: () => void | Promise<void>): void {
  cleanups.push(task)
}

afterEach(async () => {
  try {
    while (cleanups.length) await cleanups.pop()?.()
  } finally {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.useRealTimers()
    vi.resetAllMocks()
    for (const lines of Object.values(logged)) lines.length = 0
  }
})

function bridgeHome(home?: string): string {
  if (home !== undefined) return home
  const scratch = scratchDir('dm-bridge-')
  cleanup(scratch.cleanup)
  mkdirSync(join(scratch.path, 'user-data'))
  return scratch.path
}

/** Keep Git executable discovery on Vitest's PATH; sandbox its configuration, repositories, helpers and transport. */
function isolateGit(root: string): void {
  for (const name of Object.keys(process.env)) {
    if (name.toUpperCase().startsWith('GIT_')) vi.stubEnv(name, undefined)
  }
  const config = join(root, 'fixture-gitconfig')
  writeFileSync(config, '', { flag: 'a' })
  vi.stubEnv('GIT_CONFIG_GLOBAL', config)
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  vi.stubEnv('GIT_ALLOW_PROTOCOL', 'file')
  vi.stubEnv('GIT_TERMINAL_PROMPT', '0')
}

function setUpBridgeHome(home?: string): string {
  const root = bridgeHome(home)
  isolateGit(root)
  if (home === undefined) {
    for (const name of Object.keys(process.env)) {
      if (name.toUpperCase().startsWith('FAKE_AGENT_')) vi.stubEnv(name, undefined)
    }
  }
  vi.stubEnv('DARKMECHANICUS_HOME', join(root, 'state'))
  vi.stubEnv('PI_CODING_AGENT_DIR', join(root, 'offline-omp'))
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'offline-claude'))
  return root
}

export interface BridgeFixture {
  root: string
  userData: string
  appPath: string
  ready: Promise<void>
  owners: InProcessUtility[]
  bridge: {
    chats: { busy(): boolean; dispose(): Promise<void> }
    close(): Promise<void>
    usage: Pick<UsageLedger, 'record'>
    github: Pick<GithubSession, 'getAccount' | 'getToken'> & { client: GithubClient }
    locked(): boolean
    lockSettled(): Promise<void>
  }
  finish(): Promise<void>
  invoke<T>(channel: string, ...args: unknown[]): Promise<T>
  invokeFrom<T>(event: Partial<Electron.IpcMainInvokeEvent>, channel: string, ...args: unknown[]): Promise<T>
  command<T>(folder: string, name: string, input?: unknown): Promise<T>
  requestProtocol(scheme: string, request: Request): Promise<Response>
}

async function installWorkspaceOwners(): Promise<InProcessUtility[]> {
  const { serveWorkspaceOwner } = await import('../workspaceOwnerRuntime')
  const owners: InProcessUtility[] = []
  desktop.fork.mockImplementation((_file: string, [generation, pid, home, version, packaged, gamedevPackRoot]: string[]) => {
    const child = new InProcessUtility(Number(generation))
    serveWorkspaceOwner({ generation: Number(generation), ownerPid: Number(pid), home, version, packaged: packaged === 'packaged', gamedevPackRoot }, {
      on(_event, listener) { child.messages.on('request', listener); return this as Electron.ParentPort },
      postMessage(response: WorkspaceResponse) { child.reply(response) }
    })
    owners.push(child)
    return child
  })
  return owners
}

/** Start one isolated bridge. Call `finish` before starting another bridge with the same home. */
export async function bridgeFixture(options: { home?: string; version?: string; seed?: (userData: string) => void } = {}): Promise<BridgeFixture> {
  vi.resetModules()
  const root = setUpBridgeHome(options.home)
  const userData = join(root, 'user-data')
  const appPath = join(root, 'app')
  options.seed?.(userData)
  Object.assign(desktop, { home: root, userData, appPath, version: options.version ?? '1.0.0-test' })
  const owners = await installWorkspaceOwners()
  const handlers = new Map<string, Parameters<IpcMain['handle']>[1]>()
  const { startDesktopBridge } = await import('../bootstrap')
  const registered = desktop.registerProtocol.mock.calls.length
  const bridge = startDesktopBridge([], { handle: (channel, listener) => { handlers.set(channel, listener) } })
  const ready = forgeStartup.mock.lastCall![0]
  const protocols = new Map(desktop.registerProtocol.mock.calls.slice(registered) as [string, (request: Request) => Promise<Response>][])
  let closed = false
  const finish = async () => {
    if (closed) return
    await ready
    await bridge.chats.dispose()
    await bridge.close()
    closed = true
  }
  cleanup(finish)
  async function invokeFrom<T>(event: Partial<Electron.IpcMainInvokeEvent>, channel: string, ...args: unknown[]): Promise<T> {
    const handle = handlers.get(channel)
    if (!handle) throw new Error('Unregistered IPC ' + channel)
    return await handle(event as Electron.IpcMainInvokeEvent, ...args) as T
  }
  function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
    return invokeFrom<T>({}, channel, ...args)
  }
  function command<T>(folder: string, name: string, input?: unknown): Promise<T> {
    return data(invoke<CommandResult<T>>('dm:command', folder, name, input))
  }
  return {
    root, userData, appPath, ready, owners, invokeFrom, invoke, bridge, finish, command,
    requestProtocol: async (scheme: string, request: Request) => {
      const handle = protocols.get(scheme)
      if (handle === undefined) throw new Error('Unregistered protocol ' + scheme)
      return handle(request)
    }
  }
}

export async function data<T>(result: Promise<CommandResult<T>>): Promise<T> {
  const received = await result
  if (!received.ok) throw new Error(received.error.message)
  return received.data
}

/** Creates, picks, and returns a new ordinary folder through the actual registered IPC. */
export async function track(fixture: BridgeFixture, name: string): Promise<TrackedFolderView> {
  const path = join(fixture.root, name)
  mkdirSync(path)
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [path] })
  const result = await fixture.invoke<FolderPickResult>('dm:pickFolder')
  expect(result).toMatchObject({ added: true, folder: { path } })
  if (result.folder === null) throw new Error('Folder picker returned no folder')
  return result.folder
}

export function postedNames(owner: InProcessUtility): string[] {
  return owner.requests.map(request => request.type === 'close' ? 'close' : request.type === 'sync' ? 'sync:' + request.mode :
    request.work.kind === 'heartbeat' ? 'heartbeat' : request.work.name)
}
